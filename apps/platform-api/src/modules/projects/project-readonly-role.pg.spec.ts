/**
 * The read-only companion role against a real PostgreSQL. Runs only with MIGRATION_PG_TEST_URL set to a
 * throwaway server (the test lab and CI set it).
 */
import { Pool } from 'pg';
import { freshDatabase } from '../source-migration/targets/pg-test-db.testing-spec';
import { ProjectReadonlyRoleService } from './project-readonly-role.service';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('ProjectReadonlyRoleService on PostgreSQL', () => {
  const dbName = 'readonly_role_test';
  const owner = 'ro_test_owner';
  const role = 'ro_test_owner_readonly';
  const svc = new ProjectReadonlyRoleService();
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let admin: { host: string; port: number; user: string; password: string };

  const as = (user: string, password: string) =>
    new Pool({ host: admin.host, port: admin.port, user, password, database: dbName, max: 1 });

  beforeAll(async () => {
    db = await freshDatabase(url!, dbName);
    const u = new URL(url!);
    admin = { host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
    await db.pool.query(`DROP ROLE IF EXISTS ${role}`);
    await db.pool.query(`DROP ROLE IF EXISTS ${owner}`);
    await db.pool.query(`CREATE ROLE ${owner} LOGIN PASSWORD 'owner-pw'; GRANT ALL ON SCHEMA public TO ${owner}`);
  });
  afterAll(async () => {
    await db?.drop();
    const cleanup = new Pool({ connectionString: url, max: 1 });
    await cleanup.query(`DROP ROLE IF EXISTS ${role}`);
    await cleanup.query(`DROP ROLE IF EXISTS ${owner}`);
    await cleanup.end();
  });

  it('reads what exists and what is made later, writes nothing, and is removed without a trace', async () => {
    const own = as(owner, 'owner-pw');
    await own.query('CREATE TABLE before_role (id int); INSERT INTO before_role VALUES (1)');
    const { warnings } = await svc.provision({ ...admin, dbName, ownerUser: owner, readonlyRole: role, rolePassword: 'ro-pw' });
    expect(warnings).toEqual([]);
    await own.query('CREATE TABLE after_role (id int); INSERT INTO after_role VALUES (2); ALTER TABLE after_role ENABLE ROW LEVEL SECURITY');
    await own.end();

    const ro = as(role, 'ro-pw');
    expect((await ro.query('SELECT id FROM before_role UNION ALL SELECT id FROM after_role ORDER BY 1')).rows.map((r) => r.id)).toEqual([1, 2]);
    // The default can be turned off by the client; the missing privileges still refuse the write.
    const session = await ro.connect();
    await session.query('SET default_transaction_read_only = off');
    await expect(session.query('INSERT INTO before_role VALUES (3)')).rejects.toMatchObject({ code: '42501' });
    await expect(session.query('CREATE TABLE mine (id int)')).rejects.toMatchObject({ code: '42501' });
    session.release();
    await ro.end();

    expect(await svc.drop({ ...admin, readonlyRole: role, dbName })).toEqual({ warnings: [] });
    expect((await db.pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount).toBe(0);
  });
});
