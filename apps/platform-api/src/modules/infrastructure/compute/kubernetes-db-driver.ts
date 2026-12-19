import { Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { KubeApiError } from '../../projects/pitr-cluster/kube-client';
import {
  ADMIN_USER,
  COMPUTE_SIZES,
  DedicatedTier,
  LABEL_MANAGED,
  LABEL_MANAGED_VALUE,
  LABEL_PROJECT,
  LABEL_RETAINED,
  buildClusterManifest,
  clusterQuotaRefusal,
  quotaShortfall,
  buildSuperuserSecret,
  clusterHost,
  clusterNameFor,
  hibernationPatch,
  instancePodName,
  instancePvcName,
  isClusterHealthy,
  isClusterHibernated,
  podRunsSize,
  resizePatch,
  retainPatch,
  wakePatch,
  superuserSecretName,
} from './cnpg-cluster';
import { ComputeKubeClient } from './compute-kube-client';
import { ComputeSettings } from './compute-settings';

/** What a provision answers: the shape InfrastructureService.provisionPostgres returns. */
export interface ProvisionedCluster {
  host: string;
  port: number;
  adminUser: string;
  adminPassword: string;
  /** The cluster name (stored as `pg_container_name`). */
  containerName: string;
  /** The instance volume (stored as `pg_volume_id`). */
  volumeName: string;
  cpuMillis: number;
  memoryMb: number;
}

/** The namespace quota has no room for the size: nothing is (or stays) created. */
export class ComputeQuotaError extends Error {
  constructor(detail: string) {
    super(`compute quota exceeded: ${detail}`);
    this.name = 'ComputeQuotaError';
  }
}

export class ComputeTimeoutError extends Error {
  constructor(what: string, ms: number) {
    super(`${what} did not finish within ${Math.round(ms / 1000)} s`);
    this.name = 'ComputeTimeoutError';
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The `kubernetes` driver: one CNPG `Cluster` with one instance per project. Runs only inside
 * the compute worker (it needs the ServiceAccount token). Every method is safe to repeat: a
 * retried provision adopts the cluster and the password the first attempt created instead of
 * making a second one.
 */
export class KubernetesDbDriver {
  private readonly logger = new Logger(KubernetesDbDriver.name);
  /** Overridden in tests. */
  pollMs = 3_000;

  constructor(
    private readonly kube: ComputeKubeClient,
    private readonly settings: () => ComputeSettings,
  ) {}

  async provision(projectId: string, tier: DedicatedTier): Promise<ProvisionedCluster> {
    const s = this.settings();
    const size = COMPUTE_SIZES[tier];
    if (!size) throw new Error(`no compute size "${tier}"`);
    const manifest = buildClusterManifest({ projectId, tier, settings: s });
    const name = manifest.metadata.name;

    const existing = await this.kube.get('clusters', s.namespace, name);
    if (existing && existing.metadata?.labels?.[LABEL_PROJECT] !== projectId) {
      // Twelve hex digits collide about once in 2^24 projects; never take another project's database.
      throw new Error(`cluster ${name} belongs to another project`);
    }

    if (!existing) {
      // The ResourceQuota is the hard stop: a size it cannot hold is refused before anything is made.
      const short = quotaShortfall(await this.kube.list('resourcequotas', s.namespace), tier);
      if (short) throw new ComputeQuotaError(short);
    }
    const adminPassword = await this.ensureSuperuserSecret(name, s.namespace, projectId);
    if (!existing) {
      try {
        await this.kube.create('clusters', s.namespace, manifest);
        this.logger.log(`Cluster ${name} (${tier}) created for project ${projectId}`);
      } catch (err) {
        if (!(err instanceof KubeApiError && err.status === 409)) throw err;
      }
    } else {
      this.logger.log(`Cluster ${name} already exists for project ${projectId}; waiting for it`);
    }

    await this.waitFor(name, isClusterHealthy, s.readyTimeoutMs, `cluster ${name} becoming healthy`, undefined, (c) => {
      // A quota refusal the pre-check could not see (another create raced it): fail now, not at the timeout.
      const refused = clusterQuotaRefusal(c);
      if (refused) throw new ComputeQuotaError(refused);
    });
    return {
      host: clusterHost(name, s.namespace),
      port: 5432,
      adminUser: ADMIN_USER,
      adminPassword,
      containerName: name,
      volumeName: instancePvcName(name),
      cpuMillis: size.cpuMillis,
      memoryMb: size.memoryMb,
    };
  }

  /** Patch resources and parameters (one restart), then wait until it is healthy again. */
  async resize(cluster: string, tier: DedicatedTier): Promise<void> {
    const s = this.settings();
    await this.mustExist(cluster);
    await this.kube.patch('clusters', s.namespace, cluster, resizePatch(tier));
    await this.waitFor(cluster, isClusterHealthy, s.readyTimeoutMs, `cluster ${cluster} resize`, async () =>
      podRunsSize(await this.kube.get('pods', s.namespace, instancePodName(cluster)), tier),
    );
  }

  /** CPU and memory freed, the volume kept. */
  async hibernate(cluster: string): Promise<void> {
    const s = this.settings();
    await this.mustExist(cluster);
    await this.kube.patch('clusters', s.namespace, cluster, hibernationPatch(true));
    await this.waitFor(cluster, isClusterHibernated, s.hibernateTimeoutMs, `cluster ${cluster} hibernation`);
  }

  async wake(cluster: string): Promise<void> {
    const s = this.settings();
    await this.mustExist(cluster);
    await this.kube.patch('clusters', s.namespace, cluster, wakePatch());
    await this.waitFor(cluster, isClusterHealthy, s.readyTimeoutMs, `cluster ${cluster} waking`);
  }

  /**
   * A purged project's instance while COMPUTE_DELETE_VOLUMES is off: hibernated and labelled
   * retained, so nothing irreversible happens and the reaper leaves it. Gone already: nothing to do.
   */
  async retain(cluster: string, opts: { reason?: 'purged' | 'reaped'; wait?: boolean } = {}): Promise<void> {
    const s = this.settings();
    const found = await this.kube.get('clusters', s.namespace, cluster);
    if (!found) return;
    await this.kube.patch('clusters', s.namespace, cluster, retainPatch(new Date(), opts.reason ?? 'purged'));
    if (opts.wait === false) return;
    await this.waitFor(cluster, isClusterHibernated, s.hibernateTimeoutMs, `cluster ${cluster} hibernation (retained)`);
    this.logger.log(`Cluster ${cluster} retained hibernated with its volume (COMPUTE_DELETE_VOLUMES is off)`);
  }

  /**
   * Remove the cluster, its volume and its superuser secret. With the reclaim-Delete storage
   * class the Hetzner volume goes with the claim. Whether a cluster may be deleted at all is the
   * caller's decision (the worker refuses for a project that still exists).
   */
  async delete(cluster: string): Promise<void> {
    const s = this.settings();
    await this.kube.delete('clusters', s.namespace, cluster);
    // The operator owns the claim and would remove it too; deleting it here does not depend on that.
    const claims = await this.kube.list('persistentvolumeclaims', s.namespace, `cnpg.io/cluster=${cluster}`);
    const names = new Set([instancePvcName(cluster), ...claims.map((c) => c?.metadata?.name).filter(Boolean)]);
    for (const pvc of names) await this.kube.delete('persistentvolumeclaims', s.namespace, pvc);
    await this.kube.delete('secrets', s.namespace, superuserSecretName(cluster));
    this.logger.log(`Cluster ${cluster} deleted with its volume`);
  }

  /** Clusters this worker manages: name, project and age, for the reaper. */
  async listManaged(): Promise<Array<{ name: string; projectId: string | null; createdAt: Date | null; retained: boolean }>> {
    const s = this.settings();
    const items = await this.kube.list('clusters', s.namespace, `${LABEL_MANAGED}=${LABEL_MANAGED_VALUE}`);
    return items.map((c) => ({
      name: String(c?.metadata?.name ?? ''),
      projectId: c?.metadata?.labels?.[LABEL_PROJECT] ?? null,
      createdAt: c?.metadata?.creationTimestamp ? new Date(c.metadata.creationTimestamp) : null,
      retained: !!c?.metadata?.labels?.[LABEL_RETAINED],
    }));
  }

  clusterNameFor(projectId: string): string {
    return clusterNameFor(projectId);
  }

  /** The admin password: the one a previous attempt stored, or a new one. */
  private async ensureSuperuserSecret(cluster: string, namespace: string, projectId: string): Promise<string> {
    const read = (secret: any): string | null => {
      const b64 = secret?.data?.password;
      return typeof b64 === 'string' && b64 ? Buffer.from(b64, 'base64').toString('utf8') : null;
    };
    const existing = await this.kube.get('secrets', namespace, superuserSecretName(cluster));
    const found = read(existing);
    if (found) return found;
    const password = randomBytes(24).toString('base64url');
    try {
      await this.kube.create('secrets', namespace, buildSuperuserSecret(cluster, namespace, projectId, password));
      return password;
    } catch (err) {
      if (!(err instanceof KubeApiError && err.status === 409)) throw err;
      const raced = read(await this.kube.get('secrets', namespace, superuserSecretName(cluster)));
      if (!raced) throw new Error(`superuser secret of ${cluster} exists but has no password`);
      return raced;
    }
  }

  private async mustExist(cluster: string): Promise<void> {
    const found = await this.kube.get('clusters', this.settings().namespace, cluster);
    if (!found) throw new Error(`cluster ${cluster} does not exist`);
  }

  private async waitFor(
    cluster: string,
    done: (c: any) => boolean,
    timeoutMs: number,
    what: string,
    andAlso?: () => Promise<boolean>,
    check?: (c: any) => void,
  ): Promise<void> {
    const ns = this.settings().namespace;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const c = await this.kube.get('clusters', ns, cluster);
      if (!c) throw new Error(`cluster ${cluster} disappeared while waiting for ${what}`);
      check?.(c);
      if (done(c) && (!andAlso || (await andAlso()))) return;
      if (Date.now() + this.pollMs > deadline) throw new ComputeTimeoutError(what, timeoutMs);
      await sleep(this.pollMs);
    }
  }
}
