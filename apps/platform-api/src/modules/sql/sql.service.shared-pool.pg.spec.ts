/**
 * What one owner script leaves on a pooled connection must never reach the next caller, on a
 * real PostgreSQL. Runs only with MIGRATION_PG_TEST_URL set (a scratch server, never a shared one).
 */
import { randomUUID } from 'crypto';
import { Client, Pool } from 'pg';

jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService } from './sql.service';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('SQL editor runs that share a connection', () => {
  const schema = `sqlpool_${randomUUID().slice(0, 8)}`;
  let admin: Client;
  let pool: Pool;
  let svc: SqlService;

  beforeAll(async () => {
    admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}; CREATE TABLE ${schema}.t (a int)`);
    // One connection, so every run gets what the run before it left behind.
    pool = new Pool({ connectionString: url, max: 1 });
    const prisma = {
      project: { findFirst: jest.fn().mockResolvedValue({ id: 'p1', teamId: 't1' }) },
      teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
      sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
    };
    svc = new SqlService(
      prisma as any,
      {} as any,
      { append: jest.fn().mockResolvedValue(undefined) } as any,
      { enqueueJob: jest.fn() } as any,
      {} as any,
    );
    (svc as any).getPool = () => pool;
  });

  beforeEach(() => admin.query(`TRUNCATE ${schema}.t`));

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin?.end();
  });

  const run = (sql: string, opts: object = {}): Promise<any> => svc.execute('p1', sql, 'u1', opts);
  const saved = async () =>
    (await admin.query(`SELECT a FROM ${schema}.t ORDER BY a`)).rows.map((r) => r.a);

  it('a script that fails after its BEGIN does not refuse the next run', async () => {
    await expect(run(`BEGIN; INSERT INTO ${schema}.t VALUES (1); SELECT nope; COMMIT;`)).rejects.toMatchObject({
      response: { message: expect.stringContaining('nope') },
    });
    expect((await run('SELECT 1 AS x')).rows).toEqual([{ x: 1 }]);
    expect(await saved()).toEqual([]);
  });

  it('a script without its COMMIT is reported, and the next write is kept', async () => {
    await expect(run(`BEGIN; INSERT INTO ${schema}.t VALUES (1);`)).rejects.toMatchObject({
      response: { message: expect.stringContaining('Add COMMIT') },
    });
    await run(`INSERT INTO ${schema}.t VALUES (2)`);
    expect(await saved()).toEqual([2]);
  });

  it('a script that ends its transaction is kept and succeeds', async () => {
    await run(`BEGIN; INSERT INTO ${schema}.t VALUES (3); COMMIT;`);
    await run(`BEGIN; INSERT INTO ${schema}.t VALUES (4); ROLLBACK;`);
    expect(await saved()).toEqual([3]);
  });

  it('statements run separately say that an open transaction was rolled back', async () => {
    const res = await run(`BEGIN; INSERT INTO ${schema}.t VALUES (5);`, { separateStatements: true });
    expect(res.notices).toEqual([expect.objectContaining({ severity: 'WARNING' })]);
    const closed = await run(`BEGIN; INSERT INTO ${schema}.t VALUES (6); COMMIT;`, { separateStatements: true });
    expect(closed.notices).toEqual([]);
    expect(await saved()).toEqual([6]);
  });

  it('a setting or a temp table does not reach the next run', async () => {
    await run(`SET search_path TO ${schema}; CREATE TEMP TABLE t2 (a int); SELECT 1;`);
    expect((await run('SHOW search_path')).rows[0].search_path).not.toContain(schema);
    await expect(run('SELECT * FROM t2')).rejects.toMatchObject({
      response: { message: expect.stringContaining('does not exist') },
    });
  });
});
