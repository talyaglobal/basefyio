import { createServer, connect as netConnect, Server, Socket } from 'net';
import { connect as tlsConnect, createSecureContext, SecureContext, TLSSocket } from 'tls';
import { Duplex } from 'stream';
import { randomBytes } from 'crypto';
import { performance } from 'perf_hooks';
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
  HandshakeLimiter,
  logName,
} from './gate-direct';
import {
  AuthFailureTemplate,
  authSasl,
  authSaslContinue,
  clipName,
  MessageReader,
  negotiateProtocol,
  parseSaslFinal,
  parseSaslInitial,
  ScramGuard,
  preciseDelay,
  ProtocolVersions,
  ScramMock,
  SignInTiming,
  TimingStep,
} from './gate-scram';
import { GateTlsState, LoadedTlsHost } from './gate-tls';
import { errorResponse, parseStartupPacket, PROTOCOL_3, StartupPacket } from './pg-startup';
import { parseProxyHeader, PeerNonces, signedPeerHeader, verifyPeerHeader } from './proxy-protocol';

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
 * apply. A user or database that is not the project's (or is a platform one) never reaches PostgreSQL: the gate runs
 * PostgreSQL's mock SCRAM exchange itself (gate-scram.ts) and answers its "password authentication failed", so a
 * client cannot tell valid pairs from invalid ones, and such attempts hold no PostgreSQL backend and no sign-in slot
 * a valid pair needs (see DirectLimits for why separate pools reveal nothing).
 *
 * Off PostgreSQL's node the direct listener still accepts (the balancer's Service uses externalTrafficPolicy
 * Cluster) and passes each connection, unread and still encrypted, to the peer port of a gate on that node (`tunnel`);
 * the peer port never passes it on again.
 *
 * Every connection is a `Session` that owns all of its client-side sockets: whichever one closes or fails, and in
 * whatever order, all of them are destroyed. A socket that connects after the session ended is destroyed at once and
 * never wired. On the direct listener PostgreSQL's side outlives the client's: its slots are released only when
 * PostgreSQL has closed the connection (see handleDirect).
 */

export interface GateOptions {
  listenPort: number;
  listenHost?: string;
  /** false: the caller calls `listen` itself. */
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
  /**
   * Pooled listener only: the pooler's unix socket (e.g. /etc/pgbouncer/.s.PGSQL.6432) instead of loopback TLS to
   * upstreamHost:upstreamPort. The client's TLS still ends at the gate; the hop to the pooler is a socket inside the
   * pod, so neither the gate nor the pooler encrypts it a second time (PgBouncer does not apply client_tls_sslmode to
   * unix-socket clients). The gate then enforces the platform's TLS requirement itself (gate-rules.json). Unset: as
   * before.
   */
  upstreamSocket?: string;
  /**
   * Pooled listener only: what a refusal by a project's address list does. `enforce` (default) refuses the client.
   * `report` logs "would refuse" and lets it through, as the pooler did before the gate (it never saw addresses):
   * for the move of the public pooled port behind the gate, while client addresses are not yet known, and to see who
   * an address list would refuse before it is enforced. The TLS requirement is enforced in both modes.
   */
  addressRules?: 'enforce' | 'report';
  /**
   * Signed PROXY headers between gates (proxy-protocol.ts). With `key`, a tunnel (direct listener off PostgreSQL's
   * node) checks the balancer's header itself and passes the client's address on in a signed header; with `accept`
   * as well (the peer port), only such a header is believed, never the network a connection came from.
   */
  peerHeaders?: { key: Buffer; accept?: boolean; nonces?: PeerNonces };
  /**
   * Told the sending address of each connection whose start was read, and what it began with: no header, a header
   * from a trusted address, one from an untrusted address (refused), or a gate's signed header. For gate-status.json,
   * so an operator can see which addresses the balancer's connections come from before trusting them.
   */
  observePeer?: (address: string, header: 'none' | 'trusted' | 'untrusted' | 'signed') => void;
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
  /**
   * Direct listener only, on a gate that may be off PostgreSQL's node: while `allowNew()` says no, each new
   * connection is passed on unread (still encrypted) to a gate on PostgreSQL's node, at its peer port. That port is a
   * direct listener without `tunnel`, so a connection is passed on at most once.
   */
  tunnel?: TunnelOptions;
  log?: (line: string) => void;
}

export interface TunnelOptions {
  /** The peer gates' addresses now (their peer port); tried in random order. */
  peers: () => Array<{ host: string; port: number }>;
  /** Open tunnels of this gate at most; more are closed at once. */
  max: number;
  /** Per peer. */
  connectTimeoutMs?: number;
  /** A peer that has sent nothing this long after the tunnel opened is taken as stuck (clients always speak first). */
  firstByteMs?: number;
  /** How long a new connection may stay silent before its first byte; until then it is no tunnel. Default 2000. */
  clientFirstByteMs?: number;
  /** Connections still waiting for their first byte, at most; more are closed at once. Default 1024. */
  maxWaiting?: number;
  /** Updated with the number of open tunnels and of connections waiting for a first byte. */
  stats?: { tunnels: number; waiting?: number };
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
  /** client_connection_check_interval set at sign-in, in ms (0: not set). */
  connectionCheckMs?: number;
  /** Caps unfinished handshakes on this listener (share one between the direct and the peer port). Unset: none. */
  handshakes?: HandshakeLimiter;
  /**
   * While `allowNew()` says no and there is no `tunnel`: `refuse` answers 57P03 after TLS (the default), `close`
   * closes the connection before reading anything (the peer port, which must neither forward nor end TLS off
   * PostgreSQL's node).
   */
  notLocal?: 'refuse' | 'close';
  /**
   * The secret the mock sign-in's salts are derived from (HMAC of host and user). It must be the same on every
   * replica and survive restarts, as PostgreSQL's salts do. Unset: random per process (tests only).
   */
  mockSecret?: Buffer;
  /** The mock sign-in's iteration count: PostgreSQL's scram_iterations when the roles' passwords were set (4096). */
  scramIterations?: number;
  /** Shared by the listeners of one process (public and peer port): what the mock learns from real sign-ins. */
  learned?: { timing: SignInTiming; authFailure: AuthFailureTemplate; protocol?: ProtocolVersions };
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
  teamFull: "Too many direct connections for this team's projects on this endpoint. Close idle sessions or use the pooled connection string.",
  totalFull: 'The direct endpoint is at capacity. Try again shortly or use the pooled connection string.',
  busy: 'Too many connections are signing in on the direct endpoint. Try again shortly or use the pooled connection string.',
  unreachable: 'The database is not reachable right now. Try again shortly.',
} as const;

const ROOM_MESSAGES: Record<'project' | 'team' | 'total', string> = {
  project: DIRECT_MESSAGES.projectFull,
  team: DIRECT_MESSAGES.teamFull,
  total: DIRECT_MESSAGES.totalFull,
};

/**
 * A log function that writes at most `perWindow` lines per kind in each window and then one line saying how many it
 * left out, so a flood of failed connections cannot flood the log.
 */
export function rateLimitedLog(log: (line: string) => void, perWindow = 20, windowMs = 10_000, now: () => number = Date.now) {
  const kinds = new Map<string, { start: number; n: number; dropped: number }>();
  return (kind: string, line: string): void => {
    const t = now();
    let k = kinds.get(kind);
    if (!k || t - k.start >= windowMs) {
      if (k?.dropped) log(`gate: ${k.dropped} more "${kind}" line(s) left out in the last ${Math.round((t - k.start) / 1000)} s`);
      k = { start: t, n: 0, dropped: 0 };
      kinds.set(kind, k);
    }
    if (k.n < perWindow) {
      k.n++;
      log(line);
    } else k.dropped++;
  };
}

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
  const limited = rateLimitedLog(log);
  let tunnels = 0;
  let waiting = 0;
  const learned = opts.direct?.learned ?? { timing: new SignInTiming(), authFailure: new AuthFailureTemplate() };
  const signInTiming = learned.timing;
  const authFailure = learned.authFailure;
  const protocolVersions = learned.protocol ?? new ProtocolVersions();
  const scramMock = new ScramMock(opts.direct?.mockSecret ?? randomBytes(32), opts.direct?.scramIterations ?? 4096);
  /** Connections that carried only the balancer's LOCAL header (its health check): closed without a log line. */
  const quiet = new WeakSet<Socket>();
  const peerNonces = opts.peerHeaders?.nonces ?? new PeerNonces();

  /**
   * The PROXY header at the start of a connection. Believed only from a peer in proxyTrustedCidrs; on a listener that
   * accepts peer headers (the peer port) only a gate's signed header is believed, from anywhere, and any other header
   * is refused. Without a header the address is unknown, and the connection is refused when a header is required.
   */
  async function readProxyHeader(raw: Socket, needPayload = false): Promise<{ clientIp: string | null; local: boolean; present: boolean; rest: Buffer }> {
    const peer = plainIp(raw.remoteAddress);
    // Gone before it was accepted (a health check that connects and resets at once): no address, nothing to say.
    if (!peer) {
      quiet.add(raw);
      throw new Error('client closed during the handshake');
    }
    const peerTrusted = !!opts.proxyTrustedCidrs?.length && ipInAny(peer, opts.proxyTrustedCidrs);
    let headerBytes: Buffer | null = null;
    const r = await readUntil(raw, (buf) => {
      const p = parseProxyHeader(buf);
      if (p.ok) {
        // A tunnel opens only with the client's first byte after the header.
        if (needPayload && buf.length <= p.header.length) return { ok: false, needMore: true };
        headerBytes = Buffer.from(buf.subarray(0, p.header.length));
        return { ok: true, value: p.header, consumed: p.header.length };
      }
      if (!p.needMore && !opts.requireProxyHeader) return { ok: true, value: null, consumed: 0 };
      return { ok: false, needMore: p.needMore, error: p.needMore ? undefined : p.error };
    });
    const h = r.value;
    opts.observePeer?.(peer, !h ? 'none' : opts.peerHeaders?.accept ? 'signed' : peerTrusted ? 'trusted' : 'untrusted');
    if (h && opts.peerHeaders?.accept) {
      const v = verifyPeerHeader(headerBytes!, opts.peerHeaders.key, peerNonces);
      if (!v.ok) throw new Error(`PROXY header from ${peer} refused on the peer port (${v.error})`);
      return { clientIp: v.client ? plainIp(v.client.ip) : null, local: !v.client, present: true, rest: r.rest };
    }
    if (h && !peerTrusted) throw new Error(`PROXY header from an untrusted peer ${peer}`);
    if (!h && opts.requireProxyHeader) throw new Error('no PROXY header');
    return { clientIp: h?.kind === 'proxied' ? h.sourceIp : null, local: h?.kind === 'local', present: !!h, rest: r.rest };
  }

  const server = createServer({ pauseOnConnect: true }, (raw: Socket) => {
    // Never an unhandled error, whatever happens to the socket later.
    raw.on('error', () => undefined);
    let leave: (() => void) | null = null;
    let handshakeMs = opts.handshakeTimeoutMs ?? 10_000;
    if (mode === 'direct') {
      const here = opts.direct!.allowNew();
      if (!here.ok && opts.tunnel) return tunnel(raw);
      if (!here.ok && opts.direct!.notLocal === 'close') {
        limited('not-local', `gate: direct connection closed: not on PostgreSQL's node (${here.reason})`);
        return closeCleanly(raw);
      }
      // Direct and peer ports only: unfinished handshakes are capped and get a short deadline.
      const hs = opts.direct!.handshakes;
      if (hs) {
        const place = hs.enter(() => raw.destroy());
        if (place.evicted) limited('handshake-cap', `gate: ${hs.max} handshakes are unfinished, the oldest was closed`);
        leave = place.leave;
        raw.once('close', leave);
        handshakeMs = hs.timeoutMs;
      }
    }
    const timer = setTimeout(() => raw.destroy(), handshakeMs);
    handle(raw)
      .catch((err) => {
        // The balancer's TCP health check connects and closes without a byte (or with only a LOCAL PROXY header).
        if (raw.bytesRead > 0 && !quiet.has(raw)) limited('handshake', `gate: closed ${raw.remoteAddress}: ${logName(err?.message ?? err)}`);
        raw.destroy();
      })
      .finally(() => {
        clearTimeout(timer);
        // The startup packet is in (or the connection is gone): the handshake is over.
        leave?.();
      });
  });

  async function handle(raw: Socket): Promise<void> {
    raw.setNoDelay(true);
    // 1. PROXY header, believed only from a configured trusted peer (on the peer port: only a gate's signed header).
    let clientIp: string | null = null;
    let rest: Buffer;
    {
      const r = await readProxyHeader(raw);
      clientIp = r.clientIp;
      rest = r.rest;
      // The balancer's health check with PROXY on: a LOCAL header and nothing more. Not worth a log line.
      if (r.local && !rest.length) quiet.add(raw);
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
    let project: LoadedTlsHost | null = null;
    if (first.value.kind === 'ssl' || first.value.kind === 'direct_tls') {
      // sslnegotiation=direct (libpq 17+): the ClientHello comes first, without an SSLRequest. Its bytes are put back
      // so the TLS socket reads them. Otherwise the client must wait for our 'S' before it starts TLS; bytes it already
      // sent are a protocol error.
      const directTls = first.value.kind === 'direct_tls';
      if (directTls) raw.unshift(first.rest);
      else {
        if (first.rest.length) throw new Error('data after SSLRequest before the answer');
        raw.write('S');
      }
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
      // As PostgreSQL 17: direct negotiation needs ALPN "postgresql", so no other protocol's client is answered.
      if (directTls && secure.alpnProtocol !== 'postgresql') {
        endWith(secure, raw, errorResponse('08P01', 'Direct SSL negotiation requires the ALPN protocol "postgresql".'));
        return;
      }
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
      if (decision.reason === 'address' && opts.addressRules === 'report') {
        limited('would-refuse', `gate: would refuse ${clientIp ?? 'unknown'} -> ${logName(packet.database)} (address rules in report mode; let through)`);
      } else {
        limited('refused', `gate: refused ${clientIp ?? 'unknown'} -> ${logName(packet.database)} (${decision.reason === 'tls' ? 'TLS required' : 'address list'}, ${tls ? 'tls' : 'plain'})`);
        endWith(stream, raw, errorResponse(decision.code, decision.message));
        return;
      }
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
    // 16 bytes with a protocol 3.0 key, up to 268 with a 3.2 one; parseStartupPacket checked the length.
    if (packet.length < 16 || packet.length < packet.readUInt32BE(0)) throw new Error('short CancelRequest');
    const cancel = packet.subarray(0, packet.readUInt32BE(0));
    let target: { host: string; port: number } | { path: string } = opts.upstreamSocket
      ? { path: opts.upstreamSocket }
      : { host: opts.upstreamHost, port: opts.upstreamPort };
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
    const plain = netConnect(target);
    session.finally(() => plain.destroy());
    plain.once('error', () => session.end());
    plain.once('connect', () => {
      if (!session.own(plain)) return;
      plain.write(cancel);
      wire(session, client, plain);
    });
  }

  /**
   * The direct listener: checks, a sign-in slot (bounded by `authTimeoutMs`), a signed-in slot from the first
   * ReadyForQuery, plain TCP to PostgreSQL on this node. A pair that is not the project's gets the gate's own mock
   * SCRAM exchange and never reaches PostgreSQL.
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
      limited('refused', `gate: direct refused ${who} (${why})`);
      endWith(stream, raw, errorResponse(code, message));
    };
    if (!ctx.tls) return refuse('28000', DIRECT_MESSAGES.plaintext, 'plaintext');
    const refusal = directStartupRefusal(ctx.project, packet, deny);
    if (refusal && !refusal.mismatch) return refuse(refusal.code, refusal.message, ctx.project ? 'replication' : 'no project host');
    const project = ctx.project!;
    const valid = !refusal;
    // From here on a valid and an invalid pair get the same answers, so a client cannot tell them apart.
    const rules = opts.rules();
    if (!rules) return refuse('57P03', 'The database gate is starting. Try again in a few seconds.', 'no rules yet');
    // The project's network rules apply here exactly as on the pooled listener (the host names the project).
    const decision = decide(rules, { database: project.database, clientIp: ctx.clientIp, tls: true });
    if (!decision.allow) return refuse(decision.code, decision.message, 'network rules');
    const local = d.allowNew();
    if (!local.ok) return refuse('57P03', DIRECT_MESSAGES.paused, local.reason);
    const room = d.limits.hasRoom(project.projectId, project.team);
    if (!room.ok) return refuse('53300', ROOM_MESSAGES[room.scope], `${room.scope} cap`);
    // Only an address from a trusted PROXY header is a client's own; without one every client shares the node's.
    const signIn = d.limits.admitSignIn({ projectId: project.projectId, team: project.team, address: ctx.clientIp, mock: !valid });
    if (!signIn.ok) return refuse('53300', DIRECT_MESSAGES.busy, `${signIn.scope} cap`);

    // The client side of the session (raw and TLS sockets). PostgreSQL's side outlives it: see `retire`.
    const session = new Session();
    const authMs = d.authTimeoutMs ?? DIRECT_DEFAULTS.authTimeoutMs;
    const authDeadline = setTimeout(() => {
      limited('deadline', `gate: direct ${who} on ${project.host} did not sign in within ${authMs} ms; closed`);
      session.end();
    }, authMs);
    session.finally(() => clearTimeout(authDeadline));

    if (!valid) {
      session.finally(signIn.release);
      if (!session.own(raw) || !session.own(stream)) return;
      limited('mock', `gate: direct ${who} on ${project.host} (not this project's; refused by the gate's mock sign-in)`);
      return runMock(session, stream, raw, leftover, packet, project.host);
    }

    /*
     * Every slot this session holds stands for a PostgreSQL backend, so it is given back only when PostgreSQL has
     * closed the connection, never when the client leaves. A client that leaves (or a reload that ends the session)
     * makes the gate cancel the backend's statement, repeatedly with a backoff, and end its side of the connection;
     * a tenant may catch query_canceled or switch off client_connection_check_interval, so it is this accounting,
     * not the cancel, that holds the caps.
     */
    const held: Array<() => void> = [signIn.release];
    let upClosed = false;
    const releaseAll = () => {
      for (const r of held.splice(0)) r();
    };
    const target = { host: opts.upstreamHost, port: opts.upstreamPort };
    const connectStart = performance.now();
    const up = netConnect(target);
    up.on('error', () => undefined);
    up.setNoDelay(true);
    up.setKeepAlive(true, 30_000);
    raw.setKeepAlive(true, 30_000);
    let connected = false;
    let backendKey: Buffer | null = null;
    let unregister: (() => void) | null = null;
    let cancelTimer: NodeJS.Timeout | null = null;
    let guard: ScramGuard | null = null;
    let scanner: BackendKeyScanner | null = null;
    const connectDeadline = setTimeout(() => up.destroy(new Error('connect timeout')), d.connectTimeoutMs ?? 5_000);
    up.once('close', () => {
      upClosed = true;
      clearTimeout(connectDeadline);
      if (cancelTimer) clearTimeout(cancelTimer);
      unregister?.();
      releaseAll();
      // PostgreSQL's last bytes (an error) are already on their way to the client through the pipe; then it closes.
      if (connected && !session.ended) endWith(stream, raw);
    });
    up.once('error', (err) => {
      if (session.ended || connected) return;
      log(`gate: direct upstream ${target.host}:${target.port} failed for ${who}: ${err.message}`);
      // The client is told; the session ends when it closes, or at the sign-in deadline.
      endWith(stream, raw, errorResponse('08006', DIRECT_MESSAGES.unreachable));
    });

    const retire = () => {
      if (upClosed) return;
      // Not connected yet: no backend has seen a startup.
      if (!connected) return void up.destroy();
      stream.unpipe();
      guard?.unpipe();
      up.unpipe();
      scanner?.unpipe();
      // Whatever PostgreSQL still sends is read and dropped, so it is never stuck writing to the gate.
      up.on('data', () => undefined);
      up.resume();
      // FIN: PostgreSQL sees the client gone at its next read, or at once through client_connection_check_interval.
      up.end();
      const key = backendKey;
      if (!key) return;
      let attempt = 0;
      const cancel = () => {
        cancelTimer = null;
        if (upClosed) return;
        sendCancel(target, key);
        const delay = Math.min(30_000, 1_000 * 2 ** attempt++);
        cancelTimer = setTimeout(cancel, delay);
        cancelTimer.unref?.();
      };
      // An idle backend exits as soon as it reads the FIN; only one that is still busy after a moment is cancelled.
      cancelTimer = setTimeout(() => {
        limited('retire', `gate: direct ${who} on ${project.host}: the client left during a statement; cancelling it until the backend closes`);
        cancel();
      }, 250);
      cancelTimer.unref?.();
    };
    session.finally(retire);
    if (!session.own(raw) || !session.own(stream)) return;

    if (d.sessions) {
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

    up.once('connect', () => {
      connected = true;
      clearTimeout(connectDeadline);
      if (session.ended) return retire();
      // Plain TCP on purpose (see the header): PostgreSQL then offers SCRAM-SHA-256 without channel binding.
      up.write(rebuildStartup(withConnectionCheck(packet, d.connectionCheckMs ?? DIRECT_DEFAULTS.connectionCheckMs)));
      // Each SCRAM message the client sends is checked by the same parser as on the mock path.
      let forwardedAt = 0;
      let firstSeen = false;
      let negotiated: number | null = null;
      const g = new ScramGuard(
        (error) => {
          // Malformed: the gate answers exactly as the mock does, and PostgreSQL never sees the message.
          up.unpipe();
          sc.unpipe();
          if (error) endWith(stream, raw, error);
          else session.end();
        },
        () => (forwardedAt = performance.now()),
      );
      const user = clipName(packet.user);
      const sc = new BackendKeyScanner({
        onKey: (key) => {
          backendKey = key;
          unregister?.();
          unregister = d.cancelKeys.register(key, target);
        },
        onNegotiate: (version) => (negotiated = version),
        onAuth: (code, rest) => {
          if (!firstSeen) {
            firstSeen = true;
            signInTiming.observe('first', performance.now() - connectStart);
            protocolVersions.observe(packet.version, negotiated);
          }
          if (code === 10) g.serverSaid({ kind: 'sasl' });
          else if (code === 11) {
            signInTiming.observe('continue', performance.now() - forwardedAt);
            g.serverSaid({ kind: 'continue', text: rest.toString('utf8') });
          } else {
            if (code === 12) signInTiming.observe('final', performance.now() - forwardedAt);
            g.serverSaid({ kind: 'done' });
          }
        },
        onError: (body) => {
          if (authFailure.learn(body, user)) signInTiming.observe('final', performance.now() - forwardedAt);
          g.serverSaid({ kind: 'done' });
        },
        onReady: () => {
          const slot = d.limits.acquire(project.projectId, project.team);
          if (!slot.ok) {
            log(`gate: direct refused ${who} on ${project.host} after sign-in (${slot.scope} cap)`);
            // The sign-in deadline still closes it if the client does not.
            return errorResponse('53300', ROOM_MESSAGES[slot.scope as 'project' | 'team' | 'total']);
          }
          if (upClosed) slot.release();
          else held.push(slot.release);
          signIn.release();
          clearTimeout(authDeadline);
          log(`gate: direct ${who} on ${project.host}`);
          return null;
        },
      });
      guard = g;
      scanner = sc;
      g.on('error', () => session.end());
      sc.on('error', () => session.end());
      stream.pipe(g).pipe(up);
      up.pipe(sc).pipe(stream);
      if (leftover.length) g.write(leftover);
      stream.resume();
    });
  }

  /**
   * PostgreSQL's mock SCRAM exchange for a pair that is not the project's: the same messages, a salt stable per host
   * and user, answers after the time PostgreSQL takes, and in the end its own 28P01 for the name the client sent.
   * Malformed messages get the very answer the valid path's ScramGuard gives.
   */
  function runMock(session: Session, stream: Duplex, raw: Socket, leftover: Buffer, packet: Extract<StartupPacket, { kind: 'startup' }>, host: string): void {
    const user = clipName(packet.user);
    const reader = new MessageReader();
    let state: 'wait' | 'initial' | 'final' | 'done' = 'wait';
    let gs2 = '';
    let nonce = '';
    let timer: (() => void) | null = null;
    const held: Array<{ type: number; body: Buffer }> = [];
    session.finally(() => timer?.());
    const later = (step: TimingStep, fn: () => void) => {
      timer = preciseDelay(signInTiming.delay(step), () => {
        timer = null;
        if (!session.ended) fn();
      });
    };
    const finish = (bytes: Buffer) => {
      state = 'done';
      stream.off('data', onData);
      endWith(stream, raw, bytes);
    };
    const handle = (m: { type: number; body: Buffer }) => {
      if (state === 'done') return;
      if (m.type === 0x58 /* X */) return session.end();
      if (state === 'wait' || timer) {
        held.push(m);
        return;
      }
      if (state === 'initial') {
        const r = parseSaslInitial(m.type, m.body);
        if (!r.ok) return finish(r.error);
        gs2 = r.gs2;
        const sf = scramMock.serverFirst(r.clientNonce, host, user);
        nonce = sf.nonce;
        state = 'final';
        return later('continue', () => {
          stream.write(authSaslContinue(sf.text));
          drain();
        });
      }
      const r = parseSaslFinal(m.type, m.body, { gs2, nonce });
      if (!r.ok) return finish(r.error);
      state = 'done';
      later('final', () => finish(authFailure.render(user)));
    };
    const drain = () => {
      while (held.length && !timer && state !== 'done') handle(held.shift()!);
    };
    const onData = (chunk: Buffer) => {
      const msgs = reader.push(chunk);
      if (!msgs) return finish(errorResponse('08P01', 'invalid message length'));
      for (const m of msgs) handle(m);
    };
    later('first', () => {
      const v = negotiateProtocol(packet.params, packet.version, protocolVersions.newestMinor);
      stream.write(v ? Buffer.concat([v, authSasl()]) : authSasl());
      state = 'initial';
      drain();
    });
    stream.on('data', onData);
    if (leftover.length) onData(leftover);
    stream.resume();
  }

  /**
   * Connect to the pooler (its unix socket, or loopback TLS), replay the startup, then copy both ways.
   */
  function pipeToUpstream(raw: Socket, client: Duplex, leftover: Buffer, startup: Buffer): void {
    const session = new Session();
    if (!session.own(raw) || !session.own(client)) return;
    // As PgBouncer's tcp_keepalive: a client that vanished (no FIN, no reset) is found and its pooler slot freed.
    raw.setKeepAlive(true, 30_000);
    const deadline = setTimeout(() => {
      log('gate: the pooler did not answer on loopback in time; closed');
      session.end();
    }, 10_000);
    session.finally(() => clearTimeout(deadline));
    const where = opts.upstreamSocket ?? `${opts.upstreamHost}:${opts.upstreamPort}`;
    const plain = netConnect(opts.upstreamSocket ? { path: opts.upstreamSocket } : { host: opts.upstreamHost, port: opts.upstreamPort });
    session.finally(() => plain.destroy());
    plain.once('error', (err) => {
      if (!session.ended) log(`gate: pooler ${where} failed: ${err.message}`);
      session.end();
    });
    plain.once('connect', () => {
      if (session.ended) return plain.destroy();
      if (opts.upstreamSocket) {
        // A socket inside the pod: no second TLS layer (see GateOptions.upstreamSocket).
        clearTimeout(deadline);
        if (!session.own(plain)) return;
        plain.write(leftover.length ? Buffer.concat([startup, leftover]) : startup);
        return wire(session, client, plain);
      }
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

  /**
   * Off PostgreSQL's node: pass the connection on to a gate on it, byte for byte (TLS still encrypted, ending only
   * there). The tunnel owns both sockets: a reset, a FIN or an error on either side closes both, a peer that does not
   * answer is given up, and TCP keepalive finds a client that vanished.
   */
  function tunnel(raw: Socket): void {
    const t = opts.tunnel!;
    const proxyAware = !!opts.peerHeaders && (opts.requireProxyHeader || !!opts.proxyTrustedCidrs?.length);
    // A connection becomes a tunnel only with its first byte (clients always speak first), so idle connections
    // cannot fill the tunnel cap; the ones waiting are bounded in number and time.
    if (waiting >= (t.maxWaiting ?? 1024)) {
      limited('tunnel-waiting', `gate: direct connection closed: ${t.maxWaiting ?? 1024} connections wait for a first byte`);
      return closeCleanly(raw);
    }
    waiting++;
    if (t.stats) t.stats.waiting = waiting;
    let waited = false;
    const stopWaiting = () => {
      if (waited) return;
      waited = true;
      waiting--;
      if (t.stats) t.stats.waiting = waiting;
      clearTimeout(silent);
      raw.off('close', stopWaiting);
    };
    const silent = setTimeout(() => {
      stopWaiting();
      raw.destroy();
    }, t.clientFirstByteMs ?? 2_000);
    raw.once('close', stopWaiting);
    if (!proxyAware) {
      // No PROXY in play (no trusted balancer, no header required): the bytes are passed on unread, as they came.
      raw.once('data', (first: Buffer) => {
        raw.pause();
        stopWaiting();
        openTunnel(raw, first);
      });
      raw.resume();
      return;
    }
    // PROXY in play: the balancer's header is checked here, by the rules of this listener, and the client's address
    // goes on in a header signed for the peer port (which believes nothing else). A connection without a header is
    // passed on unchanged when none is required. The tunnel opens with the client's first byte after the header.
    readProxyHeader(raw, true)
      .then((h) => {
        stopWaiting();
        if (raw.destroyed) return;
        const signed = h.present ? signedPeerHeader(opts.peerHeaders!.key, h.clientIp ? { ip: h.clientIp, port: 0 } : null) : null;
        openTunnel(raw, signed ? Buffer.concat([signed, h.rest]) : h.rest);
      })
      .catch((err) => {
        stopWaiting();
        // A health check (nothing, or only a LOCAL header) closes without a log line.
        if (raw.bytesRead > 0 && !/client closed/.test(String(err?.message))) limited('tunnel-proxy', `gate: direct connection closed before the tunnel: ${logName(err?.message ?? err)}`);
        raw.destroy();
      });
  }

  function openTunnel(raw: Socket, first: Buffer): void {
    const t = opts.tunnel!;
    const count = (n: number) => {
      tunnels += n;
      if (t.stats) t.stats.tunnels = tunnels;
    };
    if (tunnels >= t.max) {
      limited('tunnel-cap', `gate: direct connection closed: ${t.max} tunnels to PostgreSQL's node are open`);
      return closeCleanly(raw);
    }
    const peers = shuffle(t.peers());
    if (!peers.length) {
      limited('no-peer', "gate: direct connection closed: no gate on PostgreSQL's node is known");
      return closeCleanly(raw);
    }
    count(1);
    const session = new Session();
    session.finally(() => count(-1));
    if (!session.own(raw)) return;
    raw.setNoDelay(true);
    raw.setKeepAlive(true, 30_000);
    let next = 0;
    const tryNext = (): void => {
      if (session.ended) return;
      if (next >= peers.length) {
        limited('no-peer', "gate: direct connection closed: no gate on PostgreSQL's node answered");
        return closeCleanly(raw);
      }
      const peer = peers[next++];
      const up = netConnect(peer);
      session.finally(() => up.destroy());
      up.on('error', () => undefined);
      let connected = false;
      const timer = setTimeout(() => up.destroy(), t.connectTimeoutMs ?? 2_000);
      up.once('close', () => {
        clearTimeout(timer);
        if (!connected) tryNext();
      });
      up.once('connect', () => {
        connected = true;
        clearTimeout(timer);
        if (!session.own(up)) return;
        up.setNoDelay(true);
        up.setKeepAlive(true, 30_000);
        const silent = setTimeout(() => {
          limited('peer-silent', `gate: direct tunnel to ${peer.host}:${peer.port} got no answer; closed`);
          session.end();
        }, t.firstByteMs ?? (opts.handshakeTimeoutMs ?? 10_000) + 5_000);
        session.finally(() => clearTimeout(silent));
        up.once('data', () => clearTimeout(silent));
        up.write(first);
        raw.pipe(up);
        up.pipe(raw);
        raw.resume();
      });
    };
    tryNext();
  }

  /** A CancelRequest for `key` (pid and secret) straight to PostgreSQL; bounded, never retried here. */
  function sendCancel(target: { host: string; port: number }, key: Buffer): void {
    const c = netConnect(target);
    const t = setTimeout(() => c.destroy(), 5_000);
    t.unref?.();
    c.on('error', () => c.destroy());
    c.on('close', () => clearTimeout(t));
    c.once('connect', () => c.end(cancelRequest(key)));
    c.resume();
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
 * Close a connection nothing was answered on with a FIN, not a reset: the client's unread bytes are read and dropped,
 * and the socket is destroyed when the client closes, or after a second.
 */
function closeCleanly(raw: Socket): void {
  raw.on('data', () => undefined);
  raw.on('error', () => undefined);
  raw.resume();
  raw.end();
  setTimeout(() => raw.destroy(), 1_000).unref();
}

/** Send a last message and close; the socket is destroyed soon after even if the client never closes its side. */
function endWith(stream: Duplex, raw: Socket, bytes?: Buffer): void {
  if (bytes) stream.end(bytes);
  else stream.end();
  setTimeout(() => raw.destroy(), 2_000).unref();
}

function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** A CancelRequest for `key` (process id and secret, 8 bytes with protocol 3.0, longer with 3.2). */
function cancelRequest(key: Buffer): Buffer {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(8 + key.length, 0);
  b.writeUInt32BE(80877102, 4);
  return Buffer.concat([b, key]);
}

/**
 * The startup with client_connection_check_interval (PostgreSQL 14+) unless the client set one itself, so a backend
 * notices the gate's end of the connection while it runs a statement. 0: unchanged.
 */
export function withConnectionCheck<T extends { params: Record<string, string> }>(packet: T, ms: number): T {
  const name = 'client_connection_check_interval';
  if (!ms || Object.prototype.hasOwnProperty.call(packet.params, name) || (packet.params.options ?? '').includes(name)) return packet;
  return { ...packet, params: { ...packet.params, [name]: String(ms) } };
}

function sslRequest(): Buffer {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(8, 0);
  b.writeUInt32BE(80877103, 4);
  return b;
}

/** The StartupMessage as the client sent it (its protocol version included), rebuilt from its parameters. */
export function rebuildStartup(p: { params: Record<string, string>; version?: number; [other: string]: unknown }): Buffer {
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(p.params)) parts.push(Buffer.from(`${k}\0${v}\0`, 'utf8'));
  parts.push(Buffer.from([0]));
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.writeUInt32BE(p.version ?? PROTOCOL_3, 4);
  return Buffer.concat([head, body]);
}
