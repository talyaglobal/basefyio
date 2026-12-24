import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { hostname } from 'os';
import { PrismaService } from '../../../prisma/prisma.service';
import { isDedicatedTier } from './cnpg-cluster';
import { COMPUTE_KUBE_CLIENT, ComputeKubeClient } from './compute-kube-client';
import { COMPUTE_HEARTBEAT_MS, ComputeJobRow, ComputeJobsService } from './compute-jobs.service';
import { ComputeSettings, computeSettings } from './compute-settings';
import { KubernetesDbDriver } from './kubernetes-db-driver';

const POLL_MS = 2_000;
const HOUSEKEEPING_MS = 5 * 60_000;
/** Clusters the reaper removes per round, so a mistake can never sweep the namespace. */
const REAP_PER_ROUND = 5;

/**
 * The compute worker: claims compute jobs and runs them with the kubernetes driver, and removes
 * clusters no project ever claimed. Loaded only with COMPUTE_WORKER=only (its own process, the
 * only one that holds the Kubernetes token) or COMPUTE_WORKER=inline with
 * DEDICATED_DB_DRIVER=kubernetes (tests). Never part of a normal API boot.
 */
@Injectable()
export class ComputeWorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ComputeWorkerService.name);
  readonly workerId = `${hostname()}-${randomBytes(4).toString('hex')}`;
  readonly driver: KubernetesDbDriver | null;
  private readonly running = new Set<string>();
  private timers: NodeJS.Timeout[] = [];
  private pumping = false;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: ComputeJobsService,
    @Optional() @Inject(COMPUTE_KUBE_CLIENT) kube: ComputeKubeClient | null,
    @Optional() @Inject('COMPUTE_SETTINGS') private readonly settingsFn: () => ComputeSettings = () => computeSettings(),
  ) {
    this.driver = kube ? new KubernetesDbDriver(kube, this.settingsFn) : null;
  }

  onApplicationBootstrap(): void {
    if (!this.driver) {
      this.logger.error('Compute worker has no Kubernetes ServiceAccount token: compute jobs are not run');
      return;
    }
    this.logger.log(`Compute worker ${this.workerId} started (namespace ${this.settingsFn().namespace})`);
    const pump = setInterval(() => void this.pump().catch((e) => this.logger.warn(`Compute pump failed: ${e?.message}`)), POLL_MS);
    const house = setInterval(
      () => void this.housekeeping().catch((e) => this.logger.warn(`Compute housekeeping failed: ${e?.message}`)),
      HOUSEKEEPING_MS,
    );
    pump.unref();
    house.unref();
    this.timers.push(pump, house);
  }

  onApplicationShutdown(): void {
    // Running jobs stop heartbeating with the process; the next worker adopts them.
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  /** Requeue jobs of dead workers, then start jobs while the cap allows. */
  async pump(): Promise<void> {
    if (this.pumping || this.stopped || !this.driver) return;
    this.pumping = true;
    try {
      const s = this.settingsFn();
      await this.jobs.reapStale(s.maxAttempts);
      for (;;) {
        const job = await this.jobs.claimNext(this.workerId, s.maxRunning);
        if (!job) break;
        void this.run(job);
      }
    } finally {
      this.pumping = false;
    }
  }

  /** Everything a pump started, for tests. */
  async drain(): Promise<void> {
    while (this.running.size) await new Promise((r) => setTimeout(r, 1));
  }

  async housekeeping(): Promise<void> {
    await this.jobs.scrubSecrets();
    await this.reapUnclaimedClusters();
    await this.releaseRemovedRetained();
  }

  /**
   * A retained instance an operator removed by hand (cluster and volume claim deleted) gives its
   * volume back to the capacity budget: for each cluster the database still counts as retained
   * but Kubernetes no longer has, a finished delete job with `retained: false` is recorded.
   */
  async releaseRemovedRetained(): Promise<string[]> {
    if (!this.driver) return [];
    const retained = await this.jobs.retainedClusters();
    if (retained.length === 0) return [];
    const present = new Set((await this.driver.listManaged()).map((c) => c.name));
    const released: string[] = [];
    for (const r of retained) {
      if (present.has(r.clusterName)) continue;
      await this.jobs.recordDone({
        kind: 'delete',
        projectId: r.projectId,
        clusterName: r.clusterName,
        payload: { released: true },
        result: { retained: false, released: 'cluster no longer exists' },
        workerId: this.workerId,
      });
      released.push(r.clusterName);
      this.logger.log(`Retained cluster ${r.clusterName} is gone; its volume no longer counts against the compute budget`);
    }
    return released;
  }

  /** Run one claimed job to its end. Never throws: the outcome lands on the row. */
  async run(job: ComputeJobRow): Promise<void> {
    this.running.add(job.id);
    const beat = setInterval(() => void this.jobs.heartbeat(job).catch(() => undefined), COMPUTE_HEARTBEAT_MS);
    beat.unref();
    try {
      const driver = this.driver;
      if (!driver) throw new Error('no Kubernetes client');
      const tier = job.payload?.tier;
      switch (job.kind) {
        case 'provision': {
          if (!isDedicatedTier(tier)) throw new Error(`invalid tier "${tier}"`);
          if (driver.clusterNameFor(job.projectId) !== job.clusterName) throw new Error('cluster name does not match the project');
          let out;
          try {
            out = await driver.provision(job.projectId, tier);
          } catch (err) {
            // Fail closed: what a failed or timed-out provision made is removed before the job fails.
            // Not when another attempt holds the job by now: the cluster is that attempt's.
            const held = await this.jobs.owns(job).catch(() => false);
            if (held && !/belongs to another project/.test(String((err as any)?.message))) {
              await driver.delete(job.clusterName).catch((e) => this.logger.warn(`Discard of ${job.clusterName} failed: ${e?.message}`));
            }
            throw err;
          }
          const { adminPassword, ...result } = out;
          await this.jobs.succeed(job.id, result, adminPassword, job);
          break;
        }
        case 'resize':
          if (!isDedicatedTier(tier)) throw new Error(`invalid tier "${tier}"`);
          await driver.resize(job.clusterName, tier);
          await this.jobs.succeed(job.id, { tier }, undefined, job);
          break;
        case 'hibernate':
          await driver.hibernate(job.clusterName);
          // Capacity accounting reads this: a hibernated instance holds its volume only.
          await this.markInfrastructure(job.clusterName, 'STOPPED');
          await this.jobs.succeed(job.id, {}, undefined, job);
          break;
        case 'wake':
          await driver.wake(job.clusterName);
          await this.markInfrastructure(job.clusterName, 'ACTIVE');
          await this.jobs.succeed(job.id, {}, undefined, job);
          break;
        case 'delete': {
          // Without `purge`: only what no project uses (a refused create, an orphan). With it: the
          // purge of a project in the trash (status DELETED), after the API took its final dump.
          const purge = job.payload?.purge === true;
          const project = await this.prisma.project.findUnique({ where: { id: job.projectId }, select: { id: true, status: true } });
          if (project && !(purge && project.status === 'DELETED')) {
            throw new Error(`refused: project ${job.projectId} still exists${purge ? ` (status ${project.status}, not in the trash)` : ''}`);
          }
          if (driver.clusterNameFor(job.projectId) !== job.clusterName) throw new Error('cluster name does not match the project');
          if (purge && !this.settingsFn().deleteVolumes) {
            await driver.retain(job.clusterName);
            await this.markInfrastructure(job.clusterName, 'STOPPED');
            await this.jobs.succeed(job.id, { retained: true }, undefined, job);
            break;
          }
          await driver.delete(job.clusterName);
          await this.jobs.succeed(job.id, { retained: false }, undefined, job);
          break;
        }
        default:
          throw new Error(`unknown job kind "${job.kind}"`);
      }
      this.logger.log(`Compute job ${job.id} (${job.kind} ${job.clusterName}) succeeded`);
    } catch (err: any) {
      const detail = String(err?.message ?? err);
      this.logger.error(`Compute job ${job.id} (${job.kind} ${job.clusterName}) failed: ${detail}`);
      await this.jobs.fail(job.id, detail, job).catch((e) => this.logger.error(`Could not record failure of ${job.id}: ${e?.message}`));
    } finally {
      clearInterval(beat);
      this.running.delete(job.id);
    }
  }

  /** The infrastructure row of a cluster follows what the worker did to it (best effort). */
  private async markInfrastructure(clusterName: string, status: 'ACTIVE' | 'STOPPED'): Promise<void> {
    await this.prisma.projectInfrastructure
      .updateMany({ where: { pgContainerName: clusterName }, data: { status } })
      .catch((e: any) => this.logger.warn(`Could not mark ${clusterName} ${status}: ${e?.message ?? e}`));
  }

  /**
   * Clusters that no project row claimed within COMPUTE_REAP_AFTER_MS (15 minutes): a create that
   * failed after the worker had built the cluster, a waiting API that died, or an instance whose
   * project row disappeared some other way (a team removed while it was in the trash). The worker
   * cannot tell these apart, so while COMPUTE_DELETE_VOLUMES is off (default) such a cluster is
   * only retained (hibernated, labelled `basefyio.com/retained=reaped`, recorded as a finished
   * job), never removed. With it on, it is removed as before.
   * Conservative: a cluster with a project row, an infrastructure row naming it, or a queued or
   * running job is kept; at most a few per round.
   */
  async reapUnclaimedClusters(now = Date.now()): Promise<string[]> {
    if (!this.driver) return [];
    const s = this.settingsFn();
    const reaped: string[] = [];
    for (const c of await this.driver.listManaged()) {
      if (reaped.length >= REAP_PER_ROUND) break;
      if (!c.name || !c.createdAt || now - c.createdAt.getTime() < s.reapAfterMs) continue;
      // A purged project's instance kept on purpose (COMPUTE_DELETE_VOLUMES off): never reaped.
      if (c.retained) continue;
      if (c.projectId) {
        const project = await this.prisma.project.findUnique({ where: { id: c.projectId }, select: { id: true } });
        if (project) continue;
      }
      const infra = await this.prisma.projectInfrastructure.findFirst({ where: { pgContainerName: c.name }, select: { id: true } });
      if (infra) continue;
      if (await this.jobs.hasActiveJob(c.name)) continue;
      try {
        if (!s.deleteVolumes) {
          await this.driver.retain(c.name, { reason: 'reaped', wait: false });
          await this.jobs.recordDone({
            kind: 'delete',
            projectId: c.projectId ?? 'unknown',
            clusterName: c.name,
            payload: { reaped: true },
            result: { retained: true },
            workerId: this.workerId,
          });
          reaped.push(c.name);
          this.logger.warn(`Retained cluster ${c.name} hibernated: no project claimed it (COMPUTE_DELETE_VOLUMES is off)`);
          continue;
        }
        await this.driver.delete(c.name);
        reaped.push(c.name);
        this.logger.warn(`Reaped cluster ${c.name}: no project claimed it within ${Math.round(s.reapAfterMs / 60_000)} min`);
      } catch (err: any) {
        this.logger.warn(`Could not reap cluster ${c.name}: ${err?.message ?? err}`);
      }
    }
    return reaped;
  }
}
