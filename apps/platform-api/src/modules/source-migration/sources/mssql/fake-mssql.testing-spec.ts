import { createServer, type Server, type Socket } from 'net';
import { SafeDialer } from '../../net/safe-dial';

/**
 * Test helpers for the SQL Server source (not a spec itself): a dialer that may reach 127.0.0.1, and a fake server
 * that speaks just enough TDS to answer the pre-login (no TLS, no login), so the checks before sign-in can be
 * exercised without a SQL Server.
 */

/** The safe dialer, except that 127.0.0.1 (the fake server) counts as public. Every other rule still holds. */
export class MssqlLoopbackDialer extends SafeDialer {
  checks = 0;

  constructor() {
    super({ denyCidrs: '', warn: () => undefined, resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
  }

  isAllowedAddress(address: string): boolean {
    const bare = String(address).replace(/^\[|\]$/g, '');
    return bare === '127.0.0.1' || super.isAllowedAddress(address);
  }

  async check(host: string, port: number) {
    this.checks++;
    return super.check(host, port);
  }
}

/** TDS packet types. */
export const TDS = { TABULAR_RESULT: 0x04, LOGIN7: 0x10, PRELOGIN: 0x12 } as const;

/** One TDS packet: type, status (0x01 = last of the message), length, spid, packet id, window. */
function packet(type: number, payload: Buffer, last = true): Buffer {
  const header = Buffer.from([type, last ? 0x01 : 0x00, 0, 0, 0, 0, 1, 0]);
  header.writeUInt16BE(header.length + payload.length, 2);
  return Buffer.concat([header, payload]);
}

/** A PRELOGIN answer: VERSION 15.0.2000, ENCRYPTION `encryption` (0 off, 1 on, 2 not supported, 3 required). */
export function preloginAnswer(encryption: number): Buffer {
  const options = Buffer.from([0x00, 0x00, 11, 0x00, 6, 0x01, 0x00, 17, 0x00, 1, 0xff]);
  const data = Buffer.from([0x0f, 0x00, 0x07, 0xd0, 0x00, 0x00, encryption]);
  return packet(TDS.TABULAR_RESULT, Buffer.concat([options, data]));
}

export interface FakeTds {
  port: number;
  /** Packet types received from the client, in order (the first byte of each packet header). */
  packets: number[];
  /** Every byte the client sent. */
  received: () => Buffer;
  close(): Promise<void>;
}

export interface FakeTdsOptions {
  /** The ENCRYPTION byte of the pre-login answer (default 2: not supported). */
  encryption?: number;
  /** Instead of a pre-login answer, send this many bytes of one never-ending message. */
  flood?: number;
  /** Answer nothing at all. */
  silent?: boolean;
}

export async function startFakeTds(opts: FakeTdsOptions = {}): Promise<FakeTds> {
  const packets: number[] = [];
  const chunks: Buffer[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    let buffered = Buffer.alloc(0);
    let answered = false;
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 8) {
        const length = buffered.readUInt16BE(2);
        if (length < 8 || buffered.length < length) break;
        packets.push(buffered[0]);
        buffered = buffered.subarray(length);
      }
      if (answered || opts.silent) return;
      answered = true;
      if (opts.flood) {
        const part = Buffer.alloc(4088, 0x41);
        let sent = 0;
        const pump = () => {
          while (sent < opts.flood! && !socket.destroyed) {
            sent += part.length;
            if (!socket.write(packet(TDS.TABULAR_RESULT, part, false))) return void socket.once('drain', pump);
          }
        };
        pump();
        return;
      }
      socket.write(preloginAnswer(opts.encryption ?? 2));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    packets,
    received: () => Buffer.concat(chunks),
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
