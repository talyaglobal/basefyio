import { Pool } from 'pg';
import { projectAdminLogin } from './admin-login';
import { resolveDumpLogin } from './backups/dump-login';
import { ProjectsService } from './projects.service';
import { ProjectDatabaseService } from './project-database.service';

const SHARED = { host: 'pg-rw.basefyio-data.svc', port: 5432, user: 'platform', password: 'platform-secret' };
const DEDICATED_HOST = 'p-0f1e2d3c4b5a-rw.basefyio-compute.svc';
const INFRA = { pgAdminUser: 'postgres', pgAdminPassword: 'instance-secret' };

describe('admin login of a project database', () => {
  it('shared cluster: the platform admin, whatever else the row carries', () => {
    expect(projectAdminLogin({ dbHost: SHARED.host, dbPort: 5432, infrastructure: null }, SHARED)).toEqual(SHARED);
    expect(projectAdminLogin({ dbHost: SHARED.host, dbPort: 5432, infrastructure: INFRA }, SHARED)).toEqual(SHARED);
  });

  it('dedicated instance: its own recorded admin login', () => {
    expect(projectAdminLogin({ dbHost: DEDICATED_HOST, dbPort: 5432, infrastructure: INFRA }, SHARED)).toEqual({
      host: DEDICATED_HOST,
      port: 5432,
      user: 'postgres',
      password: 'instance-secret',
    });
  });

  it('a host with no record: none', () => {
    expect(projectAdminLogin({ dbHost: DEDICATED_HOST, dbPort: 5432 }, SHARED)).toBeNull();
    expect(projectAdminLogin({ dbHost: DEDICATED_HOST, dbPort: 5432, infrastructure: { pgAdminUser: 'postgres', pgAdminPassword: null } }, SHARED)).toBeNull();
  });
});

describe('nightly dump login (dump-login.ts)', () => {
  const base = { dbUser: 'kb_user', dbPassword: 'user-secret' };

  it('shared cluster: unchanged, the platform admin', () => {
    expect(resolveDumpLogin({ ...base, dbHost: SHARED.host, dbPort: 5432 }, SHARED)).toEqual({ ...SHARED, admin: true });
  });

  it('dedicated instance: its admin login, so tables owned by postgres and FORCE RLS dump completely', () => {
    expect(resolveDumpLogin({ ...base, dbHost: DEDICATED_HOST, dbPort: 5432, infrastructure: INFRA }, SHARED)).toEqual({
      host: DEDICATED_HOST,
      port: 5432,
      user: 'postgres',
      password: 'instance-secret',
      admin: true,
    });
  });

  it('a dedicated host the caller did not load the record for keeps the project login, as before', () => {
    expect(resolveDumpLogin({ ...base, dbHost: DEDICATED_HOST, dbPort: 5432 }, SHARED)).toEqual({
      host: DEDICATED_HOST,
      port: 5432,
      user: 'kb_user',
      password: 'user-secret',
      admin: false,
    });
  });
});

describe('admin pools reach the project own server', () => {
  const config = {
    get: (k: string) =>
      ({ 'database.host': SHARED.host, 'database.port': 5432, 'database.user': SHARED.user, 'database.password': SHARED.password } as any)[k],
  };

  it('ProjectsService.projectAdminPool: getAdminPool on the shared cluster, the instance login on a dedicated host', async () => {
    const svc: any = Object.create(ProjectsService.prototype);
    svc.config = config;
    const shared: Pool = svc.projectAdminPool({ dbHost: SHARED.host, dbPort: 5432, infrastructure: null });
    const dedicated: Pool = svc.projectAdminPool({ dbHost: DEDICATED_HOST, dbPort: 5432, infrastructure: INFRA });
    const none: Pool = svc.projectAdminPool({ dbHost: DEDICATED_HOST, dbPort: 5432 });
    expect((shared as any).options).toMatchObject({ host: SHARED.host, user: SHARED.user, database: 'postgres' });
    expect((dedicated as any).options).toMatchObject({ host: DEDICATED_HOST, user: 'postgres', password: 'instance-secret', database: 'postgres' });
    // No record: the old pool, which the dedicated server refuses (as before).
    expect((none as any).options).toMatchObject({ host: SHARED.host, user: SHARED.user });
    await Promise.all([shared.end(), dedicated.end(), none.end()]);
  });

  it('ProjectDatabaseService.withProjectDb(asAdmin): the dedicated instance admin, the project role otherwise', async () => {
    const seen: any[] = [];
    const pgMod = require('pg');
    const RealPool = pgMod.Pool;
    pgMod.Pool = jest.fn().mockImplementation((opts: any) => {
      seen.push(opts);
      return { connect: async () => ({ release: () => undefined }), end: async () => undefined };
    });
    try {
      const row = { id: 'p1', teamId: 't', dbHost: DEDICATED_HOST, dbPort: 5432, dbName: 'kb_db', dbUser: 'kb_user', dbPassword: 'user-secret', infrastructure: INFRA };
      const findFirst = jest.fn(async () => row);
      const svc = new ProjectDatabaseService({ project: { findFirst } } as any, config as any);
      await svc.withProjectDb('p1', undefined, async () => 'ok', true);
      await svc.withProjectDb('p1', undefined, async () => 'ok', false);
      expect(seen[0]).toMatchObject({ host: DEDICATED_HOST, user: 'postgres', password: 'instance-secret', database: 'kb_db' });
      expect(seen[1]).toMatchObject({ host: DEDICATED_HOST, user: 'kb_user', password: 'user-secret' });
      expect((findFirst.mock.calls as any[])[0][0]).toMatchObject({ include: { infrastructure: expect.anything() } });
      expect((findFirst.mock.calls as any[])[1][0].include).toBeUndefined();
    } finally {
      pgMod.Pool = RealPool;
    }
  });
});
