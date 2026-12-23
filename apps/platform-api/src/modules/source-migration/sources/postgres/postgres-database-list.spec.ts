/**
 * A validate without a database (database-list.ts): the PostgreSQL listing connects through the safe dialer to a
 * maintenance database, makes the session read only and sends two catalogue reads, nothing else. Driven against a
 * fake server (fake-pg-wire.testing-spec.ts).
 */
import { SafeDialer } from '../../net/safe-dial';
import { SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { SourceError } from '../../source';
import { MAX_LISTED_DATABASES } from '../../database-list';
import { credentialsFromInput } from './postgres-credentials';
import { DATABASE_NAMES_SQL, DATABASES_SQL, MAINTENANCE_DATABASES, VERSION_SQL } from './postgres-catalog';
import { listPostgresDatabases, POSTGRES_ERROR_MESSAGES } from './postgres-source';
import { defaultQuery, msg, startFakePg, type FakeConn, type FakePg } from './fake-pg-wire.testing-spec';
import { LoopbackDialer } from './loopback-dialer.testing-spec';

const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
const PASSWORD = 'pw-123456';

function errorResponse(severity: string, sqlState: string, text: string): Buffer {
  const field = (t: string, v: string) => Buffer.concat([Buffer.from(t, 'latin1'), Buffer.from(v, 'utf8'), Buffer.from([0])]);
  return msg('E', Buffer.concat([field('S', severity), field('C', sqlState), field('M', text), Buffer.from([0])]));
}

/** A refused sign-in, as a server sends it: a FATAL error, then the connection ends. */
function refuse(conn: FakeConn, sqlState: string, text: string): void {
  conn.send(errorResponse('FATAL', sqlState, text));
  conn.socket.end();
}

interface Run {
  fake: FakePg;
  queries: string[];
  signIns: number;
}

async function fakeServer(opts: { answers?: Array<[string, (conn: FakeConn) => void]>; signIn?: (n: number, conn: FakeConn) => boolean }): Promise<Run> {
  const run: Run = { fake: null as unknown as FakePg, queries: [], signIns: 0 };
  run.fake = await startFakePg({
    onSignIn: (conn) => {
      run.signIns++;
      return opts.signIn?.(run.signIns, conn) ?? false;
    },
    onQuery: (sql, conn) => {
      run.queries.push(sql);
      const hit = (opts.answers ?? []).find(([q]) => same(sql, q));
      if (!hit) return defaultQuery(sql, conn);
      hit[1](conn);
      conn.ready();
    },
  });
  return run;
}

const version = (c: FakeConn) => c.rows(['version_num', 'version'], [['160004', '16.4 (Debian 16.4-1.pgdg120+1)']]);
const creds = (port: number) => credentialsFromInput({ host: '127.0.0.1', port, user: 'reader', password: PASSWORD }, { allowNoDatabase: true });

describe('the database list queries', () => {
  it('list only databases a person can migrate: connectable, not templates, CONNECT granted, one row past the cap', () => {
    for (const sql of [DATABASES_SQL, DATABASE_NAMES_SQL]) {
      expect(sql).toMatch(/where d\.datallowconn and not d\.datistemplate/);
      expect(sql).toMatch(/has_database_privilege\(d\.oid, 'CONNECT'\)/);
      expect(sql).toMatch(new RegExp(`limit ${MAX_LISTED_DATABASES + 1}\\s*$`));
      expect(sql.trim()).toMatch(/^select\b/i);
    }
    expect(DATABASES_SQL).toMatch(/pg_database_size\(d\.oid\)/);
    expect(VERSION_SQL.trim()).toMatch(/^select current_setting\('server_version_num'\)/);
    expect(MAINTENANCE_DATABASES).toEqual(['postgres', 'template1']);
  });
});

describe('listPostgresDatabases', () => {
  let run: Run | null = null;
  afterEach(async () => {
    await run?.fake.close();
    run = null;
  });

  it('goes through the dialer, sends only the read-only setting and two reads, and caps the list', async () => {
    const rows = Array.from({ length: MAX_LISTED_DATABASES + 1 }, (_, i) => [`db${String(i).padStart(3, '0')}`, String(i * 1024)]);
    run = await fakeServer({ answers: [[VERSION_SQL, version], [DATABASES_SQL, (c) => c.rows(['name', 'bytes'], rows)]] });
    const dial = new LoopbackDialer(true);
    const got = await listPostgresDatabases(creds(run.fake.port), dial, { connectTimeoutMs: 3000 });
    expect(dial.checks).toBeGreaterThanOrEqual(1);
    expect(run.queries.map((q) => q.replace(/\s+/g, ' ').trim())).toEqual([
      'set default_transaction_read_only = on',
      VERSION_SQL.replace(/\s+/g, ' ').trim(),
      DATABASES_SQL.replace(/\s+/g, ' ').trim(),
    ]);
    expect(got).toMatchObject({ version: 'PostgreSQL 16.4', versionNum: 160004, major: 16, more: true });
    expect(got.rows).toHaveLength(MAX_LISTED_DATABASES);
    expect(got.rows[1]).toEqual({ name: 'db001', bytes: '1024' });
  });

  it('a server without `postgres` is listed from template1; a refused password is not tried twice', async () => {
    run = await fakeServer({
      signIn: (n, conn) => {
        if (n === 1) {
          refuse(conn, '3D000', 'database "postgres" does not exist');
          return true;
        }
        return false;
      },
      answers: [[VERSION_SQL, version], [DATABASES_SQL, (c) => c.rows(['name', 'bytes'], [['shop', '10']])]],
    });
    const got = await listPostgresDatabases(creds(run.fake.port), new LoopbackDialer(true), { connectTimeoutMs: 3000 });
    expect(run.signIns).toBe(2);
    expect(got.rows).toEqual([{ name: 'shop', bytes: '10' }]);
    await run.fake.close();

    run = await fakeServer({
      signIn: (_n, conn) => {
        refuse(conn, '28P01', `password authentication failed for user "reader" (${PASSWORD})`);
        return true;
      },
    });
    const err = await listPostgresDatabases(creds(run.fake.port), new LoopbackDialer(true), { connectTimeoutMs: 3000 }).catch((e) => e);
    expect(run.signIns).toBe(1);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe(POSTGRES_ERROR_MESSAGES.auth_failed);
    expect(err.message).not.toContain(PASSWORD);
  });

  it('a size the server cannot read leaves the names', async () => {
    run = await fakeServer({
      answers: [
        [VERSION_SQL, version],
        [DATABASES_SQL, (c) => c.send(errorResponse('ERROR', '3D000', 'database with OID 123 does not exist'))],
        [DATABASE_NAMES_SQL, (c) => c.rows(['name'], [['shop']])],
      ],
    });
    const got = await listPostgresDatabases(creds(run.fake.port), new LoopbackDialer(true), { connectTimeoutMs: 3000 });
    expect(got.rows).toEqual([{ name: 'shop' }]);
    expect(run.queries.map((q) => q.trim().split(/\s+/).slice(0, 4).join(' '))).toEqual([
      'set default_transaction_read_only = on',
      "select current_setting('server_version_num')::int as version_num,",
      'select d.datname as name,',
      'select d.datname as name',
    ]);
  });

  it('never dials an address the dialer refuses', async () => {
    const c = credentialsFromInput({ host: '10.0.0.5', port: 5432, user: 'reader', password: PASSWORD }, { allowNoDatabase: true });
    const err = await listPostgresDatabases(c, new SafeDialer({ warn: () => undefined }), { connectTimeoutMs: 3000 }).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
  });
});
