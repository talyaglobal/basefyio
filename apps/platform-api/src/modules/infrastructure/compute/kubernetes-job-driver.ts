import { Logger } from '@nestjs/common';
import type { DedicatedDbDriver, ProvisionPgOptions, ProvisionedPostgres } from '../dedicated-db-driver';
import { clusterNameFor, isDedicatedTier } from './cnpg-cluster';
import { ComputeJobFailedError, ComputeJobTimeoutError, ComputeJobsService } from './compute-jobs.service';

/** A provision the namespace ResourceQuota refused; create answers the capacity message. */
export class ComputeAtCapacityError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = 'ComputeAtCapacityError';
  }
}
import { ComputeSettings, computeSettings } from './compute-settings';

/**
 * The `kubernetes` driver as the API sees it: no Kubernetes client, no token. A provision is a
 * compute job the API queues and waits for; the compute worker runs it (kubernetes-db-driver.ts).
 *
 * Fail closed: a failed job has already been cleaned up by the worker; a job the API stopped
 * waiting for gets a delete queued behind it, and the reaper removes whatever is still left
 * after 15 minutes.
 */
export class KubernetesJobDriver implements DedicatedDbDriver {
  readonly name = 'kubernetes' as const;
  private readonly logger = new Logger(KubernetesJobDriver.name);

  constructor(
    private readonly jobs: ComputeJobsService,
    private readonly settings: () => ComputeSettings = () => computeSettings(),
  ) {}

  isAvailable(): boolean {
    return true;
  }

  async provisionPostgres(opts: ProvisionPgOptions): Promise<ProvisionedPostgres> {
    if (!isDedicatedTier(opts.tier)) throw new Error(`no dedicated size "${opts.tier}" to provision`);
    const s = this.settings();
    const clusterName = clusterNameFor(opts.projectId);
    const job = await this.jobs.enqueue({
      kind: 'provision',
      projectId: opts.projectId,
      clusterName,
      payload: { tier: opts.tier },
      idempotencyKey: `provision:${opts.projectId}`,
    });
    try {
      const done = await this.jobs.waitFor(job.id, { waitMs: s.jobWaitMs, claimTimeoutMs: s.claimTimeoutMs });
      const adminPassword = await this.jobs.takeSecret(job.id);
      const r = (done.result ?? {}) as Record<string, any>;
      if (!adminPassword || !r.host || !r.port || !r.adminUser) {
        throw new Error(`provision job ${job.id} finished without a complete result`);
      }
      return {
        host: String(r.host),
        port: Number(r.port),
        adminUser: String(r.adminUser),
        adminPassword,
        containerName: String(r.containerName ?? clusterName),
        volumeName: String(r.volumeName ?? ''),
      };
    } catch (err) {
      // A job still running (or finished without a usable answer) may hold a cluster: remove it.
      if (!(err instanceof ComputeJobTimeoutError) || err.claimed) {
        await this.discardPostgres(clusterName, undefined, opts.projectId);
      }
      // The namespace quota had no room (two creates raced the budget check): say so plainly.
      if (err instanceof ComputeJobFailedError && /compute quota exceeded/.test(err.message)) {
        throw new ComputeAtCapacityError(err.message);
      }
      throw err;
    }
  }

  /** Queue the removal; the worker runs it after any job of that cluster still in flight. */
  async discardPostgres(containerName: string, _volumeName?: string, projectId?: string): Promise<void> {
    try {
      const owner = projectId ?? (await this.projectOfCluster(containerName));
      await this.jobs.enqueue({ kind: 'delete', projectId: owner, clusterName: containerName, payload: { reason: 'create refused' } });
    } catch (err: any) {
      // The reaper removes it within 15 minutes when this cannot be queued.
      this.logger.warn(`Could not queue removal of ${containerName}: ${err?.message ?? err}`);
    }
  }

  // ── Lifecycle of a project's instance (trash, restore, purge) ─────────────────────────────

  /** Trash: queue the hibernation (CPU and memory freed, the volume kept); not waited for. */
  async hibernate(projectId: string, clusterName: string): Promise<void> {
    await this.jobs.enqueue({ kind: 'hibernate', projectId, clusterName, payload: { reason: 'trash' } });
  }

  /** Restore and purge: start the instance and wait until it answers. */
  async wake(projectId: string, clusterName: string): Promise<void> {
    const s = this.settings();
    const job = await this.jobs.enqueue({ kind: 'wake', projectId, clusterName });
    await this.jobs.waitFor(job.id, { waitMs: s.jobWaitMs, claimTimeoutMs: s.claimTimeoutMs });
  }

  /**
   * Purge, after the final dump: the worker removes the cluster and its volume, or, while
   * COMPUTE_DELETE_VOLUMES is off (the default), keeps it hibernated and marked retained.
   */
  async purge(projectId: string, clusterName: string): Promise<{ retained: boolean }> {
    const s = this.settings();
    const job = await this.jobs.enqueue({ kind: 'delete', projectId, clusterName, payload: { purge: true, reason: 'purge' } });
    const done = await this.jobs.waitFor(job.id, { waitMs: s.jobWaitMs + s.hibernateTimeoutMs, claimTimeoutMs: s.claimTimeoutMs });
    return { retained: (done.result as any)?.retained === true };
  }

  /** The project a cluster was provisioned for, from its provision job. */
  private async projectOfCluster(clusterName: string): Promise<string> {
    const job = await this.jobs.latestProvision(clusterName);
    if (!job) throw new Error(`no provision job for ${clusterName}`);
    return job.projectId;
  }
}
