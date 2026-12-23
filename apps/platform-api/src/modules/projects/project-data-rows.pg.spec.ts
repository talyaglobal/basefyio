/**
 * The Table editor's reads and writes on a real PostgreSQL: exactly the addressed row, also in a
 * partitioned table. Runs only with MIGRATION_PG_TEST_URL set to a throwaway server (the test lab sets it).
 */
import { freshDatabase } from '../source-migration/targets/pg-test-db.testing-spec';
import { ProjectDataService } from './project-data.service';
import { SOURCE_ROW_BATCH, SOURCE_ROW_KEY, SOURCE_ROW_ORDER } from './supabase-copy.util';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('table rows on PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let svc: ProjectDataService;
  const q = async (sql: string, params?: unknown[]) => (await db.pool.query(sql, params)).rows;

  beforeAll(async () => {
    db = await freshDatabase(url!, 'project_data_rows_test');
    const u = new URL(db.url);
    const project = {
      id: 'p1', teamId: 't1', dbHost: u.hostname, dbPort: Number(u.port || 5432),
      dbUser: decodeURIComponent(u.username), dbPassword: decodeURIComponent(u.password), dbName: u.pathname.slice(1),
    };
    const prisma = { project: { findFirst: async () => project }, teamMember: { findUnique: async () => ({ id: 'm' }) } };
    svc = new ProjectDataService(prisma as any, {} as any, { publishChange: () => undefined } as any);
  });
  afterAll(async () => {
    await db?.drop();
  });

  beforeEach(async () => {
    await q(`DROP TABLE IF EXISTS ev, plain, member, person CASCADE`);
    await q(`CREATE TABLE ev (id int, k text) PARTITION BY RANGE (id)`);
    await q(`CREATE TABLE ev_a PARTITION OF ev FOR VALUES FROM (0) TO (10)`);
    await q(`CREATE TABLE ev_b PARTITION OF ev FOR VALUES FROM (10) TO (20)`);
    await q(`INSERT INTO ev VALUES (1, 'x'), (2, 'x'), (11, 'y'), (12, 'x')`);
  });
  const ids = async (table: string) => (await q(`SELECT id FROM ${table} ORDER BY id`)).map((r) => r.id);

  it('deletes one row of a partitioned table, by value and by address', async () => {
    await svc.deleteRow('p1', undefined, 'ev', { id: 1 });
    expect(await ids('ev')).toEqual([2, 11, 12]);
    const page = await svc.getRows('p1', undefined, 'ev');
    await svc.deleteRow('p1', undefined, 'ev', { _bf_ctid: page.rows.find((r: any) => r.id === 11)._bf_ctid });
    expect(await ids('ev')).toEqual([2, 12]);
  });

  it('updates one row of a partitioned table by its address', async () => {
    const page = await svc.getRows('p1', undefined, 'ev');
    await svc.updateRow('p1', undefined, 'ev', { _bf_ctid: page.rows.find((r: any) => r.id === 1)._bf_ctid }, { k: 'new' });
    expect(await q(`SELECT id FROM ev WHERE k = 'new'`)).toEqual([{ id: 1 }]);
  });

  it('an address loaded before this release never reaches into a partition, and works on an ordinary table', async () => {
    await expect(svc.deleteRow('p1', undefined, 'ev', { _bf_ctid: '(0,1)' })).rejects.toThrow(/Reload the table/);
    expect(await ids('ev')).toEqual([1, 2, 11, 12]);
    await q(`CREATE TABLE plain (id int); INSERT INTO plain VALUES (1), (2)`);
    await svc.deleteRow('p1', undefined, 'plain', { _bf_ctid: '(0,1)' });
    expect(await ids('plain')).toEqual([2]);
    await expect(svc.deleteRow('p1', undefined, 'plain', { _bf_ctid: "(0,1)'; x" })).rejects.toThrow('Invalid row address');
  });

  it('an outdated address finds nothing, even when another row took the place', async () => {
    await q(`CREATE TABLE plain (id int); INSERT INTO plain VALUES (1), (2)`);
    const page = await svc.getRows('p1', undefined, 'plain');
    await q(`DELETE FROM plain WHERE id = 1`);
    await q(`VACUUM plain`);
    await q(`INSERT INTO plain VALUES (3)`);
    expect(await q(`SELECT ctid::text AS at FROM plain WHERE id = 3`)).toEqual([{ at: '(0,1)' }]);
    await expect(svc.deleteRow('p1', undefined, 'plain', { _bf_ctid: page.rows[0]._bf_ctid })).rejects.toThrow(/Row not found/);
    expect(await ids('plain')).toEqual([2, 3]);
  });

  it('removes only duplicates from a partitioned table', async () => {
    expect(await svc.deduplicateTableRows('p1', undefined, 'ev', ['k'], undefined, true)).toMatchObject({ rowsToDelete: 2 });
    expect(await svc.deduplicateTableRows('p1', undefined, 'ev', ['k'], undefined, false)).toMatchObject({ deleted: 2 });
    expect((await q(`SELECT k FROM ev ORDER BY k`)).map((r) => r.k)).toEqual(['x', 'y']);
  });

  it('matches a null value, and one of several equal rows', async () => {
    await q(`CREATE TABLE plain (id int, note text); INSERT INTO plain VALUES (1, NULL), (1, NULL), (1, 'a')`);
    await svc.deleteRow('p1', undefined, 'plain', { id: 1, note: null });
    expect(await q(`SELECT count(*)::int AS n FROM plain`)).toEqual([{ n: 2 }]);
  });

  it('says why a row cannot be deleted, and that a table is not there', async () => {
    await q(`CREATE TABLE person (id int PRIMARY KEY); CREATE TABLE member (id int PRIMARY KEY REFERENCES person (id), n text)`);
    await q(`INSERT INTO person VALUES (1); INSERT INTO member VALUES (1, 'a')`);
    await expect(svc.deleteRow('p1', undefined, 'person', { id: 1 })).rejects.toThrow(/violates foreign key constraint/);
    await expect(svc.dropTable('p1', undefined, 'nowhere')).rejects.toThrow('Table "nowhere" not found');
  });

  it('lists a column once when it is both a primary and a foreign key', async () => {
    await q(`CREATE TABLE person (id int PRIMARY KEY); CREATE TABLE member (id int PRIMARY KEY REFERENCES person (id), n text)`);
    const columns = await svc.getColumns('p1', undefined, 'member');
    expect(columns.map((c) => [c.name, c.isPrimary])).toEqual([['id', true], ['n', false]]);
  });

  it('pairs the columns of a composite foreign key, for the asked table only', async () => {
    await q(`CREATE TABLE person (a int, b int, PRIMARY KEY (a, b))`);
    await q(`CREATE TABLE member (x int, y int, CONSTRAINT same FOREIGN KEY (x, y) REFERENCES person (a, b))`);
    await q(`CREATE TABLE plain (z int, w int, CONSTRAINT same FOREIGN KEY (z, w) REFERENCES person (a, b))`);
    expect((await svc.getForeignKeys('p1', undefined, 'member')).map((k) => [k.columnName, k.foreignColumnName])).toEqual([['x', 'a'], ['y', 'b']]);
    expect(await svc.getForeignKeys('p1', undefined, 'member', 'elsewhere')).toEqual([]);
  });

  it('a column edit is all or nothing', async () => {
    await q(`CREATE TABLE plain (id int, n text); INSERT INTO plain VALUES (1, '5'), (2, NULL)`);
    await expect(svc.editColumn('p1', undefined, 'plain', 'n', { type: 'integer', nullable: false })).rejects.toThrow(/null values/);
    expect((await svc.getColumns('p1', undefined, 'plain')).find((c) => c.name === 'n')!.type).toBe('text');
    await svc.editColumn('p1', undefined, 'plain', 'n', { type: 'integer', name: 'num' });
    expect((await svc.getColumns('p1', undefined, 'plain')).map((c) => [c.name, c.type])).toEqual([['id', 'integer'], ['num', 'integer']]);
  });

  it('opens a table too large to count in time, with the estimate', async () => {
    await q(`ANALYZE ev; CREATE TABLE plain AS SELECT generate_series(1, 7) AS id; ANALYZE plain`);
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const failing = { query: (sql: string, p?: unknown[]) => (/^SELECT COUNT/.test(sql) ? client.query('SELECT 1/0').catch(() => Promise.reject({ code: '57014' })) : client.query(sql, p)) };
      expect(await (svc as any).countRows(failing, '"public"."ev"')).toEqual({ total: 4, approximate: true });
      expect(await (svc as any).countRows(failing, '"public"."plain"')).toEqual({ total: 7, approximate: true });
      expect(await (svc as any).countRows(client, '"public"."ev"')).toEqual({ total: 4, approximate: false });
      expect((await client.query('SHOW statement_timeout')).rows[0].statement_timeout).toBe('15s');
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  it('an import reads every row of a partitioned source table once', async () => {
    const keys = (await q(`SELECT ${SOURCE_ROW_KEY} AS t FROM ev ORDER BY ${SOURCE_ROW_ORDER} LIMIT 3`)).map((r) => r.t);
    expect((await q(`SELECT id FROM ev WHERE ${SOURCE_ROW_BATCH} ORDER BY ${SOURCE_ROW_ORDER}`, [keys])).map((r) => r.id)).toEqual([1, 2, 11]);
  });
});
