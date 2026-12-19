/**
 * A hostile PostgreSQL source cannot make a check or a catalogue read hold unbounded memory or run forever
 * (net/pg-wire-meter.ts): a message that announces more than the message limit ends the connection before its body
 * is buffered, a response larger than the response limit ends it, and a query with no answer ends on our own timer.
 * Driven against a fake server (fake-pg-wire.testing-spec.ts), as the review measured it.
 */
import { SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { PgWireMeter } from '../../net/pg-wire-meter';
import { SourceError } from '../../source';
import { credentialsFromInput } from './postgres-credentials';
import { SUMMARY_SQL, TABLES_SQL } from './postgres-catalog';
import { pgWireLimits, PostgresSession, SOURCE_SENT_TOO_MUCH, type PostgresOpenOptions } from './postgres-source';
import { dataRow, defaultQuery, flood, header, msg, rowDescription, startFakePg, type FakePg } from './fake-pg-wire.testing-spec';
import { LoopbackDialer } from './loopback-dialer.testing-spec';
import { Pool } from 'pg';

const MB = 1024 * 1024;
const LIMITS: PostgresOpenOptions = { connectTimeoutMs: 4000, maxMessageBytes: 1 * MB, maxResponseBytes: 2 * MB, queryTimeoutMs: 600 };
const creds = (port: number) => credentialsFromInput({ host: '127.0.0.1', port, user: 'u', password: 'secret-pw', database: 'd' });
const open = (fake: FakePg, opts: PostgresOpenOptions = LIMITS) => PostgresSession.open(creds(fake.port), new LoopbackDialer(true), opts);
const sameSql = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

describe('PgWireMeter follows the framing across chunks', () => {
  const meter = () => new PgWireMeter({ maxMessageBytes: 100, maxResponseBytes: 300 });

  it('passes ordinary messages split at any byte, and resets the response at ReadyForQuery', () => {
    const m = meter();
    const stream = Buffer.concat([dataRow(['x'.repeat(80)]), msg('C', Buffer.from('SELECT 1\0')), msg('Z', Buffer.from('I'))]);
    for (let round = 0; round < 5; round++) {
      for (const byte of stream) expect(m.feed(Buffer.from([byte]))).toBeNull();
    }
    expect(m.signedIn).toBe(true);
  });

  it('stops at a header that announces more than the message limit, before any body', () => {
    expect(meter().feed(header('D', 0x7ffffff0))).toBe('message');
    const m = meter();
    expect(m.feed(header('D', 0x7ffffff0).subarray(0, 3))).toBeNull();
    expect(m.feed(header('D', 0x7ffffff0).subarray(3))).toBe('message');
  });

  it('stops when one response passes the response limit, and a malformed length', () => {
    const m = meter();
    // 101 bytes each: the third would pass 300, and is refused from its header, before its body arrives.
    expect(m.feed(dataRow(['x'.repeat(90)]))).toBeNull();
    expect(m.feed(dataRow(['x'.repeat(90)]))).toBeNull();
    expect(m.feed(dataRow(['x'.repeat(90)]))).toBe('response');
    expect(meter().feed(header('D', 2))).toBe('protocol');
  });

  it('reads its limits from the environment, with defaults far below a GiB', () => {
    const d = pgWireLimits({}, {});
    expect(d.maxMessageBytes).toBe(8 * MB);
    expect(d.maxResponseBytes).toBe(32 * MB);
    expect(d.queryTimeoutMs).toBe(130_000);
    const e = pgWireLimits({}, { MIGRATION_PG_MAX_MESSAGE_BYTES: '2097152', MIGRATION_PG_MAX_RESPONSE_BYTES: '4194304', MIGRATION_PG_QUERY_TIMEOUT_MS: '5000' });
    expect([e.maxMessageBytes, e.maxResponseBytes, e.queryTimeoutMs]).toEqual([2 * MB, 4 * MB, 5000]);
    const bad = pgWireLimits({}, { MIGRATION_PG_MAX_MESSAGE_BYTES: 'lots', MIGRATION_PG_MAX_RESPONSE_BYTES: '-1', MIGRATION_PG_QUERY_TIMEOUT_MS: '0' });
    expect([bad.maxMessageBytes, bad.maxResponseBytes, bad.queryTimeoutMs]).toEqual([8 * MB, 32 * MB, 130_000]);
  });
});

describe('a hostile source against the PostgreSQL session', () => {
  let fake: FakePg | null = null;
  afterEach(async () => {
    await fake?.close();
    fake = null;
  });

  it('a sign-in message announcing 2 GiB ends the connection at once with the single connect failure', async () => {
    fake = await startFakePg({
      onSignIn: (conn) => {
        conn.send(header('R', 0x7ffffff0));
        flood(conn, Buffer.alloc(64 * 1024, 1));
        return true;
      },
    });
    const started = Date.now();
    const err = await open(fake).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    expect(Date.now() - started).toBeLessThan(2000);
    await new Promise((r) => setTimeout(r, 100));
    // The flood stopped where the socket buffers fill: megabytes, never the hundreds the server offered.
    expect(Math.max(0, ...fake.written)).toBeLessThan(32 * MB);
  });

  it('a row announcing 2 GiB in a catalogue read ends with the plain too-much-data notice', async () => {
    fake = await startFakePg({
      onQuery: (sql, conn) => {
        if (!sameSql(sql, SUMMARY_SQL)) return defaultQuery(sql, conn);
        conn.send(rowDescription(['version_num']));
        conn.send(header('D', 0x7ffffff0));
        flood(conn, Buffer.alloc(64 * 1024, 1));
      },
    });
    const session = await open(fake);
    try {
      const started = Date.now();
      const err = await session.summary().catch((e) => e);
      expect(err).toBeInstanceOf(SourceError);
      expect(err.message).toBe(SOURCE_SENT_TOO_MUCH);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      await session.close();
    }
  });

  it('rows past the response limit end the read; the rows are not kept', async () => {
    fake = await startFakePg({
      onQuery: (sql, conn) => {
        if (!sameSql(sql, TABLES_SQL)) return defaultQuery(sql, conn);
        conn.send(rowDescription(['name', 'kind']));
        const row = dataRow(['t'.repeat(1000), 'r']);
        for (let i = 0; i < 3000; i++) conn.send(row);
        conn.complete('SELECT 3000');
        conn.ready();
      },
    });
    const session = await open(fake);
    try {
      const err = await session.tables().catch((e) => e);
      expect(err).toBeInstanceOf(SourceError);
      expect(err.message).toBe(SOURCE_SENT_TOO_MUCH);
    } finally {
      await session.close();
    }
  });

  it('a source that stops answering a catalogue read is cut off by our own timer', async () => {
    fake = await startFakePg({
      onQuery: (sql, conn) => {
        if (sameSql(sql, TABLES_SQL)) return; // never answers; a server-side statement_timeout is not ours to trust
        return defaultQuery(sql, conn);
      },
    });
    const session = await open(fake);
    try {
      const started = Date.now();
      const err = await Promise.race([session.tables().catch((e) => e), new Promise((r) => setTimeout(() => r('still waiting'), 5000))]);
      expect(err).toBeInstanceOf(SourceError);
      expect((err as SourceError).message).toBe(SOURCE_CONNECT_FAILED);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      await session.close();
    }
  });

  it('the timer follows MIGRATION_PG_QUERY_TIMEOUT_MS when the session is opened with no options', async () => {
    fake = await startFakePg({
      onQuery: (sql, conn) => (sameSql(sql, TABLES_SQL) ? undefined : defaultQuery(sql, conn)),
    });
    const before = process.env.MIGRATION_PG_QUERY_TIMEOUT_MS;
    process.env.MIGRATION_PG_QUERY_TIMEOUT_MS = '1000';
    let session: PostgresSession | null = null;
    try {
      session = await PostgresSession.open(creds(fake.port), new LoopbackDialer(true));
      const started = Date.now();
      const err = await Promise.race([session.tables().catch((e) => e), new Promise((r) => setTimeout(() => r('still waiting'), 4000))]);
      expect(err).toBeInstanceOf(SourceError);
      expect(Date.now() - started).toBeLessThan(2500);
    } finally {
      if (before === undefined) delete process.env.MIGRATION_PG_QUERY_TIMEOUT_MS;
      else process.env.MIGRATION_PG_QUERY_TIMEOUT_MS = before;
      await session?.close();
    }
  });

  it('an ordinary source with answers inside the limits reads as before', async () => {
    fake = await startFakePg({
      onQuery: (sql, conn) => {
        if (!sameSql(sql, TABLES_SQL)) return defaultQuery(sql, conn);
        conn.rows(['name', 'kind', 'rows', 'bytes'], [['a', 'r', '1', '8192'], ['b', 'p', null, null]]);
        conn.ready();
      },
    });
    const session = await open(fake);
    try {
      const tables = await session.tables();
      expect(tables.map((t) => t.name)).toEqual(['a', 'b']);
    } finally {
      await session.close();
    }
  });
});

describe('a client checked out of a bare metered pool', () => {
  let fake: FakePg | null = null;
  afterEach(async () => {
    await fake?.close();
    fake = null;
  });

  it.each([
    ['the meter', { maxMessageBytes: 1024 * 1024, maxResponseBytes: 2 * 1024 * 1024, queryTimeoutMs: 60_000 }],
    ['the timer', { maxMessageBytes: 1024 * 1024, maxResponseBytes: 2 * 1024 * 1024, queryTimeoutMs: 300 }],
  ])('has an error listener of its own, so a stream ended by %s cannot crash the process', async (by, limits) => {
    fake = await startFakePg({
      onQuery: (sql, conn) => {
        if (sql !== 'select big') return defaultQuery(sql, conn);
        if (by === 'the meter') {
          conn.send(rowDescription(['x']));
          conn.send(header('D', 0x7ffffff0));
        }
      },
    });
    const dial = new LoopbackDialer(true);
    // No pool 'error' handler and no client 'error' handler: the caller forgot both.
    const pool = new Pool(dial.pgPoolConfig({ host: '127.0.0.1', port: fake.port, user: 'u', password: 'pw-123456', database: 'd', max: 1 }, {}, pgWireLimits(limits)));
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => uncaught.push(e);
    process.on('uncaughtException', onUncaught);
    try {
      const client = await pool.connect();
      const err = await client.query('select big').catch((e) => e);
      expect(err).toBeInstanceOf(SourceError);
      await new Promise((r) => setTimeout(r, 100));
      expect(uncaught).toEqual([]);
      client.release(true);
    } finally {
      process.removeListener('uncaughtException', onUncaught);
      await pool.end().catch(() => undefined);
    }
  });
});
