import { Transform, type Readable } from 'stream';

/**
 * Bounds on what a migration source may send us. The source address is typed in by a user, so every answer read
 * from it has a size cap (counted on the decompressed bytes) and a wall-clock limit, and every object copied from
 * it is limited by the bytes that actually arrive, never by the size it declares.
 */

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

type Env = Record<string, string | undefined>;

function positive(raw: string | undefined, fallback: number): number {
  const n = Number(String(raw ?? '').trim());
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/**
 * The largest JSON/text answer read from a source (MIGRATION_SOURCE_MAX_RESPONSE_BYTES). The largest legitimate ones
 * are REST pages of 1000 rows of a wide table; the OpenAPI document, the bucket list, a storage listing page (100
 * entries) and an auth users page (100 users) are far smaller. A page above this is read again in smaller pages.
 */
export const DEFAULT_SOURCE_MAX_RESPONSE_BYTES = 64 * MiB;
export function sourceMaxResponseBytes(env: Env = process.env): number {
  return positive(env.MIGRATION_SOURCE_MAX_RESPONSE_BYTES, DEFAULT_SOURCE_MAX_RESPONSE_BYTES);
}

/** Wall-clock limit of one such request, on top of each call's inactivity timeout (MIGRATION_SOURCE_REQUEST_MAX_MS). */
export const DEFAULT_SOURCE_REQUEST_MAX_MS = 10 * 60_000;
export function sourceRequestMaxMs(env: Env = process.env): number {
  return positive(env.MIGRATION_SOURCE_REQUEST_MAX_MS, DEFAULT_SOURCE_REQUEST_MAX_MS);
}

/** The inactivity timeout of a request that names none. */
export const DEFAULT_SOURCE_IDLE_MS = 60_000;

/**
 * An axios config with the source bounds: `maxContentLength` (axios counts it after decompression, buffered and
 * streamed alike), an inactivity `timeout`, and a wall-clock `signal`. A streamed download is left to the object
 * limits below (its caller passes its own signal), so only the defaults it did not set are added.
 */
export function boundSourceRequest<T extends Record<string, any>>(config: T | undefined, env: Env = process.env): T {
  const c: Record<string, any> = { ...(config ?? {}) };
  if (c.responseType === 'stream') return c as T;
  if (c.maxContentLength === undefined || c.maxContentLength === Infinity || c.maxContentLength < 0) {
    c.maxContentLength = sourceMaxResponseBytes(env);
  }
  if (!c.timeout) c.timeout = DEFAULT_SOURCE_IDLE_MS;
  if (!c.signal) c.signal = AbortSignal.timeout(sourceRequestMaxMs(env));
  return c as T;
}

/** Whether an error is the response cap (axios's message, also when it reaches us through a fetch wrapper). */
export function isResponseTooLarge(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? '');
  return /maxContentLength size of \d+ exceeded/.test(msg);
}

// ── Objects ────────────────────────────────────────────────

/** The largest object copied from a source (MIGRATION_SOURCE_MAX_OBJECT_BYTES), whatever the bucket allows. */
export const DEFAULT_SOURCE_MAX_OBJECT_BYTES = 50 * GiB;
export function sourceMaxObjectBytes(env: Env = process.env): number {
  return positive(env.MIGRATION_SOURCE_MAX_OBJECT_BYTES, DEFAULT_SOURCE_MAX_OBJECT_BYTES);
}

/**
 * The largest object whose size neither the download nor the listing states (MIGRATION_SOURCE_UNDECLARED_OBJECT_MAX_BYTES).
 * Without a size the object store buffers the body in parts of hundreds of megabytes, so such an object stays small.
 */
export const DEFAULT_SOURCE_UNDECLARED_OBJECT_BYTES = 64 * MiB;
export function sourceUndeclaredObjectBytes(env: Env = process.env): number {
  return positive(env.MIGRATION_SOURCE_UNDECLARED_OBJECT_MAX_BYTES, DEFAULT_SOURCE_UNDECLARED_OBJECT_BYTES);
}

/** The slowest transfer accepted (MIGRATION_SOURCE_MIN_OBJECT_BYTES_PER_S): the wall-clock limit of an object follows from it. */
export const DEFAULT_SOURCE_MIN_OBJECT_RATE = 256 * 1024;
/** Inactivity limit of an object download (MIGRATION_SOURCE_OBJECT_IDLE_MS), as before: 5 minutes. */
export const OBJECT_IDLE_MS = 300_000;
export function objectIdleMs(env: Env = process.env): number {
  return positive(env.MIGRATION_SOURCE_OBJECT_IDLE_MS, OBJECT_IDLE_MS);
}
const OBJECT_WALL_BASE_MS = 5 * 60_000;
const OBJECT_WALL_MAX_MS = 8 * 60 * 60_000;

/**
 * Wall-clock limit for an object of at most `bytes`: a base (MIGRATION_SOURCE_OBJECT_WALL_BASE_MS, 5 minutes) plus
 * the time at the slowest accepted rate, never above the 8 h job ceiling.
 */
export function objectWallMs(bytes: number, env: Env = process.env): number {
  const rate = positive(env.MIGRATION_SOURCE_MIN_OBJECT_BYTES_PER_S, DEFAULT_SOURCE_MIN_OBJECT_RATE);
  const base = positive(env.MIGRATION_SOURCE_OBJECT_WALL_BASE_MS, OBJECT_WALL_BASE_MS);
  return Math.min(OBJECT_WALL_MAX_MS, base + Math.ceil((Math.max(0, bytes) / rate) * 1000));
}

/** A size a source states (Content-Length, a listing entry): a positive finite number, else none. */
export function statedSize(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

/**
 * Storage left to an import, shared by the objects it copies at once: bytes are taken as they arrive, so parallel
 * copies cannot pass the plan's limit together. `null` remaining means no limit.
 */
export class StorageBudget {
  constructor(private remaining: number | null) {}

  /** A budget whose limit could not be read: nothing may be stored (fails closed). */
  static unreadable(): StorageBudget {
    const b = new StorageBudget(0);
    b.unknown = true;
    return b;
  }

  /** True when the plan's remaining storage could not be read. */
  unknown = false;

  take(bytes: number): boolean {
    if (this.unknown) return false;
    if (this.remaining === null) return true;
    if (bytes > this.remaining) return false;
    this.remaining -= bytes;
    return true;
  }

  give(bytes: number): void {
    if (this.remaining !== null && bytes > 0) this.remaining += bytes;
  }

  left(): number | null {
    return this.remaining;
  }
}

export type ObjectStopReason = 'too_large' | 'quota' | 'quota_unknown' | 'idle' | 'timeout';

/** An object that was not copied, with a reason that can be shown (never the source's text). */
export class ObjectCopyStopped extends Error {
  constructor(
    readonly reason: ObjectStopReason,
    message: string,
  ) {
    super(message);
    this.name = 'ObjectCopyStopped';
  }
}

export interface LimitedObjectOptions {
  /** Bytes the object may have: the smallest of its stated size, the bucket's file size limit and the ceilings. */
  limit: number;
  limitLabel: string;
  budget: StorageBudget;
  idleMs?: number;
  wallMs: number;
  /** Called once when the copy is stopped (closes the download). */
  onStop?: () => void;
}

/**
 * The download as it should be stored: counts the bytes, takes them from the budget, and stops (destroying the
 * stream with an ObjectCopyStopped) above the limit, when the budget runs out, after `idleMs` without data or after
 * `wallMs` in all. `taken()` is what was taken from the budget (give it back if the object is not kept).
 */
export function limitObjectStream(
  source: Readable,
  opts: LimitedObjectOptions,
): { stream: Transform; taken: () => number; stopped: () => ObjectCopyStopped | undefined } {
  let total = 0;
  let stopped: ObjectCopyStopped | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const out = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      total += chunk.length;
      if (total > opts.limit) {
        total -= chunk.length;
        return cb(stop(new ObjectCopyStopped('too_large', `it is larger than the ${opts.limitLabel} allowed for one object here`)));
      }
      if (!opts.budget.take(chunk.length)) {
        total -= chunk.length;
        return cb(stop(new ObjectCopyStopped('quota', "Storage limit reached: the project's plan has no room left for this object")));
      }
      arm();
      cb(null, chunk);
    },
  });
  const finish = () => {
    if (idle) clearTimeout(idle);
    clearTimeout(wall);
  };
  const stop = (err: ObjectCopyStopped): ObjectCopyStopped => {
    if (!stopped) {
      stopped = err;
      finish();
      opts.onStop?.();
      source.destroy();
    }
    return err;
  };
  const arm = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(
      () => out.destroy(stop(new ObjectCopyStopped('idle', 'the source sent nothing for too long'))),
      opts.idleMs ?? objectIdleMs(),
    );
    idle.unref?.();
  };
  const wall = setTimeout(
    () => out.destroy(stop(new ObjectCopyStopped('timeout', 'the source sent it too slowly'))),
    opts.wallMs,
  );
  wall.unref?.();
  arm();
  // Once stopped, the source's own error (its download aborted by onStop) must not replace the reason.
  source.on('error', (err) => {
    if (!stopped) out.destroy(err);
  });
  out.on('close', finish);
  source.pipe(out);
  return { stream: out, taken: () => total, stopped: () => stopped };
}

/** "64 MB", "5.0 GB" for messages. */
export function formatLimit(bytes: number): string {
  if (bytes >= GiB) return `${(bytes / GiB).toFixed(1)} GB`;
  if (bytes >= MiB) return `${Math.round(bytes / MiB)} MB`;
  return `${bytes} bytes`;
}

/** The largest single row the direct database copy reads (MIGRATION_SOURCE_MAX_ROW_BYTES); larger rows are skipped. */
export const DEFAULT_SOURCE_MAX_ROW_BYTES = 256 * MiB;
export function sourceMaxRowBytes(env: Env = process.env): number {
  return positive(env.MIGRATION_SOURCE_MAX_ROW_BYTES, DEFAULT_SOURCE_MAX_ROW_BYTES);
}

/** Client-side limit of one query to a source database (MIGRATION_SOURCE_QUERY_TIMEOUT_MS). */
export const DEFAULT_SOURCE_QUERY_TIMEOUT_MS = 15 * 60_000;
export function sourceQueryTimeoutMs(env: Env = process.env): number {
  return positive(env.MIGRATION_SOURCE_QUERY_TIMEOUT_MS, DEFAULT_SOURCE_QUERY_TIMEOUT_MS);
}
