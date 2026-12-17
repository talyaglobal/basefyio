import { createServer, connect as netConnect, Server, Socket } from 'net';
import { connect as tlsConnect, createSecureContext, SecureContext, TLSSocket } from 'tls';
import { Duplex } from 'stream';
import { ipInAny } from '../cidr';
import { decide, GateRulesFile } from './gate-rules';
import {
  BackendKeyScanner,
  CancelKeyRegistry,
  DenyList,
  DIRECT_DEFAULTS,
  DirectLimits,
  DirectSessionInfo,
  DirectSessions,
  logName,
  mockRoleName,
  MockRoleRewriter,
} from './gate-direct';
import { GateTlsState, LoadedTlsHost } from './gate-tls';
import { errorResponse, parseStartupPacket, StartupPacket } from './pg-startup';
import { parseProxyHeader } from './proxy-protocol';

/**
 * The database gate (feedback #1, IP allowlist). It sits between the PROXY-protocol load balancer and the
 * pooler in the api pod:
 *
 *   client --TLS--> Hetzner LB --PROXY v2 + TCP--> gate :6433 --TLS--> pgbouncer 127.0.0.1:6432
 *
 * It reads the client address from the PROXY header, terminates the client's TLS with the pooler's own
 * certificate, reads the StartupMessage to learn the database, applies the project's rules and then
 * replays the startup to the pooler over loopback TLS. The pooler sees 127.0.0.1, which its hba file
 * already lets through (the platform's own sources); the password is still checked by the pooler.
 *
 * Nothing here is reached unless the sidecar is deployed (see the ts_cluster notes); the API never starts it.
 *
 * Per-project hosts (DB_TLS_HOST_SUFFIX): the client's SNI picks the project's own certificate from
 * gate-tls.json; no SNI, or any other name, gets the shared certificate exactly as before. On a project host the
 * startup must name that project's database.
 *
 * The direct listener (`mode: 'direct'`, port 6434) goes to PostgreSQL itself, unpooled:
 *
 *   client --TLS (SNI <projectId>.<suffix>)--> gate :6434 --plain TCP, same node--> PostgreSQL :5432
 *
 * The second hop cannot be TLS: PostgreSQL would offer SCRAM-SHA-256-PLUS and channel binding fails across two
 * TLS legs. So new direct sessions are only opened while `allowNew()` says PostgreSQL runs on this node.
 * TLS and a known project host are required, replication is refused, the project's network rules and the caps
 * apply. A user or database that is not the project's (or is a platform one) is sent to PostgreSQL under a role
 * name that does not exist, so the answer is PostgreSQL's own "password authentication failed" and a client cannot
 * tell valid pairs from invalid ones.
 *
 * Every connection is a `Session` that owns all of its sockets: whichever one closes or fails, and in whatever
 * order, all of them are destroyed and every slot is released. A socket that connects after the session ended is
 * destroyed at once and never wired.
 */

export interface GateOptions {
  listenPort: number;
  listenHost?: string;
  /** false: the caller calls `listen` (pg-gate opens and closes the direct port with the node check). */
  listen?: boolean;
  upstreamHost: string;
  upstreamPort: number;
  /** PEM certificate and key the client sees (the pooler's pgbouncer-tls Secret). */
  cert: Buffer;
  key: Buffer;
  /** Current rules; called per connection so a reload takes effect at once. */
  rules: () => GateRulesFile | null;
  /** Without a PROXY header (direct pod traffic, e.g. from inside the cluster) — refuse, or treat as no address. */
  requireProxyHeader: boolean;
  /**
   * Peers whose PROXY header is believed (the balancer's or the nodes' addresses). Unset or empty: no peer, so a
   * connection that starts with a PROXY header is refused (a client that reaches the gate without the balancer
   * cannot name its own address). The client address is only ever known through a trusted header.
   */
  proxyTrustedCidrs?: string[];
  /** Per-project server certificates by SNI (gate-tls.json); null or unset: the shared certificate only. */
  tls?: () => GateTlsState | null;
  /** `pooled` (default): to the pooler over loopback TLS. `direct`: to PostgreSQL, project hosts only. */
  mode?: 'pooled' | 'direct';
  /** Required with `mode: 'direct'`. */
  direct?: DirectOptions;
  /** Platform roles and databases never reachable on a project host. Default: the built-in list. */
  deny?: DenyList;
  /** How long a client may take to send the header and its startup packet. */
  handshakeTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface DirectOptions {
  limits: DirectLimits;
  cancelKeys: CancelKeyRegistry;
  /** Open direct sessions, so a reload can end those no longer allowed (see `directSessionRefusal`). */
  sessions?: DirectSessions;
  /** Whether a new direct session may open now (PostgreSQL on this node); checked per connection. */
  allowNew: () => { ok: true } | { ok: false; reason: string };
  /** How long to wait for PostgreSQL to accept the TCP connection. */
  connectTimeoutMs?: number;
  /** From the startup packet to PostgreSQL's first ReadyForQuery; the session is closed when it runs out. */
  authTimeoutMs?: number;
}

const MAX_PREAMBLE = 16 * 1024;

/** Refusals on the direct listener. None says whether another project, database or role exists. */
export const DIRECT_MESSAGES = {
  plaintext: 'Direct connections require TLS. Connect with sslmode=verify-full and the CA certificate from the project settings.',
  unknownHost:
    "Connect to this endpoint with the project's own host name from the connection settings (<project-id>.<database domain>); the client must send it (SNI).",
  mismatch: "This user or database cannot be used on this host. Use the connection string from the project's connection settings.",
  replication: 'Replication connections are not available on this endpoint.',
  paused: 'Direct connections are paused on this endpoint. Use the pooled connection string, or try again later.',
  projectFull: 'Too many direct connections for this project on this endpoint. Close idle sessions or use the pooled connection string.',
  totalFull: 'The direct endpoint is at capacity. Try again shortly or use the pooled connection string.',
  busy: 'Too many connections are signing in on the direct endpoint. Try again shortly or use the pooled connection string.',
  unreachable: 'The database is not reachable right now. Try again shortly.',
} as const;

/** A `replication` startup parameter that asks for a replication connection (anything but a false value). */
export function wantsReplication(params: Record<string, string>): boolean {
  if (!Object.prototype.hasOwnProperty.call(params, 'replication')) return false;
  return !['false', 'off', 'no', '0'].includes(String(params.replication).trim().toLowerCase());
}

/**
 * The direct listener's checks on a startup packet that arrived over TLS. Pure, for the unit tests. `mismatch`
 * is not sent to the client as such: the gate lets PostgreSQL refuse the pair (see the header).
 */
export function directStartupRefusal(
  project: Pick<LoadedTlsHost, 'database' | 'roles'> | null,
  packet: { database: string; user: string; params: Record<string, string> },
  deny: DenyList = new DenyList(),
): { code: string; message: string; mismatch?: true } | null {
  if (!project) return { code: '28000', message: DIRECT_MESSAGES.unknownHost };
  if (wantsReplication(packet.params)) return { code: '28000', message: DIRECT_MESSAGES.replication };
  if (packet.database !== project.database || !project.roles.has(packet.user) || deny.role(packet.user) || deny.database(packet.database)) {
    return { code: '28000', message: DIRECT_MESSAGES.mismatch, mismatch: true };
  }
  return null;
}

/**
 * Why an open direct session is no longer allowed after a reload, or null. Its host must still be in
 * gate-tls.json for the same project, with the same database and the role still listed (and not denied), and the
 * project's network rules must still let its address in.
 */
export function directSessionRefusal(
  s: Pick<DirectSessionInfo, 'host' | 'projectId' | 'database' | 'user' | 'clientIp'>,
  tls: GateTlsState | null,
  rules: GateRulesFile | null,
  deny: DenyList = new DenyList(),
): string | null {
  const h = tls?.lookup(s.host) ?? null;
  if (!h || h.projectId !== s.projectId) return 'project host removed';
  if (h.database !== s.database || !h.roles.has(s.user) || deny.role(s.user) || deny.database(s.database)) return 'role or database removed';
  if (rules && !decide(rules, { database: s.database, clientIp: s.clientIp, tls: true }).allow) return 'address no longer allowed';
  return null;
}

/** `::ffff:a.b.c.d` as the IPv4 address it is. */
function plainIp(addr: string | undefined): string | null {
  if (!addr) return null;
  return addr.startsWith('::ffff:') && addr.includes('.') ? addr.slice(7) : addr;
}

/**
 * The sockets of one client connection. When any owned socket closes or fails, all of them are destroyed and the
 * finalizers run, exactly once. A socket handed over after the end (or already destroyed) is destroyed at once.
 */
class Session {
  private readonly parts: Duplex[] = [];
  private readonly finalizers: Array<() => void> = [];
  private done = false;

  get ended(): boolean {
    return this.done;
  }

  own(s: Duplex): boolean {
    if (this.done || s.destroyed) {
      s.destroy();
      this.end();
      return false;
    }
    this.parts.push(s);
    s.once('close', () => this.end());
    s.on('error', () => this.end());
    return true;
  }

  /** Runs when the session ends (at once if it already has). */
  finally(fn: () => void): void {
    if (this.done) fn();
    else this.finalizers.push(fn);
  }

  end(): void {
    if (this.done) return;
    this.done = true;
    for (const p of this.parts) p.destroy();
    for (const f of this.finalizers.splice(0)) {
      try {
        f();
      } catch {
        /* a finalizer never stops the others */
      }
    }
  }
}

/** Read from a socket until `parse` says it has what it needs. Resolves with the result and the leftover bytes. */
function readUntil<T>(
  sock: Duplex,
  parse: (buf: Buffer) => { ok: true; value: T; consumed: number } | { ok: false; needMore: boolean; error?: string },
  initial: Buffer = Buffer.alloc(0),
): Promise<{ value: T; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buf = initial;
    const done = (fn: () => void) => {
      sock.off('data', onData);
      sock.off('end', onEnd);
      sock.off('close', onEnd);
      sock.off('error', onError);
      sock.pause();
      fn();
    };
    const tryParse = () => {
      const r = parse(buf);
      if (r.ok) return done(() => resolve({ value: r.value, rest: buf.subarray(r.consumed) })), true;
      if (!r.needMore) return done(() => reject(new Error(r.error || 'protocol error'))), true;
      if (buf.length > MAX_PREAMBLE) return done(() => reject(new Error('preamble too long'))), true;
      return false;
    };
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      tryParse();
    };
    const onEnd = () => done(() => reject(new Error('client closed during the handshake')));
    const onError = (err: Error) => done(() => reject(err));
    if (buf.length && tryParse()) return;
    sock.on('data', onData);
    sock.on('end', onEnd);
    sock.on('close', onEnd);
    sock.on('error', onError);
    sock.resume();
  });
}

function startupParser(buf: Buffer) {
  const r = parseStartupPacket(buf);
  // A CancelRequest is kept in the leftover bytes (consumed 0) so it can be forwarded unchanged.
  if (r.ok) {
    const p = r.packet;
    const consumed = p.kind === 'direct_tls' || p.kind === 'cancel' ? 0 : p.length;
    return { ok: true as const, value: p, consumed };
  }
  return { ok: false as const, needMore: r.needMore, error: r.needMore ? undefined : r.error };
}

export function startGate(opts: GateOptions): Server {
  const log = opts.log ?? (() => undefined);
  const context: SecureContext = createSecureContext({ cert: opts.cert, key: opts.key, minVersion: 'TLSv1.2' });
  const mode = opts.mode ?? 'pooled';
  const deny = opts.deny ?? new DenyList();
  if (mode === 'direct' && !opts.direct) throw new Error('the direct listener needs its limits, cancel keys and node check');

  const server = createServer({ pauseOnConnect: true }, (raw: Socket) => {
    // Never an unhandled error, whatever happens to the socket later.
    raw.on('error', () => undefined);
    const timer = setTimeout(() => raw.destroy(), opts.handshakeTimeoutMs ?? 10_000);
    handle(raw)
      .catch((err) => {
        // The balancer's TCP health check connects and closes without a byte: not worth a log line.
        if (raw.bytesRead > 0) log(`gate: closed ${raw.remoteAddress}: ${logName(err?.message ?? err)}`);
        raw.destroy();
      })
      .finally(() => clearTimeout(timer));
  });

  async function handle(raw: Socket): Promise<void> {
    raw.setNoDelay(true);
    // 1. PROXY header, believed only from a configured trusted peer.
    let clientIp: string | null = null;
    let rest: Buffer;
    {
      const peer = plainIp(raw.remoteAddress);
      const peerTrusted = !!opts.proxyTrustedCidrs?.length && ipInAny(peer, opts.proxyTrustedCidrs);
      const r = await readUntil(raw, (buf) => {
        const p = parseProxyHeader(buf);
        if (p.ok) return { ok: true, value: p.header, consumed: p.header.length };
        if (!p.needMore && !opts.requireProxyHeader) return { ok: true, value: null, consumed: 0 };
        return { ok: false, needMore: p.needMore, error: p.needMore ? undefined : p.error };
      });
      if (r.value && !peerTrusted) throw new Error(`PROXY header from an untrusted peer ${peer}`);
      if (!r.value && opts.requireProxyHeader) throw new Error('no PROXY header');
      if (r.value && r.value.kind === 'proxied') clientIp = r.value.sourceIp;
      rest = r.rest;
    }

    // 2. First packet: SSLRequest / GSSENCRequest / CancelRequest / StartupMessage / direct TLS.
    let stream: Duplex = raw;
    let tls = false;
    let first = await readUntil<StartupPacket>(raw, startupParser, rest);
    if (first.value.kind === 'gssenc') {
      raw.write('N');
      first = await readUntil<StartupPacket>(raw, startupParser, first.rest);
    }
    if (first.value.kind === 'cancel') {
      // A cancel request names no database and carries only a secret key: passed on as it came.
      return routeCancel(raw, raw, first.rest);
    }
    if (first.value.kind === 'direct_tls') {
      // sslnegotiation=direct (PostgreSQL 17+, opt-in) is not supported yet; the default negotiation is.
      throw new Error('direct TLS negotiation is not supported; use the default sslnegotiation=postgres');
    }
    let project: LoadedTlsHost | null = null;
    if (first.value.kind === 'ssl') {
      // The client must wait for our answer before it starts TLS; bytes already sent are a protocol error.
      if (first.rest.length) throw new Error('data after SSLRequest before the answer');
      raw.write('S');
      // Read once per connection, so a reload never changes the certificate in the middle of a handshake.
      const tlsState = opts.tls?.() ?? null;
      const secure = new TLSSocket(raw, {
        isServer: true,
        secureContext: context,
        ALPNProtocols: ['postgresql'],
        // A project host gets its own certificate; no SNI or any other name gets the shared one, as before.
        SNICallback: (name, cb) => cb(null, tlsState?.lookup(name)?.context ?? context),
      });
      secure.on('error', () => undefined);
      await new Promise<void>((resolve, reject) => {
        secure.once('secure', resolve);
        secure.once('error', reject);
        secure.once('close', () => reject(new Error('client closed during the TLS handshake')));
      });
      stream = secure;
      tls = true;
      project = tlsState?.lookup((secure as any).servername) ?? null;
      first = await readUntil<StartupPacket>(secure, startupParser);
      // PostgreSQL 17's libpq sends its CancelRequest inside TLS when sslmode asks for it.
      if (first.value.kind === 'cancel') return routeCancel(raw, secure, first.rest);
    }
    const packet = first.value;
    if (packet.kind !== 'startup') throw new Error(`unexpected ${packet.kind} packet`);

    if (mode === 'direct') return handleDirect(stream, raw, first.rest, packet, { tls, project, clientIp });

    // A project host is for that project's database only, and never for a platform role.
    if (project && (packet.database !== project.database || deny.role(packet.user) || deny.database(packet.database))) {
      log(`gate: refused ${clientIp ?? 'unknown'} -> ${logName(packet.user)}@${logName(packet.database)} on ${project.host} (not this project's)`);
      endWith(stream, raw, errorResponse('28000', DIRECT_MESSAGES.mismatch));
      return;
    }

    // 3. Decide.
    const rules = opts.rules();
    if (!rules) {
      // No rules loaded yet: fail closed, the client retries.
      endWith(stream, raw, errorResponse('57P03', 'The database gate is starting. Try again in a few seconds.'));
      return;
    }
    const decision = decide(rules, { database: packet.database, clientIp, tls });
    if (!decision.allow) {
      log(`gate: refused ${clientIp ?? 'unknown'} -> ${logName(packet.database)} (${tls ? 'tls' : 'plain'})`);
      endWith(stream, raw, errorResponse(decision.code, decision.message));
      return;
    }

    // 4. Replay the startup to the pooler and join the streams.
    pipeToUpstream(raw, stream, first.rest, rebuildStartup(packet));
  }

  /**
   * A CancelRequest goes upstream in plaintext, exactly as the client sent it: to the pooler on the pooled
   * listener; on the direct listener to the PostgreSQL of the session that owns the key, and nowhere when this
   * gate has not seen the key.
   */
  function routeCancel(raw: Socket, client: Duplex, packet: Buffer): void {
    if (packet.length < 16) throw new Error('short CancelRequest');
    const cancel = packet.subarray(0, 16);
    let target = { host: opts.upstreamHost, port: opts.upstreamPort };
    if (mode === 'direct') {
      const known = opts.direct!.cancelKeys.lookup(cancel);
      if (!known) {
        log('gate: cancel request for a session this gate does not know; dropped');
        endWith(client, raw);
        return;
      }
      target = known;
    }
    const session = new Session();
    if (!session.own(raw) || !session.own(client)) return;
    // A cancel connection carries 16 bytes and is closed by the server at once; this bounds it in any case.
    const deadline = setTimeout(() => session.end(), 5_000);
    session.finally(() => clearTimeout(deadline));
    const plain = netConnect({ host: target.host, port: target.port });
    session.finally(() => plain.destroy());
    plain.once('error', () => session.end());
    plain.once('connect', () => {
      if (!session.own(plain)) return;
      plain.write(cancel);
      wire(session, client, plain);
    });
  }

  /**
   * The direct listener: checks, a pending slot while the client signs in (bounded by `authTimeoutMs`), an
   * authenticated slot from the first ReadyForQuery, plain TCP to PostgreSQL on this node.
   */
  function handleDirect(
    stream: Duplex,
    raw: Socket,
    leftover: Buffer,
    packet: Extract<StartupPacket, { kind: 'startup' }>,
    ctx: { tls: boolean; project: LoadedTlsHost | null; clientIp: string | null },
  ): void {
    const d = opts.direct!;
    const who = `${ctx.clientIp ?? 'unknown'} -> ${logName(packet.user)}@${logName(packet.database)}`;
    const refuse = (code: string, message: string, why: string) => {
      log(`gate: direct refused ${who} (${why})`);
      endWith(stream, raw, errorResponse(code, message));
    };
    if (!ctx.tls) return refuse('28000', DIRECT_MESSAGES.plaintext, 'plaintext');
    const refusal = directStartupRefusal(ctx.project, packet, deny);
    if (refusal && !refusal.mismatch) return refuse(refusal.code, refusal.message, ctx.project ? 'replication' : 'no project host');
    const project = ctx.project!;
    const valid = !refusal;
    // From here on a valid and an invalid pair take the same path, so a client cannot tell them apart.
    const rules = opts.rules();
    if (!rules) return refuse('57P03', 'The database gate is starting. Try again in a few seconds.', 'no rules yet');
    // The project's network rules apply here exactly as on the pooled listener (the host names the project).
    const decision = decide(rules, { database: project.database, clientIp: ctx.clientIp, tls: true });
    if (!decision.allow) return refuse(decision.code, decision.message, 'network rules');
    const local = d.allowNew();
    if (!local.ok) return refuse('57P03', DIRECT_MESSAGES.paused, local.reason);
    const room = d.limits.hasRoom(project.projectId);
    if (!room.ok) return refuse('53300', room.scope === 'project' ? DIRECT_MESSAGES.projectFull : DIRECT_MESSAGES.totalFull, `${room.scope} cap`);
    // Only an address from a trusted PROXY header is a client's own; without one every client shares the node's.
    const pending = d.limits.acquirePending(ctx.clientIp);
    if (!pending.ok) return refuse('53300', DIRECT_MESSAGES.busy, `${pending.scope} cap`);

    const session = new Session();
    session.finally(pending.release);
    const authDeadline = setTimeout(() => {
      log(`gate: direct ${who} on ${project.host} did not sign in within ${d.authTimeoutMs ?? DIRECT_DEFAULTS.authTimeoutMs} ms; closed`);
      session.end();
    }, d.authTimeoutMs ?? DIRECT_DEFAULTS.authTimeoutMs);
    session.finally(() => clearTimeout(authDeadline));
    if (!session.own(raw) || !session.own(stream)) return;

    if (valid && d.sessions) {
      const info: DirectSessionInfo = {
        host: project.host,
        projectId: project.projectId,
        database: packet.database,
        user: packet.user,
        clientIp: ctx.clientIp,
        end: (reason) => {
          log(`gate: direct ${who} on ${project.host} ended (${reason})`);
          session.end();
        },
      };
      session.finally(d.sessions.add(info));
    }

    const target = { host: opts.upstreamHost, port: opts.upstreamPort };
    const up = netConnect(target);
    session.finally(() => up.destroy());
    up.setNoDelay(true);
    up.setKeepAlive(true, 30_000);
    raw.setKeepAlive(true, 30_000);
    const connectDeadline = setTimeout(() => up.destroy(new Error('connect timeout')), d.connectTimeoutMs ?? 5_000);
    session.finally(() => clearTimeout(connectDeadline));
    let connected = false;
    up.once('error', (err) => {
      if (session.ended || connected) return;
      log(`gate: direct upstream ${target.host}:${target.port} failed for ${who}: ${err.message}`);
      // The client is told; the session ends when it closes, or at the sign-in deadline.
      endWith(stream, raw, errorResponse('08006', DIRECT_MESSAGES.unreachable));
    });
    up.once('connect', () => {
      connected = true;
      clearTimeout(connectDeadline);
      if (!session.own(up)) return;
      if (!valid) {
        // PostgreSQL refuses the pair itself, under a role that does not exist (see the header).
        const mock = mockRoleName(project.host, packet.user);
        up.write(rebuildStartup({ ...packet, params: { ...packet.params, user: mock, database: project.database } }));
        if (leftover.length) up.write(leftover);
        const rewrite = new MockRoleRewriter(mock, packet.user, () => session.end());
        session.finally(() => rewrite.destroy());
        wire(session, stream, up, rewrite);
        log(`gate: direct ${who} on ${project.host} (not this project's; left to PostgreSQL to refuse)`);
        return;
      }
      // Plain TCP on purpose (see the header): PostgreSQL then offers SCRAM-SHA-256 without channel binding.
      up.write(rebuildStartup(packet));
      if (leftover.length) up.write(leftover);
      let unregister: (() => void) | null = null;
      session.finally(() => unregister?.());
      const scanner = new BackendKeyScanner({
        onKey: (key) => {
          unregister?.();
          unregister = d.cancelKeys.register(key, target);
        },
        onReady: () => {
          const slot = d.limits.acquire(project.projectId);
          if (!slot.ok) {
            log(`gate: direct refused ${who} on ${project.host} after sign-in (${slot.scope} cap)`);
            // The sign-in deadline still closes it if the client does not.
            return errorResponse('53300', slot.scope === 'project' ? DIRECT_MESSAGES.projectFull : DIRECT_MESSAGES.totalFull);
          }
          session.finally(slot.release);
          pending.release();
          clearTimeout(authDeadline);
          log(`gate: direct ${who} on ${project.host}`);
          return null;
        },
      });
      session.finally(() => scanner.destroy());
      wire(session, stream, up, scanner);
    });
  }

  /** Connect to the pooler over loopback TLS, replay the startup, then copy both ways. */
  function pipeToUpstream(raw: Socket, client: Duplex, leftover: Buffer, startup: Buffer): void {
    const session = new Session();
    if (!session.own(raw) || !session.own(client)) return;
    const deadline = setTimeout(() => {
      log('gate: the pooler did not answer on loopback in time; closed');
      session.end();
    }, 10_000);
    session.finally(() => clearTimeout(deadline));
    const plain = netConnect({ host: opts.upstreamHost, port: opts.upstreamPort });
    session.finally(() => plain.destroy());
    plain.once('error', (err) => {
      if (!session.ended) log(`gate: pooler ${opts.upstreamHost}:${opts.upstreamPort} failed: ${err.message}`);
      session.end();
    });
    plain.once('connect', () => {
      if (session.ended) return plain.destroy();
      plain.write(sslRequest());
      plain.once('data', (b: Buffer) => {
        if (session.ended) return;
        if (b.length !== 1 || b[0] !== 0x53) {
          log('gate: the pooler refused TLS on loopback');
          return session.end();
        }
        // Loopback to the pod's own pooler with its own certificate: the channel never leaves the pod.
        const up = tlsConnect({ socket: plain, rejectUnauthorized: false });
        session.finally(() => up.destroy());
        up.on('error', () => session.end());
        up.once('secureConnect', () => {
          clearTimeout(deadline);
          if (!session.own(plain) || !session.own(up)) return;
          up.write(startup);
          if (leftover.length) up.write(leftover);
          wire(session, client, up);
        });
      });
    });
  }

  /** Copy both ways; `fromB`, when given, sits between b and a. The session closes everything at the end. */
  function wire(session: Session, a: Duplex, b: Duplex, fromB?: Duplex) {
    if (session.ended) return;
    a.pipe(b);
    if (fromB) {
      fromB.on('error', () => session.end());
      b.pipe(fromB).pipe(a);
    } else b.pipe(a);
    a.resume();
  }

  if (opts.listen !== false) server.listen(opts.listenPort, opts.listenHost ?? '0.0.0.0');
  return server;
}

/**
 * Keep `server` listening only while `want()` says so: pg-gate stops accepting on the direct port while PostgreSQL
 * is on another node, so the balancer's health check sends new clients to the pod that has it. Open sessions are
 * not touched. Returns a function that applies the current answer (call it on a timer).
 */
export function listenWhile(server: Server, port: number, host: string, want: () => boolean, log: (line: string) => void = () => undefined) {
  let busy = false;
  return function apply(): void {
    if (busy) return;
    const should = want();
    if (should && !server.listening) {
      busy = true;
      const onError = (err: Error) => {
        busy = false;
        log(`gate: cannot listen on ${port}: ${err.message}`);
      };
      server.once('error', onError);
      server.listen(port, host, () => {
        server.off('error', onError);
        busy = false;
        log(`gate: listening on ${port}`);
      });
    } else if (!should && server.listening) {
      // Stops accepting at once; open connections stay until they end.
      server.close();
      log(`gate: stopped listening on ${port}`);
    }
  };
}

/** Send a last message and close; the socket is destroyed soon after even if the client never closes its side. */
function endWith(stream: Duplex, raw: Socket, bytes?: Buffer): void {
  if (bytes) stream.end(bytes);
  else stream.end();
  setTimeout(() => raw.destroy(), 2_000).unref();
}

function sslRequest(): Buffer {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(8, 0);
  b.writeUInt32BE(80877103, 4);
  return b;
}

/** The StartupMessage as the client sent it, rebuilt from its parameters. */
export function rebuildStartup(p: Extract<StartupPacket, { kind: 'startup' }>): Buffer {
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(p.params)) parts.push(Buffer.from(`${k}\0${v}\0`, 'utf8'));
  parts.push(Buffer.from([0]));
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.writeUInt32BE(196608, 4);
  return Buffer.concat([head, body]);
}
