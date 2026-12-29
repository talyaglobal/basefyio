/**
 * Home and projects of the mobile surface next to the web routes they stand for: the real ProjectsService,
 * BillingService and NotificationsService over fake rows, with the real web controllers mounted in the same app, so
 * "who may read this" is compared instead of repeated.
 */
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { Harness, IOS, accessToken, mobileApp } from '../../../test/mobile-harness';
import { BillingController } from '../billing/billing.controller';
import { BillingService } from '../billing/billing.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PlatformStatusService } from '../platform-status/platform-status.service';
import { ProjectsController } from '../projects/projects.controller';
import { ProjectsService } from '../projects/projects.service';
import { MobileHomeController } from './mobile-home.controller';
import { MobileHomeService } from './mobile-home.service';
import { MobileProjectsController } from './mobile-projects.controller';
import { standIns } from './openapi';

const at = new Date('2027-01-01T00:00:00Z');
const project = (id: string, teamId: string, over: object = {}) => ({
  id,
  name: `Project ${id}`,
  slug: id,
  description: null,
  teamId,
  status: 'ACTIVE',
  databaseType: 'RELATIONAL',
  region: 'eu-central',
  createdBy: 'owner',
  createdAt: at,
  updatedAt: at,
  parentProjectId: null,
  branchName: null,
  dbName: `db_${id}`,
  dbHost: 'db-host-internal',
  dbPassword: 'db-password-secret',
  serviceKey: 'service-key-secret',
  anonKey: 'anon-key-value',
  tags: [],
  folder: null,
  parent: null,
  ...over,
});

describe('mobile home and projects', () => {
  let h: Harness;
  let publicStatus: jest.Mock;
  let projectReads: jest.Mock[];
  const members: Record<string, string> = { 't1/owner': 'OWNER', 't1/member': 'MEMBER', 't2/stranger': 'OWNER' };
  const previous = process.env.ORG_PERMISSIONS_ENFORCED;

  async function start(rows: any[], config?: Record<string, unknown>) {
    const inWhere = (row: any, where: any) =>
      (!where.id || row.id === where.id) &&
      (!where.teamId || (typeof where.teamId === 'string' ? row.teamId === where.teamId : where.teamId.in.includes(row.teamId))) &&
      row.status !== where.status?.not &&
      !(where.status?.notIn ?? []).includes(row.status);
    const prisma: any = {
      project: {
        findFirst: jest.fn(async ({ where }: any) => rows.find((r) => inWhere(r, where)) ?? null),
        findMany: jest.fn(async ({ where }: any) => rows.filter((r) => inWhere(r, where))),
        count: jest.fn(async () => 3),
        groupBy: jest.fn(async ({ where }: any) => {
          const n = new Map<string, number>();
          for (const r of rows.filter((x) => inWhere(x, where))) n.set(r.status, (n.get(r.status) ?? 0) + 1);
          return [...n].map(([status, all]) => ({ status, _count: { _all: all } }));
        }),
      },
      teamMember: {
        findUnique: jest.fn(async ({ where: { teamId_userId: k } }: any) => {
          const role = members[`${k.teamId}/${k.userId}`];
          return role ? { role } : null;
        }),
        findMany: jest.fn(async ({ where }: any) =>
          Object.keys(members).map((k) => k.split('/')).filter(([, u]) => u === where.userId).map(([teamId]) => ({ teamId })),
        ),
        count: jest.fn(async () => 2),
      },
      teamRolePermission: { findUnique: jest.fn(async () => ({ canViewBilling: false })) },
      user: { findUnique: jest.fn(async () => ({ id: 'known' })), findMany: jest.fn(async () => []) },
      projectActivityLog: { findFirst: jest.fn(async () => ({ createdAt: at })) },
      projectRepoMigration: { findFirst: jest.fn(async () => null) },
      notification: {
        groupBy: jest.fn(async () => [
          { type: 'project.purge_warning', _count: { _all: 2 } },
          { type: 'feedback', _count: { _all: 5 } },
        ]),
      },
      subscription: {
        findUnique: jest.fn(async () => ({
          plan: { displayName: 'Pro', maxProjects: 10, maxTeamMembers: null, maxStorageBytes: 5_000_000_000_000n, maxDbSizeBytes: null, maxApiRequests: 100, maxBandwidthBytes: null, maxMau: null, stripePriceId: 'price_secret' },
        })),
      },
    };
    projectReads = [prisma.project.findFirst, prisma.project.findMany, prisma.project.groupBy, prisma.notification.groupBy];
    // Their start-up and shutdown work (plans, pools, timers) is not part of this.
    const noHooks = Object.fromEntries(
      ['onModuleInit', 'onApplicationBootstrap', 'onModuleDestroy', 'onApplicationShutdown'].map((hook) => [hook, () => undefined]),
    );
    const projects: any = Object.create(ProjectsService.prototype);
    Object.assign(projects, noHooks, { prisma, config: { get: () => undefined }, logger: new Logger('test') });
    const usage = {
      getTeamUsage: jest.fn(async () => ({ storageBytes: 3_000_000_000n, dbSizeBytes: 5n, apiRequestsMonth: 7, bandwidthMonth: 9n, mauCount: 1 })),
    };
    const billing: any = Object.create(BillingService.prototype);
    Object.assign(billing, noHooks, { prisma, usage, logger: new Logger('test') });
    publicStatus = jest.fn(async () => ({
      overall: 'degraded',
      incidents: { open: [{ id: 'i1', title: 'Slow', impact: 'MINOR', startedAt: at.toISOString(), postmortem: 'internal' }], recent: [] },
    }));
    const real = [
      { provide: ProjectsService, useValue: projects },
      { provide: BillingService, useValue: billing },
      { provide: NotificationsService, useValue: new NotificationsService(prisma) },
      { provide: PlatformStatusService, useValue: { publicStatus } },
    ];
    h = await mobileApp({
      controllers: [MobileHomeController, MobileProjectsController, ProjectsController, BillingController],
      // The harness brings Prisma and the settings itself; the last provider of a token wins.
      providers: [
        ...standIns([ProjectsController, BillingController]).filter((p: any) => !['PrismaService', 'MobileSettings', 'Object'].includes(p.provide.name)),
        MobileHomeService,
        ...real,
      ],
      prisma,
      config,
    });
  }
  const get = (path: string, user: string) =>
    request(h.app.getHttpServer()).get(path).set('X-Basefyio-Client', IOS).set('Authorization', `Bearer ${accessToken(user)}`);

  beforeEach(() => {
    process.env.ORG_PERMISSIONS_ENFORCED = 'enforce';
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.ORG_PERMISSIONS_ENFORCED;
    else process.env.ORG_PERMISSIONS_ENFORCED = previous;
    await h.close();
    jest.restoreAllMocks();
  });

  it.each([
    ['a project of another team', '/api/mobile/v1/projects/p1', '/api/projects/p1', 'stranger', 403],
    ['an unknown project', '/api/mobile/v1/projects/nope', '/api/projects/nope', 'owner', 404],
    ['a project in the trash', '/api/mobile/v1/projects/trash', '/api/projects/trash', 'owner', 404],
    ['the projects of another team', '/api/mobile/v1/projects?teamId=t1', '/api/projects?teamId=t1', 'stranger', 403],
    ['the home of another team', '/api/mobile/v1/home?teamId=t1', '/api/billing/usage?teamId=t1', 'stranger', 403],
    ['the home of an unknown team', '/api/mobile/v1/home?teamId=t9', '/api/billing/usage?teamId=t9', 'owner', 403],
  ])('%s is refused exactly as on the web', async (_what, mobile, web, user, status) => {
    await start([project('p1', 't1'), project('trash', 't1', { status: 'DELETED' })]);
    const [m, w] = [await get(mobile, user), await get(web, user)];
    expect([m.status, w.status]).toEqual([status, status]);
    expect(m.body.message).toBe(w.body.message);
    expect(m.body.code).toBe(status === 403 ? 'forbidden' : 'not_found');
  });

  it('a member reads on the phone what they read on the web, and no secret, host or key with it', async () => {
    await start([project('p1', 't1')]);
    const web = await get('/api/projects/p1', 'member').expect(200);
    const res = await get('/api/mobile/v1/projects/p1', 'member').expect(200);
    expect(res.body).toEqual({
      id: 'p1',
      name: 'Project p1',
      slug: 'p1',
      description: null,
      teamId: 't1',
      status: 'ACTIVE',
      databaseType: 'RELATIONAL',
      parentProjectId: null,
      branchName: null,
      createdAt: at.toISOString(),
      updatedAt: at.toISOString(),
      region: 'eu-central',
      canManage: web.body.canManage,
      lastImportAt: at.toISOString(),
    });
  });

  it('a project being set up comes with its steps', async () => {
    await start([project('p1', 't1', { status: 'FAILED', provisioningError: 'No space', provisioningState: null })]);
    const res = await get('/api/mobile/v1/projects/p1', 'owner').expect(200);
    expect(res.body.setup.error).toBe('No space');
    expect(res.body.setup.steps[0]).toEqual({ key: expect.any(String), label: expect.any(String), state: 'pending' });
  });

  it('lists one team, or every team of the user and no other', async () => {
    await start([project('p1', 't1'), project('p2', 't2'), project('off', 't1', { status: 'DEACTIVATED' })]);
    for (const path of ['/api/mobile/v1/projects?teamId=t1', '/api/mobile/v1/projects']) {
      const res = await get(path, 'owner').expect(200);
      expect(res.body.projects.map((p: any) => [p.id, p.teamId])).toEqual([['p1', 't1']]);
      expect(JSON.stringify(res.body)).not.toMatch(/secret|anon-key|db-host/);
    }
  });

  it('home: counts, unread by severity, plan usage and platform status', async () => {
    await start([
      project('a', 't1'),
      project('b', 't1', { status: 'PAUSED' }),
      project('c', 't1', { status: 'DEACTIVATED' }),
      project('d', 't1', { status: 'DELETED' }),
      project('e', 't2'),
    ]);
    const res = await get('/api/mobile/v1/home?teamId=t1', 'owner').expect(200);
    expect(res.body).toEqual({
      teamId: 't1',
      projects: { total: 3, active: 1, sleeping: 1, deactivated: 1, settingUp: 0, failed: 0 },
      unreadNotifications: { total: 7, critical: 0, warning: 2, info: 5 },
      usage: {
        planName: 'Pro',
        items: [
          { metric: 'projects', unit: 'count', used: 3, limit: 10 },
          { metric: 'members', unit: 'count', used: 2, limit: null },
          { metric: 'storage', unit: 'bytes', used: 3_000_000_000, limit: 5_000_000_000_000 },
          { metric: 'database', unit: 'bytes', used: 5, limit: null },
          { metric: 'api_requests', unit: 'count', used: 7, limit: 100 },
          { metric: 'bandwidth', unit: 'bytes', used: 9, limit: null },
          { metric: 'mau', unit: 'count', used: 1, limit: null },
        ],
      },
      platform: { overall: 'degraded', openIncidents: [{ id: 'i1', title: 'Slow', impact: 'MINOR', startedAt: at.toISOString() }] },
    });
  });

  it('a member who may not see billing gets 403 for usage on the web and a home without it on the phone', async () => {
    await start([project('a', 't1')]);
    await get('/api/billing/usage?teamId=t1', 'member').expect(403);
    const res = await get('/api/mobile/v1/home?teamId=t1', 'member').expect(200);
    expect(res.body).not.toHaveProperty('usage');
    expect(res.body.projects.total).toBe(1);
  });

  it('home still answers when the platform status cannot be read', async () => {
    await start([project('a', 't1')]);
    publicStatus.mockRejectedValue(new Error('down'));
    const res = await get('/api/mobile/v1/home?teamId=t1', 'owner').expect(200);
    expect(res.body).not.toHaveProperty('platform');
  });

  it.each(['/home', '/home?teamId=', '/home?teamId[not]=x', '/projects?teamId[not]=x', '/projects?teamId=a&teamId=b'])(
    '%s: 400, nothing read',
    async (path) => {
      await start([project('a', 't1')]);
      const res = await get(`/api/mobile/v1${path}`, 'owner').expect(400);
      expect(res.body.code).toBe('validation_failed');
      for (const read of projectReads) expect(read).not.toHaveBeenCalled();
    },
  );

  it('switched off: 404 for each route', async () => {
    await start([project('p1', 't1')], { 'mobile.apiEnabled': false });
    for (const path of ['/home?teamId=t1', '/projects', '/projects/p1']) {
      const res = await get(`/api/mobile/v1${path}`, 'owner').expect(404);
      expect(res.body.message).toBe(`Cannot GET /api/mobile/v1${path.split('?')[0]}`);
    }
  });
});
