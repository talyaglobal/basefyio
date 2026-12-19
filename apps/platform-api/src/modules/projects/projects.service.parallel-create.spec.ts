import { InternalServerErrorException } from '@nestjs/common';
import { ProjectsService } from './projects.service';

/**
 * #287: the database side and the authentication side of a create run side by side. These
 * tests pin the failure matrix: whichever side fails, both settle first, then the realm, the
 * database, the owner role and the companion role are removed in that order, and the error
 * the caller sees is the one it saw before the change.
 */
const TEAM = '2c2d9e3e-2b4b-4a5d-9c8e-1f2a3b4c5d6e';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function build(opts: { dedicated?: boolean } = {}) {
  const log: string[] = [];
  const logLines: string[] = [];
  const svc: any = Object.create(ProjectsService.prototype);
  svc.logger = { log: (m: string) => logLines.push(m), warn: () => {}, error: () => {} };
  svc.config = { get: (k: string) => ({ 'database.host': 'postgres', 'database.port': 5432 } as any)[k] };
  svc.prisma = {
    project: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => {
        log.push('row');
        return { ...data };
      }),
    },
    teamMember: { findUnique: jest.fn(async () => ({ role: 'OWNER' })), findMany: jest.fn(async () => []) },
    user: { findUnique: jest.fn(async () => null) },
  };
  svc.quota = {
    assertCanCreateProject: jest.fn(async () => undefined),
    getTeamPlan: jest.fn(async () => ({ dedicatedDb: true, displayName: 'Pro' })),
  };
  svc.infra = {
    isDedicatedDbEnabled: () => !!opts.dedicated,
    dedicatedPlacement: async () => ({ regionHasCapacity: !!opts.dedicated, full: [] }),
    provisionPostgres: jest.fn(async () => ({
      host: 'bf-pg-x',
      port: 5432,
      adminUser: 'postgres',
      adminPassword: 'pw',
      containerName: 'bf-pg-x',
      volumeName: 'bf-pg-x-data',
    })),
    discardPostgresContainer: jest.fn(async () => void log.push('discard')),
    recordPostgresInfrastructure: jest.fn(async () => undefined),
  };
  svc.uniqueSlug = async () => 'shop_x1';
  svc.newProjectStoragePrefix = async () => null;
  svc.uniqueDatabaseNameAndUser = async () => ({ dbName: 'kb_db1', dbUser: 'kb_user_u1' });
  svc.keycloak = {
    assertHealthy: jest.fn(async () => undefined),
    createRealm: jest.fn(async () => void log.push('createRealm')),
    finishRealmSetup: jest.fn(async () => undefined),
    createClients: jest.fn(async () => {
      log.push('createClients');
      return { anonKey: 'anon', serviceKey: 'service' };
    }),
    deleteRealm: jest.fn(async () => void log.push('deleteRealm')),
  };
  svc.createDatabase = jest.fn(async () => void log.push('createDatabase'));
  svc.createDatabaseUser = jest.fn(async () => void log.push('createDatabaseUser'));
  svc.applyRlsBootstrap = jest.fn(async () => void log.push('rls'));
  svc.createDatabaseOnHost = jest.fn(async () => void log.push('createDatabaseOnHost'));
  svc.createDatabaseUserOnHost = jest.fn(async () => undefined);
  svc.applyRlsBootstrapOnHost = jest.fn(async () => undefined);
  svc.sharedAdminTarget = () => ({ host: 'postgres', port: 5432, user: 'admin', password: 'x' });
  svc.provisioning = { installDefaultExtensions: jest.fn(async () => void log.push('extensions')) };
  svc.applyNewRoleTimeouts = jest.fn(async () => undefined);
  svc.provisionReadonlyRole = jest.fn(async () => {
    log.push('readonly');
    return { user: 'kb_user_u1_readonly', password: 'ro' };
  });
  svc.dropDatabase = jest.fn(async () => void log.push('dropDatabase'));
  svc.dropDatabaseUser = jest.fn(async () => void log.push('dropDatabaseUser'));
  svc.dropReadonlyRoleQuietly = jest.fn(async (name: string) => void log.push(`dropReadonly:${name}`));
  svc.activity = { append: jest.fn(async () => undefined) };
  svc.realtime = { publish: jest.fn(async () => undefined) };
  svc.usageService = { incrementProjectCount: jest.fn(async () => undefined) };
  svc.pgbouncer = { regenerateConfig: jest.fn(async () => undefined) };
  return { svc, log, logLines };
}

const create = (svc: any, extra: Record<string, unknown> = {}) =>
  (svc as ProjectsService).create({ teamId: TEAM, name: 'shop', ...extra } as any, 'u1');

describe('ProjectsService.create — database and authentication side by side (#287)', () => {
  const prev = process.env.ORG_PERMISSIONS_ENFORCED;
  beforeAll(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = 'off';
  });
  afterAll(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = prev;
  });

  it('starts the realm while the database is still being created', async () => {
    const { svc, log } = build();
    const gate = deferred();
    svc.createDatabase = jest.fn(async () => {
      log.push('createDatabase:start');
      await gate.promise;
      log.push('createDatabase:end');
    });
    svc.keycloak.createClients = jest.fn(async () => {
      log.push('createClients');
      gate.resolve();
      return { anonKey: 'anon', serviceKey: 'service' };
    });
    const project: any = await create(svc);
    expect(log.indexOf('createRealm')).toBeLessThan(log.indexOf('createDatabase:end'));
    expect(log.indexOf('row')).toBeGreaterThan(log.indexOf('createDatabase:end'));
    expect(project).toMatchObject({ anonKey: 'anon', serviceKey: 'service', dbReadonlyUser: 'kb_user_u1_readonly' });
  });

  it('sets the session timeouts on the new owner and read-only roles (#450)', async () => {
    const { svc } = build();
    await create(svc);
    expect(svc.applyNewRoleTimeouts).toHaveBeenCalledWith(expect.objectContaining({ host: 'postgres' }), ['kb_user_u1', 'kb_user_u1_readonly']);
  });

  it('creates the realm of a new project with the new-project defaults (#439, #445)', async () => {
    const { svc } = build();
    await create(svc);
    expect(svc.keycloak.createRealm).toHaveBeenCalledWith(expect.any(String), { newProject: true, deferSetup: true });
    expect(svc.keycloak.finishRealmSetup).toHaveBeenCalledTimes(1);
  });

  it('starts a new project with TLS required and the address list off', async () => {
    const { svc } = build();
    await create(svc);
    expect(svc.prisma.project.create.mock.calls[0][0].data.networkRestriction).toEqual({ create: { enabled: false, tlsRequired: true } });
  });

  it('logs every step and one summary line', async () => {
    const { svc, logLines } = build();
    await create(svc);
    expect(logLines.some((l) => /^project-create step database ok \d+ms$/.test(l))).toBe(true);
    expect(logLines.some((l) => /^project-create step authentication ok \d+ms$/.test(l))).toBe(true);
    const summary = logLines.find((l) => l.startsWith('project-create timings: '));
    expect(summary).toMatch(/checks=\d+ms .*keycloak_health=\d+ms .*database=\d+ms.*project_row=\d+ms.* total=\d+ms$/);
  });

  it('writes the summary line on failure too', async () => {
    const { svc, logLines } = build();
    svc.createDatabase = jest.fn(async () => {
      throw new Error('shared host down');
    });
    await expect(create(svc)).rejects.toThrow('shared host down');
    expect(logLines.find((l) => l.startsWith('project-create timings: '))).toMatch(/database=\d+ms\(failed\)/);
  });

  it('database side fails: its error unchanged, the realm and the database side removed in order, no row', async () => {
    const { svc, log } = build();
    svc.createDatabaseUser = jest.fn(async () => {
      log.push('createDatabaseUser:throw');
      throw new Error('role limit reached');
    });
    await expect(create(svc)).rejects.toThrow('role limit reached');
    const rollback = log.slice(log.indexOf('deleteRealm'));
    expect(rollback).toEqual(['deleteRealm', 'dropDatabase', 'dropDatabaseUser', 'dropReadonly:kb_user_u1_readonly']);
    expect(log).not.toContain('row');
    expect(log).toContain('createClients');
  });

  it('authentication side fails: 500 as before, waits for the database side, then removes everything in order', async () => {
    const { svc, log } = build();
    const gate = deferred();
    svc.applyRlsBootstrap = jest.fn(async () => {
      await gate.promise;
      log.push('rls');
    });
    svc.keycloak.createClients = jest.fn(async () => {
      gate.resolve();
      throw new Error('keycloak 502');
    });
    const err = await create(svc).then(
      () => null,
      (e) => e,
    );
    expect(err).toBeInstanceOf(InternalServerErrorException);
    expect(err.message).toBe('Failed to provision authentication realm: keycloak 502');
    // The database side finished (companion role included) before the rollback began.
    expect(log.indexOf('readonly')).toBeLessThan(log.indexOf('deleteRealm'));
    expect(log.slice(log.indexOf('deleteRealm'))).toEqual([
      'deleteRealm',
      'dropDatabase',
      'dropDatabaseUser',
      'dropReadonly:kb_user_u1_readonly',
    ]);
    expect(log).not.toContain('row');
  });

  it('both sides fail: the database error goes up and the rollback runs once', async () => {
    const { svc, log } = build();
    svc.createDatabase = jest.fn(async () => {
      throw new Error('disk full');
    });
    svc.keycloak.createRealm = jest.fn(async () => {
      throw new Error('realm exists');
    });
    await expect(create(svc)).rejects.toThrow('disk full');
    expect(log.filter((l) => l === 'deleteRealm')).toHaveLength(1);
    expect(log.filter((l) => l === 'dropDatabase')).toHaveLength(1);
  });

  it('a realm that cannot be deleted does not stop the database rollback', async () => {
    const { svc, log } = build();
    svc.keycloak.createClients = jest.fn(async () => {
      throw new Error('keycloak 502');
    });
    svc.keycloak.deleteRealm = jest.fn(async () => {
      throw new Error('keycloak still down');
    });
    await expect(create(svc)).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(log).toContain('dropDatabase');
    expect(log).toContain('dropDatabaseUser');
  });

  it('dedicated size, authentication fails: the container is removed, the shared host is not touched', async () => {
    const { svc, log } = build({ dedicated: true });
    svc.keycloak.createClients = jest.fn(async () => {
      throw new Error('keycloak 502');
    });
    await expect(create(svc, { computeTier: 'micro' })).rejects.toThrow(
      'Failed to provision authentication realm: keycloak 502',
    );
    expect(log).toContain('deleteRealm');
    expect(log).toContain('discard');
    expect(svc.dropDatabase).not.toHaveBeenCalled();
    expect(log.indexOf('deleteRealm')).toBeLessThan(log.indexOf('discard'));
  });

  it('checks Keycloak before anything is provisioned', async () => {
    const { svc, log } = build();
    svc.keycloak.assertHealthy = jest.fn(async () => {
      throw new Error('Keycloak is unavailable');
    });
    await expect(create(svc)).rejects.toThrow('Keycloak is unavailable');
    expect(log).toEqual([]);
  });
});
