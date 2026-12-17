import { createServer, connect as netConnect, Server, Socket } from 'net';
import { connect as tlsConnect, createSecureContext, SecureContext, TLSSocket } from 'tls';
import { Duplex } from 'stream';
import { ipInAny } from '../cidr';
import { decide, GateRulesFile } from './gate-rules';
import { BackendKeyScanner, CancelKeyRegistry, DirectLimits } from './gate-direct';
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
 * TLS and a known project host are required, the database must be the project's, the user one of its login
 * roles, replication is refused, and the per-project and total caps apply.
 */

export interface GateOptions {
  listenPort: number;
  listenHost?: string;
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
   * Peers whose PROXY header is believed (the balancer's or the nodes' addresses). Unset: any peer, as before. A
   * header from any other peer is refused, so a client that reaches the gate without the balancer cannot name
   * its own address.
   */
  proxyTrustedCidrs?: string[];
  /** Per-project server certificates by SNI (gate-tls.json); null or unset: the shared certificate only. */
  tls?: () => GateTlsState | null;
  /** `pooled` (default): to the pooler over loopback TLS. `direct`: to PostgreSQL, project hosts only. */
  mode?: 'pooled' | 'direct';
  /** Required with `mode: 'direct'`. */
  direct?: DirectOptions;
  /** How long a client may take to send the header and its startup packet. */
  handshakeTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface DirectOptions {
  limits: DirectLimits;
  cancelKeys: CancelKeyRegistry;
  /** Whether a new direct session may open now (PostgreSQL on this node); checked per connection. */
  allowNew: () => { ok: true } | { ok: false; reason: string };
  /** How long to wait for PostgreSQL to accept the TCP connection. */
  connectTimeoutMs?: number;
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
  unreachable: 'The database is not reachable right now. Try again shortly.',
} as const;

/** A `replication` startup parameter that asks for a replication connection (anything but a false value). */
export function wantsReplication(params: Record<string, string>): boolean {
  if (!Object.prototype.hasOwnProperty.call(params, 'replication')) return false;
  return !['false', 'off', 'no', '0'].includes(String(params.replication).trim().toLowerCase());
}

/**
 * The direct listener's checks on a startup packet that arrived over TLS. Pure, for the unit tests; the
 * caller applies the network rules and the caps after it.
 */
export function directStartupRefusal(
  project: Pick<LoadedTlsHost, 'database' | 'roles'> | null,
  packet: { database: string; user: string; params: Record<string, string> },
): { code: string; message: string } | null {
  if (!project) return { code: '28000', message: DIRECT_MESSAGES.unknownHost };
  if (wantsReplication(packet.params)) return { code: '28000', message: DIRECT_MESSAGES.replication };
  if (packet.database !== project.database || !project.roles.has(packet.user)) return { code: '28000', message: DIRECT_MESSAGES.mismatch };
  return null;
}

/** `::ffff:a.b.c.d` as the IPv4 address it is. */
function plainIp(addr: string | undefined): string | null {
  if (!addr) return null;
  return addr.startsWith('::ffff:') && addr.includes('.') ? addr.slice(7) : addr;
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
  if (mode === 'direct' && !opts.direct) throw new Error('the direct listener needs its limits, cancel keys and node check');

  const server = createServer({ pauseOnConnect: true }, (raw: Socket) => {
    const timer = setTimeout(() => raw.destroy(), opts.handshakeTimeoutMs ?? 10_000);
    handle(raw)
      .catch((err) => {
        // The balancer's TCP health check connects and closes without a byte: not worth a log line.
        if (raw.bytesRead > 0) log(`gate: closed ${raw.remoteAddress}: ${err?.message ?? err}`);
        raw.destroy();
      })
      .finally(() => clearTimeout(timer));
  });

  async function handle(raw: Socket): Promise<void> {
    raw.setNoDelay(true);
    // 1. PROXY header.
    let clientIp: string | null = null;
    let rest: Buffer;
    {
      const peer = plainIp(raw.remoteAddress);
      const peerTrusted = !opts.proxyTrustedCidrs?.length || ipInAny(peer, opts.proxyTrustedCidrs);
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
      return routeCancel(raw, first.rest);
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
      await new Promise<void>((resolve, reject) => {
        secure.once('secure', resolve);
        secure.once('error', reject);
      });
      stream = secure;
      tls = true;
      project = tlsState?.lookup((secure as any).servername) ?? null;
      first = await readUntil<StartupPacket>(secure, startupParser);
      // PostgreSQL 17's libpq sends its CancelRequest inside TLS when sslmode asks for it.
      if (first.value.kind === 'cancel') return routeCancel(secure, first.rest);
    }
    const packet = first.value;
    if (packet.kind !== 'startup') throw new Error(`unexpected ${packet.kind} packet`);

    if (mode === 'direct') return handleDirect(stream, raw, first.rest, packet, { tls, project, clientIp });

    // A project host is for that project's database only (the pooled listener's one addition).
    if (project && packet.database !== project.database) {
      log(`gate: refused ${clientIp ?? 'unknown'} -> ${packet.database} on ${project.host} (another database)`);
      stream.end(errorResponse('28000', DIRECT_MESSAGES.mismatch));
      return;
    }

    // 3. Decide.
    const rules = opts.rules();
    if (!rules) {
      // No rules loaded yet: fail closed, the client retries.
      stream.end(errorResponse('57P03', 'The database gate is starting. Try again in a few seconds.'));
      return;
    }
    const decision = decide(rules, { database: packet.database, clientIp, tls });
    if (!decision.allow) {
      log(`gate: refused ${clientIp ?? 'unknown'} -> ${packet.database} (${tls ? 'tls' : 'plain'})`);
      stream.end(errorResponse(decision.code, decision.message));
      return;
    }

    // 4. Replay the startup to the pooler and join the streams.
    const startupBytes = rebuildStartup(packet);
    await pipeToUpstream(stream, first.rest, startupBytes);
  }

  /**
   * A CancelRequest goes upstream in plaintext, exactly as the client sent it: to the pooler on the pooled
   * listener; on the direct listener to the PostgreSQL of the session that owns the key, and nowhere when this
   * gate has not seen the key.
   */
  function routeCancel(client: Duplex, packet: Buffer): Promise<void> {
    if (packet.length < 16) throw new Error('short CancelRequest');
    const cancel = packet.subarray(0, 16);
    let target = { host: opts.upstreamHost, port: opts.upstreamPort };
    if (mode === 'direct') {
      const known = opts.direct!.cancelKeys.lookup(cancel);
      if (!known) {
        log('gate: cancel request for a session this gate does not know; dropped');
        client.end();
        return Promise.resolve();
      }
      target = known;
    }
    return new Promise((resolve, reject) => {
      const plain = netConnect({ host: target.host, port: target.port });
      plain.once('error', reject);
      plain.once('connect', () => {
        plain.write(cancel);
        wire(client, plain);
        resolve();
      });
    });
  }

  /** The direct listener: checks, a slot under the caps, then plain TCP to PostgreSQL on this node. */
  async function handleDirect(
    stream: Duplex,
    raw: Socket,
    leftover: Buffer,
    packet: Extract<StartupPacket, { kind: 'startup' }>,
    ctx: { tls: boolean; project: LoadedTlsHost | null; clientIp: string | null },
  ): Promise<void> {
    const d = opts.direct!;
    const who = `${ctx.clientIp ?? 'unknown'} -> ${packet.user}@${packet.database}`;
    const refuse = (code: string, message: string, why: string) => {
      log(`gate: direct refused ${who} (${why})`);
      stream.end(errorResponse(code, message));
    };
    if (!ctx.tls) return refuse('28000', DIRECT_MESSAGES.plaintext, 'plaintext');
    const refusal = directStartupRefusal(ctx.project, packet);
    if (refusal) return refuse(refusal.code, refusal.message, ctx.project ? `not this project's database or role` : 'no project host');
    const project = ctx.project!;
    const rules = opts.rules();
    if (!rules) return refuse('57P03', 'The database gate is starting. Try again in a few seconds.', 'no rules yet');
    // The project's network rules apply here exactly as on the pooled listener.
    const decision = decide(rules, { database: packet.database, clientIp: ctx.clientIp, tls: true });
    if (!decision.allow) return refuse(decision.code, decision.message, 'network rules');
    const local = d.allowNew();
    if (!local.ok) return refuse('57P03', DIRECT_MESSAGES.paused, local.reason);
    const slot = d.limits.acquire(project.projectId);
    if (!slot.ok) {
      return refuse('53300', slot.scope === 'project' ? DIRECT_MESSAGES.projectFull : DIRECT_MESSAGES.totalFull, `${slot.scope} cap`);
    }

    // From here on the slot is released exactly once, whichever side ends the session and however.
    let unregister: (() => void) | null = null;
    const cleanup = () => {
      slot.release();
      unregister?.();
      unregister = null;
    };
    raw.once('close', cleanup);
    stream.once('close', cleanup);

    const target = { host: opts.upstreamHost, port: opts.upstreamPort };
    const up = netConnect(target);
    up.once('close', cleanup);
    up.setNoDelay(true);
    up.setKeepAlive(true, 30_000);
    raw.setKeepAlive(true, 30_000);
    up.setTimeout(d.connectTimeoutMs ?? 5_000, () => up.destroy(new Error('connect timeout')));
    let connected = false;
    await new Promise<void>((resolve) => {
      up.once('error', (err) => {
        cleanup();
        if (connected) return; // Mid-session: wire() closes both sides.
        log(`gate: direct upstream ${target.host}:${target.port} failed for ${who}: ${err.message}`);
        if (!stream.destroyed) stream.end(errorResponse('08006', DIRECT_MESSAGES.unreachable));
        resolve();
      });
      up.once('connect', () => {
        connected = true;
        up.setTimeout(0);
        // Plain TCP on purpose (see the header): PostgreSQL then offers SCRAM-SHA-256 without channel binding.
        up.write(rebuildStartup(packet));
        if (leftover.length) up.write(leftover);
        const scanner = new BackendKeyScanner((key) => {
          unregister?.();
          unregister = d.cancelKeys.register(key, target);
        });
        wire(stream, up, scanner);
        log(`gate: direct ${who} on ${project.host}`);
        resolve();
      });
    });
  }

  /** Connect to the pooler over loopback TLS, replay the startup, then copy both ways. */
  function pipeToUpstream(client: Duplex, leftover: Buffer, startup: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const plain = netConnect({ host: opts.upstreamHost, port: opts.upstreamPort });
      plain.once('error', reject);
      plain.once('connect', () => {
        plain.write(sslRequest());
        plain.once('data', (b: Buffer) => {
          if (b.length !== 1 || b[0] !== 0x53) return reject(new Error('the pooler refused TLS on loopback'));
          // Loopback to the pod's own pooler with its own certificate: the channel never leaves the pod.
          const up = tlsConnect({ socket: plain, rejectUnauthorized: false });
          up.once('secureConnect', () => {
            up.write(startup);
            if (leftover.length) up.write(leftover);
            wire(client, up);
            resolve();
          });
          up.once('error', reject);
        });
      });
    });
  }

  /** Copy both ways; `fromB`, when given, sits between b and a. Either side closing closes the other. */
  function wire(a: Duplex, b: Duplex, fromB?: Duplex) {
    a.pipe(b);
    if (fromB) b.pipe(fromB).pipe(a);
    else b.pipe(a);
    const close = () => {
      a.destroy();
      b.destroy();
      fromB?.destroy();
    };
    a.on('error', close);
    b.on('error', close);
    fromB?.on('error', close);
    a.on('close', close);
    b.on('close', close);
    a.resume();
  }

  server.listen(opts.listenPort, opts.listenHost ?? '0.0.0.0');
  return server;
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
