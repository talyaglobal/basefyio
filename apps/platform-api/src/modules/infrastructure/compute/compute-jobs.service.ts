import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { decryptRequired, encryptRequired } from '../../../common/crypto/field-crypto';

export type ComputeJobKind = 'provision' | 'resize' | 'hibernate' | 'wake' | 'delete';
export type ComputeJobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface ComputeJobRow {
  id: string;
  kind: string;
  projectId: string;
  clusterName: string;
  idempotencyKey: string | null;
  payload: any;
  status: string;
  attempts: number;
  result: any;
  secret: string | null;
  error: string | null;
  workerId: string | null;
  heartbeatAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}

/** The job failed on the worker; `detail` is for the log, never for the customer. */
export class ComputeJobFailedError extends Error {
  constructor(
    readonly jobId: string,
    readonly detail: string,
  ) {
    super(`compute job ${jobId} failed: ${detail}`);
    this.name = 'ComputeJobFailedError';
  }
}

/** The waiting side gave up; `claimed` says whether a worker had started it. */
export class ComputeJobTimeoutError extends Error {
  constructor(
    readonly jobId: string,
    readonly claimed: boolean,
  ) {
    super(`compute job ${jobId} ${claimed ? 'did not finish' : 'was not picked up by a compute worker'} in time`);
    this.name = 'ComputeJobTimeoutError';
  }
}

/** One key for claiming, so two workers never take the same job or two jobs of one cluster. */
const COMPUTE_JOB_LOCK_KEY = 257_257_101;
/** A running job refreshes its heartbeat this often… */
export const COMPUTE_HEARTBEAT_MS = 15_000;
/** …and one quiet for this long belongs to a worker that died. */
export const COMPUTE_HEARTBEAT_STALE_MS = 90_000;
/** A job nobody claimed for this long is failed by the reaper. */
const QUEUED_MAX_MS = 10 * 60_000;
/** A provision password the API never read is cleared after this. */
const SECRET_MAX_AGE_MS = 10 * 60_000;

/** Matches a job only while the attempt that claimed it is the current one. */
function claimOf(job: Pick<ComputeJobRow, 'id' | 'workerId' | 'attempts'>) {
  return { id: job.id, workerId: job.workerId, attempts: job.attempts };
}

/**
 * The queue between the API and the compute worker (pattern of pitr-restore-jobs.service.ts).
 *
 * The API side only writes and reads rows: it never touches Kubernetes. The worker side claims
 * under one advisory lock, so jobs of the same cluster run one after the other in the order
 * they were queued, and at most `maxRunning` run at once across all workers.
 */
@Injectable()
export class ComputeJobsService {
  private readonly logger = new Logger(ComputeJobsService.name);
  /** How often a waiting API polls its job. Overridden in tests. */
  pollMs = 1_000;

  constructor(private readonly prisma: PrismaService) {}

  // ── API side ──────────────────────────────────────────────────────────────

  /**
   * Queue a job. With an idempotency key, a second call answers the job the first one made
   * (whatever its state) instead of queueing another.
   */
  async enqueue(input: {
    kind: ComputeJobKind;
    projectId: string;
    clusterName: string;
    payload?: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<ComputeJobRow> {
    const data = {
      kind: input.kind,
      projectId: input.projectId,
      clusterName: input.clusterName,
      payload: (input.payload ?? {}) as any,
      idempotencyKey: input.idempotencyKey ?? null,
      status: 'queued',
    };
    try {
      return (await this.prisma.computeJob.create({ data })) as ComputeJobRow;
    } catch (err: any) {
      if (err?.code === 'P2002' && input.idempotencyKey) {
        const existing = await this.prisma.computeJob.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        if (existing) return existing as ComputeJobRow;
      }
      throw err;
    }
  }

  /**
   * Wait until the job has finished. Throws ComputeJobFailedError when it failed and
   * ComputeJobTimeoutError when no worker claimed it within `claimTimeoutMs` (it is then
   * cancelled, so a late worker never runs it) or it did not finish within `waitMs`.
   */
  async waitFor(jobId: string, opts: { waitMs: number; claimTimeoutMs: number }): Promise<ComputeJobRow> {
    const started = Date.now();
    for (;;) {
      const job = (await this.prisma.computeJob.findUnique({ where: { id: jobId } })) as ComputeJobRow | null;
      if (!job) throw new ComputeJobFailedError(jobId, 'job row disappeared');
      if (job.status === 'succeeded') return job;
      if (job.status === 'failed') throw new ComputeJobFailedError(jobId, job.error ?? 'failed');
      const waited = Date.now() - started;
      const unclaimedTooLong = job.status === 'queued' && waited >= opts.claimTimeoutMs;
      if (unclaimedTooLong || waited >= opts.waitMs) {
        const cancelled = await this.cancelIfQueued(jobId, 'cancelled: the waiting request gave up before a worker took it');
        // Raced with a claim: the job is running now, so report it as claimed.
        throw new ComputeJobTimeoutError(jobId, !cancelled);
      }
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
  }

  /** The newest provision job of a cluster (which project it belongs to). */
  async latestProvision(clusterName: string): Promise<ComputeJobRow | null> {
    return (await this.prisma.computeJob.findFirst({
      where: { clusterName, kind: 'provision' },
      orderBy: { createdAt: 'desc' },
    })) as ComputeJobRow | null;
  }

  /** The provision password, read once: it is cleared from the row as it is returned. */
  async takeSecret(jobId: string): Promise<string | null> {
    const job = await this.prisma.computeJob.findUnique({ where: { id: jobId }, select: { secret: true } });
    if (!job?.secret) return null;
    await this.prisma.computeJob.updateMany({ where: { id: jobId }, data: { secret: null } });
    return decryptRequired(job.secret);
  }

  private async cancelIfQueued(jobId: string, reason: string): Promise<boolean> {
    const res = await this.prisma.computeJob.updateMany({
      where: { id: jobId, status: 'queued' },
      data: { status: 'failed', error: reason, finishedAt: new Date() },
    });
    return res.count > 0;
  }

  // ── Worker side ───────────────────────────────────────────────────────────

  /** Take the oldest queued job whose cluster has nothing running, within the global cap. */
  async claimNext(workerId: string, maxRunning: number): Promise<ComputeJobRow | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${COMPUTE_JOB_LOCK_KEY})`);
      const running = await tx.computeJob.findMany({ where: { status: 'running' }, select: { clusterName: true } });
      if (running.length >= maxRunning) return null;
      const busy = [...new Set(running.map((r) => r.clusterName))];
      const next = await tx.computeJob.findFirst({
        where: { status: 'queued', ...(busy.length ? { clusterName: { notIn: busy } } : {}) },
        orderBy: { createdAt: 'asc' },
      });
      if (!next) return null;
      const now = new Date();
      return (await tx.computeJob.update({
        where: { id: next.id },
        data: { status: 'running', attempts: { increment: 1 }, workerId, startedAt: now, heartbeatAt: now },
      })) as ComputeJobRow;
    });
  }

  async heartbeat(job: ComputeJobRow): Promise<void> {
    await this.prisma.computeJob.updateMany({ where: { ...claimOf(job), status: 'running' }, data: { heartbeatAt: new Date() } });
  }

  /** Whether this attempt still holds the job; false once the reaper gave it to another attempt. */
  async owns(job: Pick<ComputeJobRow, 'id' | 'workerId' | 'attempts'>): Promise<boolean> {
    return (await this.prisma.computeJob.count({ where: { ...claimOf(job), status: 'running' } })) > 0;
  }

  /** With `claim` (the row a worker claimed) nothing is written once another attempt holds the job. */
  async succeed(jobId: string, result: Record<string, unknown>, secret?: string, claim?: ComputeJobRow): Promise<void> {
    const r = await this.prisma.computeJob.updateMany({
      where: claim ? { ...claimOf(claim), status: 'running' } : { id: jobId },
      data: {
        status: 'succeeded',
        result: result as any,
        // Encrypted with DB_CRED_ENC_KEY; without the key the write is refused (and the job fails).
        secret: secret === undefined ? null : encryptRequired(secret),
        error: null,
        finishedAt: new Date(),
      },
    });
    if (!r.count) this.logger.warn(`Compute job ${jobId}: a late success was not recorded, the job is no longer held by this attempt`);
  }

  async fail(jobId: string, error: string, claim?: ComputeJobRow): Promise<void> {
    await this.prisma.computeJob.updateMany({
      where: claim ? { ...claimOf(claim), status: 'running' } : { id: jobId },
      data: { status: 'failed', error: error.slice(0, 8000), finishedAt: new Date() },
    });
  }

  /**
   * Jobs of a worker that died go back to the queue (the next attempt adopts what the first one
   * created) until they have used their attempts; jobs nobody claimed for too long fail.
   */
  async reapStale(maxAttempts: number, now = Date.now()): Promise<{ requeued: number; failed: number }> {
    const stale = (await this.prisma.computeJob.findMany({
      where: {
        OR: [
          { status: 'running', OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: new Date(now - COMPUTE_HEARTBEAT_STALE_MS) } }] },
          // Requeued jobs count from when they were requeued (heartbeatAt), not from when they were made.
          { status: 'queued', heartbeatAt: null, createdAt: { lt: new Date(now - QUEUED_MAX_MS) } },
          { status: 'queued', heartbeatAt: { lt: new Date(now - QUEUED_MAX_MS) } },
        ],
      },
    })) as ComputeJobRow[];
    let requeued = 0;
    let failed = 0;
    for (const job of stale) {
      if (job.status === 'running' && job.attempts < maxAttempts) {
        const r = await this.prisma.computeJob.updateMany({
          where: { id: job.id, status: 'running', heartbeatAt: job.heartbeatAt },
          data: { status: 'queued', workerId: null, heartbeatAt: new Date(now) },
        });
        requeued += r.count;
        if (r.count) this.logger.warn(`Compute job ${job.id} (${job.kind} ${job.clusterName}) requeued: its worker stopped`);
        continue;
      }
      const r = await this.prisma.computeJob.updateMany({
        where: { id: job.id, status: job.status },
        data: {
          status: 'failed',
          error: job.status === 'running' ? `worker stopped after ${job.attempts} attempt(s)` : 'no compute worker took the job',
          finishedAt: new Date(now),
        },
      });
      failed += r.count;
      if (r.count) this.logger.warn(`Compute job ${job.id} (${job.kind} ${job.clusterName}) failed by the reaper`);
    }
    return { requeued, failed };
  }

  /**
   * Record something the worker did on its own (no API request) as a finished job row, so capacity
   * accounting sees a retained cluster like a retained purge.
   */
  async recordDone(input: {
    kind: ComputeJobKind;
    projectId: string;
    clusterName: string;
    payload: Record<string, unknown>;
    result: Record<string, unknown>;
    workerId?: string;
  }): Promise<void> {
    const now = new Date();
    await this.prisma.computeJob.create({
      data: {
        kind: input.kind,
        projectId: input.projectId,
        clusterName: input.clusterName,
        payload: input.payload as any,
        result: input.result as any,
        status: 'succeeded',
        workerId: input.workerId ?? null,
        startedAt: now,
        finishedAt: now,
      },
    });
  }

  /** Clusters whose latest finished delete job says they were retained (purge or reaper). */
  async retainedClusters(): Promise<Array<{ clusterName: string; projectId: string }>> {
    const rows = (await this.prisma.computeJob.findMany({
      where: { kind: 'delete', status: 'succeeded' },
      orderBy: { createdAt: 'desc' },
      select: { clusterName: true, projectId: true, result: true, createdAt: true },
    })) as Array<{ clusterName: string; projectId: string; result: unknown; createdAt: Date }>;
    const seen = new Set<string>();
    const out: Array<{ clusterName: string; projectId: string }> = [];
    // Same instant: a release (`retained: false`) is always written after the retain it ends.
    const rank = (r: { result: unknown }) => ((r.result as { retained?: unknown } | null)?.retained === false ? 0 : 1);
    for (const r of [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || rank(a) - rank(b))) {
      const retained = (r.result as { retained?: unknown } | null)?.retained;
      if (typeof retained !== 'boolean' || seen.has(r.clusterName)) continue;
      seen.add(r.clusterName);
      if (retained) out.push({ clusterName: r.clusterName, projectId: r.projectId });
    }
    return out;
  }

  /** Clear provision passwords the API never collected. */
  async scrubSecrets(now = Date.now()): Promise<number> {
    const r = await this.prisma.computeJob.updateMany({
      where: { secret: { not: null }, finishedAt: { lt: new Date(now - SECRET_MAX_AGE_MS) } },
      data: { secret: null },
    });
    return r.count;
  }

  /** Whether a job of this cluster is queued or running (the reaper leaves such a cluster alone). */
  async hasActiveJob(clusterName: string): Promise<boolean> {
    const n = await this.prisma.computeJob.count({ where: { clusterName, status: { in: ['queued', 'running'] } } });
    return n > 0;
  }
}
