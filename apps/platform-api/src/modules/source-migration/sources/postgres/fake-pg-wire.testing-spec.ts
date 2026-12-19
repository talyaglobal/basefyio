/**
 * A fake PostgreSQL server for the wire-limit specs: speaks just enough of the protocol (sign-in without a password,
 * simple queries) for node-postgres, and lets a test answer a query with anything, including a message that
 * announces 2 GiB or a stream that never ends. Plain TCP by default; with `tls` it answers the SSL request and
 * upgrades (the proof script uses that). Named *-spec.ts so the build leaves it out and jest does not run it.
 */
import { createServer, type Server, type Socket } from 'net';
import { TLSSocket } from 'tls';

export interface FakeConn {
  socket: Socket;
  send(buf: Buffer): boolean;
  /** `types`: a type oid per column (default text, 25; 1009 is text[]). */
  rows(columns: string[], rows: Array<Array<string | null>>, types?: number[]): void;
  complete(tag: string): void;
  ready(status?: 'I' | 'T' | 'E'): void;
}

export type QueryHandler = (sql: string, conn: FakeConn) => void | Promise<void>;
export type SignInHandler = (conn: FakeConn) => boolean | void;

export function msg(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeUInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

/** A message header that announces `length` (body + 4) with no body after it. */
export function header(type: string, length: number): Buffer {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeUInt32BE(length, 1);
  return head;
}

const cstr = (s: string) => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
const i16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
};
const i32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};

export function rowDescription(columns: string[], types: number[] = []): Buffer {
  return msg(
    'T',
    Buffer.concat([
      i16(columns.length),
      ...columns.map((c, i) => Buffer.concat([cstr(c), i32(0), i16(0), i32(types[i] ?? 25), i16(-1), i32(-1), i16(0)])),
    ]),
  );
}

export function dataRow(values: Array<string | null>): Buffer {
  return msg(
    'D',
    Buffer.concat([
      i16(values.length),
      ...values.map((v) => (v === null ? i32(-1) : Buffer.concat([i32(Buffer.byteLength(v)), Buffer.from(v, 'utf8')]))),
    ]),
  );
}

/** The default answers: a snapshot id for the export, an empty command for anything else. */
export const defaultQuery: QueryHandler = (sql, conn) => {
  if (/pg_export_snapshot/.test(sql)) {
    conn.rows(['id'], [['00000003-00000002-1']]);
  } else {
    conn.complete('SET');
  }
  conn.ready();
};

export interface FakePg {
  port: number;
  /** Bytes the server got onto the wire, per connection, once each closed. */
  written: number[];
  close(): Promise<void>;
}

export async function startFakePg(opts: {
  onQuery?: QueryHandler;
  /** Called after the startup message; return true when it took over the answer (no sign-in sent). */
  onSignIn?: SignInHandler;
  tls?: { key: string; cert: string };
}): Promise<FakePg> {
  const written: number[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((raw) => {
    sockets.add(raw);
    raw.on('error', () => undefined);
    raw.on('close', () => sockets.delete(raw));
    let sock: Socket = raw;
    let buf = Buffer.alloc(0);
    let started = false;
    let upgrading = false;
    let parsed = '';
    const conn: FakeConn = {
      get socket() {
        return sock;
      },
      send: (b) => (sock.destroyed ? false : sock.write(b)),
      rows: (columns, rows, types) => {
        conn.send(rowDescription(columns, types));
        for (const r of rows) conn.send(dataRow(r));
        conn.complete(`SELECT ${rows.length}`);
      },
      complete: (tag) => conn.send(msg('C', cstr(tag))),
      ready: (status = 'I') => conn.send(msg('Z', Buffer.from(status, 'latin1'))),
    };
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (!started) {
          if (buf.length < 8) return;
          const len = buf.readUInt32BE(0);
          const code = buf.readUInt32BE(4);
          if (code === 80877103) {
            buf = buf.subarray(8);
            if (opts.tls) {
              upgrading = true;
              raw.removeListener('data', onData);
              raw.write('S', () => {
                const secure = new TLSSocket(raw, { isServer: true, key: opts.tls!.key, cert: opts.tls!.cert });
                secure.on('error', () => undefined);
                sock = secure;
                secure.on('data', onData);
                upgrading = false;
              });
              return;
            }
            raw.write('N');
            continue;
          }
          if (buf.length < len) return;
          buf = buf.subarray(len);
          started = true;
          if (opts.onSignIn?.(conn)) return;
          conn.send(msg('R', i32(0)));
          conn.send(msg('K', Buffer.concat([i32(1), i32(2)])));
          conn.ready();
          continue;
        }
        if (upgrading || buf.length < 5) return;
        const type = String.fromCharCode(buf[0]);
        const len = buf.readUInt32BE(1);
        if (buf.length < len + 1) return;
        const body = buf.subarray(5, len + 1);
        buf = buf.subarray(len + 1);
        if (type === 'X') {
          sock.end();
          return;
        }
        if (type === 'Q') {
          const sql = body.subarray(0, body.length - 1).toString('utf8');
          void (opts.onQuery ?? defaultQuery)(sql, conn);
        }
        // The extended protocol (a query with parameters): Parse, Bind, Describe, Execute, Sync. The handler answers
        // at Execute; its ReadyForQuery waits for the Sync.
        if (type === 'P') {
          const nameEnd = body.indexOf(0);
          parsed = body.subarray(nameEnd + 1, body.indexOf(0, nameEnd + 1)).toString('utf8');
          conn.send(msg('1'));
        }
        if (type === 'B') conn.send(msg('2'));
        if (type === 'E') void (opts.onQuery ?? defaultQuery)(parsed, { ...conn, socket: sock, ready: () => undefined } as FakeConn);
        if (type === 'S') conn.ready();
      }
    };
    raw.on('data', onData);
    raw.on('close', () => written.push(raw.bytesWritten));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    written,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

/** Writes `chunk` again and again (respecting backpressure) until the socket closes or `total` bytes are out. */
export function flood(conn: FakeConn, chunk: Buffer, total = Number.MAX_SAFE_INTEGER): void {
  let sent = 0;
  const pump = () => {
    while (!conn.socket.destroyed && sent < total) {
      sent += chunk.length;
      if (!conn.send(chunk)) {
        conn.socket.once('drain', pump);
        return;
      }
    }
  };
  pump();
}
