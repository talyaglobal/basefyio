import { Pool } from 'pg';
import {
  authUserRow,
  ensureAuthUsersStatements,
  upsertAuthUsersSql,
  UPSERT_COLUMNS,
  AUTH_USERS_COLUMNS,
  AUTH_USERS_KIND_SQL,
  AUTH_USERS_STATE_SQL,
} from './project-auth-users.sql';
import { ProjectAuthUsersService, rowRefused } from './project-auth-users.service';

const ID = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const ID2 = '7f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4c';

function row(values: unknown[] | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  UPSERT_COLUMNS.forEach((c, i) => (out[c] = values![i]));
  return out;
}

describe('authUserRow (#328)', () => {
  const now = new Date('2026-12-10T10:00:00.000Z');

  it('maps a Keycloak user to Supabase column names', () => {
    const r = row(
      authUserRow(
        {
          id: ID.toUpperCase(),
          email: 'a@b.co',
          firstName: 'Ada',
          lastName: 'L',
          enabled: true,
          emailVerified: true,
          createdTimestamp: Date.parse('2026-01-01T00:00:00Z'),
          attributes: {
            user_metadata: ['{"plan":"pro"}'],
            app_metadata: ['{"provider":"email","providers":["email"]}'],
            phoneNumber: ['+905551112233'],
            phoneVerified: ['true'],
          },
        },
        now,
      ),
    );
    expect(r.id).toBe(ID);
    expect(r.email).toBe('a@b.co');
    expect(r.phone).toBe('+905551112233');
    expect(r.created_at).toBe('2026-01-01T00:00:00.000Z');
    expect(r.email_confirmed_at).toBe(now.toISOString());
    expect(r.phone_confirmed_at).toBe(now.toISOString());
    expect(r.banned_until).toBeNull();
    expect(JSON.parse(r.raw_user_meta_data as string)).toEqual({ plan: 'pro', email: 'a@b.co', first_name: 'Ada', last_name: 'L' });
    expect(JSON.parse(r.raw_app_meta_data as string)).toEqual({ provider: 'email', providers: ['email'] });
  });

  it('a ban with an end shows its end, also only while the user is disabled', () => {
    const until = new Date(now.getTime() + 3_600_000).toISOString();
    const user = { id: ID, email: 'x@y.z', attributes: { banned_until: [until] } };
    expect(row(authUserRow({ ...user, enabled: false }, now)).banned_until).toBe(until);
    expect(row(authUserRow({ ...user, enabled: true }, now)).banned_until).toBeNull();
  });

  it('unverified, disabled and anonymous users', () => {
    const r = row(authUserRow({ id: ID, email: 'x@y.z', enabled: false, emailVerified: false }, now));
    expect(r.email_confirmed_at).toBeNull();
    expect(r.confirmed_at).toBeNull();
    expect(r.banned_until).toBe('infinity');
    const a = row(authUserRow({ id: ID, email: 'anon-1@anonymous.invalid', firstName: 'Anonymous', attributes: { is_anonymous: ['true'] } }, now));
    expect(a.is_anonymous).toBe(true);
    expect(a.email).toBeNull();
    expect(JSON.parse(a.raw_user_meta_data as string)).toEqual({});
  });

  it('skips ids that are not uuids and survives bad metadata', () => {
    expect(authUserRow({ id: 'not-a-uuid' })).toBeNull();
    expect(authUserRow({})).toBeNull();
    const r = row(authUserRow({ id: ID, attributes: { user_metadata: ['{oops'] } }, now));
    expect(JSON.parse(r.raw_user_meta_data as string)).toEqual({});
  });
});

describe('ProjectAuthUsersService (#328)', () => {
  function make(
    opts: {
      enabledFor?: string | null;
      /** What auth.users is in the project database now: absent by default. */
      table?: { kind: string; columns?: string[]; grantsOk?: boolean } | null;
      leader?: boolean;
    } = {},
  ) {
    const listeners: Array<(r: string, u: string, k: 'upsert' | 'delete') => void> = [];
    const table = opts.table ?? null;
    const query = jest.fn(async (sql: string, _params?: unknown[]): Promise<any> => {
      if (sql.includes('grants_ok')) {
        return { rows: (table?.columns ?? []).map((c) => ({ column_name: c, grants_ok: table?.grantsOk ?? true })) };
      }
      if (sql.includes('relkind')) return { rows: table ? [{ kind: table.kind }] : [] };
      if (sql.startsWith('DELETE')) return { rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });
    const client = { query: jest.fn(async () => ({ rows: [] })), release: jest.fn() };
    const pool = { query, connect: jest.fn(async () => client) };
    const prisma = {
      project: {
        findFirst: jest.fn(async () => (opts.enabledFor ? { id: opts.enabledFor } : null)),
        findUnique: jest.fn(async () => ({ id: 'p1', keycloakRealm: 'realm-1', status: 'ACTIVE', authUsersSync: true, authUsersSyncedAt: null })),
        update: jest.fn(async () => ({})),
        findMany: jest.fn(async () => []),
      },
    };
    const keycloak = {
      onRealmUserChanged: (l: any) => listeners.push(l),
      getRealmUserRepresentation: jest.fn(async () => ({ id: ID, email: 'a@b.co', enabled: true, emailVerified: true })),
      listRealmUsersPage: jest.fn(async (_r: string, first: number) => ({
        users: first === 0 ? [{ id: ID, email: 'a@b.co' }, { id: 'bad' }, { id: ID2, email: 'c@d.e' }] : [],
        total: 3,
      })),
    };
    const runner = { getPool: jest.fn(async () => pool) };
    const leader = opts.leader === undefined ? undefined : { isLeader: () => opts.leader === true };
    const svc = new ProjectAuthUsersService(prisma as any, keycloak as any, runner as any, leader as any);
    svc.cacheMs = 0;
    svc.onModuleInit();
    return { svc, listeners, prisma, keycloak, runner, pool, client, query };
  }

  it('does nothing for a realm whose project has the switch off', async () => {
    const { listeners, runner, keycloak } = make({ enabledFor: null });
    listeners[0]('realm-1', ID, 'upsert');
    await new Promise((r) => setImmediate(r));
    expect(runner.getPool).not.toHaveBeenCalled();
    expect(keycloak.getRealmUserRepresentation).not.toHaveBeenCalled();
  });

  it('creates the table once and upserts the user on a change', async () => {
    const { svc, client, query, keycloak } = make({ enabledFor: 'p1' });
    await svc.onRealmUserChanged('realm-1', ID, 'upsert');
    await svc.onRealmUserChanged('realm-1', ID, 'upsert');
    expect(keycloak.getRealmUserRepresentation).toHaveBeenCalledTimes(2);
    // ensureTable ran in one transaction, once.
    expect(client.query.mock.calls.filter((c: any[]) => String(c[0]).startsWith('CREATE TABLE')).length).toBe(1);
    expect(query.mock.calls.filter((c: any[]) => String(c[0]).startsWith('INSERT INTO auth.users')).length).toBe(2);
  });

  it('a user the realm no longer has is removed; FK refusal marks it instead', async () => {
    const { svc, keycloak, query } = make({ enabledFor: 'p1' });
    keycloak.getRealmUserRepresentation.mockResolvedValueOnce(null as any);
    await svc.onRealmUserChanged('realm-1', ID, 'upsert');
    expect(query.mock.calls.some((c: any[]) => String(c[0]).startsWith('DELETE FROM auth.users'))).toBe(true);

    query.mockImplementationOnce(async () => {
      throw Object.assign(new Error('fk'), { code: '23503' });
    });
    await expect(svc.removeUser('p1', ID)).resolves.toBe('marked');
    expect(String(query.mock.calls[query.mock.calls.length - 1][0])).toContain('deleted_at = COALESCE');
  });

  it('never throws out of the listener', async () => {
    const { svc, runner } = make({ enabledFor: 'p1' });
    runner.getPool.mockRejectedValueOnce(new Error('db down') as never);
    await expect(svc.onRealmUserChanged('realm-1', ID, 'upsert')).resolves.toBeUndefined();
  });

  it('refuses when auth.users is a view', async () => {
    const { svc } = make({ enabledFor: 'p1', table: { kind: 'v' } });
    await expect(svc.ensureTable('p1')).rejects.toThrow(/not a table/);
  });

  const ALL_COLUMNS = AUTH_USERS_COLUMNS.map(([n]) => n);
  const ddl = (client: { query: jest.Mock }) => client.query.mock.calls.map((c: any[]) => String(c[0]));

  it('takes no lock on a table that is already complete (the hourly reconcile path)', async () => {
    const { svc, pool, client } = make({ enabledFor: 'p1', table: { kind: 'r', columns: ALL_COLUMNS, grantsOk: true } });
    await svc.ensureTable('p1');
    await svc.backfill('p1');
    expect(pool.connect).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });

  it('adds only the missing columns, under a lock timeout', async () => {
    const columns = ALL_COLUMNS.filter((c) => c !== 'is_anonymous');
    const { svc, client } = make({ enabledFor: 'p1', table: { kind: 'r', columns, grantsOk: true } });
    await svc.ensureTable('p1');
    const sqls = ddl(client);
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls[1]).toMatch(/^SET LOCAL lock_timeout = '\d+s'$/);
    expect(sqls.filter((q) => q.startsWith('ALTER TABLE'))).toEqual([
      expect.stringContaining('ADD COLUMN IF NOT EXISTS is_anonymous'),
    ]);
    expect(sqls.some((q) => q.startsWith('CREATE TABLE'))).toBe(false);
  });

  it('gives up with a 409 when a long transaction holds the table, and rolls back', async () => {
    const columns = ALL_COLUMNS.filter((c) => c !== 'phone');
    const { svc, client } = make({ enabledFor: 'p1', table: { kind: 'r', columns, grantsOk: true } });
    client.query.mockImplementation((async (sql: string) => {
      if (sql.startsWith('ALTER TABLE')) throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
      return { rows: [] };
    }) as any);
    await expect(svc.ensureTable('p1')).rejects.toThrow(/long-running transaction/);
    expect(ddl(client)).toContain('ROLLBACK');
  });

  it('repairs open grants without touching the columns', async () => {
    const { svc, client } = make({ enabledFor: 'p1', table: { kind: 'r', columns: ALL_COLUMNS, grantsOk: false } });
    await svc.ensureTable('p1');
    const sqls = ddl(client);
    expect(sqls.some((q) => q.startsWith('ALTER TABLE'))).toBe(false);
    expect(sqls).toContain('REVOKE ALL ON auth.users FROM PUBLIC');
  });

  it('creates an absent table without ALTERs', async () => {
    const { svc, client } = make({ enabledFor: 'p1' });
    await svc.ensureTable('p1');
    const sqls = ddl(client);
    expect(sqls.filter((q) => q.startsWith('CREATE TABLE'))).toHaveLength(1);
    expect(sqls.some((q) => q.startsWith('ALTER TABLE'))).toBe(false);
  });

  it('ensures the table again after it went missing', async () => {
    const { svc, query, client } = make({ enabledFor: 'p1' });
    await svc.onRealmUserChanged('realm-1', ID, 'upsert');
    query.mockImplementationOnce(async () => {
      throw Object.assign(new Error('relation "auth.users" does not exist'), { code: '42P01' });
    });
    await svc.onRealmUserChanged('realm-1', ID, 'upsert');
    await svc.onRealmUserChanged('realm-1', ID, 'upsert');
    expect(ddl(client).filter((q) => q.startsWith('CREATE TABLE'))).toHaveLength(2);
  });

  it('the hourly reconcile runs on the cron leader only', async () => {
    const follower = make({ enabledFor: 'p1', leader: false });
    follower.prisma.project.findMany.mockResolvedValue([{ id: 'p1' }] as never);
    await follower.svc.reconcile();
    expect(follower.prisma.project.findMany).not.toHaveBeenCalled();
    expect(follower.keycloak.listRealmUsersPage).not.toHaveBeenCalled();

    const leader = make({ enabledFor: 'p1', leader: true });
    leader.prisma.project.findMany.mockResolvedValue([{ id: 'p1' }] as never);
    await leader.svc.reconcile();
    expect(leader.keycloak.listRealmUsersPage).toHaveBeenCalled();
  });

  it('backfill pages the realm, skips non-uuid ids and stamps the time', async () => {
    const { svc, prisma, query } = make({ enabledFor: 'p1' });
    await expect(svc.backfill('p1')).resolves.toEqual({ users: 3, written: 2, skipped: 1 });
    const insert = query.mock.calls.find((c: any[]) => String(c[0]).startsWith('INSERT INTO auth.users'))!;
    expect((insert[1] as unknown as unknown[]).length).toBe(2 * UPSERT_COLUMNS.length);
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { authUsersSyncedAt: expect.any(Date) } });
  });

  it('one user the database refuses does not keep the others out; every one refused is an error', async () => {
    const { svc, query, prisma } = make({ enabledFor: 'p1' });
    const base = query.getMockImplementation()!;
    let refuse: (params: unknown[]) => boolean = (params) => params.includes(ID2);
    query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith('INSERT INTO auth.users') && refuse(params ?? [])) throw Object.assign(new Error('name is required'), { code: 'P0001' });
      return base(sql, params);
    });
    await expect(svc.backfill('p1')).resolves.toEqual({ users: 3, written: 1, skipped: 2 });
    prisma.project.update.mockClear();
    refuse = () => true;
    await expect(svc.setEnabled('p1', true)).rejects.toThrow(/refused every user: name is required/);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('a lost connection or a missing table is not a refused row', () => {
    expect(rowRefused({ code: '23505' })).toBe(true);
    expect(rowRefused({ code: '42P01', where: 'PL/pgSQL function public.handle_new_user() line 1 at SQL statement' })).toBe(true);
    for (const err of [{ code: '42P01' }, { code: '57014' }, { code: '08006' }, { code: 'ECONNRESET' }, new Error('x')]) expect(rowRefused(err)).toBe(false);
  });

  it('turning it on backfills before saving the switch; off drops nothing', async () => {
    const { svc, prisma, query, client } = make({ enabledFor: 'p1' });
    const on = await svc.setEnabled('p1', true);
    expect(on.backfill).toEqual({ users: 3, written: 2, skipped: 1 });
    expect(prisma.project.update).toHaveBeenLastCalledWith({ where: { id: 'p1' }, data: { authUsersSync: true } });
    query.mockClear();
    client.query.mockClear();
    await svc.setEnabled('p1', false);
    const all = [...query.mock.calls, ...client.query.mock.calls].map((c: any[]) => String(c[0]));
    expect(all.some((s) => /DROP|DELETE|TRUNCATE/i.test(s))).toBe(false);
    expect(prisma.project.update).toHaveBeenLastCalledWith({ where: { id: 'p1' }, data: { authUsersSync: false } });
  });
});

/**
 * Against a real Postgres when AUTH_USERS_TEST_PG names a scratch database
 * (e.g. postgres://localhost/bf_scratch_328). Never point it at a live database.
 */
const PG = process.env.AUTH_USERS_TEST_PG;
(PG ? describe : describe.skip)('auth.users SQL on Postgres (#328)', () => {
  let pool: Pool;
  beforeAll(async () => {
    pool = new Pool({ connectionString: PG, max: 1 });
    await pool.query('DROP SCHEMA IF EXISTS auth CASCADE');
    await pool.query('DROP TABLE IF EXISTS public.profiles');
  });
  afterAll(async () => {
    await pool.query('DROP TABLE IF EXISTS public.profiles');
    await pool.query('DROP SCHEMA IF EXISTS auth CASCADE');
    await pool.end();
  });

  const write = async (users: any[]) => {
    const rows = users.map((u) => authUserRow(u)!);
    await pool.query(upsertAuthUsersSql(rows.length), rows.flat());
  };

  it('creates the table, takes a Supabase FK and a handle_new_user trigger, upserts idempotently', async () => {
    for (const sql of ensureAuthUsersStatements()) await pool.query(sql);
    // Idempotent.
    for (const sql of ensureAuthUsersStatements()) await pool.query(sql);
    expect((await pool.query(AUTH_USERS_KIND_SQL)).rows[0].kind).toBe('r');

    await pool.query(`CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), full_name text)`);
    await pool.query(`CREATE OR REPLACE FUNCTION public.handle_new_user() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO public.profiles (id, full_name) VALUES (NEW.id, NEW.raw_user_meta_data->>'first_name'); RETURN NEW; END $$`);
    await pool.query(`CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user()`);

    await write([
      { id: ID, email: 'a@b.co', firstName: 'Ada', emailVerified: true, enabled: true },
      { id: ID2, email: 'c@d.e', firstName: 'Cem', emailVerified: false, enabled: true },
    ]);
    expect((await pool.query('SELECT full_name FROM public.profiles ORDER BY full_name')).rows.map((r) => r.full_name)).toEqual(['Ada', 'Cem']);

    const first = (await pool.query('SELECT email_confirmed_at FROM auth.users WHERE id = $1', [ID])).rows[0].email_confirmed_at;
    await new Promise((r) => setTimeout(r, 10));
    // Same user again with a new name: updated, confirmation time kept, trigger not fired again.
    await write([{ id: ID, email: 'a@b.co', firstName: 'Ada2', emailVerified: true, enabled: true }]);
    const after = (await pool.query('SELECT email_confirmed_at, raw_user_meta_data FROM auth.users WHERE id = $1', [ID])).rows[0];
    expect(after.email_confirmed_at.getTime()).toBe(first.getTime());
    expect(after.raw_user_meta_data.first_name).toBe('Ada2');
    expect((await pool.query('SELECT count(*)::int AS n FROM public.profiles')).rows[0].n).toBe(2);

    // Disabled -> banned; unverified stays unconfirmed.
    await write([{ id: ID2, email: 'c@d.e', firstName: 'Cem', emailVerified: false, enabled: false }]);
    const cem = (await pool.query('SELECT banned_until, email_confirmed_at FROM auth.users WHERE id = $1', [ID2])).rows[0];
    expect(cem.email_confirmed_at).toBeNull();
    expect(String(cem.banned_until)).toBe('Infinity');

    // FK blocks the delete: the service's fallback marks the row.
    await expect(pool.query('DELETE FROM auth.users WHERE id = $1', [ID2])).rejects.toMatchObject({ code: '23503' });

    // The API roles cannot read it; service_role can.
    const grants = await pool.query(
      `SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'auth' AND table_name = 'users' AND grantee IN ('anon','authenticated','service_role')`,
    );
    expect(grants.rows).toEqual([{ grantee: 'service_role', privilege_type: 'SELECT' }]);
  });

  it('a sign-up trigger that fails for one user leaves the other users written (backfill)', async () => {
    await pool.query('TRUNCATE auth.users CASCADE');
    await pool.query('ALTER TABLE public.profiles ALTER COLUMN full_name SET NOT NULL');
    const users = [
      { id: ID, email: 'a@b.co', firstName: 'Ada', enabled: true },
      { id: ID2, email: 'noname@d.e', enabled: true },
      { id: '8f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4d', email: 'e@f.g', firstName: 'Eda', enabled: true },
    ];
    const prisma = { project: { findUnique: async () => ({ id: 'p1', keycloakRealm: 'r', status: 'ACTIVE' }), update: async () => ({}) } };
    const keycloak = { listRealmUsersPage: async (_r: string, first: number) => ({ users: first === 0 ? users : [] }) };
    const svc = new ProjectAuthUsersService(prisma as any, keycloak as any, { getPool: async () => pool } as any);
    await expect(svc.backfill('p1')).resolves.toEqual({ users: 3, written: 2, skipped: 1 });
    expect((await pool.query('SELECT email FROM auth.users ORDER BY email')).rows.map((r) => r.email)).toEqual(['a@b.co', 'e@f.g']);
    // A trigger that writes to a table that is gone refuses every user: the reason is told, nothing is half on.
    await pool.query('TRUNCATE auth.users CASCADE');
    await pool.query('ALTER TABLE public.profiles RENAME TO profiles_old');
    await expect(svc.backfill('p1')).rejects.toThrow(/refused every user: relation "public.profiles" does not exist/);
    await pool.query('ALTER TABLE public.profiles_old RENAME TO profiles');
  });

  it('completes an imported stub that lacks columns', async () => {
    await pool.query('DROP TABLE public.profiles');
    await pool.query('DROP TABLE auth.users');
    await pool.query('CREATE TABLE auth.users (id uuid PRIMARY KEY, email text)');
    const state = await pool.query(AUTH_USERS_STATE_SQL);
    const existing = new Set<string>(state.rows.map((r: any) => r.column_name));
    expect([...existing].sort()).toEqual(['email', 'id']);
    for (const sql of ensureAuthUsersStatements(existing)) await pool.query(sql);
    await write([{ id: ID, email: 'a@b.co', enabled: true }]);
    const after = await pool.query(AUTH_USERS_STATE_SQL);
    expect(after.rows.length).toBe(AUTH_USERS_COLUMNS.length);
    expect(after.rows.every((r: any) => r.grants_ok === true)).toBe(true);
    expect((await pool.query('SELECT aud, role, is_anonymous FROM auth.users')).rows[0]).toEqual({ aud: 'authenticated', role: 'authenticated', is_anonymous: false });
  });
});
