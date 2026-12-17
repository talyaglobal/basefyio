import { Transform, TransformCallback } from 'stream';

/**
 * Pieces of the gate's direct listener (port 6434, to PostgreSQL without the pooler) that need no socket:
 * the concurrency limits, the session and cancel-key registries, the deny-list, and the scanners that read the
 * server's first messages.
 */

export type Refusal = 'project' | 'team' | 'total' | 'pending' | 'pending-host' | 'pending-team' | 'pending-address';
export type Acquired = { ok: true; release: () => void } | { ok: false; scope: Refusal };

/**
 * Defaults per gate process (one per API pod), sized for up to 4 API replicas on a 300-connection PostgreSQL with
 * about 150 in use (arithmetic in docs/ops/network-restrictions.md). A signed-in slot and a real sign-in slot each
 * stand for one PostgreSQL backend; a mock sign-in has none.
 */
export const DIRECT_DEFAULTS = {
  perProject: 3,
  perTeam: 6,
  total: 12,
  pendingPerHost: 2,
  pendingPerTeam: 4,
  pending: 12,
  pendingPerAddress: 2,
  mock: 1024,
  authTimeoutMs: 5_000,
  connectionCheckMs: 5_000,
  /** Connections on the direct and peer ports still before their startup packet (PROXY, SSLRequest, TLS). */
  handshakes: 256,
  handshakeTimeoutMs: 3_000,
} as const;

/**
 * Concurrent unfinished handshakes (from accept to the startup packet) on the direct listeners of one process, with
 * their deadline: each holds a TLS session's memory, so they are bounded before anything about them is known.
 * When all places are taken the oldest one makes room: an honest client needs a place for a few round trips, while
 * refusing new connections would let silent ones keep everybody out for the whole deadline.
 */
export class HandshakeLimiter {
  /** Oldest first: each entry closes its connection. */
  private readonly unfinished = new Set<{ close: () => void }>();

  get open(): number {
    return this.unfinished.size;
  }

  constructor(
    readonly max: number = DIRECT_DEFAULTS.handshakes,
    readonly timeoutMs: number = DIRECT_DEFAULTS.handshakeTimeoutMs,
  ) {}

  /** Takes a place; `close` is called if a newer connection needs it. The function given back frees it. */
  enter(close: () => void): { leave: () => void; evicted: boolean } {
    let evicted = false;
    if (this.unfinished.size >= this.max) {
      const [oldest] = this.unfinished;
      this.unfinished.delete(oldest);
      oldest.close();
      evicted = true;
    }
    const place = { close };
    this.unfinished.add(place);
    return { leave: () => void this.unfinished.delete(place), evicted };
  }
}

export interface DirectCaps {
  /** Signed-in sessions of one project. */
  perProject: number;
  /** Signed-in sessions of all projects of one team. */
  perTeam: number;
  /** Signed-in sessions in all. */
  total: number;
  /** Sessions signing in on one project host. */
  pendingPerHost: number;
  /** Sessions signing in on all hosts of one team. */
  pendingPerTeam: number;
  /** Sessions signing in, in all (each holds a PostgreSQL backend). */
  pending: number;
  /** Sessions signing in from one client address, only when it came from a trusted PROXY header. */
  pendingPerAddress: number;
  /** Mock sign-ins (pairs that are not the project's) held without a sign-in slot. */
  mock: number;
}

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

class Counter {
  private readonly m = new Map<string, number>();
  get(k: string): number {
    return this.m.get(k) ?? 0;
  }
  add(k: string): void {
    this.m.set(k, this.get(k) + 1);
  }
  sub(k: string): void {
    const left = this.get(k) - 1;
    if (left > 0) this.m.set(k, left);
    else this.m.delete(k);
  }
}

/** A project without a team in gate-tls.json (a file from an older API) is its own team. */
export function teamKey(projectId: string, teamId?: string | null): string {
  return teamId ? `team:${teamId}` : `project:${projectId}`;
}

/**
 * Concurrent direct sessions for this gate process (one per API pod).
 *
 * - Signed-in sessions count against the project, its team and the pod. The slot is taken at PostgreSQL's first
 *   ReadyForQuery and given back only when PostgreSQL has closed the backend (not when the client leaves).
 * - Sessions still signing in count against their project host, their team and the pod (and a trusted client
 *   address). A session that is signing in never uses a project's signed-in slots.
 * - A pair that is not the project's is admitted exactly when a valid one would be (same checks, same answer) and
 *   is then held in the mock pool, which costs no PostgreSQL backend. Only when the mock pool is full does it take
 *   the real sign-in slot a valid pair would have taken. So filling the mock pool changes no answer (it only makes
 *   further invalid attempts cost what valid ones cost), and filling the real sign-in slots refuses valid and
 *   invalid pairs alike: neither tells a client which pairs are valid.
 *
 * Every slot is released exactly once, whichever way the session ends.
 */
export class DirectLimits {
  readonly caps: DirectCaps;
  private readonly byProject = new Counter();
  private readonly byTeam = new Counter();
  private readonly pendingByHost = new Counter();
  private readonly pendingByTeam = new Counter();
  private readonly pendingByAddress = new Counter();
  private all = 0;
  private pendingAll = 0;
  private mockAll = 0;

  /** Caps by name; or the older positional form (per project, total, signing in, per address). */
  constructor(caps?: Partial<DirectCaps> | number, total?: number, pending?: number, pendingPerAddress?: number) {
    if (typeof caps === 'number' || caps === undefined) {
      const t = total ?? DIRECT_DEFAULTS.total;
      const p = pending ?? DIRECT_DEFAULTS.pending;
      this.caps = {
        perProject: caps ?? DIRECT_DEFAULTS.perProject,
        perTeam: caps === undefined ? DIRECT_DEFAULTS.perTeam : t,
        total: t,
        pendingPerHost: caps === undefined ? DIRECT_DEFAULTS.pendingPerHost : p,
        pendingPerTeam: caps === undefined ? DIRECT_DEFAULTS.pendingPerTeam : p,
        pending: p,
        pendingPerAddress: pendingPerAddress ?? DIRECT_DEFAULTS.pendingPerAddress,
        mock: DIRECT_DEFAULTS.mock,
      };
    } else {
      this.caps = { ...DIRECT_DEFAULTS, ...caps };
    }
  }

  get perProject(): number {
    return this.caps.perProject;
  }
  get total(): number {
    return this.caps.total;
  }
  get pendingTotal(): number {
    return this.caps.pending;
  }
  get pendingPerAddress(): number {
    return this.caps.pendingPerAddress;
  }

  get active(): number {
    return this.all;
  }

  /** Real sign-in slots in use (each a PostgreSQL backend, or an invalid pair beyond the mock pool). */
  get pending(): number {
    return this.pendingAll;
  }

  get mocks(): number {
    return this.mockAll;
  }

  activeFor(projectId: string): number {
    return this.byProject.get(projectId);
  }

  activeForTeam(team: string): number {
    return this.byTeam.get(team);
  }

  /** Whether a signed-in slot is free now; checked before connecting, nothing is reserved. */
  hasRoom(projectId: string, team: string = teamKey(projectId)): { ok: true } | { ok: false; scope: 'project' | 'team' | 'total' } {
    if (this.all >= this.caps.total) return { ok: false, scope: 'total' };
    if (this.activeFor(projectId) >= this.caps.perProject) return { ok: false, scope: 'project' };
    if (this.byTeam.get(team) >= this.caps.perTeam) return { ok: false, scope: 'team' };
    return { ok: true };
  }

  /** A signed-in slot. */
  acquire(projectId: string, team: string = teamKey(projectId)): Acquired {
    const room = this.hasRoom(projectId, team);
    if (!room.ok) return room;
    this.byProject.add(projectId);
    this.byTeam.add(team);
    this.all++;
    return slot(() => {
      this.all--;
      this.byProject.sub(projectId);
      this.byTeam.sub(team);
    });
  }

  /**
   * A slot while the session signs in. `mock`: the pair is not the project's (held in the mock pool while it has
   * room). The answer never depends on `mock`. `address` only when it is trustworthy (a trusted PROXY header).
   */
  admitSignIn(s: { projectId: string; team?: string; address: string | null; mock: boolean }): Acquired & { pool?: 'mock' | 'pending' } {
    const team = s.team ?? teamKey(s.projectId);
    if (this.pendingAll >= this.caps.pending) return { ok: false, scope: 'pending' };
    if (this.pendingByHost.get(s.projectId) >= this.caps.pendingPerHost) return { ok: false, scope: 'pending-host' };
    if (this.pendingByTeam.get(team) >= this.caps.pendingPerTeam) return { ok: false, scope: 'pending-team' };
    if (s.address && this.pendingByAddress.get(s.address) >= this.caps.pendingPerAddress) return { ok: false, scope: 'pending-address' };
    if (s.mock && this.mockAll < this.caps.mock) {
      this.mockAll++;
      return { ...slot(() => this.mockAll--), pool: 'mock' };
    }
    this.pendingAll++;
    this.pendingByHost.add(s.projectId);
    this.pendingByTeam.add(team);
    if (s.address) this.pendingByAddress.add(s.address);
    return {
      ...slot(() => {
        this.pendingAll--;
        this.pendingByHost.sub(s.projectId);
        this.pendingByTeam.sub(team);
        if (s.address) this.pendingByAddress.sub(s.address);
      }),
      pool: 'pending',
    };
  }

  /** The older form: a real sign-in slot that counts against the pod and the address only. */
  acquirePending(address: string | null, projectId = '', team?: string): Acquired {
    return this.admitSignIn({ projectId, team: team ?? `address:${projectId}`, address, mock: false });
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

  /** Register the key (pid and secret: 8 bytes, or up to 260 with protocol 3.2) of a session; returns the function that forgets it. */
  register(key: Buffer, target: CancelTarget): () => void {
    const k = key.toString('hex');
    this.keys.set(k, target);
    return () => {
      if (this.keys.get(k) === target) this.keys.delete(k);
    };
  }

  /** `packet` is the whole CancelRequest (16 bytes, or longer with a protocol 3.2 key). */
  lookup(packet: Buffer): CancelTarget | null {
    if (packet.length < 16) return null;
    const length = packet.readUInt32BE(0);
    if (length < 16 || packet.length < length) return null;
    return this.keys.get(packet.subarray(8, length).toString('hex')) ?? null;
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

/** A name from a client, safe for one log line (quoted, control characters escaped, bounded). */
export function logName(value: unknown): string {
  return JSON.stringify(String(value ?? '').slice(0, 80));
}

interface ScanHandler {
  /** Bytes to send instead of the first ReadyForQuery and everything after it (a refusal), or null to pass. */
  onReady?: () => Buffer | null;
  onKey?: (key: Buffer) => void;
  /** Each authentication request ('R') before the first ReadyForQuery: its code and the rest of its body. */
  onAuth?: (code: number, rest: Buffer) => void;
  /** NegotiateProtocolVersion: the newest protocol version the server speaks. */
  onNegotiate?: (version: number) => void;
  /** The ErrorResponse that ends the scan (its body), e.g. PostgreSQL's 28P01. */
  onError?: (body: Buffer) => void;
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
      if (len < 4) {
        this.done = true;
        break;
      }
      if (type === 0x45 /* E */) {
        // Read whole (it is small), so the error can be learned from; then nothing more is parsed.
        if (buf.length - at < 1 + len && len <= 64 * 1024) break;
        this.done = true;
        if (buf.length - at >= 1 + len) this.h.onError?.(Buffer.from(buf.subarray(at + 5, at + 1 + len)));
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
      // BackendKeyData: process id and a key of 4 bytes (protocol 3.0) or up to 256 (3.2).
      if (type === 0x4b /* K */ && len >= 12 && len <= 8 + 256) this.h.onKey?.(Buffer.from(buf.subarray(at + 5, at + 1 + len)));
      if (type === 0x76 /* v */ && len >= 12) this.h.onNegotiate?.(buf.readUInt32BE(at + 5));
      if (type === 0x52 /* R */ && len >= 8) this.h.onAuth?.(buf.readUInt32BE(at + 5), Buffer.from(buf.subarray(at + 9, at + 1 + len)));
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
