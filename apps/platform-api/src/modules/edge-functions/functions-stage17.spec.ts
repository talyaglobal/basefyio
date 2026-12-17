/**
 * Stage 17 (network reach): exact host:port grants in the egress allow-list, the functions database path (role,
 * pooler, environment, egress token) and the security regression rows the API owns: grant-list bypass, port set,
 * private addresses and odd spellings, cross-project reach, secrets never in a token or a log.
 */
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { egressAllowList, EGRESS_MODULE_KEY, MAX_TCP_GRANTS, parseEgressAllowList, tcpGrantProblem } from './function-egress';
import { DB_MODULE_KEY, dbPathSetting, FunctionDbService, functionDbUrl } from './function-db.service';
import { FunctionsGatewayService } from './functions-gateway.service';
import { PLAN_FUNCTION_LIMITS } from './function-limits';
import { verifyEgressToken } from '../../common/net/fn-wire';
import { ProjectExtraRoleService } from '../projects/project-extra-role.service';

const EGRESS_TEST_KEY = ['egress', 'test', 'k'.repeat(16)].join('-');

describe('Stage 17: host:port grants in the allow-list', () => {
  it('are refused while the server does not offer them, and left out of every token', () => {
    expect(() => parseEgressAllowList({ hosts: ['db.example.com:5432'] })).toThrow(/not available on this server/);
    expect(egressAllowList({ [EGRESS_MODULE_KEY]: ['api.example.com', 'db.example.com:5432'] })).toEqual(['api.example.com']);
    expect(egressAllowList({ [EGRESS_MODULE_KEY]: ['api.example.com', 'db.example.com:5432'] }, true)).toEqual(['api.example.com', 'db.example.com:5432']);
  });

  it('are exact, canonical, on the safe ports only; never a wildcard, a mail port, 80 / 443 or a private address', () => {
    expect(parseEgressAllowList({ hosts: ['DB.Example.com.:5432', 'db.example.com:5432', '[2001:4860:0:0::8888]:6379', '8.8.8.8:3306', '*'] }, { tcp: true })).toEqual([
      'db.example.com:5432',
      '[2001:4860::8888]:6379',
      '8.8.8.8:3306',
      '*',
    ]);
    for (const [entry, why] of [
      ['*:5432', /not an exact host:port/],
      ['*.example.com:5432', /not an exact host:port/],
      ['smtp.example.com:25', /mail port/],
      ['smtp.example.com:465', /mail port/],
      ['smtp.example.com:587', /mail port/],
      ['smtp.example.com:2525', /mail port/],
      ['api.example.com:443', /needs no port/],
      ['api.example.com:80', /needs no port/],
      ['ssh.example.com:22', /not open to functions/],
      ['api.example.com:8080', /not open to functions/],
      ['10.0.0.5:5432', /not a public address/],
      ['127.0.0.1:5432', /not a public address/],
      ['169.254.169.254:5432', /not a public address/],
      ['100.64.0.1:6379', /not a public address/],
      ['[::1]:5432', /not a public address/],
      ['[::ffff:7f00:1]:5432', /not a public address/],
      ['[fd00:ec2::254]:5432', /not a public address/],
      ['[fe80::1]:5432', /not a public address/],
      ['127.1:5432', /not an exact host:port/],
      ['0x7f000001:5432', /not an exact host:port/],
      ['2130706433:5432', /not an exact host:port/],
      ['db.example.com:05432', /not an exact host:port/],
      ['localhost:5432', /not an exact host:port/],
    ] as Array<[string, RegExp]>) {
      expect(tcpGrantProblem(entry)).toMatch(why);
      expect(() => parseEgressAllowList({ hosts: [entry] }, { tcp: true })).toThrow(BadRequestException);
    }
    const many = Array.from({ length: MAX_TCP_GRANTS + 1 }, (_, i) => `db${i}.example.com:5432`);
    expect(() => parseEgressAllowList({ hosts: many }, { tcp: true })).toThrow(/At most 20/);
  });
});

/** Mocks for the database path service. */
function dbDeps(over: { config?: Record<string, unknown>; project?: Record<string, unknown> } = {}) {
  const rows: any[] = [];
  const project: any = {
    id: 'proj-a',
    dbName: 'kb_proj_a',
    dbUser: 'kb_user_a',
    dbHost: 'postgres',
    dbPort: 5432,
    status: 'ACTIVE',
    rlsBootstrappedAt: new Date(),
    modules: {} as Record<string, unknown>,
    infrastructure: null,
    ...over.project,
  };
  const prisma: any = {
    project: {
      findFirst: jest.fn(async () => project),
      findUnique: jest.fn(async () => project),
    },
    projectExtraRole: {
      findFirst: jest.fn(async ({ where }: any) => rows.find((r) => r.projectId === where.projectId && r.kind === where.kind) ?? null),
      findMany: jest.fn(async ({ where }: any) => rows.filter((r) => r.projectId === where.projectId && r.kind === where.kind)),
      create: jest.fn(async ({ data }: any) => (rows.push({ id: `r${rows.length}`, ...data }), rows.at(-1))),
      update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data)),
      delete: jest.fn(async ({ where }: any) => rows.splice(rows.findIndex((r) => r.id === where.id), 1)),
    },
    $executeRawUnsafe: jest.fn(async (sql: string, key: string, a: string) => {
      if (/jsonb_set/.test(sql)) project.modules = { ...project.modules, [key]: JSON.parse(a) };
      else {
        const { [key]: _gone, ...rest } = project.modules;
        project.modules = rest;
      }
      return 1;
    }),
    auditLog: { create: jest.fn(async () => ({})) },
  };
  const cfg: Record<string, unknown> = {
    'edgeFunctions.dbPath': true,
    'edgeFunctions.egressKey': EGRESS_TEST_KEY,
    'edgeFunctions.egressProxyUrl': 'http://egress:3128',
    'edgeFunctions.dbMaxConnections': 5,
    'database.host': 'postgres',
    'database.port': 5432,
    ...over.config,
  };
  const config = { get: (k: string) => cfg[k] };
  const extraRole = {
    provision: jest.fn(async () => undefined),
    setLoginDefaults: jest.fn(async () => undefined),
    endSessions: jest.fn(async () => 0),
    drop: jest.fn(async () => ({ warnings: [] })),
  };
  const provisioning = { resolveAdminTarget: jest.fn(() => ({ host: 'postgres', port: 5432, user: 'admin', password: 'x' })) };
  const pgbouncer = { regenerateConfig: jest.fn(async () => undefined) };
  const envStamp = { bump: jest.fn(async () => undefined) };
  const svc = new FunctionDbService(prisma, config as any, extraRole as any, provisioning as any, pgbouncer as any, envStamp as any);
  return { svc, prisma, rows, project, extraRole, pgbouncer, envStamp, config };
}

describe('Stage 17: the functions database path', () => {
  it('is off by default and needs the server switch and an egress proxy', async () => {
    const { svc } = dbDeps({ config: { 'edgeFunctions.dbPath': false } });
    expect(await svc.state('proj-a')).toMatchObject({ available: false, enabled: false, access: null });
    await expect(svc.set('proj-a', { enabled: true }, 'owner-a')).rejects.toThrow(ForbiddenException);
    const noProxy = dbDeps({ config: { 'edgeFunctions.egressProxyUrl': '' } });
    expect(noProxy.svc.available()).toBe(false);
  });

  it('rls access (default): a login role in anon and authenticated only, starting as anon, capped, pooler and environment refreshed', async () => {
    const { svc, extraRole, rows, project, pgbouncer, envStamp, prisma } = dbDeps();
    const state = await svc.set('proj-a', { enabled: true }, 'owner-a');
    expect(state).toMatchObject({ available: true, enabled: true, access: 'rls', maxConnections: 5 });
    expect(state.role).toMatch(/^kb_fn_[0-9a-f]{10}$/);
    const call = (extraRole.provision.mock.calls[0] as any[])[0];
    expect(call).toMatchObject({ dbName: 'kb_proj_a', roleName: state.role, memberOf: ['anon', 'authenticated'], mustNotExist: true });
    expect(call.memberOf).not.toContain('service_role');
    expect(call.settings).toEqual({ statementTimeoutMs: 60_000, idleInTransactionSessionTimeoutMs: 30_000, lockTimeoutMs: 10_000 });
    expect(extraRole.setLoginDefaults).toHaveBeenCalledWith(expect.objectContaining({ roleName: state.role, defaultRole: 'anon', connectionLimit: 5 }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'function', roleName: state.role, memberOf: 'anon,authenticated' });
    expect(project.modules[DB_MODULE_KEY]).toEqual({ access: 'rls' });
    expect(pgbouncer.regenerateConfig).toHaveBeenCalled();
    expect(envStamp.bump).toHaveBeenCalledWith('proj-a');
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'functions.db_path_on', severity: 'HIGH' }) }));
    // The audit row never carries the password.
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain(rows[0].password);
  });

  it('service access adds service_role and starts there; a change keeps the role and its password', async () => {
    const { svc, extraRole, rows } = dbDeps();
    const first = await svc.set('proj-a', { enabled: true, access: 'rls' }, 'owner-a');
    const pw = rows[0].password;
    const second = await svc.set('proj-a', { enabled: true, access: 'service' }, 'owner-a');
    expect(second.role).toBe(first.role);
    expect(rows).toHaveLength(1);
    expect(rows[0].password).toBe(pw);
    const call = (extraRole.provision.mock.calls[1] as any[])[0];
    expect(call).toMatchObject({ memberOf: ['anon', 'authenticated', 'service_role'], mustNotExist: false });
    expect(extraRole.setLoginDefaults).toHaveBeenLastCalledWith(expect.objectContaining({ defaultRole: 'service_role' }));
    await expect(svc.set('proj-a', { enabled: true, access: 'owner' }, 'owner-a')).rejects.toThrow(BadRequestException);
    await expect(svc.set('proj-a', { enabled: 'yes' }, 'owner-a')).rejects.toThrow(BadRequestException);
  });

  it('service back to rls ends the open sessions of the role (pooled ones stay service_role otherwise), keeping its login', async () => {
    const { svc, extraRole, rows } = dbDeps();
    await svc.set('proj-a', { enabled: true, access: 'rls' }, 'owner-a');
    expect(extraRole.endSessions).not.toHaveBeenCalled();
    await svc.set('proj-a', { enabled: true, access: 'service' }, 'owner-a');
    expect(extraRole.endSessions).not.toHaveBeenCalled();
    await svc.set('proj-a', { enabled: true, access: 'rls' }, 'owner-a');
    expect(extraRole.endSessions).toHaveBeenCalledTimes(1);
    expect(extraRole.endSessions).toHaveBeenCalledWith(expect.objectContaining({ roleName: rows[0].roleName, keepLogin: true }));
    // After the narrower membership and the anon login default are in place.
    expect(extraRole.endSessions.mock.invocationCallOrder[0]).toBeGreaterThan(extraRole.setLoginDefaults.mock.invocationCallOrder[2]);
    expect((extraRole.provision.mock.calls[2] as any[])[0].memberOf).toEqual(['anon', 'authenticated']);
    // rls again: nothing to end.
    await svc.set('proj-a', { enabled: true, access: 'rls' }, 'owner-a');
    expect(extraRole.endSessions).toHaveBeenCalledTimes(1);
  });

  it('turning it off removes the setting first, then drops the role and forgets it', async () => {
    const { svc, extraRole, rows, project, pgbouncer } = dbDeps();
    await svc.set('proj-a', { enabled: true }, 'owner-a');
    const role = rows[0].roleName;
    pgbouncer.regenerateConfig.mockClear();
    const off = await svc.set('proj-a', { enabled: false }, 'owner-a');
    expect(off).toMatchObject({ enabled: false, access: null, role: null });
    expect(project.modules[DB_MODULE_KEY]).toBeUndefined();
    expect(extraRole.endSessions).toHaveBeenCalledWith(expect.objectContaining({ roleName: role }));
    expect(extraRole.endSessions.mock.invocationCallOrder[0]).toBeLessThan(extraRole.drop.mock.invocationCallOrder[0]);
    expect(extraRole.drop).toHaveBeenCalledWith(expect.objectContaining({ roleName: role, dbName: 'kb_proj_a', reassignTo: 'kb_user_a' }));
    expect(rows).toHaveLength(0);
    expect(pgbouncer.regenerateConfig).toHaveBeenCalled();
    expect(await svc.credentials('proj-a', project.modules)).toBeNull();
  });

  it('is refused for a project without the RLS roles, on a dedicated host, or not active', async () => {
    await expect(dbDeps({ project: { rlsBootstrappedAt: null } }).svc.set('proj-a', { enabled: true }, 'o')).rejects.toThrow(/not installed/);
    await expect(dbDeps({ project: { dbHost: 'dedicated-1' } }).svc.set('proj-a', { enabled: true }, 'o')).rejects.toThrow(/shared database cluster/);
    await expect(dbDeps({ project: { status: 'PAUSED' } }).svc.set('proj-a', { enabled: true }, 'o')).rejects.toThrow(/not active/);
  });

  it('credentials: only while the setting and the server switch are on; the URL is plain to the proxy alias', async () => {
    const { svc, project, config } = dbDeps();
    await svc.set('proj-a', { enabled: true }, 'owner-a');
    const c = await svc.credentials('proj-a', project.modules);
    expect(c).toMatchObject({ dbName: 'kb_proj_a', access: 'rls' });
    const url = new URL(functionDbUrl(c!));
    expect(url.hostname).toBe('basefyio-db.internal');
    expect(url.port).toBe('6432');
    expect(url.pathname).toBe('/kb_proj_a');
    expect(url.searchParams.get('sslmode')).toBe('disable');
    expect(decodeURIComponent(url.password)).toBe(c!.password);
    expect(await svc.credentials('proj-a', {})).toBeNull();
    (config as any).get = (k: string) => (k === 'edgeFunctions.dbPath' ? false : undefined);
    expect(await svc.credentials('proj-a', project.modules)).toBeNull();
    expect(dbPathSetting({ [DB_MODULE_KEY]: { access: 'superuser' } })).toBeNull();
  });
});

describe('Stage 17: the function environment and the egress token', () => {
  function gateway(db: Partial<FunctionDbService> | undefined, cfg: Record<string, unknown> = {}) {
    const prisma = { projectFunctionSecret: { findMany: jest.fn(async () => []) } };
    const config = { get: (k: string) => ({ publicApiUrl: 'https://api.example.test', 'edgeFunctions.egressKey': EGRESS_TEST_KEY, 'edgeFunctions.egressProxyUrl': 'http://egress:3128', ...cfg })[k] };
    return new FunctionsGatewayService(prisma as any, config as any, {} as any, {} as any, {} as any, {} as any, {} as any, undefined, undefined, undefined, undefined, undefined, undefined, db as any);
  }
  const creds = { dbName: 'kb_proj_a', roleName: 'kb_fn_0123456789', password: ['pw', 'runtime', String(Date.now())].join('-'), access: 'rls' as const };
  const project = (modules: unknown, compat = false) => ({ id: 'proj-a', anonKey: 'a', serviceKey: 's', supabaseCompat: compat, modules }) as any;

  it('carries BASEFYIO_DB_URL and a database grant pinned to the role and database only while the path is on', async () => {
    const on = gateway({ available: () => true, credentials: async () => creds });
    const env = await on.buildEnv('proj-a', 'hello', project({ [DB_MODULE_KEY]: { access: 'rls' } }, true), [], ['*', 'db.example.com:5432']);
    expect(env.BASEFYIO_DB_URL).toBe(functionDbUrl(creds));
    expect(env.SUPABASE_DB_URL).toBe(env.BASEFYIO_DB_URL);
    const grant = verifyEgressToken(EGRESS_TEST_KEY, decodeURIComponent(new URL(env.HTTPS_PROXY).password));
    expect(grant?.d).toEqual({ n: 'kb_proj_a', u: 'kb_fn_0123456789' });
    expect(grant?.h).toEqual(['*', 'db.example.com:5432']);
    // The token carries names, never the database password.
    expect(env.HTTPS_PROXY).not.toContain(creds.password);
    expect(Buffer.from(decodeURIComponent(new URL(env.HTTPS_PROXY).password).split('.')[0], 'base64url').toString()).not.toContain(creds.password);

    const off = gateway({ available: () => true, credentials: async () => null });
    const env2 = await off.buildEnv('proj-a', 'hello', project({}), [], ['*']);
    expect(env2.BASEFYIO_DB_URL).toBeUndefined();
    expect(verifyEgressToken(EGRESS_TEST_KEY, decodeURIComponent(new URL(env2.HTTPS_PROXY).password))?.d).toBeUndefined();
    const none = gateway(undefined);
    expect((await none.buildEnv('proj-a', 'hello', project({ [DB_MODULE_KEY]: { access: 'rls' } }), [], ['*'])).BASEFYIO_DB_URL).toBeUndefined();
  });

  it('a credentials failure leaves the path out instead of failing the call', async () => {
    const g = gateway({ available: () => true, credentials: async () => { throw new Error('db down'); } });
    const env = await g.buildEnv('proj-a', 'hello', project({ [DB_MODULE_KEY]: { access: 'rls' } }), [], ['*']);
    expect(env.BASEFYIO_DB_URL).toBeUndefined();
    expect(env.HTTPS_PROXY).toBeDefined();
  });

  it('the environment digest changes when the path is turned on or its access changes (functions reload)', () => {
    const g = gateway({ available: () => true, credentials: async () => creds });
    const d0 = g.envDigest('v1', project({}), [], ['*'], PLAN_FUNCTION_LIMITS.pro);
    const d1 = g.envDigest('v1', project({ [DB_MODULE_KEY]: { access: 'rls' } }), [], ['*'], PLAN_FUNCTION_LIMITS.pro);
    const d2 = g.envDigest('v1', project({ [DB_MODULE_KEY]: { access: 'service' } }), [], ['*'], PLAN_FUNCTION_LIMITS.pro);
    expect(new Set([d0, d1, d2]).size).toBe(3);
    // Unchanged when nothing about it changes (no reload on every call).
    expect(g.envDigest('v1', project({ [DB_MODULE_KEY]: { access: 'rls' } }), [], ['*'], PLAN_FUNCTION_LIMITS.pro)).toBe(d1);
  });
});

describe('Stage 17: the functions role defaults', () => {
  it('sets the starting role and the connection cap with quoted identifiers; refuses anything else', async () => {
    const svc = new ProjectExtraRoleService();
    const sql: string[] = [];
    (svc as any).withClient = async (_t: unknown, fn: (c: any) => Promise<unknown>) => fn({ query: async (q: string) => (sql.push(q), { rows: [] }) });
    await svc.setLoginDefaults({ host: 'h', port: 5432, user: 'u', password: 'p', roleName: 'kb_fn_0123456789', defaultRole: 'anon', connectionLimit: 5 });
    expect(sql).toEqual([`ALTER ROLE "kb_fn_0123456789" SET role = 'anon'`, 'ALTER ROLE "kb_fn_0123456789" CONNECTION LIMIT 5']);
    await expect(svc.setLoginDefaults({ host: 'h', port: 5432, user: 'u', password: 'p', roleName: 'kb_fn_x', defaultRole: 'postgres' as any, connectionLimit: 5 })).rejects.toThrow(BadRequestException);
    await expect(svc.setLoginDefaults({ host: 'h', port: 5432, user: 'u', password: 'p', roleName: 'x"; drop', defaultRole: 'anon', connectionLimit: 5 })).rejects.toThrow(BadRequestException);
    await expect(svc.setLoginDefaults({ host: 'h', port: 5432, user: 'u', password: 'p', roleName: 'kb_fn_x', defaultRole: 'anon', connectionLimit: 0 })).rejects.toThrow(BadRequestException);
  });
});

describe('Stage 17: turning the path off ends the role at once', () => {
  it('no new logins, open sessions terminated; a missing role is not an error', async () => {
    const svc = new ProjectExtraRoleService();
    const sql: Array<[string, unknown[] | undefined]> = [];
    let exists = true;
    (svc as any).withClient = async (_t: unknown, fn: (c: any) => Promise<unknown>) =>
      fn({ query: async (q: string, v?: unknown[]) => (sql.push([q, v]), { rows: [], rowCount: q.startsWith('SELECT 1') ? (exists ? 1 : 0) : 2 }) });
    expect(await svc.endSessions({ host: 'h', port: 5432, user: 'u', password: 'p', roleName: 'kb_fn_0123456789' })).toBe(2);
    expect(sql[1][0]).toBe('ALTER ROLE "kb_fn_0123456789" NOLOGIN');
    expect(sql[2][0]).toMatch(/pg_terminate_backend\(pid\) FROM pg_stat_activity WHERE usename = \$1/);
    expect(sql[2][1]).toEqual(['kb_fn_0123456789']);
    // keepLogin: the sessions end, the role may still log in (access narrowed, not removed).
    sql.length = 0;
    expect(await svc.endSessions({ host: 'h', port: 5432, user: 'u', password: 'p', roleName: 'kb_fn_0123456789', keepLogin: true })).toBe(2);
    expect(sql.map(([q]) => q).some((q) => /NOLOGIN/.test(q))).toBe(false);
    expect(sql[1][0]).toMatch(/pg_terminate_backend/);
    exists = false;
    sql.length = 0;
    expect(await svc.endSessions({ host: 'h', port: 5432, user: 'u', password: 'p', roleName: 'kb_fn_0123456789' })).toBe(0);
    expect(sql).toHaveLength(1);
    await expect(svc.endSessions({ host: 'h', port: 5432, user: 'u', password: 'p', roleName: 'x"; drop' })).rejects.toThrow(BadRequestException);
  });
});

describe('Stage 17: the pooler knows the functions role', () => {
  it('writes login roles and the functions role into the userlist, never group roles', async () => {
    const { PgBouncerService } = await import('../pgbouncer/pgbouncer.service');
    let args: any = null;
    const prisma = { project: { findMany: jest.fn(async (a: unknown) => { args = a; throw new Error('stop here'); }) } };
    const svc = new PgBouncerService(prisma as any, { get: () => undefined } as any);
    await expect(svc.regenerateConfig()).rejects.toThrow('stop here');
    expect(args.select.extraRoles.where).toEqual({ kind: { in: ['login', 'function'] } });
  });
});
