import { createServer, connect as netConnect, Server, Socket } from 'net';
import { connect as tlsConnect, createSecureContext, SecureContext, TLSSocket } from 'tls';
import { Duplex } from 'stream';
import { decide, GateRulesFile } from './gate-rules';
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
  /** How long a client may take to send the header and its startup packet. */
  handshakeTimeoutMs?: number;
  log?: (line: string) => void;
}

const MAX_PREAMBLE = 16 * 1024;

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
    // 1. PROXY header.
    let clientIp: string | null = null;
    let rest: Buffer;
    {
      const r = await readUntil(raw, (buf) => {
        const p = parseProxyHeader(buf);
        if (p.ok) return { ok: true, value: p.header, consumed: p.header.length };
        if (!p.needMore && !opts.requireProxyHeader) return { ok: true, value: null, consumed: 0 };
        return { ok: false, needMore: p.needMore, error: p.needMore ? undefined : p.error };
      });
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
      return forwardCancel(raw, first.rest);
    }
    if (first.value.kind === 'direct_tls') {
      // sslnegotiation=direct (PostgreSQL 17+, opt-in) is not supported yet; the default negotiation is.
      throw new Error('direct TLS negotiation is not supported; use the default sslnegotiation=postgres');
    }
    if (first.value.kind === 'ssl') {
      // The client must wait for our answer before it starts TLS; bytes already sent are a protocol error.
      if (first.rest.length) throw new Error('data after SSLRequest before the answer');
      raw.write('S');
      const secure = new TLSSocket(raw, { isServer: true, secureContext: context, ALPNProtocols: ['postgresql'] });
      await new Promise<void>((resolve, reject) => {
        secure.once('secure', resolve);
        secure.once('error', reject);
      });
      stream = secure;
      tls = true;
      first = await readUntil<StartupPacket>(secure, startupParser);
    }
    const packet = first.value;
    if (packet.kind !== 'startup') throw new Error(`unexpected ${packet.kind} packet`);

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

  /** A CancelRequest goes to the pooler in plaintext, exactly as the client sent it. */
  function forwardCancel(raw: Socket, packet: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const plain = netConnect({ host: opts.upstreamHost, port: opts.upstreamPort });
      plain.once('error', reject);
      plain.once('connect', () => {
        plain.write(packet);
        wire(raw, plain);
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

  function wire(a: Duplex, b: Duplex) {
    a.pipe(b);
    b.pipe(a);
    const close = () => {
      a.destroy();
      b.destroy();
    };
    a.on('error', close);
    b.on('error', close);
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
