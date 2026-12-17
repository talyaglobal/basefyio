import { createHash } from 'crypto';
import { Transform, TransformCallback } from 'stream';

/**
 * Pieces of the gate's direct listener (port 6434, to PostgreSQL without the pooler) that need no socket:
 * the concurrency limits, the session and cancel-key registries, the deny-list, and the scanners that read the
 * server's first messages.
 */

export type Refusal = 'project' | 'total' | 'pending' | 'pending-address';
export type Acquired = { ok: true; release: () => void } | { ok: false; scope: Refusal };

/** Defaults sized for 2 to 4 API replicas on a 300-connection PostgreSQL (arithmetic in docs/ops/network-restrictions.md). */
export const DIRECT_DEFAULTS = {
  perProject: 3,
  total: 12,
  pending: 6,
  pendingPerAddress: 2,
  authTimeoutMs: 15_000,
} as const;

function slot(onRelease: () => void): { ok: true; release: () => void } {
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      onRelease();
    },
  };
}

/**
 * Concurrent direct sessions for this gate process (one per API pod).
 *
 * - Authenticated sessions count against the project (`perProject`) and the pod (`total`). The slot is taken
 *   when PostgreSQL first says ReadyForQuery, so a client that never authenticates never uses a project's slots.
 * - Sessions still authenticating count against `pendingTotal` and, where the client address came from a trusted
 *   PROXY header, `pendingPerAddress`. Without a trustworthy address every client shares the balancer's or the
 *   node's address, so no per-address cap is applied then (it would lock everyone out together).
 *
 * Every slot is released exactly once, whichever way the session ends.
 */
export class DirectLimits {
  private readonly byProject = new Map<string, number>();
  private readonly pendingByAddress = new Map<string, number>();
  private all = 0;
  private pendingAll = 0;

  constructor(
    readonly perProject: number = DIRECT_DEFAULTS.perProject,
    readonly total: number = DIRECT_DEFAULTS.total,
    readonly pendingTotal: number = DIRECT_DEFAULTS.pending,
    readonly pendingPerAddress: number = DIRECT_DEFAULTS.pendingPerAddress,
  ) {}

  get active(): number {
    return this.all;
  }

  get pending(): number {
    return this.pendingAll;
  }

  activeFor(projectId: string): number {
    return this.byProject.get(projectId) ?? 0;
  }

  /** Whether an authenticated slot is free now; checked before connecting, nothing is reserved. */
  hasRoom(projectId: string): { ok: true } | { ok: false; scope: 'project' | 'total' } {
    if (this.all >= this.total) return { ok: false, scope: 'total' };
    if (this.activeFor(projectId) >= this.perProject) return { ok: false, scope: 'project' };
    return { ok: true };
  }

  /** An authenticated slot. */
  acquire(projectId: string): Acquired {
    const room = this.hasRoom(projectId);
    if (!room.ok) return room;
    this.byProject.set(projectId, this.activeFor(projectId) + 1);
    this.all++;
    return slot(() => {
      this.all--;
      const left = this.activeFor(projectId) - 1;
      if (left > 0) this.byProject.set(projectId, left);
      else this.byProject.delete(projectId);
    });
  }

  /** A slot while the session authenticates. `address` only when it is trustworthy (a trusted PROXY header). */
  acquirePending(address: string | null): Acquired {
    if (this.pendingAll >= this.pendingTotal) return { ok: false, scope: 'pending' };
    if (address && (this.pendingByAddress.get(address) ?? 0) >= this.pendingPerAddress) return { ok: false, scope: 'pending-address' };
    this.pendingAll++;
    if (address) this.pendingByAddress.set(address, (this.pendingByAddress.get(address) ?? 0) + 1);
    return slot(() => {
      this.pendingAll--;
      if (!address) return;
      const left = (this.pendingByAddress.get(address) ?? 1) - 1;
      if (left > 0) this.pendingByAddress.set(address, left);
      else this.pendingByAddress.delete(address);
    });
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

/** What a reload re-checks about an open direct session. */
export interface DirectSessionInfo {
  host: string;
  projectId: string;
  database: string;
  user: string;
  clientIp: string | null;
  /** Ends the session and releases everything it holds. */
  end(reason: string): void;
}

/** Open direct sessions of this process, so a reload can end those that are no longer allowed. */
export class DirectSessions {
  private readonly open = new Set<DirectSessionInfo>();

  get size(): number {
    return this.open.size;
  }

  add(s: DirectSessionInfo): () => void {
    this.open.add(s);
    return () => this.open.delete(s);
  }

  /** End every session for which `refusal` gives a reason; returns how many were ended. */
  revalidate(refusal: (s: DirectSessionInfo) => string | null): number {
    let ended = 0;
    for (const s of [...this.open]) {
      const why = refusal(s);
      if (why) {
        ended++;
        s.end(why);
      }
    }
    return ended;
  }
}

/**
 * Platform roles and databases that no project host may ever reach, whatever a project row says. PostgreSQL
 * reserves `pg_*` role names; CNPG's own roles start with `cnpg_`. `app` is CNPG's default application database.
 */
export const DENIED_ROLES = ['postgres', 'streaming_replica', 'keycloak', 'basefyio', 'kolaybase', 'pgbouncer', 'pgbouncer_admin', 'app'];
export const DENIED_ROLE_PREFIXES = ['pg_', 'cnpg_'];
export const DENIED_DATABASES = ['postgres', 'template0', 'template1', 'keycloak', 'basefyio', 'kolaybase', 'app'];

export class DenyList {
  private readonly roles: Set<string>;
  private readonly databases: Set<string>;

  constructor(extra: { roles?: Array<string | null | undefined>; databases?: Array<string | null | undefined> } = {}) {
    const clean = (xs: Array<string | null | undefined>) => xs.filter((x): x is string => !!x && !!x.trim()).map((x) => x.trim().toLowerCase());
    this.roles = new Set(clean([...DENIED_ROLES, ...(extra.roles ?? [])]));
    this.databases = new Set(clean([...DENIED_DATABASES, ...(extra.databases ?? [])]));
  }

  role(name: unknown): boolean {
    const n = String(name ?? '').toLowerCase();
    return this.roles.has(n) || DENIED_ROLE_PREFIXES.some((p) => n.startsWith(p));
  }

  database(name: unknown): boolean {
    return this.databases.has(String(name ?? '').toLowerCase());
  }

  /** Comma separated lists, e.g. from the environment. */
  static fromLists(roles?: string, databases?: string): DenyList {
    const split = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    return new DenyList({ roles: split(roles), databases: split(databases) });
  }
}

/**
 * The role name a refused (user, database) pair is replaced with before its startup goes to PostgreSQL. It never
 * exists, so PostgreSQL runs its own mock SCRAM exchange and answers "password authentication failed": a client
 * sees exactly what a wrong password for a real role looks like and cannot tell which pairs are valid.
 * Deterministic, so PostgreSQL's mock salt is the same on every attempt and every pod.
 */
export function mockRoleName(host: string, user: string): string {
  return `bf_gate_nologin_${createHash('sha256').update(`${host}\0${user}`).digest('hex').slice(0, 24)}`;
}

/** A name from a client, safe for one log line (quoted, control characters escaped, bounded). */
export function logName(value: unknown): string {
  return JSON.stringify(String(value ?? '').slice(0, 80));
}

interface ScanHandler {
  /** Bytes to send instead of the first ReadyForQuery and everything after it (a refusal), or null to pass. */
  onReady?: () => Buffer | null;
  onKey?: (key: Buffer) => void;
}

/**
 * Copies the server's bytes to the client, reporting BackendKeyData ('K') and the first ReadyForQuery ('Z').
 * Until then only whole messages are passed on, so the ReadyForQuery can be replaced cleanly by an error. After
 * it, or after an ErrorResponse, nothing is parsed any more.
 */
export class BackendKeyScanner extends Transform {
  private pending: Buffer = Buffer.alloc(0);
  private done = false;
  private swallow = false;
  private readonly h: ScanHandler;

  constructor(handler: ScanHandler | ((key: Buffer) => void)) {
    super();
    this.h = typeof handler === 'function' ? { onKey: handler } : handler;
  }

  _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    if (this.swallow) return cb();
    if (this.done) return cb(null, chunk);
    const buf = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    let at = 0;
    while (buf.length - at >= 5) {
      const type = buf[at];
      const len = buf.readUInt32BE(at + 1);
      if (len < 4 || type === 0x45 /* E */) {
        this.done = true;
        break;
      }
      if (type === 0x5a /* Z */) {
        this.done = true;
        const replacement = this.h.onReady?.() ?? null;
        if (replacement) {
          this.swallow = true;
          this.pending = Buffer.alloc(0);
          this.push(Buffer.concat([buf.subarray(0, at), replacement]));
          this.push(null);
          return cb();
        }
        break;
      }
      if (buf.length - at < 1 + len) break;
      if (type === 0x4b /* K */ && len === 12) this.h.onKey?.(Buffer.from(buf.subarray(at + 5, at + 13)));
      at += 1 + len;
    }
    // The startup exchange is small; anything this large is not one, so stop looking.
    if (!this.done && buf.length - at > 64 * 1024) this.done = true;
    if (this.done) {
      this.pending = Buffer.alloc(0);
      return cb(null, buf);
    }
    this.pending = Buffer.from(buf.subarray(at));
    cb(null, at > 0 ? buf.subarray(0, at) : undefined);
  }
}

/**
 * For a refused pair sent to PostgreSQL under its mock role name: puts the client's own user name back into the
 * messages, so the answer reads exactly as PostgreSQL's answer for that name. A ReadyForQuery or BackendKeyData
 * (impossible for a role that does not exist) ends the session instead of passing.
 */
export class MockRoleRewriter extends Transform {
  private pending: Buffer = Buffer.alloc(0);

  constructor(
    private readonly mockName: string,
    private readonly realName: string,
    private readonly onUnexpected: () => void,
  ) {
    super();
  }

  _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    let buf = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    const out: Buffer[] = [];
    while (buf.length >= 5) {
      const len = buf.readUInt32BE(1);
      if (len < 4 || len > 64 * 1024) {
        this.onUnexpected();
        return cb();
      }
      if (buf.length < 1 + len) break;
      const type = buf[0];
      let frame = buf.subarray(0, 1 + len);
      buf = buf.subarray(1 + len);
      if (type === 0x5a /* Z */ || type === 0x4b /* K */) {
        this.onUnexpected();
        return cb(null, out.length ? Buffer.concat(out) : undefined);
      }
      if (type === 0x45 /* E */ || type === 0x4e /* N */) {
        const body = Buffer.from(frame.subarray(5).toString('utf8').split(this.mockName).join(this.realName), 'utf8');
        const head = Buffer.alloc(5);
        head[0] = type;
        head.writeUInt32BE(body.length + 4, 1);
        frame = Buffer.concat([head, body]);
      }
      out.push(frame);
    }
    this.pending = Buffer.from(buf);
    cb(null, out.length ? Buffer.concat(out) : undefined);
  }
}
