import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { PublicApiController } from './public-api.controller';
import { PublicCollectionApiController } from './public-collection-api.controller';
import { DataApiGuard } from '../../common/guards/data-api.guard';
import { DEFAULT_DATA_ACCESS } from './project-data-access';
import { DEDICATED_PROVISION_FAILED_MESSAGE } from './project-compute';

/**
 * The New project dialog's options as create() sees them: a chosen password, the compute
 * size rule, and the data access settings reaching the RLS bootstrap. The instance is built
 * from the prototype with only the collaborators create() touches.
 */
const TEAM = '2c2d9e3e-2b4b-4a5d-9c8e-1f2a3b4c5d6e';

const PG = {
  host: 'bf-pg-commitcamp_x1',
  port: 5432,
  adminUser: 'postgres',
  adminPassword: 'pg-admin-secret',
  containerName: 'bf-pg-commitcamp_x1',
  volumeName: 'bf-pg-commitcamp_x1-data',
};

function build(
  opts: {
    plan?: { dedicatedDb: boolean; displayName: string } | null;
    dedicatedHost?: boolean;
    provision?: () => Promise<typeof PG>;
  } = {},
) {
  const created: any[] = [];
  const bootstrap: any[] = [];
  const users: Array<[string, string]> = [];
  const sharedDbs: string[] = [];
  const hostDbs: Array<[string, string]> = [];
  const svc: any = Object.create(ProjectsService.prototype);
  svc.logger = { log: () => {}, warn: () => {}, error: () => {} };
  svc.config = { get: (k: string) => ({ 'database.host': 'postgres', 'database.port': 5432 } as any)[k] };
  svc.prisma = {
    project: {
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      create: jest.fn(async ({ data }: any) => {
        created.push(data);
        return { ...data };
      }),
    },
    teamMember: {
      findUnique: jest.fn(async () => ({ role: 'OWNER' })),
      findMany: jest.fn(async () => []),
    },
    user: { findUnique: jest.fn(async () => null) },
  };
  svc.quota = {
    assertCanCreateProject: jest.fn(async () => undefined),
    shouldUseDedicatedDb: jest.fn(async () => opts.plan?.dedicatedDb ?? false),
    getTeamPlan: jest.fn(async () => (opts.plan === undefined ? { dedicatedDb: false, displayName: 'Free' } : opts.plan)),
  };
  svc.infra = {
    isDedicatedDbEnabled: () => opts.dedicatedHost ?? false,
    dedicatedPlacement: async () => ({ regionHasCapacity: opts.dedicatedHost ?? false, full: [] }),
    provisionPostgres: jest.fn(
      opts.provision ??
        (async () => {
          throw new Error('not in this test');
        }),
    ),
    discardPostgresContainer: jest.fn(async () => undefined),
    recordPostgresInfrastructure: jest.fn(async () => undefined),
  };
  svc.uniqueSlug = async () => 'commitcamp_x1';
  svc.uniqueDatabaseNameAndUser = async () => ({ dbName: 'kb_db1', dbUser: 'kb_user_u1' });
  svc.keycloak = {
    assertHealthy: async () => undefined,
    createRealm: jest.fn(async () => undefined),
    finishRealmSetup: jest.fn(async () => undefined),
    createClients: async () => ({ anonKey: 'anon', serviceKey: 'service' }),
    deleteRealm: jest.fn(async () => undefined),
  };
  svc.createDatabase = async (db: string) => void sharedDbs.push(db);
  svc.createDatabaseOnHost = jest.fn(async (db: string, host: string) => void hostDbs.push([db, host]));
  svc.createDatabaseUserOnHost = async (user: string, password: string) => void users.push([user, password]);
  svc.applyRlsBootstrapOnHost = async () => undefined;
  svc.createDatabaseUser = async (user: string, password: string) => void users.push([user, password]);
  svc.applyRlsBootstrap = async (db: string, user: string, flags: unknown) => void bootstrap.push({ db, user, flags });
  svc.sharedAdminTarget = () => ({ host: 'postgres', port: 5432, user: 'admin', password: 'x' });
  svc.provisioning = { installDefaultExtensions: async () => undefined };
  svc.applyNewRoleTimeouts = jest.fn(async () => undefined);
  svc.provisionReadonlyRole = async () => null;
  svc.activity = { append: async () => undefined };
  svc.realtime = { publish: async () => undefined };
  svc.usageService = { incrementProjectCount: async () => undefined };
  svc.pgbouncer = { regenerateConfig: async () => undefined };
  svc.dropDatabase = jest.fn(async () => undefined);
  svc.dropDatabaseUser = jest.fn(async () => undefined);
  svc.dropReadonlyRoleQuietly = jest.fn(async () => undefined);
  return {
    svc: svc as ProjectsService,
    created,
    bootstrap,
    users,
    sharedDbs,
    hostDbs,
    quota: svc.quota,
    infra: svc.infra,
    keycloak: svc.keycloak,
    prisma: svc.prisma,
  };
}

describe('ProjectsService.create — New project dialog options', () => {
  const prev = process.env.ORG_PERMISSIONS_ENFORCED;
  beforeAll(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = 'off';
  });
  afterAll(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = prev;
  });

  it('without the new fields behaves as before: generated password, shared, EU, default data access', async () => {
    const { svc, created, bootstrap, users } = build();
    await svc.create({ teamId: TEAM, name: 'commitcamp' } as any, 'u1');
    expect(users[0][1]).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(created[0]).toMatchObject({
      region: 'eu-central',
      computeTier: 'shared',
      dataApiEnabled: true,
      autoGrantNewTables: true,
      rlsOnNewTables: false,
      dbPassword: users[0][1],
    });
    expect(bootstrap[0]).toEqual({ db: 'kb_db1', user: 'kb_user_u1', flags: DEFAULT_DATA_ACCESS });
  });

  it('uses the password the customer chose', async () => {
    const { svc, created, users } = build();
    await svc.create({ teamId: TEAM, name: 'commitcamp', dbPassword: '  Str0ng-Passw0rd!  ' } as any, 'u1');
    expect(users[0][1]).toBe('Str0ng-Passw0rd!');
    expect(created[0].dbPassword).toBe('Str0ng-Passw0rd!');
  });

  it('refuses a chosen password that breaks the rotation rules, before anything is created', async () => {
    const { svc, users } = build();
    await expect(
      svc.create({ teamId: TEAM, name: 'commitcamp', dbPassword: 'alllowercase123' } as any, 'u1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(users).toHaveLength(0);
  });

  it('answers 400 for a dedicated size on the Free plan', async () => {
    const { svc, users, infra } = build({ plan: { dedicatedDb: false, displayName: 'Free' }, dedicatedHost: true });
    await expect(svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1')).rejects.toThrow(
      new BadRequestException('Dedicated compute is not available on the Free plan'),
    );
    expect(infra.provisionPostgres).not.toHaveBeenCalled();
    expect(users).toHaveLength(0);
  });

  it.each([
    ['Pro', true],
    ['Free', false],
  ])('answers 400 "not available yet" for a dedicated size while dedicated compute is off (%s)', async (name, dedicatedDb) => {
    const { svc, infra, users, created, sharedDbs } = build({ plan: { dedicatedDb, displayName: name }, dedicatedHost: false });
    await expect(svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'small' } as any, 'u1')).rejects.toThrow(
      new BadRequestException('Dedicated compute is not available yet. Create the project with Shared compute.'),
    );
    expect(infra.provisionPostgres).not.toHaveBeenCalled();
    expect(users).toHaveLength(0);
    expect(sharedDbs).toHaveLength(0);
    expect(created).toHaveLength(0);
  });

  it.each([
    ['on', true],
    ['off', false],
  ])('Shared on a Pro plan stays shared with DEDICATED_DB_ENABLED %s', async (_label, dedicatedHost) => {
    const { svc, infra, quota, created, sharedDbs, hostDbs } = build({
      plan: { dedicatedDb: true, displayName: 'Pro' },
      dedicatedHost,
      provision: async () => PG,
    });
    await svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'shared' } as any, 'u1');
    await svc.create({ teamId: TEAM, name: 'commitcamp2' } as any, 'u1');
    expect(infra.provisionPostgres).not.toHaveBeenCalled();
    expect(quota.shouldUseDedicatedDb).not.toHaveBeenCalled();
    expect(hostDbs).toHaveLength(0);
    expect(sharedDbs).toEqual(['kb_db1', 'kb_db1']);
    expect(created.map((c) => [c.computeTier, c.dbHost])).toEqual([
      ['shared', 'postgres'],
      ['shared', 'postgres'],
    ]);
  });

  it('places an accepted dedicated size on its own database, sized from the tier table, and records that size', async () => {
    const { svc, infra, created, sharedDbs, hostDbs } = build({
      plan: { dedicatedDb: true, displayName: 'Pro' },
      dedicatedHost: true,
      provision: async () => PG,
    });
    await svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1');
    expect(infra.provisionPostgres).toHaveBeenCalledWith(expect.objectContaining({ cpuMillis: 250, memoryMb: 512 }));
    expect(hostDbs).toEqual([['kb_db1', PG.host]]);
    expect(sharedDbs).toHaveLength(0);
    expect(created[0]).toMatchObject({ computeTier: 'micro', dbHost: PG.host });
    expect(infra.recordPostgresInfrastructure).toHaveBeenCalledWith(
      expect.objectContaining({ containerName: PG.containerName, cpuMillis: 250, memoryMb: 512 }),
    );
  });

  async function expectHonestFailure(promise: Promise<unknown>) {
    const err = await promise.then(
      () => null,
      (e) => e,
    );
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.message).toBe(DEDICATED_PROVISION_FAILED_MESSAGE);
    expect(err.getResponse()).toMatchObject({ code: 'dedicated_compute_failed' });
    // No cause and no credentials reach the customer.
    expect(JSON.stringify(err.getResponse())).not.toMatch(/docker|pg-admin-secret|ENOENT/i);
  }

  it('fails the create honestly when provisioning throws: nothing created, no shared fallback', async () => {
    const { svc, infra, keycloak, created, sharedDbs, hostDbs, users } = build({
      plan: { dedicatedDb: true, displayName: 'Pro' },
      dedicatedHost: true,
      provision: async () => {
        throw new Error('connect ENOENT /var/run/docker.sock');
      },
    });
    await expectHonestFailure(svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'small' } as any, 'u1'));
    expect(infra.provisionPostgres).toHaveBeenCalledTimes(1);
    expect(sharedDbs).toHaveLength(0);
    expect(hostDbs).toHaveLength(0);
    expect(users).toHaveLength(0);
    expect(keycloak.createRealm).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it('removes the new container and the realm created beside it when the database setup on it fails', async () => {
    const { svc, infra, keycloak, created, sharedDbs } = build({
      plan: { dedicatedDb: true, displayName: 'Pro' },
      dedicatedHost: true,
      provision: async () => PG,
    });
    (svc as any).createDatabaseOnHost = jest.fn(async () => {
      throw new Error('connection refused');
    });
    await expectHonestFailure(svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1'));
    expect(infra.discardPostgresContainer).toHaveBeenCalledWith(PG.containerName, PG.volumeName);
    expect(sharedDbs).toHaveLength(0);
    // The realm is created side by side with the database (#287) and removed on rollback.
    expect(keycloak.deleteRealm).toHaveBeenCalledWith('bf-commitcamp_x1');
    expect((svc as any).dropDatabase).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it('removes the realm and the container when the project row cannot be saved', async () => {
    const { svc, infra, keycloak, prisma, sharedDbs } = build({
      plan: { dedicatedDb: true, displayName: 'Pro' },
      dedicatedHost: true,
      provision: async () => PG,
    });
    prisma.project.create.mockRejectedValueOnce(new Error('unique violation'));
    await expectHonestFailure(svc.create({ teamId: TEAM, name: 'commitcamp', computeTier: 'micro' } as any, 'u1'));
    expect(keycloak.deleteRealm).toHaveBeenCalledWith('bf-commitcamp_x1');
    expect(infra.discardPostgresContainer).toHaveBeenCalledWith(PG.containerName, PG.volumeName);
    expect(infra.recordPostgresInfrastructure).not.toHaveBeenCalled();
    expect(sharedDbs).toHaveLength(0);
  });

  it('a failing shared create still surfaces its own error unchanged', async () => {
    const { svc, infra } = build();
    (svc as any).createDatabase = async () => {
      throw new Error('shared host down');
    };
    await expect(svc.create({ teamId: TEAM, name: 'commitcamp' } as any, 'u1')).rejects.toThrow('shared host down');
    expect(infra.discardPostgresContainer).not.toHaveBeenCalled();
  });

  it('passes the data access settings into the RLS bootstrap and stores them', async () => {
    const { svc, created, bootstrap } = build();
    const dataAccess = { dataApi: false, autoGrantNewTables: false, rlsOnNewTables: true };
    await svc.create({ teamId: TEAM, name: 'commitcamp', dataAccess } as any, 'u1');
    expect(bootstrap[0].flags).toEqual(dataAccess);
    expect(created[0]).toMatchObject({ dataApiEnabled: false, autoGrantNewTables: false, rlsOnNewTables: true });
  });
});

describe('ProjectsService.updateDataAccess', () => {
  function forUpdate(role: string) {
    const svc: any = Object.create(ProjectsService.prototype);
    const updates: any[] = [];
    svc.logger = { log: () => {}, warn: () => {}, error: () => {} };
    svc.prisma = {
      project: {
        findFirst: async () => ({
          id: 'p1',
          slug: 'p1',
          teamId: 't1',
          databaseType: 'NOSQL',
          dbUser: 'kb_user_u1',
          dbName: 'kb_db1',
          dataApiEnabled: true,
          autoGrantNewTables: true,
          rlsOnNewTables: false,
        }),
        update: async ({ data }: any) => void updates.push(data),
      },
      teamMember: { findUnique: async () => ({ role }) },
    };
    svc.activity = { append: jest.fn(async () => undefined) };
    return { svc: svc as ProjectsService, updates, activity: svc.activity };
  }

  it('lets an owner turn the Data API off and records it', async () => {
    const { svc, updates, activity } = forUpdate('OWNER');
    await expect(svc.updateDataAccess('p1', 'u1', { dataApi: false })).resolves.toEqual({
      dataApi: false,
      autoGrantNewTables: true,
      rlsOnNewTables: false,
    });
    expect(updates[0]).toEqual({ dataApiEnabled: false, autoGrantNewTables: true, rlsOnNewTables: false });
    expect(activity.append).toHaveBeenCalledWith('p1', expect.objectContaining({ detail: 'Data API disabled' }));
  });

  it('refuses a member', async () => {
    const { svc } = forUpdate('MEMBER');
    await expect(svc.updateDataAccess('p1', 'u1', { dataApi: false })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('tightenDataAccessGrants is for owners and admins of relational projects only (#315)', async () => {
    await expect(forUpdate('MEMBER').svc.tightenDataAccessGrants('p1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    // The fixture is a document (NoSQL) project: it has no table grants to tighten.
    await expect(forUpdate('OWNER').svc.tightenDataAccessGrants('p1', 'u1')).rejects.toThrow(/relational/);
  });
});

describe('REST data plane', () => {
  it.each([PublicApiController, PublicCollectionApiController])('%p runs DataApiGuard after the key guard', (ctrl) => {
    const guards: unknown[] = Reflect.getMetadata('__guards__', ctrl) ?? [];
    expect(guards).toContain(DataApiGuard);
  });
});
