import { ConflictException } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { ProjectsController } from './projects.controller';
import {
  BRANCH_LATE_CLEANUP_HOLD_MS,
  BRANCH_STUCK_MESSAGE,
  initialProvisioningState,
  PROVISIONING_STUCK_MESSAGE,
} from './project-provisioning-state';
import { wantsAsyncCreate } from './project-async-create';

/**
 * #331: async create. The row is saved as PROVISIONING and answered at once; the setup runs
 * in the background, records its steps, ends ACTIVE or FAILED (with everything removed), and
 * the sweep fails a project whose replica disappeared.
 */
const TEAM = '2c2d9e3e-2b4b-4a5d-9c8e-1f2a3b4c5d6e';

function build() {
  const log: string[] = [];
  const updates: Array<{ where: any; data: any }> = [];
  const svc: any = Object.create(ProjectsService.prototype);
  svc.provisioningInflight = new Set();
  svc.provisioningRuns = new Map();
  svc.logger = { log: () => {}, warn: () => {}, error: () => {} };
  svc.config = { get: (k: string) => ({ 'database.host': 'postgres', 'database.port': 5432 } as any)[k] };
  svc.prisma = {
    project: {
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      create: jest.fn(async ({ data }: any) => {
        log.push(`row:${data.status ?? 'ACTIVE'}`);
        return { createdAt: new Date(), ...data };
      }),
      updateMany: jest.fn(async (args: any) => {
        updates.push(args);
        return { count: 1 };
      }),
      delete: jest.fn(async () => void log.push('deleteRow')),
      deleteMany: jest.fn(async () => {
        log.push('deleteRow');
        return { count: 1 };
      }),
    },
    teamMember: { findUnique: jest.fn(async () => ({ role: 'OWNER' })), findMany: jest.fn(async () => []) },
    user: { findUnique: jest.fn(async () => null) },
  };
  svc.quota = { assertCanCreateProject: jest.fn(async () => undefined), getTeamPlan: jest.fn(async () => null) };
  svc.infra = { isDedicatedDbEnabled: () => false, dedicatedPlacement: async () => ({ regionHasCapacity: false, full: [] }) };
  svc.uniqueSlug = async () => 'shop_x1';
  svc.newProjectStoragePrefix = async () => null;
  svc.uniqueDatabaseNameAndUser = async () => ({ dbName: 'kb_db1', dbUser: 'kb_user_u1' });
  svc.keycloak = {
    assertHealthy: jest.fn(async () => undefined),
    createRealm: jest.fn(async () => void log.push('createRealm')),
    finishRealmSetup: jest.fn(async () => undefined),
    createClients: jest.fn(async () => ({ anonKey: 'anon', serviceKey: 'service' })),
    deleteRealm: jest.fn(async (r: string) => void log.push(`deleteRealm:${r}`)),
  };
  svc.createDatabase = jest.fn(async () => void log.push('createDatabase'));
  svc.createDatabaseUser = jest.fn(async () => undefined);
  svc.applyRlsBootstrap = jest.fn(async () => undefined);
  svc.sharedAdminTarget = () => ({ host: 'postgres', port: 5432, user: 'admin', password: 'x' });
  svc.provisioning = { installDefaultExtensions: jest.fn(async () => undefined) };
  svc.applyNewRoleTimeouts = jest.fn(async () => undefined);
  svc.provisionReadonlyRole = jest.fn(async () => ({ user: 'kb_user_u1_readonly', password: 'ro' }));
  svc.dropDatabase = jest.fn(async (n: string) => void log.push(`dropDatabase:${n}`));
  svc.dropDatabaseUser = jest.fn(async (n: string) => void log.push(`dropDatabaseUser:${n}`));
  svc.dropReadonlyRoleQuietly = jest.fn(async (n: string) => void log.push(`dropReadonly:${n}`));
  svc.activity = { append: jest.fn(async () => undefined) };
  svc.realtime = { publish: jest.fn(async () => undefined) };
  svc.usageService = {
    incrementProjectCount: jest.fn(async () => undefined),
    decrementProjectCount: jest.fn(async () => undefined),
  };
  svc.pgbouncer = { regenerateConfig: jest.fn(async () => undefined) };
  return { svc, log, updates };
}

const DTO = { teamId: TEAM, name: 'shop' } as any;

describe('ProjectsService.createAsync (#331)', () => {
  const prevPerm = process.env.ORG_PERMISSIONS_ENFORCED;
  const prevSwitch = process.env.PROJECT_ASYNC_CREATE;
  beforeAll(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = 'off';
  });
  beforeEach(() => {
    process.env.PROJECT_ASYNC_CREATE = 'on';
  });
  afterAll(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = prevPerm;
    process.env.PROJECT_ASYNC_CREATE = prevSwitch;
  });

  it('with the switch off, serves the request synchronously (201 path)', async () => {
    process.env.PROJECT_ASYNC_CREATE = '';
    const { svc, log } = build();
    const out = await svc.createAsync(DTO, 'u1');
    expect(out.accepted).toBe(false);
    expect(out.project).toMatchObject({ anonKey: 'anon' });
    expect(log).toContain('row:ACTIVE');
  });

  it('keeps a dedicated size on the synchronous path', async () => {
    const { svc } = build();
    svc.create = jest.fn(async () => ({ id: 'p' }));
    const out = await svc.createAsync({ ...DTO, computeTier: 'micro' }, 'u1');
    expect(out.accepted).toBe(false);
    expect(svc.create).toHaveBeenCalled();
  });

  it('answers with a PROVISIONING row before anything is provisioned, then finishes it in the background', async () => {
    const { svc, log, updates } = build();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    svc.createDatabase = jest.fn(async () => {
      await gate;
      log.push('createDatabase');
    });
    const out = await svc.createAsync(DTO, 'u1');
    expect(out.accepted).toBe(true);
    expect(out.project.status).toBe('PROVISIONING');
    expect(out.project.anonKey).toMatch(/^provisioning_[0-9a-f]{48}$/);
    expect(out.project.provisioningState.steps.database.state).toBe('pending');
    expect(log).not.toContain('createDatabase');
    // Counts toward the plan from the moment the row exists.
    expect(svc.usageService.incrementProjectCount).toHaveBeenCalledWith(TEAM);

    release();
    await svc.provisioningRunFor(out.project.id);
    const activate = updates.find((u) => u.data.status === 'ACTIVE')!;
    expect(activate.where).toEqual({ id: out.project.id, status: 'PROVISIONING' });
    expect(activate.data).toMatchObject({
      anonKey: 'anon',
      serviceKey: 'service',
      dbReadonlyUser: 'kb_user_u1_readonly',
      provisioningError: null,
    });
    expect(Object.values(activate.data.provisioningState.steps).every((s: any) => s.state === 'done')).toBe(true);
    // Progress was recorded on the way: the database step was seen running.
    expect(
      updates.some((u) => u.data.provisioningState?.steps?.database?.state === 'running' && !u.data.status),
    ).toBe(true);
    expect(svc.activity.append).toHaveBeenCalled();
    expect(svc.usageService.decrementProjectCount).not.toHaveBeenCalled();
  });

  it('a failing setup is rolled back, marked FAILED with a reason, and gives the plan slot back', async () => {
    const { svc, log, updates } = build();
    svc.keycloak.createClients = jest.fn(async () => {
      throw new Error('keycloak 502');
    });
    const out = await svc.createAsync(DTO, 'u1');
    await svc.provisioningRunFor(out.project.id);
    expect(log).toEqual(
      expect.arrayContaining([
        'deleteRealm:bf-shop_x1',
        'dropDatabase:kb_db1',
        'dropDatabaseUser:kb_user_u1',
        'dropReadonly:kb_user_u1_readonly',
      ]),
    );
    const failed = updates.find((u) => u.data.status === 'FAILED')!;
    expect(failed.where).toEqual({ id: out.project.id, status: 'PROVISIONING' });
    expect(failed.data.provisioningError).toBe(
      'Project setup failed: Failed to provision authentication realm: keycloak 502',
    );
    expect(failed.data.provisioningState.steps.authentication.state).toBe('failed');
    expect(updates.some((u) => u.data.status === 'ACTIVE')).toBe(false);
    expect(svc.usageService.decrementProjectCount).toHaveBeenCalledWith(TEAM);
  });

  it('removes what it created when the row left PROVISIONING during the setup (swept or deleted)', async () => {
    const { svc, log } = build();
    svc.prisma.project.updateMany = jest.fn(async (args: any) => ({ count: args.data.status === 'ACTIVE' ? 0 : 1 }));
    const out = await svc.createAsync(DTO, 'u1');
    await svc.provisioningRunFor(out.project.id);
    expect(log).toEqual(expect.arrayContaining(['deleteRealm:bf-shop_x1', 'dropDatabase:kb_db1']));
    expect(svc.activity.append).not.toHaveBeenCalled();
  });

  it('writes the network rule row with TLS required when it accepts a project', async () => {
    const { svc } = build();
    await svc.createAsync(DTO, 'u1');
    expect(svc.prisma.project.create.mock.calls[0][0].data.networkRestriction).toEqual({
      create: { enabled: false, tlsRequired: true },
    });
  });

  it('answers a repeat of the same name by the same user with the project being set up', async () => {
    const { svc } = build();
    const existing = { id: 'p1', name: 'shop', slug: 'shop_x1', teamId: TEAM, status: 'PROVISIONING' };
    svc.prisma.project.findFirst = jest.fn(async () => existing);
    const out = await svc.createAsync({ ...DTO, name: ' Shop ' }, 'u1');
    expect(out).toEqual({ project: existing, accepted: true, existing: true });
    expect(svc.prisma.project.create).not.toHaveBeenCalled();
    expect(svc.prisma.project.findFirst.mock.calls[0][0].where).toMatchObject({
      createdBy: 'u1',
      status: 'PROVISIONING',
      name: { equals: 'Shop', mode: 'insensitive' },
    });
  });

  it('runs the cheap checks synchronously: quota refusal creates no row', async () => {
    const { svc } = build();
    svc.quota.assertCanCreateProject = jest.fn(async () => {
      throw new Error('You have reached the maximum of 2 projects');
    });
    await expect(svc.createAsync(DTO, 'u1')).rejects.toThrow('maximum of 2 projects');
    expect(svc.prisma.project.create).not.toHaveBeenCalled();
  });
});

describe('ProjectsService.sweepStuckProvisioning (#331)', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const row = (id: string, startedMinAgo: number) => ({
    id,
    name: id,
    slug: id,
    teamId: TEAM,
    createdBy: 'u1',
    keycloakRealm: `bf-${id}`,
    dbName: `kb_${id}`,
    dbUser: `kb_user_${id}`,
    dbReadonlyUser: null,
    status: 'PROVISIONING',
    updatedAt: new Date(now.getTime() - startedMinAgo * 60_000),
    provisioningState: initialProvisioningState(new Date(now.getTime() - startedMinAgo * 60_000)),
  });

  it('fails projects stuck over ten minutes, removes their resources and leaves fresh ones alone', async () => {
    const { svc, log, updates } = build();
    svc.prisma.project.findMany = jest.fn(async () => [row('old', 11), row('new', 2)]);
    await expect(svc.sweepStuckProvisioning(now)).resolves.toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0].where).toEqual({ id: 'old', status: 'PROVISIONING' });
    expect(updates[0].data).toMatchObject({ status: 'FAILED', provisioningError: PROVISIONING_STUCK_MESSAGE });
    expect(log).toEqual([
      'deleteRealm:bf-old',
      'dropDatabase:kb_old',
      'dropDatabaseUser:kb_user_old',
      'dropReadonly:kb_user_old_readonly',
    ]);
    expect(svc.usageService.decrementProjectCount).toHaveBeenCalledTimes(1);
  });

  it('skips a project another replica already moved on', async () => {
    const { svc, log } = build();
    svc.prisma.project.findMany = jest.fn(async () => [row('old', 30)]);
    svc.prisma.project.updateMany = jest.fn(async () => ({ count: 0 }));
    await expect(svc.sweepStuckProvisioning(now)).resolves.toBe(0);
    expect(log).toEqual([]);
  });

  it('never throws when the database is unreachable', async () => {
    const { svc } = build();
    svc.prisma.project.findMany = jest.fn(async () => {
      throw new Error('db down');
    });
    await expect(svc.sweepStuckProvisioning(now)).resolves.toBe(0);
  });
});

describe('retry and delete of a failed setup (#331)', () => {
  const failedRow = {
    id: 'p1',
    name: 'shop',
    slug: 'shop_x1',
    teamId: TEAM,
    status: 'FAILED',
    description: null,
    databaseType: 'RELATIONAL',
    region: 'eu-central',
    dataApiEnabled: true,
    autoGrantNewTables: true,
    rlsOnNewTables: false,
    storagePrefix: null,
    dbName: 'kb_db1',
    dbUser: 'kb_user_u1',
    dbPassword: 'pw',
    keycloakRealm: 'bf-shop_x1',
    provisioningState: { ...initialProvisioningState(new Date()), input: { starter: 'CRM' } },
  };
  beforeAll(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = 'off';
  });

  it('retries a FAILED project under the same names and ends ACTIVE', async () => {
    const { svc, updates, log } = build();
    svc.prisma.project.findFirst = jest.fn(async () => failedRow);
    const out = await svc.retryProvisioning('p1', 'u1');
    expect(out).toMatchObject({ id: 'p1', status: 'PROVISIONING' });
    expect(updates[0]).toMatchObject({ where: { id: 'p1', status: 'FAILED' }, data: { status: 'PROVISIONING' } });
    expect(updates[0].data.provisioningState.attempt).toBe(2);
    await svc.provisioningRunFor('p1');
    expect(log).toContain('createRealm');
    expect(updates.some((u) => u.data.status === 'ACTIVE')).toBe(true);
    expect(svc.quota.assertCanCreateProject).toHaveBeenCalledWith(TEAM);
  });

  it('refuses to retry a project that is not FAILED', async () => {
    const { svc } = build();
    svc.prisma.project.findFirst = jest.fn(async () => ({ ...failedRow, status: 'PROVISIONING' }));
    await expect(svc.retryProvisioning('p1', 'u1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('deletes a FAILED project outright and refuses one still PROVISIONING', async () => {
    const { svc, log } = build();
    svc.findOne = jest.fn(async () => ({ ...failedRow, createdBy: 'u1' }));
    await expect(svc.remove('p1', 'u1')).resolves.toEqual({ message: 'Project deleted' });
    expect(log).toEqual(expect.arrayContaining(['deleteRealm:bf-shop_x1', 'dropDatabase:kb_db1', 'deleteRow']));
    svc.findOne = jest.fn(async () => ({ ...failedRow, status: 'PROVISIONING', createdBy: 'u1' }));
    const err: any = await svc.remove('p1', 'u1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ code: 'PROJECT_PROVISIONING', details: { action: 'delete' } });
  });
});

describe('ProjectsController POST /projects (#331)', () => {
  function controller(svc: any) {
    return new ProjectsController(svc, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  }
  const user = { sub: 'u1' } as any;

  it('stays synchronous by default and strips the async flag', async () => {
    const svc = { create: jest.fn(async () => ({ id: 'p', dbPassword: 'pw', serviceKey: 's', anonKey: 'a' })), createAsync: jest.fn() };
    const res = { status: jest.fn() };
    const out: any = await controller(svc).create({ ...DTO, async: false } as any, user, undefined, res as any);
    expect(svc.create).toHaveBeenCalledWith(DTO, 'u1');
    expect(svc.createAsync).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(out).toMatchObject({ id: 'p', dbPassword: 'pw', serviceKey: 's' });
  });

  it.each([
    ['?async=1', '1', undefined],
    ['body async: true', undefined, true],
  ])('answers 202 for %s without any secret', async (_l, query, bodyFlag) => {
    const row = { id: 'p', name: 'shop', slug: 'shop_x1', teamId: TEAM, status: 'PROVISIONING', dbPassword: 'pw', serviceKey: 'x', anonKey: 'provisioning_x' };
    const svc = { create: jest.fn(), createAsync: jest.fn(async () => ({ project: row, accepted: true })) };
    const res = { status: jest.fn() };
    const out: any = await controller(svc).create({ ...DTO, ...(bodyFlag ? { async: true } : {}) } as any, user, query, res as any);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(svc.createAsync).toHaveBeenCalledWith(DTO, 'u1');
    expect(out).toMatchObject({ id: 'p', status: 'PROVISIONING', existing: false, statusUrl: '/api/projects/p/provisioning' });
    expect(JSON.stringify(out)).not.toMatch(/pw|provisioning_x|"serviceKey"/);
  });

  it('answers 201 with the ready project when the server served the async request synchronously', async () => {
    const svc = { createAsync: jest.fn(async () => ({ project: { id: 'p', dbPassword: 'pw', serviceKey: 's' }, accepted: false })) };
    const res = { status: jest.fn() };
    const out: any = await controller(svc).create(DTO, user, 'true', res as any);
    expect(res.status).not.toHaveBeenCalled();
    expect(out).toMatchObject({ id: 'p', dbPassword: 'pw', serviceKey: 's' });
  });

  it('reads the async flag strictly', () => {
    expect(wantsAsyncCreate('1', undefined)).toBe(true);
    expect(wantsAsyncCreate('TRUE', undefined)).toBe(true);
    expect(wantsAsyncCreate('0', undefined)).toBe(false);
    expect(wantsAsyncCreate(undefined, false)).toBe(false);
    expect(wantsAsyncCreate(['1'], undefined)).toBe(false);
  });
});

describe('ProjectsService.createBranchAsync (#178, #297)', () => {
  const BRANCH = { parentProjectId: 'parent', branchName: 'pr-42', dataMode: 'schema' as const };
  const BRANCH_DTO = { teamId: TEAM, name: 'Shop [pr-42]' } as any;
  beforeAll(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = 'off';
  });

  it('answers with a PROVISIONING branch row at once, sets it up, then starts the copy', async () => {
    const { svc, log, updates } = build();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    svc.createDatabase = jest.fn(async () => {
      await gate;
      log.push('createDatabase');
    });
    const onActive = jest.fn(async () => void log.push('copy'));
    const row = await svc.createBranchAsync(BRANCH_DTO, 'u1', BRANCH, { deadlineMs: 60_000, onActive });
    expect(row.status).toBe('PROVISIONING');
    expect(row).toMatchObject({ parentProjectId: 'parent', branchName: 'pr-42', branchSyncStatus: 'pending', importSource: 'BRANCH' });
    expect(log).not.toContain('createDatabase');
    expect(onActive).not.toHaveBeenCalled();

    release();
    await svc.provisioningRunFor(row.id);
    expect(updates.some((u) => u.data.status === 'ACTIVE')).toBe(true);
    expect(onActive).toHaveBeenCalledWith(row.id);
    expect(log.indexOf('copy')).toBeGreaterThan(log.indexOf('createDatabase'));
    // A branch never holds a plan slot and gets no default extensions (it copies its parent's).
    expect(svc.usageService.incrementProjectCount).not.toHaveBeenCalled();
    expect(svc.quota.assertCanCreateProject).not.toHaveBeenCalled();
    expect(svc.provisioning.installDefaultExtensions).not.toHaveBeenCalled();
  });

  it('fails a setup that hangs past the deadline with a clear reason, then removes what finishes late', async () => {
    const { svc, log, updates } = build();
    let release!: () => void;
    const hung = new Promise<void>((r) => (release = r));
    svc.createDatabase = jest.fn(async () => {
      await hung;
      log.push('createDatabase');
    });
    const onActive = jest.fn(async () => undefined);
    const row = await svc.createBranchAsync(BRANCH_DTO, 'u1', BRANCH, { deadlineMs: 30, onActive });
    await svc.provisioningRunFor(row.id);

    const failed = updates.find((u) => u.data.status === 'FAILED')!;
    expect(failed.where).toEqual({ id: row.id, status: 'PROVISIONING' });
    expect(failed.data.provisioningError).toMatch(/did not finish within .*still running: database/);
    expect(failed.data.branchSyncStatus).toBe('failed');
    expect(failed.data.branchSyncError).toBe(failed.data.provisioningError);
    expect(failed.data.provisioningState.steps.database.state).toBe('failed');
    expect(svc.usageService.decrementProjectCount).not.toHaveBeenCalled();
    expect(onActive).not.toHaveBeenCalled();

    // The hung step finishes after all: nothing it created may survive without a row.
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(log).toEqual(expect.arrayContaining(['deleteRealm:bf-shop_x1', 'dropDatabase:kb_db1']));
    expect(updates.some((u) => u.data.status === 'ACTIVE')).toBe(false);
  });

  it('marks a failed branch setup on the copy status too and gives no plan slot back', async () => {
    const { svc, updates } = build();
    svc.keycloak.createClients = jest.fn(async () => {
      throw new Error('keycloak 502');
    });
    const row = await svc.createBranchAsync(BRANCH_DTO, 'u1', BRANCH, { deadlineMs: 60_000, onActive: jest.fn() });
    await svc.provisioningRunFor(row.id);
    const failed = updates.find((u) => u.data.status === 'FAILED')!;
    expect(failed.data).toMatchObject({ branchSyncStatus: 'failed' });
    expect(failed.data.branchSyncError).toMatch(/keycloak 502/);
    expect(svc.usageService.decrementProjectCount).not.toHaveBeenCalled();
  });

  it('runs the cheap checks first: a refused plan creates no row', async () => {
    const { svc } = build();
    svc.keycloak.assertHealthy = jest.fn(async () => {
      throw new Error('Keycloak is unavailable');
    });
    await expect(
      svc.createBranchAsync(BRANCH_DTO, 'u1', BRANCH, { deadlineMs: 60_000, onActive: jest.fn() }),
    ).rejects.toThrow('Keycloak is unavailable');
    expect(svc.prisma.project.create).not.toHaveBeenCalled();
  });

  it('the sweep fails a branch whose replica went away sooner, without touching the plan count', async () => {
    const now = new Date('2026-12-07T12:00:00Z');
    const { svc, updates, log } = build();
    const branchRow = (id: string, minAgo: number) => ({
      id,
      name: id,
      slug: id,
      teamId: TEAM,
      createdBy: 'u1',
      keycloakRealm: `bf-${id}`,
      dbName: `kb_${id}`,
      dbUser: `kb_user_${id}`,
      dbReadonlyUser: null,
      status: 'PROVISIONING',
      parentProjectId: 'parent',
      updatedAt: new Date(now.getTime() - minAgo * 60_000),
      provisioningState: initialProvisioningState(new Date(now.getTime() - minAgo * 60_000)),
    });
    svc.prisma.project.findMany = jest.fn(async () => [branchRow('old', 8), branchRow('running', 4)]);
    await expect(svc.sweepStuckProvisioning(now)).resolves.toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0].where).toEqual({ id: 'old', status: 'PROVISIONING' });
    expect(updates[0].data).toMatchObject({
      status: 'FAILED',
      provisioningError: BRANCH_STUCK_MESSAGE,
      branchSyncStatus: 'failed',
      branchSyncError: BRANCH_STUCK_MESSAGE,
    });
    expect(log).toEqual(expect.arrayContaining(['deleteRealm:bf-old', 'dropDatabase:kb_old']));
    expect(svc.usageService.decrementProjectCount).not.toHaveBeenCalled();
  });

  it('the generic retry refuses a branch row (it would come back as an ordinary empty project)', async () => {
    const { svc } = build();
    svc.prisma.project.findFirst = jest.fn(async () => ({ id: 'b1', teamId: TEAM, status: 'FAILED', parentProjectId: 'parent' }));
    await expect(svc.retryProvisioning('b1', 'u1')).rejects.toMatchObject({
      response: { code: 'BRANCH_RETRY_ON_PARENT' },
    });
  });
});

describe('branch setup past its deadline, restarts and parent deletion (#178 review)', () => {
  const BRANCH = { parentProjectId: 'parent', branchName: 'pr-42', dataMode: 'schema' as const };
  const BRANCH_DTO = { teamId: TEAM, name: 'Shop [pr-42]' } as any;
  beforeAll(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = 'off';
  });

  async function deadlineFailure() {
    const b = build();
    let release!: () => void;
    const hung = new Promise<void>((r) => (release = r));
    b.svc.createDatabase = jest.fn(async () => {
      await hung;
      b.log.push('createDatabase');
    });
    const row = await b.svc.createBranchAsync(BRANCH_DTO, 'u1', BRANCH, { deadlineMs: 20, onActive: jest.fn() });
    await b.svc.provisioningRunFor(row.id);
    const failed = b.updates.find((u) => u.data.status === 'FAILED')!;
    return { ...b, row, failed, release };
  }

  it('removes the resources by name at the deadline and holds retry/delete until the late work settles', async () => {
    const { svc, log, failed, row, release, updates } = await deadlineFailure();
    // Removed at once, before the hung step ever returns: nothing is left if this replica dies now.
    expect(log).toEqual(expect.arrayContaining(['deleteRealm:bf-shop_x1', 'dropDatabase:kb_db1', 'dropDatabaseUser:kb_user_u1']));
    expect(log).not.toContain('createDatabase');
    expect(failed.data.provisioningError).toMatch(/being removed/);
    const until = Date.parse(failed.data.provisioningState.lateCleanupUntil);
    expect(until - Date.now()).toBeGreaterThan(BRANCH_LATE_CLEANUP_HOLD_MS - 5_000);

    // Deadline, then retry: refused with the seconds to wait while the late work may run.
    svc.prisma.project.findFirst = jest.fn(async () => ({ id: row.id, status: 'FAILED', provisioningState: failed.data.provisioningState }));
    await expect(svc.assertSetupSettled(row.id)).rejects.toMatchObject({
      response: { code: 'SETUP_STILL_SETTLING', retryAfterSeconds: expect.any(Number) },
    });
    // Once the hold has passed, the retry may go ahead.
    await expect(svc.assertSetupSettled(row.id, new Date(until + 1000))).resolves.toBeUndefined();

    // The hung step finishes: its work is rolled back and the hold is cleared at once.
    release();
    await new Promise((r) => setTimeout(r, 10));
    const cleared = updates.find((u) => u.where.status === 'FAILED' && u.data.provisioningState && !u.data.status);
    expect(cleared?.data.provisioningState.lateCleanupUntil).toBeUndefined();
    expect(log.filter((l) => l === 'dropDatabase:kb_db1').length).toBeGreaterThanOrEqual(2);
  });

  it('after a restart, deleting the FAILED row cleans up by its stored names, and keeps the row if that fails', async () => {
    const { svc, log } = build();
    const stored = {
      id: 'b1',
      name: 'Shop [pr-42]',
      slug: 'shop-pr-42',
      teamId: TEAM,
      status: 'FAILED',
      createdBy: 'u1',
      keycloakRealm: 'bf-shop-pr-42',
      dbName: 'kb_b1',
      dbUser: 'kb_user_b1',
      dbReadonlyUser: null,
    };
    svc.findOne = jest.fn(async () => stored);
    // The hold expired with the replica that set it: nothing in memory remembers the attempt.
    svc.prisma.project.findFirst = jest.fn(async () => ({ provisioningState: null }));
    svc.dropDatabase = jest.fn(async () => {
      throw new Error('connection refused');
    });
    await expect(svc.remove('b1', 'u1')).rejects.toMatchObject({ response: { code: 'FAILED_SETUP_CLEANUP_PENDING' } });
    expect(log).not.toContain('deleteRow');
    // The claim is given back: the row is FAILED again and still names what must go.
    const calls = svc.prisma.project.updateMany.mock.calls.map((c: any) => c[0]);
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ where: { id: 'b1', status: 'FAILED' }, data: expect.objectContaining({ status: 'DELETED' }) }),
        expect.objectContaining({ where: { id: 'b1', status: 'DELETED' }, data: { status: 'FAILED', deletedAt: null } }),
      ]),
    );

    svc.dropDatabase = jest.fn(async (n: string) => void log.push(`dropDatabase:${n}`));
    await expect(svc.remove('b1', 'u1')).resolves.toEqual({ message: 'Project deleted' });
    expect(log).toEqual(expect.arrayContaining(['deleteRealm:bf-shop-pr-42', 'dropDatabase:kb_b1', 'dropDatabaseUser:kb_user_b1', 'deleteRow']));
  });

  it('a second concurrent removal of the same failed row is refused, not repeated', async () => {
    const { svc, log } = build();
    svc.findOne = jest.fn(async () => ({ id: 'b1', name: 'x', slug: 'x', teamId: TEAM, status: 'FAILED', createdBy: 'u1', keycloakRealm: 'bf-x', dbName: 'kb_x', dbUser: 'kb_user_x' }));
    let claimed = false;
    svc.prisma.project.updateMany = jest.fn(async (args: any) => {
      if (args.data.status !== 'DELETED') return { count: 1 };
      const count = claimed ? 0 : 1;
      claimed = true;
      return { count };
    });
    svc.dropDatabase = jest.fn(async (n: string) => void log.push(`dropDatabase:${n}`));
    const results = await Promise.allSettled([svc.remove('b1', 'u1'), svc.remove('b1', 'u1')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
    // Only the claimant dropped anything.
    expect(log.filter((l) => l === 'dropDatabase:kb_x')).toHaveLength(1);
  });

  it('a delete racing a generic retry never drops what the retry (same names) is creating', async () => {
    const { svc, log } = build();
    svc.findOne = jest.fn(async () => ({ id: 'p1', name: 'x', slug: 'x', teamId: TEAM, status: 'FAILED', createdBy: 'u1', keycloakRealm: 'bf-x', dbName: 'kb_x', dbUser: 'kb_user_x' }));
    // The retry moved the row FAILED -> PROVISIONING first: the delete's status-guarded claim finds nothing.
    svc.prisma.project.updateMany = jest.fn(async (args: any) => ({ count: args.data.status === 'DELETED' ? 0 : 1 }));
    await expect(svc.remove('p1', 'u1')).rejects.toBeInstanceOf(ConflictException);
    expect(log.some((l) => l.startsWith('dropDatabase') || l.startsWith('deleteRealm'))).toBe(false);
  });

  it('a parent deleted mid-setup fails and removes its PROVISIONING branch; the setup then finds no row to activate', async () => {
    const { svc, log, updates } = build();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    svc.createDatabase = jest.fn(async () => {
      await gate;
      log.push('createDatabase');
    });
    const onActive = jest.fn(async () => undefined);
    const row = await svc.createBranchAsync(BRANCH_DTO, 'u1', BRANCH, { deadlineMs: 60_000, onActive });

    svc.prisma.project.findMany = jest.fn(async () => [
      { id: row.id, name: row.name, slug: row.slug, teamId: TEAM, status: 'PROVISIONING', keycloakRealm: row.keycloakRealm, dbName: row.dbName, dbUser: row.dbUser, dbReadonlyUser: null },
    ]);
    // From now on the row is no longer PROVISIONING: the activate update matches nothing.
    svc.prisma.project.updateMany = jest.fn(async (args: any) => {
      updates.push(args);
      return { count: args.data.status === 'FAILED' || args.data.status === 'DELETED' ? 1 : 0 };
    });
    await svc.trashBranchesOf('parent', 'u1');
    expect(updates.find((u) => u.data.status === 'FAILED')).toMatchObject({
      where: { id: row.id, status: 'PROVISIONING' },
      data: { branchSyncStatus: 'failed', provisioningError: expect.stringMatching(/parent project was deleted/) },
    });
    expect(log).toContain('deleteRow');

    release();
    await svc.provisioningRunFor(row.id);
    expect(onActive).not.toHaveBeenCalled();
    // What the late setup made is removed as well.
    expect(log.filter((l) => l === `deleteRealm:${row.keycloakRealm}`).length).toBeGreaterThanOrEqual(2);
  });

  it('a branch whose setup won the race (ACTIVE by now) goes to the trash, its resources untouched', async () => {
    const { svc, log } = build();
    svc.prisma.project.findMany = jest.fn(async () => [
      { id: 'b1', name: 'Shop [pr-42]', slug: 's', teamId: TEAM, status: 'PROVISIONING', keycloakRealm: 'bf-s', dbName: 'kb_b1', dbUser: 'kb_user_b1', dbReadonlyUser: null },
    ]);
    // Activate ran between the list and the update: the PROVISIONING -> FAILED update matches nothing.
    svc.prisma.project.updateMany = jest.fn(async () => ({ count: 0 }));
    svc.prisma.project.findFirst = jest.fn(async () => ({ status: 'ACTIVE' }));
    svc.remove = jest.fn(async () => ({ message: 'Project moved to trash' }));
    await svc.trashBranchesOf('parent', 'u1', { reasonCode: 'parent_deleted' });
    expect(svc.remove).toHaveBeenCalledWith('b1', 'u1', expect.objectContaining({ reasonCode: 'parent_deleted' }));
    expect(log.some((l) => l.startsWith('dropDatabase') || l.startsWith('deleteRealm') || l === 'deleteRow')).toBe(false);
  });
});
