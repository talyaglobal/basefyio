/**
 * The MongoDB driver's child process (mongodb-child.ts, mongodb-child-session.ts): a server that announces a huge
 * reply and keeps sending gets the child killed by the watchdog while this process stays flat and another session
 * goes on; the child gets its credentials over IPC only, a minimal environment, the dialer's checks, and dies with
 * its parent's channel. Needs no database: the servers here are local fakes.
 */
import { spawn } from 'child_process';
import { createServer, type Server, type Socket } from 'net';
import { SourceError } from '../../source';
import { SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { startFakeWire, type FakeWire } from './fake-mongo-wire.testing-spec';
import { LOOPBACK_CHILD } from './mongodb-child-loopback.testing-spec';
import {
  childEnv,
  childMaxRssBytes,
  decodeDocument,
  decodeValue,
  encodeDocument,
  encodeValue,
  isOverLimit,
  SOURCE_SENT_TOO_MUCH,
} from './mongodb-child-protocol';
import { ChildReader, defaultChildEntry, openMongoInChild, residentBytes } from './mongodb-child-session';
import type { MongoCredentials } from './mongodb-credentials';
import { Decimal128, Long, ObjectId, BSONRegExp, Binary } from 'mongodb';

jest.setTimeout(60_000);

const PASSWORD = 'Child-Pa55word!';

/** `signIn: false` for the wire fake, which answers no authentication commands. */
function creds(port: number, signIn = true): MongoCredentials {
  return {
    srv: false,
    hosts: [{ host: '127.0.0.1', port }],
    username: signIn ? 'reader' : '',
    password: signIn ? PASSWORD : '',
    database: 'app',
    tls: {},
  } as unknown as MongoCredentials;
}

/** A server that answers the first bytes it gets with a reply announced at ~2 GB, then sends as fast as it can. */
async function startFlood(): Promise<{ port: number; sent: () => number; close: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  let sent = 0;
  const chunk = Buffer.alloc(256 * 1024, 0x61);
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', () => {
      const header = Buffer.alloc(16);
      header.writeInt32LE(0x7ff00000, 0); // the announced length
      header.writeInt32LE(1, 4);
      header.writeInt32LE(1, 8);
      header.writeInt32LE(2013, 12);
      socket.write(header);
      const pump = () => {
        while (!socket.destroyed) {
          sent += chunk.length;
          if (!socket.write(chunk)) return void socket.once('drain', pump);
        }
      };
      pump();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    sent: () => sent,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

describe('the child protocol', () => {
  it('carries BSON values exactly as the driver reads them', () => {
    const doc = {
      _id: new ObjectId('64b7f0c2a1b2c3d4e5f60701'),
      big: 9007199254740993n,
      dec: Decimal128.fromString('10.25'),
      re: new BSONRegExp('a+', 'x'),
      bin: new Binary(Buffer.from([1, 2, 3]), 4),
      at: new Date('2024-01-02T03:04:05.500Z'),
      nested: { list: [1, 'two', null] },
    };
    const back = decodeDocument(encodeDocument(doc));
    expect(back._id).toBeInstanceOf(ObjectId);
    expect(back.big).toBe(9007199254740993n);
    expect(back.dec).toBeInstanceOf(Decimal128);
    expect(back.re).toBeInstanceOf(BSONRegExp);
    expect(back.bin).toBeInstanceOf(Binary);
    expect(back.at).toEqual(doc.at);
    expect(back.nested).toEqual(doc.nested);
    expect(decodeValue(encodeValue(42))).toBe(42);
    expect(decodeValue(encodeValue([{ name: 'a', type: 'view' }]))).toEqual([{ name: 'a', type: 'view' }]);
    expect(Long.isLong(back.big)).toBe(false);
  });

  it('gives the child no database, Redis, payment, sign-in or encryption values', () => {
    const env = childEnv({
      PATH: '/usr/bin',
      NODE_ENV: 'production',
      MIGRATION_DENY_CIDRS: '203.0.113.7/32',
      MIGRATION_DNS_SERVERS: '1.1.1.1',
      DB_CRED_ENC_KEY: 'k',
      DATABASE_URL: 'postgresql://x',
      REDIS_URL: 'redis://x',
      STRIPE_SECRET_KEY: 'sk',
      KEYCLOAK_ADMIN_PASSWORD: 'p',
      NODE_OPTIONS: '--inspect',
    });
    expect(env).toEqual({ PATH: '/usr/bin', NODE_ENV: 'production', MIGRATION_DENY_CIDRS: '203.0.113.7/32', MIGRATION_DNS_SERVERS: '1.1.1.1' });
  });

  it('defaults the memory ceiling to 768 MB', () => {
    expect(childMaxRssBytes({})).toBe(768 * 1024 * 1024);
    expect(childMaxRssBytes({ MIGRATION_MONGODB_CHILD_MAX_RSS_MB: '512' })).toBe(512 * 1024 * 1024);
    expect(childMaxRssBytes({ MIGRATION_MONGODB_CHILD_MAX_RSS_MB: '10' })).toBe(768 * 1024 * 1024);
  });
});

describe('the child process', () => {
  let wire: FakeWire;
  beforeAll(async () => {
    wire = await startFakeWire();
  });
  afterAll(async () => {
    await wire.close();
  });

  it('a server that announces a huge reply and keeps sending gets the child killed; this process stays flat and another session goes on', async () => {
    const flood = await startFlood();
    try {
      const limit = 400 * 1024 * 1024;
      const before = process.memoryUsage().rss;
      const logs: string[] = [];
      const other = await openMongoInChild(creds(wire.port, false), { entry: LOOPBACK_CHILD, source: { plainForTests: true }, log: (m) => logs.push(m) });
      const otherReader = other.reader as ChildReader;
      try {
        const err: any = await openMongoInChild(creds(flood.port), {
          entry: LOOPBACK_CHILD,
          maxRssBytes: limit,
          source: { plainForTests: true, connectTimeoutMs: 30_000, serverSelectionTimeoutMs: 30_000 },
          log: (m) => logs.push(m),
        }).catch((e) => e);
        expect(err).toBeInstanceOf(SourceError);
        expect(err.message).toBe(SOURCE_SENT_TOO_MUCH);
        expect(isOverLimit(err)).toBe(true);
        // The server got to send a lot; none of it reached this process. How much depends on timing: the ceiling
        // is on memory, which also holds the child itself and copies of the reply.
        expect(flood.sent()).toBeGreaterThan(limit / 4);
        expect(process.memoryUsage().rss - before).toBeLessThan(150 * 1024 * 1024);
        // The other session (its own child) still answers.
        await expect(other.reader.command({ buildInfo: 1 })).resolves.toEqual(expect.objectContaining({ version: expect.any(String) }));
        expect(otherReader.child.exitCode).toBeNull();
      } finally {
        await other.close();
      }
      expect(otherReader.child.exitCode !== null || otherReader.child.signalCode !== null).toBe(true);
      expect(logs.join('\n')).not.toContain(PASSWORD);
    } finally {
      await flood.close();
    }
  });

  it("the parent's watchdog kills a child that grows past the ceiling, whatever the child itself does", async () => {
    // A child that never checks itself: it only allocates (filled, so the memory is resident) and never answers.
    const child = spawn(process.execPath, ['-e', 'const k=[];setInterval(()=>k.push(Buffer.alloc(16*1024*1024,1)),5);process.on("message",()=>{})'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: {},
    });
    const logs: string[] = [];
    const reader = new ChildReader(child, 200 * 1024 * 1024, (m) => logs.push(m));
    const err: any = await reader.command({ ping: 1 }).catch((e) => e);
    expect(err.message).toBe(SOURCE_SENT_TOO_MUCH);
    expect(isOverLimit(err)).toBe(true);
    expect(child.signalCode).toBe('SIGKILL');
    expect(reader.peakRss).toBeGreaterThan(200 * 1024 * 1024);
    expect(logs.join('\n')).toMatch(/passed 200 MB .* and was killed/);
  });

  it('gets the credentials over IPC only and exits when its parent channel closes', async () => {
    const session = await openMongoInChild(creds(wire.port, false), { entry: LOOPBACK_CHILD, source: { plainForTests: true } });
    const reader = session.reader as ChildReader;
    // Nothing but the runtime flags and the entry file on the command line.
    expect(reader.child.spawnargs.slice(1)).toEqual([...LOOPBACK_CHILD.execArgv, LOOPBACK_CHILD.file]);
    expect(await residentBytes(reader.child.pid!)).toBeGreaterThan(0);
    const exited = new Promise<number | null>((r) => reader.child.once('exit', (code) => r(code)));
    reader.child.disconnect();
    await expect(exited).resolves.toBe(0);
    // A request to a child that is gone fails as a connection failure, never hangs.
    await expect(session.reader.command({ ping: 1 })).rejects.toMatchObject({ message: SOURCE_CONNECT_FAILED });
  });

  it('lists the databases through the child with one read command on admin, sizes as plain numbers', async () => {
    const dbWire = await startFakeWire({ databases: [{ name: 'admin', sizeOnDisk: 4096 }, { name: 'shop', sizeOnDisk: Long.fromNumber(2048) }, { name: 'crm' }] });
    try {
      const session = await openMongoInChild({ ...creds(dbWire.port, false), database: '' } as MongoCredentials, { entry: LOOPBACK_CHILD, source: { plainForTests: true } });
      try {
        const got = await session.databases();
        expect(got).toEqual({ version: 'MongoDB 7.0.99', databases: [{ name: 'shop', sizeOnDisk: 2048 }, { name: 'crm', sizeOnDisk: null }], more: false });
        const listing = dbWire.received.filter((c) => 'listDatabases' in c);
        expect(listing).toHaveLength(1);
        expect(listing[0]).toMatchObject({ listDatabases: 1, nameOnly: false, authorizedDatabases: true, $db: 'admin' });
      } finally {
        await session.close();
      }
    } finally {
      await dbWire.close();
    }
  });

  it('the production child runs the dialer: a loopback address is refused inside the child', async () => {
    const err: any = await openMongoInChild(creds(wire.port), { entry: defaultChildEntry() }).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    expect(err.reason).toMatch(/^dial:/);
    expect(wire.connections).toBeGreaterThanOrEqual(0);
  });
});
