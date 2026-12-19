/**
 * The cancel flag of an import job, shared across processes.
 *
 * The cancel route may answer on an api pod while the job runs in the migration worker (or on a sibling replica),
 * so the flag is a Redis key per job id. The processor keeps polling a plain in-memory check (`isCancelled`, sync,
 * called after every batch); a watcher started for each running job copies the Redis flag into memory every couple
 * of seconds.
 *
 * Redis briefly unavailable:
 *  - cancel: the in-memory flag is still set, so a job running in the same process stops at its next check; the
 *    shared write is logged as failed and the caller carries on (the job itself is then failed by the queue).
 *  - watcher: the failed read is logged once and retried; the job keeps running. A cancel written meanwhile is seen
 *    on the first read that succeeds (the key outlives the job ceiling).
 */

/** Longer than the 8 h job ceiling, so a job that polls late still sees its cancel. */
export const IMPORT_CANCEL_TTL_S = 9 * 60 * 60;
/** How long the in-memory copy is kept (the previous in-memory flag's lifetime). */
export const LOCAL_CANCEL_TTL_MS = 5 * 60_000;
export const CANCEL_POLL_MS = 2_000;

export function importCancelKey(jobId: string): string {
  return `import:cancel:${jobId}`;
}

/** The two commands the flag needs (an ioredis client fits). */
export interface CancelStore {
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  exists(key: string): Promise<number>;
}

export interface CancelLogger {
  log(message: string): void;
  warn(message: string): void;
}

export interface CancelFlagOptions {
  /** Whether running jobs read the shared flag (the watcher); the write on cancel always happens. */
  readShared?: () => boolean;
  pollMs?: number;
  localTtlMs?: number;
}

export class JobCancelFlags {
  private readonly local = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly store: () => CancelStore | undefined,
    private readonly logger: CancelLogger,
    private readonly opts: CancelFlagOptions = {},
  ) {}

  /** Sync, cheap: what the processor calls between batches. */
  isCancelled(jobId: string): boolean {
    return this.local.has(jobId);
  }

  /** Marks the job cancelled here and in Redis. Resolves true when the shared flag was written. Never throws. */
  async mark(jobId: string): Promise<boolean> {
    this.remember(jobId);
    const store = this.safeStore();
    if (!store) return false;
    try {
      await store.set(importCancelKey(jobId), '1', 'EX', IMPORT_CANCEL_TTL_S);
      return true;
    } catch (err: any) {
      this.logger.warn(
        `Cancel of job ${jobId} could not be shared (${String(err?.message ?? err).slice(0, 160)}); ` +
          'only a run in this process stops at once',
      );
      return false;
    }
  }

  /** Reads the shared flag once; true when the job is cancelled. Throws when Redis does not answer. */
  async refresh(jobId: string): Promise<boolean> {
    if (this.local.has(jobId)) return true;
    const store = this.safeStore();
    if (!store) return false;
    if ((await store.exists(importCancelKey(jobId))) > 0) {
      this.remember(jobId);
      return true;
    }
    return false;
  }

  /**
   * Copies the shared flag into memory while the job runs. Returns the stop function (call it in `finally`).
   * A no-op when shared reads are off.
   */
  watch(jobId: string): () => void {
    if (this.opts.readShared && !this.opts.readShared()) return () => undefined;
    let inflight = false;
    let failing = false;
    let stopped = false;
    const tick = async () => {
      if (stopped || inflight || this.local.has(jobId)) return;
      inflight = true;
      try {
        if (await this.refresh(jobId)) this.logger.log(`[Job ${jobId}] Cancel seen`);
        if (failing) {
          failing = false;
          this.logger.log(`[Job ${jobId}] Cancel flag readable again`);
        }
      } catch (err: any) {
        if (!failing) {
          failing = true;
          this.logger.warn(
            `[Job ${jobId}] Cannot read the cancel flag (${String(err?.message ?? err).slice(0, 160)}); ` +
              'the job keeps running and the read is retried',
          );
        }
      } finally {
        inflight = false;
      }
    };
    const timer = setInterval(() => void tick(), this.opts.pollMs ?? CANCEL_POLL_MS);
    timer.unref?.();
    void tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  private safeStore(): CancelStore | undefined {
    try {
      return this.store();
    } catch {
      return undefined;
    }
  }

  private remember(jobId: string): void {
    const previous = this.local.get(jobId);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => this.local.delete(jobId), this.opts.localTtlMs ?? LOCAL_CANCEL_TTL_MS);
    timer.unref?.();
    this.local.set(jobId, timer);
  }
}
