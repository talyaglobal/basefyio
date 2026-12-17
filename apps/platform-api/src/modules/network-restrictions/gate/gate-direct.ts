import { Transform, TransformCallback } from 'stream';

/**
 * Pieces of the gate's direct listener (port 6434, to PostgreSQL without the pooler) that need no socket:
 * the concurrency caps, the cancel-key registry and the scanner that finds BackendKeyData in the server's
 * first messages.
 */

export type Acquired = { ok: true; release: () => void } | { ok: false; scope: 'project' | 'total' };

/**
 * Concurrent direct sessions, per project and in total, for this gate process (one per API pod). A slot is
 * taken before the upstream connection is opened and released exactly once, whichever way the session ends.
 */
export class DirectLimits {
  private readonly byProject = new Map<string, number>();
  private all = 0;

  constructor(
    readonly perProject: number,
    readonly total: number,
  ) {}

  get active(): number {
    return this.all;
  }

  activeFor(projectId: string): number {
    return this.byProject.get(projectId) ?? 0;
  }

  acquire(projectId: string): Acquired {
    if (this.all >= this.total) return { ok: false, scope: 'total' };
    const n = this.byProject.get(projectId) ?? 0;
    if (n >= this.perProject) return { ok: false, scope: 'project' };
    this.byProject.set(projectId, n + 1);
    this.all++;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.all--;
        const left = (this.byProject.get(projectId) ?? 1) - 1;
        if (left > 0) this.byProject.set(projectId, left);
        else this.byProject.delete(projectId);
      },
    };
  }
}

export interface CancelTarget {
  host: string;
  port: number;
}

/**
 * Process id and secret key (BackendKeyData) of every open direct session, so a CancelRequest reaches the
 * PostgreSQL that runs it. A key the gate has not seen is not forwarded: a guess can never reach a backend of
 * the platform's own roles.
 */
export class CancelKeyRegistry {
  private readonly keys = new Map<string, CancelTarget>();

  get size(): number {
    return this.keys.size;
  }

  /** Register the 8 bytes (pid, secret) of a session; returns the function that forgets them. */
  register(key: Buffer, target: CancelTarget): () => void {
    const k = key.toString('hex');
    this.keys.set(k, target);
    return () => {
      if (this.keys.get(k) === target) this.keys.delete(k);
    };
  }

  /** `packet` is the whole 16-byte CancelRequest. */
  lookup(packet: Buffer): CancelTarget | null {
    if (packet.length < 16) return null;
    return this.keys.get(packet.subarray(8, 16).toString('hex')) ?? null;
  }
}

/**
 * Passes the server's bytes through unchanged and reports the BackendKeyData ('K') it carries. It stops looking
 * at the first ReadyForQuery or ErrorResponse, so the rest of the session is copied without parsing.
 */
export class BackendKeyScanner extends Transform {
  private pending: Buffer = Buffer.alloc(0);
  private done = false;

  constructor(private readonly onKey: (key: Buffer) => void) {
    super();
  }

  _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    if (!this.done) this.scan(chunk);
    cb(null, chunk);
  }

  private scan(chunk: Buffer): void {
    const buf = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    let at = 0;
    while (buf.length - at >= 5) {
      const type = buf[at];
      const len = buf.readUInt32BE(at + 1);
      if (len < 4) {
        this.done = true;
        break;
      }
      if (type === 0x5a /* Z */ || type === 0x45 /* E */) {
        this.done = true;
        break;
      }
      if (buf.length - at < 1 + len) break;
      if (type === 0x4b /* K */ && len === 12) this.onKey(Buffer.from(buf.subarray(at + 5, at + 13)));
      at += 1 + len;
    }
    // The startup exchange is small; anything this large is not one, so stop looking.
    this.pending = this.done || buf.length - at > 64 * 1024 ? Buffer.alloc(0) : Buffer.from(buf.subarray(at));
    if (buf.length - at > 64 * 1024) this.done = true;
  }
}
