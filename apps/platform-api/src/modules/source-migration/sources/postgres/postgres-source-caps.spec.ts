/**
 * What a source may make the migration hold or write: at most MAX_SOURCE_TABLES tables, at most NOT_MIGRATED_NAMED
 * objects named under "Not migrated" (the rest counted), and column names that are always quoted here, never taken
 * as SQL from the source. Driven against a fake server (fake-pg-wire.testing-spec.ts).
 */
import { SourceError } from '../../source';
import { credentialsFromInput } from './postgres-credentials';
import { COPY_COLUMNS_SQL, MAX_SOURCE_TABLES, NOT_MIGRATED_NAMED, NOT_MIGRATED_SQL, TABLES_SQL } from './postgres-catalog';
import { PostgresSession } from './postgres-source';
import { defaultQuery, startFakePg, type FakeConn, type FakePg } from './fake-pg-wire.testing-spec';
import { LoopbackDialer } from './loopback-dialer.testing-spec';

const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
const TEXT_ARRAY = 1009;

type Answers = Array<[string, (conn: FakeConn) => void]>;

async function sessionOn(answers: Answers): Promise<{ fake: FakePg; session: PostgresSession; queries: string[] }> {
  const queries: string[] = [];
  const fake = await startFakePg({
    onQuery: (sql, conn) => {
      queries.push(sql);
      const hit = answers.find(([q]) => same(sql, q));
      if (!hit) return defaultQuery(sql, conn);
      hit[1](conn);
      conn.ready();
    },
  });
  const creds = credentialsFromInput({ host: '127.0.0.1', port: fake.port, user: 'u', password: 'pw-123456', database: 'd' });
  const session = await PostgresSession.open(creds, new LoopbackDialer(true), { connectTimeoutMs: 3000 });
  return { fake, session, queries };
}

const table = (name: string) => [name, 'r', '1', '8192', '0', 'f', '0', '{}', '{}', 'f'];
const TABLE_COLUMNS = ['name', 'kind', 'rows', 'bytes', 'indexes', 'primary_key', 'uniques', 'references', 'partitions', 'rls_filtered'];

describe('the PostgreSQL source caps what a source can make it hold', () => {
  let open: { fake: FakePg; session: PostgresSession } | null = null;
  afterEach(async () => {
    await open?.session.close();
    await open?.fake.close();
    open = null;
  });

  it('reads at most one table past the cap, and refuses a source with more than 5000 tables', async () => {
    expect(TABLES_SQL).toMatch(new RegExp(`limit ${MAX_SOURCE_TABLES + 1}\\s*$`));
    const rows = Array.from({ length: MAX_SOURCE_TABLES + 1 }, (_, i) => table(`t${i}`));
    open = await sessionOn([[TABLES_SQL, (c) => c.rows(TABLE_COLUMNS, rows)]]);
    const err = await open.session.tables().catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe('The source has more than 5000 tables in its public schema; a migration can copy up to 5000.');
  });

  it('a source with exactly 5000 tables is read', async () => {
    const rows = Array.from({ length: MAX_SOURCE_TABLES }, (_, i) => table(`t${i}`));
    open = await sessionOn([[TABLES_SQL, (c) => c.rows(TABLE_COLUMNS, rows)]]);
    expect(await open.session.tables()).toHaveLength(MAX_SOURCE_TABLES);
  });

  it('a negative size or row count from the source reads as unknown, so it cannot offset another table', async () => {
    const lying = ['big', 'r', '-9000000000', '-9000000000000', '0', 'f', '0', '{}', '{}', 'f'];
    open = await sessionOn([[TABLES_SQL, (c) => c.rows(TABLE_COLUMNS, [lying, table('ok')])]]);
    const [big, ok] = await open.session.tables();
    expect([big.rows, big.bytes]).toEqual([null, null]);
    expect([ok.rows, ok.bytes]).toEqual([1, 8192]);
  });

  it('names at most 200 objects under Not migrated, over all kinds; the rest are counted per kind', async () => {
    expect(NOT_MIGRATED_SQL.functions).toMatch(new RegExp(`limit ${NOT_MIGRATED_NAMED}\\s*$`));
    expect(NOT_MIGRATED_SQL.policies).toMatch(new RegExp(`limit ${NOT_MIGRATED_NAMED}\\s*$`));
    const fns = Array.from({ length: NOT_MIGRATED_NAMED }, (_, i) => [`f${i}`, 'c', '1000']);
    const pols = Array.from({ length: 50 }, (_, i) => [`t.p${i}`, '50']);
    open = await sessionOn([
      [NOT_MIGRATED_SQL.functions, (c) => c.rows(['name', 'language', 'total'], fns)],
      [NOT_MIGRATED_SQL.policies, (c) => c.rows(['name', 'total'], pols)],
    ]);
    const out = await open.session.notMigrated();
    expect(out.filter((e) => e.name !== undefined)).toHaveLength(NOT_MIGRATED_NAMED);
    const counted = out.filter((e) => e.name === undefined && (e.kind === 'function' || e.kind === 'policy'));
    expect(counted.map((e) => [e.kind, e.count])).toEqual([
      ['function', 800],
      ['policy', 50],
    ]);
    expect(counted[0].reason).toContain('beyond the first 200');
    expect(out.length).toBeLessThanOrEqual(NOT_MIGRATED_NAMED + 10);
  });

  it('quotes each column name itself: a name that reads as SQL stays one quoted name on both sides of the COPY', async () => {
    const hostile = 'x) FROM STDIN; DROP SCHEMA public CASCADE; --';
    open = await sessionOn([
      [TABLES_SQL, (c) => c.rows(TABLE_COLUMNS, [table('t')])],
      [COPY_COLUMNS_SQL, (c) => c.rows(['columns'], [[`{id,"${hostile}"}`]], [TEXT_ARRAY])],
    ]);
    let sent = '';
    const target = {
      query: (q: { text?: string }) => {
        sent = String(q?.text ?? q);
        throw new Error('stop here');
      },
    };
    await open.session.copyTable('t', target as any).catch(() => undefined);
    expect(sent).toBe(`COPY public."t" ("id", "${hostile}") FROM STDIN`);
    expect(await open.session.copyColumns('t')).toBe(`"id", "${hostile}"`);
  });

  it('refuses column names a server could not have sent (empty, NUL, not a list)', async () => {
    open = await sessionOn([[COPY_COLUMNS_SQL, (c) => c.rows(['columns'], [['id, name']])]]);
    expect(await open.session.copyColumns('t')).toBeNull();
  });
});
