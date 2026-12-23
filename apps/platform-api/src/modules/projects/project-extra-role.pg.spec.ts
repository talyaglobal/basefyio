/**
 * Login roles of a project against a real PostgreSQL. Runs only with MIGRATION_PG_TEST_URL set to a
 * throwaway server (the test lab sets it).
 */
import { freshDatabase } from '../source-migration/targets/pg-test-db.testing-spec';
import { ProjectExtraRoleService } from './project-extra-role.service';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('ProjectExtraRoleService on PostgreSQL', () => {
  const role = 'extra_role_pg_test';
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let admin: { host: string; port: number; user: string; password: string };
  const svc = new ProjectExtraRoleService();

  beforeAll(async () => {
    db = await freshDatabase(url!, 'extra_role_test');
    const u = new URL(url!);
    admin = { host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
  });
  afterAll(async () => {
    await svc.drop({ ...admin, dbName: 'extra_role_test', roleName: role });
    await db?.drop();
  });

  const memberships = async () =>
    (
      await db.pool.query(
        `SELECT r.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles mr ON mr.oid = m.member
          WHERE mr.rolname = $1 ORDER BY 1`,
        [role],
      )
    ).rows.map((r) => r.rolname);

  const provision = (memberOf: string[]) =>
    svc.provision({ ...admin, dbName: 'extra_role_test', roleName: role, rolePassword: 'throwaway', memberOf });

  it('takes away the memberships a role no longer has', async () => {
    await provision(['authenticated', 'service_role']);
    expect(await memberships()).toEqual(['authenticated', 'service_role']);
    await provision(['authenticated']);
    expect(await memberships()).toEqual(['authenticated']);
    await provision([]);
    expect(await memberships()).toEqual([]);
  });

  it('takes away a membership another role granted', async () => {
    await provision([]);
    await db.pool.query(`DO $$ BEGIN CREATE ROLE extra_role_pg_grantor NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    try {
      await db.pool.query(`GRANT service_role TO extra_role_pg_grantor WITH ADMIN TRUE`);
      await db.pool.query(`GRANT service_role TO ${role} GRANTED BY extra_role_pg_grantor`);
      expect((await svc.memberships(admin, [role])).get(role)).toEqual(['service_role']);
      await provision(['anon']);
      expect(await memberships()).toEqual(['anon']);
    } finally {
      await db.pool.query(`REVOKE service_role FROM extra_role_pg_grantor CASCADE; DROP ROLE extra_role_pg_grantor`);
    }
  });

  it('leaves the role as it was when the change fails', async () => {
    await provision(['authenticated']);
    await expect(provision(['anon', 'kb_xg_0000000000'])).rejects.toThrow();
    expect(await memberships()).toEqual(['authenticated']);
  });

  it('a group role ends up a member of nothing', async () => {
    const group = 'kb_xg_00000000aa';
    try {
      await svc.provisionGroup({ ...admin, roleName: group, ownerRole: role });
      await db.pool.query(`GRANT anon TO ${group}`);
      await svc.provisionGroup({ ...admin, roleName: group, ownerRole: role });
      expect((await svc.memberships(admin, [group])).get(group)).toBeUndefined();
    } finally {
      await db.pool.query(`DROP ROLE IF EXISTS ${group}`);
    }
  });
});
