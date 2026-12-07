/**
 * A bounded in-memory buffer that turns many single-row inserts into one
 * multi-row insert.
 *
 * Built for the platform's own bookkeeping tables (`audit_logs` first), where a
 * row per HTTP request was the single largest cost on the platform database:
 * one INSERT, one round trip and one pooled connection per request. Here rows
 * are collected per replica and written with ONE statement every
 * `flushIntervalMs`, or as soon as `maxRows` are waiting.
 *
 * Guarantees:
 *  - `add` is synchronous and never throws; the request never waits on the DB.
 *  - Memory is bounded: past `maxBuffered` the OLDEST rows are dropped, counted
 *    and reported in a rate-limited warn line.
 *  - One flush at a time; a flush writes everything buffered, in chunks of
 *    `maxRows`.
 *  - A failed batch falls back to row-by-row inserts, so one bad row cannot
 *    lose its neighbours. After `FALLBACK_GIVE_UP` consecutive row failures the
 *    rest of that batch is dropped and counted (the database is down; hammering
 *    it row by row would only make the outage worse).
 *  - `close()` stops the timer and drains, bounded by a timeout, for graceful
 *    shutdown. A row added after close is inserted directly.
 */
export interface BatchedInsertBufferOptions<T> {
  /** Shown in log lines and stats. */
  name: string;
  /** Flush as soon as this many rows are waiting; also the size of one INSERT. */
  maxRows: number;
  /** Flush at least this often while rows are waiting. */
  flushIntervalMs: number;
  /** Hard cap on buffered rows; the oldest are dropped past it. */
  maxBuffered: number;
  /** One multi-row insert (Prisma `createMany`). */
  insertMany: (rows: T[]) => Promise<unknown>;
  /** One single-row insert; the fallback for a failed batch and for rows added after close. */
  insertOne: (row: T) => Promise<unknown>;
  logger?: { warn(message: string): void; log?(message: string): void };
}

export interface BatchedInsertBufferStats {
  name: string;
  buffered: number;
  maxBuffered: number;
  added: number;
  written: number;
  batches: number;
  failedBatches: number;
  fallbackRows: number;
  droppedOverflow: number;
  droppedFailed: number;
  lastFlushMs: number | null;
}

/** Consecutive single-row failures after which the rest of a failed batch is dropped. */
export const FALLBACK_GIVE_UP = 3;
const WARN_INTERVAL_MS = 60_000;

export class BatchedInsertBuffer<T> {
  private buf: T[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  private flushScheduled = false;
  private closed = false;
  private lastWarnAt = 0;

  private added = 0;
  private written = 0;
  private batches = 0;
  private failedBatches = 0;
  private fallbackRows = 0;
  private droppedOverflow = 0;
  private droppedFailed = 0;
  private lastFlushMs: number | null = null;

  constructor(private readonly opts: BatchedInsertBufferOptions<T>) {
    if (!(opts.maxRows >= 1)) throw new Error(`${opts.name}: maxRows must be at least 1`);
    if (!(opts.maxBuffered >= opts.maxRows)) throw new Error(`${opts.name}: maxBuffered must be >= maxRows`);
  }

  /** Starts the periodic flush. The timer does not keep the process alive. */
  start(): this {
    if (!this.timer && !this.closed) {
      this.timer = setInterval(() => void this.flush(), this.opts.flushIntervalMs);
      this.timer.unref?.();
    }
    return this;
  }

  /** Never throws, never awaits. */
  add(row: T): void {
    try {
      this.added += 1;
      if (this.closed) {
        // Shutdown already drained: write this one straight away.
        void Promise.resolve()
          .then(() => this.opts.insertOne(row))
          .then(() => {
            this.written += 1;
          })
          .catch((err) => {
            this.droppedFailed += 1;
            this.warn(`row added after shutdown not written: ${errMessage(err)}`);
          });
        return;
      }
      this.buf.push(row);
      if (this.buf.length > this.opts.maxBuffered) {
        const over = this.buf.length - this.opts.maxBuffered;
        this.buf.splice(0, over);
        this.droppedOverflow += over;
        this.warn(
          `buffer full (${this.opts.maxBuffered} rows): dropped the oldest; ${this.droppedOverflow} dropped since start`,
        );
      }
      if (this.buf.length >= this.opts.maxRows && !this.flushScheduled) {
        this.flushScheduled = true;
        setImmediate(() => {
          this.flushScheduled = false;
          void this.flush();
        });
      }
    } catch (err) {
      this.warn(`add failed: ${errMessage(err)}`);
    }
  }

  /** Writes everything buffered. Resolves when done; never rejects. */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.buf.length === 0) return Promise.resolve();
    this.flushing = this.drainOnce().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async drainOnce(): Promise<void> {
    const started = Date.now();
    while (this.buf.length > 0) {
      const batch = this.buf.splice(0, this.opts.maxRows);
      await this.writeBatch(batch);
    }
    this.lastFlushMs = Date.now() - started;
  }

  private async writeBatch(batch: T[]): Promise<void> {
    try {
      await this.opts.insertMany(batch);
      this.batches += 1;
      this.written += batch.length;
      return;
    } catch (err) {
      this.failedBatches += 1;
      this.warn(`batch of ${batch.length} failed, writing row by row: ${errMessage(err)}`);
    }

    let consecutiveFailures = 0;
    for (let i = 0; i < batch.length; i++) {
      try {
        await this.opts.insertOne(batch[i]);
        this.written += 1;
        this.fallbackRows += 1;
        consecutiveFailures = 0;
      } catch (err) {
        this.droppedFailed += 1;
        consecutiveFailures += 1;
        if (consecutiveFailures >= FALLBACK_GIVE_UP) {
          const rest = batch.length - i - 1;
          this.droppedFailed += rest;
          this.warn(
            `${FALLBACK_GIVE_UP} rows in a row failed; dropped ${rest + consecutiveFailures} row(s) of this batch: ${errMessage(err)}`,
          );
          return;
        }
      }
    }
  }

  /** Stops the timer and drains, waiting at most `timeoutMs`. Returns the rows left unwritten. */
  async close(timeoutMs = 5_000): Promise<number> {
    this.closed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    let timeout: NodeJS.Timeout | null = null;
    const drain = (async () => {
      // A flush may be in flight; wait for it, then drain what is left.
      while (this.flushing || this.buf.length > 0) {
        await (this.flushing ?? this.flush());
      }
    })();
    await Promise.race([
      drain,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
        timeout.unref?.();
      }),
    ]);
    if (timeout) clearTimeout(timeout);
    const left = this.buf.length;
    if (left > 0) this.warn(`shutting down with ${left} row(s) unwritten`);
    return left;
  }

  get size(): number {
    return this.buf.length;
  }

  stats(): BatchedInsertBufferStats {
    return {
      name: this.opts.name,
      buffered: this.buf.length,
      maxBuffered: this.opts.maxBuffered,
      added: this.added,
      written: this.written,
      batches: this.batches,
      failedBatches: this.failedBatches,
      fallbackRows: this.fallbackRows,
      droppedOverflow: this.droppedOverflow,
      droppedFailed: this.droppedFailed,
      lastFlushMs: this.lastFlushMs,
    };
  }

  private warn(text: string): void {
    const now = Date.now();
    if (now - this.lastWarnAt < WARN_INTERVAL_MS) return;
    this.lastWarnAt = now;
    this.opts.logger?.warn(`${this.opts.name}: ${text}`);
  }
}

function errMessage(err: unknown): string {
  return (err as { message?: string } | null)?.message ?? String(err);
}
