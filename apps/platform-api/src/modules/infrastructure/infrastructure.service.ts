import {
  Injectable,
  Logger,
  OnModuleInit,
  InternalServerErrorException,
} from '@nestjs/common';
import { Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BootTaskService } from '../cluster/boot-task.service';
import * as Docker from 'dockerode';
import {
  DockerConnection,
  describeDockerConnection,
  dockerConnectionFromConfig,
  dockerodeOptions,
} from '../../common/docker/docker-connection';
import { randomBytes } from 'crypto';
import type { DedicatedDbDriver, ProvisionPgOptions, ProvisionedPostgres } from './dedicated-db-driver';
import { ComputeJobsService } from './compute/compute-jobs.service';
import { computeOpenToTeam, computeSettings, dedicatedDbDriver } from './compute/compute-settings';
import { ComputeUsage, fullComputeTiers, measureComputeUsage } from './compute/compute-capacity';
import type { ComputeTierId } from '../projects/project-compute';

/** Where a team may place a dedicated size right now. */
export interface DedicatedPlacement {
  /** Dedicated sizes are offered to this team at all (host or cluster, switches, canary list). */
  regionHasCapacity: boolean;
  /** Sizes that do not fit the compute budget now (kubernetes driver only). */
  full: ComputeTierId[];
}
import { KubernetesJobDriver } from './compute/kubernetes-job-driver';
import { isMigrationWorkerProcess } from '../source-migration/worker/migration-worker-mode';

interface ProvisionMinioOptions {
  teamId: string;
  teamSlug: string;
}

/** Pings before giving up on the Engine API (one every `retryDelayMs`). */
const DOCKER_CONNECT_ATTEMPTS = 30;

@Injectable()
export class InfrastructureService implements OnModuleInit {
  private readonly logger = new Logger(InfrastructureService.name);
  private docker!: Docker;
  private networkName!: string;
  private pgImage!: string;
  private minioImage!: string;
  private labelPrefix!: string;
  private enabled = false;
  /** Delay between Engine API connection attempts at boot. */
  protected retryDelayMs = 10_000;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    // Optional so a hand-built instance in a test needs no cluster module.
    @Optional() private readonly bootTasks?: BootTaskService,
    // The queue of the kubernetes driver; only used with DEDICATED_DB_DRIVER=kubernetes.
    @Optional() private readonly computeJobs?: ComputeJobsService,
  ) {}

  /** Today's path: a container on the compose network. The default, and what self-hosting uses. */
  private readonly dockerDriver: DedicatedDbDriver = {
    name: 'docker',
    isAvailable: () => this.enabled,
    provisionPostgres: (opts) => this.provisionPostgresOnDocker(opts),
    discardPostgres: (containerName, volumeName) => this.discardDockerContainer(containerName, volumeName),
  };

  private kubernetesDriver?: KubernetesJobDriver;

  /** The driver DEDICATED_DB_DRIVER selects (read on every call); docker unless it says kubernetes. */
  driver(): DedicatedDbDriver {
    if (dedicatedDbDriver() !== 'kubernetes') return this.dockerDriver;
    if (!this.computeJobs) {
      return {
        name: 'kubernetes',
        isAvailable: () => false,
        provisionPostgres: async () => {
          throw new InternalServerErrorException('The compute job queue is not available');
        },
        discardPostgres: async () => undefined,
      };
    }
    return (this.kubernetesDriver ??= new KubernetesJobDriver(this.computeJobs));
  }

  /**
   * The queue for a project that already lives on a reserved compute instance. Whatever
   * DEDICATED_DB_DRIVER says now: such a project was made by the kubernetes driver.
   */
  private computeJobDriver(): KubernetesJobDriver {
    if (!this.computeJobs) throw new InternalServerErrorException('The compute job queue is not available');
    return (this.kubernetesDriver ??= new KubernetesJobDriver(this.computeJobs));
  }

  /** Trash of a project on a reserved instance: queue its hibernation. */
  hibernateCompute(projectId: string, clusterName: string): Promise<void> {
    return this.computeJobDriver().hibernate(projectId, clusterName);
  }

  /** Restore or purge of a project on a reserved instance: start it and wait until it is healthy. */
  wakeCompute(projectId: string, clusterName: string): Promise<void> {
    return this.computeJobDriver().wake(projectId, clusterName);
  }

  /** Purge of a project on a reserved instance, after its final dump. */
  purgeCompute(projectId: string, clusterName: string): Promise<{ retained: boolean }> {
    return this.computeJobDriver().purge(projectId, clusterName);
  }

  /** Metadata labels attached to managed Docker resources (prefix is configurable). */
  private resourceLabels(type: string, owner: string): Record<string, string> {
    return {
      [`${this.labelPrefix}.managed`]: 'true',
      [`${this.labelPrefix}.type`]: type,
      [`${this.labelPrefix}.owner`]: owner,
    };
  }

  async onModuleInit() {
    this.networkName =
      this.config.get<string>('docker.network') || 'v0-kolaybase_default';
    this.pgImage =
      this.config.get<string>('docker.pgImage') || 'postgres:16-alpine';
    this.minioImage =
      this.config.get<string>('docker.minioImage') || 'minio/minio:latest';
    this.labelPrefix =
      this.config.get<string>('docker.labelPrefix') || 'com.kolaybase';

    const conn = dockerConnectionFromConfig(this.config);
    this.docker = this.createClient(conn);
    // The migration worker has no Docker and reconciles nothing: dedicated infrastructure stays disabled there.
    if (isMigrationWorkerProcess()) return;
    await this.connect(conn, 1);
  }

  /** Overridden in tests to hand the service a fake Engine API client. */
  protected createClient(conn: DockerConnection): Docker {
    return new Docker(dockerodeOptions(conn));
  }

  /**
   * Ping the Engine API; on success enable dedicated infrastructure and
   * reconcile once. The default deployment reaches Docker through the
   * docker-proxy sidecar, which may start a moment after the API, so a failed
   * first ping is retried in the background for a few minutes instead of
   * disabling the feature until the next restart.
   */
  private async connect(conn: DockerConnection, attempt: number): Promise<void> {
    try {
      await this.docker.ping();
    } catch (err: any) {
      if (attempt === 1 || attempt === DOCKER_CONNECT_ATTEMPTS) {
        this.logger.warn(
          `Docker not available at ${describeDockerConnection(conn)}: ${err.message}. ` +
            (attempt < DOCKER_CONNECT_ATTEMPTS
              ? 'Dedicated infrastructure disabled until it answers; retrying.'
              : 'Dedicated infrastructure disabled.'),
        );
      }
      if (attempt < DOCKER_CONNECT_ATTEMPTS) {
        const timer = setTimeout(() => void this.connect(conn, attempt + 1), this.retryDelayMs);
        timer.unref?.();
      }
      return;
    }

    this.enabled = true;
    this.logger.log(`Docker client connected (${describeDockerConnection(conn)})`);
    try {
      // Reconciling managed containers is a platform task, not a per-replica
      // one: the first process to boot does it, its siblings skip it.
      if ((await this.bootTasks?.claim('infra-reconcile')) ?? true) {
        await this.reconcile();
      }
    } catch (err: any) {
      this.logger.warn(`Infrastructure reconciliation failed: ${err.message}`);
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Whether this host is declared to have capacity for dedicated databases. */
  isDedicatedDbEnabled(): boolean {
    // Docker driver: exactly the old rule (Engine API answered and DEDICATED_DB_ENABLED).
    return (
      this.config.get<boolean>('docker.dedicatedDbEnabled') === true &&
      this.driver().isAvailable()
    );
  }

  /**
   * What `compute-options` and create offer this team. Docker driver: exactly the old rule.
   * Kubernetes driver: additionally the team must be on COMPUTE_CANARY_TEAMS or COMPUTE_PUBLIC
   * must be on; with both unset nobody is offered a dedicated size.
   */
  async dedicatedPlacement(teamId: string): Promise<DedicatedPlacement> {
    const enabled = this.isDedicatedDbEnabled();
    if (!enabled) return { regionHasCapacity: false, full: [] };
    if (this.driver().name !== 'kubernetes') return { regionHasCapacity: true, full: [] };
    if (!computeOpenToTeam(teamId)) return { regionHasCapacity: false, full: [] };
    // A soft check: two creates can both pass it. The namespace ResourceQuota is the hard stop; the
    // worker refuses a size the quota cannot hold before making anything, and create then answers the
    // capacity message through its fail-closed path (KubernetesJobDriver, refuseDedicatedCreate).
    return { regionHasCapacity: true, full: fullComputeTiers(await this.computeUsage(), computeSettings().budget) };
  }

  /** What the compute pool holds now (compute-capacity.ts), from project_infrastructure and compute_jobs. */
  async computeUsage(): Promise<ComputeUsage> {
    const [rows, jobs] = await Promise.all([
      this.prisma.projectInfrastructure.findMany({
        // Narrowed in SQL; compute-capacity.ts checks the exact host form.
        where: { pgContainerHost: { startsWith: 'p-', endsWith: '.svc' } },
        select: { pgContainerName: true, pgContainerHost: true, pgCpuMillis: true, pgMemoryMb: true, status: true },
      }),
      this.prisma.computeJob.findMany({
        where: {
          OR: [
            { kind: 'provision', status: { in: ['queued', 'running'] } },
            { kind: 'delete', status: 'succeeded' },
          ],
        },
        select: { kind: true, clusterName: true, status: true, payload: true, result: true, createdAt: true },
      }),
    ]);
    return measureComputeUsage(rows, jobs);
  }

  // ── Provision Dedicated Postgres ─────────────────────

  /** Provision through the selected driver; on failure nothing is left behind. */
  provisionPostgres(opts: ProvisionPgOptions): Promise<ProvisionedPostgres> {
    return this.driver().provisionPostgres(opts);
  }

  private async provisionPostgresOnDocker(opts: ProvisionPgOptions): Promise<ProvisionedPostgres> {
    if (!this.enabled) {
      throw new InternalServerErrorException(
        'Docker is not available for dedicated infrastructure',
      );
    }

    const containerName = `bf-pg-${opts.projectSlug}`;
    const volumeName = `bf-pg-${opts.projectSlug}-data`;
    const adminUser = 'postgres';
    const adminPassword = randomBytes(24).toString('base64url');

    this.logger.log(`Provisioning dedicated Postgres: ${containerName}`);

    try {
      await this.docker.createVolume({
        Name: volumeName,
        Labels: this.resourceLabels('postgres-data', opts.projectId),
      });
    } catch (err: any) {
      if (!err.message?.includes('already in use')) throw err;
    }

    // From here on a failure removes the container and the volume before it is
    // reported: the caller refuses the project and must not leave either behind.
    // The slug carries a random suffix, so the volume name is this project's alone.
    try {
      const container = await this.docker.createContainer({
        name: containerName,
        Image: this.pgImage,
        Env: [
          `POSTGRES_USER=${adminUser}`,
          `POSTGRES_PASSWORD=${adminPassword}`,
          `POSTGRES_DB=postgres`,
        ],
        Labels: this.resourceLabels('postgres', opts.projectId),
        HostConfig: {
          RestartPolicy: { Name: 'unless-stopped' },
          Memory: opts.memoryMb * 1024 * 1024,
          NanoCpus: opts.cpuMillis * 1_000_000,
          Binds: [`${volumeName}:/var/lib/postgresql/data`],
          NetworkMode: this.networkName,
        },
        Healthcheck: {
          Test: ['CMD-SHELL', `pg_isready -U ${adminUser}`],
          Interval: 5_000_000_000,
          Timeout: 5_000_000_000,
          Retries: 10,
        },
      });

      await container.start();

      await this.waitForHealthy(containerName, 60_000);
    } catch (err) {
      await this.discardPostgresContainer(containerName, volumeName);
      throw err;
    }

    this.logger.log(`Dedicated Postgres provisioned: ${containerName}`);

    // The infrastructure record is written by recordPostgresInfrastructure once
    // the project row exists — see the note there.
    return {
      host: containerName,
      port: 5432,
      adminUser,
      adminPassword,
      containerName,
      volumeName,
    };
  }

  /**
   * Persist the infrastructure record for a freshly provisioned Postgres.
   *
   * Kept apart from provisionPostgres on purpose: the row carries a foreign key
   * to `projects`, so it can only be written after the project row is created.
   * Writing it during provisioning violates that constraint, and the caller's
   * fallback then quietly downgrades the project to the shared database while
   * the new container keeps running with nothing pointing at it.
   */
  async recordPostgresInfrastructure(opts: {
    projectId: string;
    /** Where the database answers; the container name when not given (Docker). */
    host?: string;
    containerName: string;
    volumeName: string;
    adminUser: string;
    adminPassword: string;
    memoryMb: number;
    cpuMillis: number;
  }): Promise<void> {
    const record = {
      pgContainerName: opts.containerName,
      pgContainerHost: opts.host ?? opts.containerName,
      pgContainerPort: 5432,
      pgAdminUser: opts.adminUser,
      pgAdminPassword: opts.adminPassword,
      pgMemoryMb: opts.memoryMb,
      pgCpuMillis: opts.cpuMillis,
      pgVolumeId: opts.volumeName,
      status: 'ACTIVE' as const,
      provisionedAt: new Date(),
    };

    await this.prisma.projectInfrastructure.upsert({
      where: { projectId: opts.projectId },
      update: record,
      create: { projectId: opts.projectId, ...record },
    });
  }

  /**
   * Remove a container/volume pair that was created but never recorded.
   * deprovisionPostgres cannot serve this case because it looks the container
   * up through the very row that does not exist yet.
   */
  discardPostgresContainer(containerName: string, volumeName?: string): Promise<void> {
    return this.driver().discardPostgres(containerName, volumeName);
  }

  private async discardDockerContainer(
    containerName: string,
    volumeName?: string,
  ): Promise<void> {
    if (!this.enabled) return;

    try {
      const container = this.docker.getContainer(containerName);
      try {
        await container.stop();
      } catch {
        /* already stopped */
      }
      await container.remove();
      this.logger.log(`Discarded unreferenced container ${containerName}`);
    } catch (err: any) {
      this.logger.warn(
        `Failed to discard container ${containerName}: ${err.message}`,
      );
    }

    if (!volumeName) return;
    try {
      await this.docker.getVolume(volumeName).remove();
    } catch (err: any) {
      this.logger.warn(`Failed to discard volume ${volumeName}: ${err.message}`);
    }
  }

  // ── Provision Dedicated MinIO ────────────────────────

  async provisionMinio(opts: ProvisionMinioOptions): Promise<{
    host: string;
    port: number;
    accessKey: string;
    secretKey: string;
    containerName: string;
  }> {
    if (!this.enabled) {
      throw new InternalServerErrorException(
        'Docker is not available for dedicated infrastructure',
      );
    }

    const containerName = `bf-minio-${opts.teamSlug}`;
    const volumeName = `bf-minio-${opts.teamSlug}-data`;
    const accessKey = `bf-${opts.teamSlug}`;
    const secretKey = randomBytes(32).toString('base64url');

    this.logger.log(`Provisioning dedicated MinIO: ${containerName}`);

    try {
      await this.docker.createVolume({
        Name: volumeName,
        Labels: {
          ...this.resourceLabels('minio-data', opts.teamId),
        },
      });
    } catch (err: any) {
      if (!err.message?.includes('already in use')) throw err;
    }

    const container = await this.docker.createContainer({
      name: containerName,
      Image: this.minioImage,
      Cmd: ['server', '/data', '--console-address', ':9001'],
      Env: [
        `MINIO_ROOT_USER=${accessKey}`,
        `MINIO_ROOT_PASSWORD=${secretKey}`,
      ],
      Labels: {
        ...this.resourceLabels('minio', opts.teamId),
      },
      HostConfig: {
        RestartPolicy: { Name: 'unless-stopped' },
        Memory: 512 * 1024 * 1024,
        Binds: [`${volumeName}:/data`],
        NetworkMode: this.networkName,
      },
    });

    await container.start();

    await this.prisma.teamInfrastructure.upsert({
      where: { teamId: opts.teamId },
      update: {
        minioContainerName: containerName,
        minioContainerHost: containerName,
        minioContainerPort: 9000,
        minioAccessKey: accessKey,
        minioSecretKey: secretKey,
        minioVolumeId: volumeName,
        status: 'ACTIVE',
        provisionedAt: new Date(),
      },
      create: {
        teamId: opts.teamId,
        minioContainerName: containerName,
        minioContainerHost: containerName,
        minioContainerPort: 9000,
        minioAccessKey: accessKey,
        minioSecretKey: secretKey,
        minioVolumeId: volumeName,
        status: 'ACTIVE',
        provisionedAt: new Date(),
      },
    });

    this.logger.log(`Dedicated MinIO provisioned: ${containerName}`);

    return {
      host: containerName,
      port: 9000,
      accessKey,
      secretKey,
      containerName,
    };
  }

  // ── Deprovision ──────────────────────────────────────

  async deprovisionPostgres(projectId: string): Promise<void> {
    const infra = await this.prisma.projectInfrastructure.findUnique({
      where: { projectId },
    });
    if (!infra?.pgContainerName) return;

    try {
      const container = this.docker.getContainer(infra.pgContainerName);
      try {
        await container.stop();
      } catch {
        /* already stopped */
      }
      await container.remove();
      this.logger.log(`Container ${infra.pgContainerName} removed`);
    } catch (err: any) {
      this.logger.warn(
        `Failed to remove container ${infra.pgContainerName}: ${err.message}`,
      );
    }

    await this.prisma.projectInfrastructure.update({
      where: { projectId },
      data: { status: 'STOPPED' },
    });
  }

  async deprovisionMinio(teamId: string): Promise<void> {
    const infra = await this.prisma.teamInfrastructure.findUnique({
      where: { teamId },
    });
    if (!infra?.minioContainerName) return;

    try {
      const container = this.docker.getContainer(infra.minioContainerName);
      try {
        await container.stop();
      } catch {
        /* already stopped */
      }
      await container.remove();
      this.logger.log(`Container ${infra.minioContainerName} removed`);
    } catch (err: any) {
      this.logger.warn(
        `Failed to remove container ${infra.minioContainerName}: ${err.message}`,
      );
    }

    await this.prisma.teamInfrastructure.update({
      where: { teamId },
      data: { status: 'STOPPED' },
    });
  }

  // ── Container Status ─────────────────────────────────

  async getContainerStatus(containerName: string): Promise<string> {
    if (!this.enabled) return 'unknown';
    try {
      const container = this.docker.getContainer(containerName);
      const info = await container.inspect();
      return info.State?.Status || 'unknown';
    } catch (err: any) {
      // Only the daemon's own 404 means the container is gone. Anything else —
      // the socket proxy refusing the call (403), the proxy being restarted, a
      // timeout — says nothing about the container, and must never be read as
      // "missing": reconcile() would mark a live dedicated database FAILED.
      if (err?.statusCode === 404) return 'not_found';
      this.logger.warn(`Could not inspect ${containerName}: ${err?.message ?? err}`);
      return 'unknown';
    }
  }

  // ── Wait for healthy ─────────────────────────────────

  private async waitForHealthy(
    containerName: string,
    timeoutMs: number,
  ): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const container = this.docker.getContainer(containerName);
        const info = await container.inspect();
        const health = info.State?.Health?.Status;
        if (health === 'healthy') return;
        if (info.State?.Status === 'exited') {
          throw new Error(`Container ${containerName} exited`);
        }
      } catch (err: any) {
        if (err.message?.includes('exited')) throw err;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }

    this.logger.warn(
      `Container ${containerName} did not become healthy within ${timeoutMs}ms`,
    );
  }

  // ── Reconciliation (startup) ─────────────────────────

  private async reconcile(): Promise<void> {
    this.logger.log('Reconciling dedicated infrastructure...');

    const pgInfras = await this.prisma.projectInfrastructure.findMany({
      where: { status: 'ACTIVE' },
    });

    // Dedicated databases on Kubernetes are not containers: never read them as missing ones.
    const pgOnDocker = dedicatedDbDriver() === 'docker';
    for (const infra of pgOnDocker ? pgInfras : []) {
      if (!infra.pgContainerName) continue;
      const status = await this.getContainerStatus(infra.pgContainerName);

      if (status === 'exited' || status === 'not_found') {
        this.logger.warn(
          `Restarting stopped container: ${infra.pgContainerName}`,
        );
        try {
          if (status === 'exited') {
            const container = this.docker.getContainer(infra.pgContainerName);
            await container.start();
          }
          if (status === 'not_found') {
            await this.prisma.projectInfrastructure.update({
              where: { id: infra.id },
              data: { status: 'FAILED' },
            });
          }
        } catch (err: any) {
          this.logger.error(
            `Failed to restart ${infra.pgContainerName}: ${err.message}`,
          );
          await this.prisma.projectInfrastructure.update({
            where: { id: infra.id },
            data: { status: 'FAILED' },
          });
        }
      }
    }

    const minioInfras = await this.prisma.teamInfrastructure.findMany({
      where: { status: 'ACTIVE' },
    });

    for (const infra of minioInfras) {
      if (!infra.minioContainerName) continue;
      const status = await this.getContainerStatus(infra.minioContainerName);

      if (status === 'exited') {
        try {
          const container = this.docker.getContainer(
            infra.minioContainerName,
          );
          await container.start();
        } catch (err: any) {
          this.logger.error(
            `Failed to restart ${infra.minioContainerName}: ${err.message}`,
          );
          await this.prisma.teamInfrastructure.update({
            where: { id: infra.id },
            data: { status: 'FAILED' },
          });
        }
      } else if (status === 'not_found') {
        await this.prisma.teamInfrastructure.update({
          where: { id: infra.id },
          data: { status: 'FAILED' },
        });
      }
    }

    this.logger.log('Infrastructure reconciliation complete');
  }
}
