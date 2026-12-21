/**
 * A minimal MongoDB wire-protocol server for the security spec: it answers the handshake (OP_QUERY isMaster and
 * OP_MSG hello) as a replica-set primary that announces other members, and a few read commands. It counts every
 * TCP connection it accepts, so a spec can prove a member it announced was never dialled. Named *-spec.ts so the
 * build leaves it out and jest does not run it as a suite.
 */
import { createServer, type AddressInfo, type Server, type Socket } from 'net';
import { BSON, ObjectId } from 'mongodb';

export interface FakeWire {
  port: number;
  /** TCP connections accepted so far. */
  connections: number;
  /** Command names received, in order. */
  commands: string[];
  /** Every command document received, in order (with its `$db`). */
  received: Array<Record<string, unknown>>;
  close(): Promise<void>;
}

export interface FakeWireOptions {
  /** Members this server announces in hello (`hosts`), e.g. ["10.0.0.5:27017"]. */
  announce?: (self: string) => string[];
  setName?: string;
  /** Answer hello as an arbiter. */
  arbiter?: boolean;
  /** `listDatabases` entries; without it the command is refused as unknown. */
  databases?: Array<Record<string, unknown>>;
  /** Refuse `listDatabases` unless it asks for names only (a login whose sizes are refused). */
  namesOnly?: boolean;
}

const OP_REPLY = 1;
const OP_QUERY = 2004;
const OP_MSG = 2013;

function cstringEnd(buf: Buffer, at: number): number {
  const end = buf.indexOf(0, at);
  return end < 0 ? buf.length : end;
}

export async function startFakeWire(opts: FakeWireOptions = {}): Promise<FakeWire> {
  const sockets = new Set<Socket>();
  let nextId = 1;
  const state: FakeWire = { port: 0, connections: 0, commands: [], received: [], close: async () => undefined };
  const electionId = new ObjectId();

  const helloDoc = (): Record<string, unknown> => {
    const self = `127.0.0.1:${state.port}`;
    const members = opts.announce ? opts.announce(self) : [];
    return {
      ismaster: !opts.arbiter,
      isWritablePrimary: !opts.arbiter,
      helloOk: true,
      ...(opts.arbiter ? { arbiterOnly: true, secondary: false } : {}),
      ...(opts.setName
        ? { setName: opts.setName, setVersion: 1, electionId, hosts: [self, ...members], primary: self, me: self }
        : {}),
      maxBsonObjectSize: 16 * 1024 * 1024,
      maxMessageSizeBytes: 48_000_000,
      maxWriteBatchSize: 100_000,
      localTime: new Date(),
      logicalSessionTimeoutMinutes: 30,
      connectionId: nextId++,
      minWireVersion: 0,
      maxWireVersion: 21,
      readOnly: false,
      ok: 1,
    };
  };

  const answer = (cmd: Record<string, unknown>): Record<string, unknown> => {
    const name = Object.keys(cmd)[0] ?? '';
    state.commands.push(name);
    state.received.push(cmd);
    switch (name) {
      case 'listDatabases':
        if (!opts.databases) break;
        if (opts.namesOnly && cmd.nameOnly !== true) return { ok: 0, errmsg: 'not authorized', code: 13, codeName: 'Unauthorized' };
        return {
          databases: cmd.nameOnly === true ? opts.databases.map((d) => ({ name: d.name })) : opts.databases,
          totalSize: 0,
          ok: 1,
        };
      case 'isMaster':
      case 'ismaster':
      case 'hello':
        return helloDoc();
      case 'ping':
      case 'endSessions':
        return { ok: 1 };
      case 'buildInfo':
      case 'buildinfo':
        return { version: '7.0.99', ok: 1 };
      default:
        break;
    }
    return { ok: 0, errmsg: 'not supported by the fake', code: 59, codeName: 'CommandNotFound' };
  };

  const reply = (socket: Socket, responseTo: number, opCode: number, doc: Record<string, unknown>) => {
    const body = Buffer.from(BSON.serialize(doc));
    if (opCode === OP_QUERY) {
      const head = Buffer.alloc(36);
      head.writeInt32LE(36 + body.length, 0);
      head.writeInt32LE(nextId++, 4);
      head.writeInt32LE(responseTo, 8);
      head.writeInt32LE(OP_REPLY, 12);
      head.writeInt32LE(0, 16); // responseFlags
      head.writeBigInt64LE(0n, 20); // cursorID
      head.writeInt32LE(0, 28); // startingFrom
      head.writeInt32LE(1, 32); // numberReturned
      socket.write(Buffer.concat([head, body]));
    } else {
      const head = Buffer.alloc(21);
      head.writeInt32LE(21 + body.length, 0);
      head.writeInt32LE(nextId++, 4);
      head.writeInt32LE(responseTo, 8);
      head.writeInt32LE(OP_MSG, 12);
      head.writeUInt32LE(0, 16); // flagBits
      head.writeUInt8(0, 20); // section kind 0
      socket.write(Buffer.concat([head, body]));
    }
  };

  const server: Server = createServer((socket) => {
    state.connections++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 16) {
        const len = pending.readInt32LE(0);
        if (pending.length < len) return;
        const msg = pending.subarray(0, len);
        pending = pending.subarray(len);
        const requestId = msg.readInt32LE(4);
        const opCode = msg.readInt32LE(12);
        try {
          if (opCode === OP_QUERY) {
            const nameEnd = cstringEnd(msg, 20);
            const docAt = nameEnd + 1 + 8;
            const size = msg.readInt32LE(docAt);
            const cmd = BSON.deserialize(msg.subarray(docAt, docAt + size)) as Record<string, unknown>;
            reply(socket, requestId, OP_QUERY, answer(cmd));
          } else if (opCode === OP_MSG) {
            const kind = msg.readUInt8(20);
            if (kind !== 0) throw new Error('unexpected section');
            const size = msg.readInt32LE(21);
            const cmd = BSON.deserialize(msg.subarray(21, 21 + size)) as Record<string, unknown>;
            reply(socket, requestId, OP_MSG, answer(cmd));
          } else {
            socket.destroy();
          }
        } catch {
          socket.destroy();
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.port = (server.address() as AddressInfo).port;
  state.close = async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return state;
}
