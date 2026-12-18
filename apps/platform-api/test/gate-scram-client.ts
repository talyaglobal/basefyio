/**
 * A raw SCRAM-SHA-256 client for the gate specs: it records every server message with its arrival time, so a
 * spec can compare what a refused pair and a wrong password look like on the wire. Not part of the build.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'crypto';
import { connect as netConnect, Socket } from 'net';
import { connect as tlsConnect, TLSSocket } from 'tls';

export interface WireMessage {
  type: string;
  body: Buffer;
  /** Milliseconds since the client's previous message was sent. */
  afterMs: number;
}

export type ScramVariant = 'ok' | 'badmech' | 'cb' | 'badnonce' | 'garbage1' | 'garbage2' | 'silent-after-first' | 'notp' | 'terminate';

export interface ScramRun {
  messages: WireMessage[];
  closed: boolean;
}

const frame = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'ascii');
  head.writeUInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};

export function startupPacket(params: Record<string, string>, version = 196608): Buffer {
  const body = Buffer.concat([...Object.entries(params).map(([k, v]) => Buffer.from(`${k}\0${v}\0`)), Buffer.from([0])]);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.writeUInt32BE(version, 4);
  return Buffer.concat([head, body]);
}

/** SSLRequest, TLS with SNI, then the startup; resolves with the TLS socket. */
export function tlsTo(port: number, servername: string, ca?: string, host = '127.0.0.1'): Promise<{ t: TLSSocket; raw: Socket }> {
  return new Promise((resolve, reject) => {
    const raw = netConnect({ host, port }, () => raw.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])));
    raw.once('data', (b) => {
      if (b.toString() !== 'S') return reject(new Error(`answer ${b.toString()}`));
      const t = tlsConnect({ socket: raw, servername, ca, rejectUnauthorized: !!ca, ...(ca ? {} : { checkServerIdentity: () => undefined }) }, () =>
        resolve({ t, raw }),
      );
      t.once('error', reject);
    });
    raw.once('error', reject);
  });
}

/** Parse the fields of an ErrorResponse body into `X=value` strings. */
export function errorFields(body: Buffer): string[] {
  return body
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((f) => `${f[0]}=${f.slice(1)}`);
}

/**
 * Runs one sign-in over an already open stream (TLS to the gate, or plain to PostgreSQL) and records the server's
 * messages until it closes or `timeoutMs` passes.
 */
export function scramExchange(
  s: Socket | TLSSocket,
  opts: { user: string; database: string; password: string; variant?: ScramVariant; params?: Record<string, string>; timeoutMs?: number; version?: number },
): Promise<ScramRun> {
  const variant = opts.variant ?? 'ok';
  return new Promise((resolve) => {
    const messages: WireMessage[] = [];
    let buf = Buffer.alloc(0);
    let sentAt = process.hrtime.bigint();
    const send = (b: Buffer) => {
      s.write(b);
      sentAt = process.hrtime.bigint();
    };
    const clientNonce = randomBytes(18).toString('base64');
    const bare = `n=,r=${clientNonce}`;
    let finished = false;
    const finish = (closed: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      s.destroy();
      resolve({ messages, closed });
    };
    const timer = setTimeout(() => finish(false), opts.timeoutMs ?? 5_000);
    s.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 5 && buf.length >= 1 + buf.readUInt32BE(1)) {
        const type = String.fromCharCode(buf[0]);
        const len = buf.readUInt32BE(1);
        const body = Buffer.from(buf.subarray(5, 1 + len));
        buf = buf.subarray(1 + len);
        messages.push({ type, body, afterMs: Number(process.hrtime.bigint() - sentAt) / 1e6 });
        if (type !== 'R') continue;
        const code = body.readUInt32BE(0);
        if (code === 10) {
          if (variant === 'terminate') {
            send(frame('X', Buffer.alloc(0)));
            continue;
          }
          if (variant === 'notp') {
            send(frame('Q', Buffer.from('select 1\0')));
            continue;
          }
          const mech = variant === 'badmech' ? 'SCRAM-SHA-1' : 'SCRAM-SHA-256';
          const gs2 = variant === 'cb' ? 'p=tls-server-end-point,,' : 'n,,';
          const first = Buffer.from(variant === 'garbage1' ? 'xyz' : gs2 + bare);
          const l = Buffer.alloc(4);
          l.writeInt32BE(first.length);
          send(frame('p', Buffer.concat([Buffer.from(`${mech}\0`), l, first])));
        } else if (code === 11) {
          if (variant === 'silent-after-first') continue;
          const serverFirst = body.subarray(4).toString();
          const attrs = Object.fromEntries(serverFirst.split(',').map((x) => [x[0], x.slice(2)]));
          const salted = pbkdf2Sync(opts.password, Buffer.from(attrs.s, 'base64'), Number(attrs.i), 32, 'sha256');
          const clientKey = createHmac('sha256', salted).update('Client Key').digest();
          const storedKey = createHash('sha256').update(clientKey).digest();
          const nonce = variant === 'badnonce' ? `${attrs.r}x` : attrs.r;
          const withoutProof = `c=biws,r=${nonce}`;
          const sig = createHmac('sha256', storedKey).update(`${bare},${serverFirst},${withoutProof}`).digest();
          const proof = Buffer.from(clientKey.map((b, i) => b ^ sig[i])).toString('base64');
          send(frame('p', Buffer.from(variant === 'garbage2' ? 'c=biws,zzz' : `${withoutProof},p=${proof}`)));
        }
      }
    });
    s.on('close', () => finish(true));
    s.on('error', () => undefined);
    send(startupPacket({ user: opts.user, database: opts.database, ...(opts.params ?? {}) }, opts.version));
  });
}

/** The parts of a SCRAM server-first-message. */
export function serverFirst(m: WireMessage): { r: string; s: string; i: string } {
  return Object.fromEntries(
    m.body
      .subarray(4)
      .toString()
      .split(',')
      .map((x) => [x[0], x.slice(2)]),
  ) as any;
}
