import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { RootConsoleController } from './root-console.controller';
import { RootConsoleService } from './root-console.service';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { classifyHttpAudit } from '../../common/interceptors/http-audit-class';
import { isSkippedPollingRead } from '../../common/audit/audit-policy';

/** The value the query asks for on `isInternal`, wherever it sits in the where clause. */
function internalFilter(where: any): boolean | undefined {
  if (!where || typeof where !== 'object') return undefined;
  for (const [k, v] of Object.entries(where)) {
    if (k === 'isInternal') return v as boolean;
    const inner = internalFilter(v);
    if (inner !== undefined) return inner;
  }
  return undefined;
}
const pick = <T extends { team: { isInternal: boolean } }>(rows: T[], where: any) => {
  const f = internalFilter(where);
  return f === undefined ? rows : rows.filter((r) => r.team.isInternal === f);
};

const team = (id: string, isInternal: boolean) => ({
  id,
  name: id,
  slug: id,
  isInternal,
  createdAt: new Date('2026-05-01T00:00:00Z'),
  _count: { projects: 1, members: 2 },
  members: [{ user: { email: `${id}@example.com` } }],
});
const sub = (id: string, isInternal: boolean, priceMonthly: number) => ({
  team: team(id, isInternal),
  status: 'ACTIVE',
  currentPeriodEnd: null,
  createdAt: new Date('2026-05-02T00:00:00Z'),
  plan: { name: 'pro', displayName: 'Pro', priceMonthly },
});
const proj = (id: string, isInternal: boolean, status: string) => ({
  id,
  status,
  createdAt: new Date(),
  team: { isInternal },
  usage: { dbSizeBytes: BigInt(1000), storageBytes: BigInt(10), apiRequestsMonth: 5, bandwidthMonth: BigInt(1) },
});

function build(flagged: boolean) {
  const teams = [team('c1', false), team('i1', flagged)];
  const subs = [sub('c1', false, 4000), sub('i1', flagged, 9900)];
  const projects = [proj('p1', false, 'ACTIVE'), proj('p2', flagged, 'ACTIVE'), proj('p3', flagged, 'PAUSED')];
  const prisma: any = {
    user: { count: jest.fn().mockResolvedValue(10), findMany: jest.fn().mockResolvedValue([]) },
    team: {
      count: jest.fn(async ({ where }: any = {}) => {
        const f = internalFilter(where);
        return teams.filter((t) => f === undefined || t.isInternal === f).length;
      }),
    },
    subscription: { findMany: jest.fn(async ({ where }: any) => pick(subs, where)) },
    project: {
      groupBy: jest.fn(async ({ where }: any) => {
        const rows = pick(projects, where);
        return [...new Set(rows.map((r) => r.status))].map((status) => ({ status, _count: { _all: rows.filter((r) => r.status === status).length } }));
      }),
      count: jest.fn(async ({ where }: any) => pick(projects, where).length),
      findMany: jest.fn(async ({ where }: any = {}) => pick(projects, where).map((p) => ({ createdAt: p.createdAt, id: p.id, name: p.id, slug: p.id, status: p.status, team: { name: 't' } }))),
    },
    projectUsage: {
      aggregate: jest.fn(async ({ where }: any) => {
        const rows = pick(projects.filter((p) => ['ACTIVE', 'PAUSED'].includes(p.status)), where.project ? { project: where.project } : where);
        return { _sum: { dbSizeBytes: BigInt(rows.length * 1000), storageBytes: BigInt(0), apiRequestsMonth: rows.length * 5, bandwidthMonth: BigInt(0) } };
      }),
    },
    deletedProjectRecord: { count: jest.fn().mockResolvedValue(0) },
  };
  const report: any = {
    period: { start: '2026-12-01', end: '2026-12-31', elapsedFraction: 0.5, daysLeft: 14 },
    summary: { planRevenueUsd: 40, actualMonthlyBillUsd: 100, allocatedRawUsd: 1, allocatedPricedUsd: 2, marginVsBillUsd: -60, recoveryRatio: 0.1, internal: { teams: flagged ? 1 : 0, projects: flagged ? 2 : 0, payingSubscriptions: flagged ? 1 : 0 } },
    config: { markup: 2 },
    teams: [],
    storagePending: false,
  };
  const costs: any = { getPlatformReport: jest.fn().mockResolvedValue(report) };
  const storage: any = { getBucketInventory: jest.fn().mockResolvedValue(null) };
  const disk: any = { getFilesystems: jest.fn().mockResolvedValue([]) };
  return { svc: new RootConsoleService(prisma, {} as any, costs, storage, disk), prisma };
}

describe('RootConsoleService.getOverview internal teams', () => {
  it('counts only customer teams, projects, subscriptions and footprint, and reports the internal ones apart', async () => {
    const { svc } = build(true);
    const o: any = await svc.getOverview();
    expect(o.counts.teams).toBe(1);
    expect(o.counts.payingTeams).toBe(1);
    expect(o.counts.projects.active).toBe(1);
    expect(o.counts.projects.paused).toBe(0);
    expect(o.plans[0].teams).toBe(1);
    expect(o.plans[0].teamList.map((t: any) => t.id)).toEqual(['c1']);
    expect(o.footprint.dbBytes).toBe(1000);
    expect(o.months.reduce((n: number, m: any) => n + m.projects, 0)).toBe(1);
    expect(o.scope).toBe('customer teams only');
    expect(o.internal).toEqual({ teams: 1, projects: 2, payingSubscriptions: 1 });
  });

  it('counts everything as customer when no team is marked internal', async () => {
    const { svc } = build(false);
    const o: any = await svc.getOverview();
    expect(o.counts.teams).toBe(2);
    expect(o.counts.payingTeams).toBe(2);
    expect(o.counts.projects.active).toBe(2);
    expect(o.counts.projects.paused).toBe(1);
    expect(o.plans[0].teamList.map((t: any) => t.id).sort()).toEqual(['c1', 'i1']);
    expect(o.footprint.dbBytes).toBe(3000);
    expect(o.internal).toEqual({ teams: 0, projects: 0, payingSubscriptions: 0 });
  });
});

describe('RootConsoleService.setTeamInternal', () => {
  it('flips the flag and returns it', async () => {
    const prisma: any = {
      team: { findUnique: jest.fn().mockResolvedValue({ id: 't1', name: 'T', slug: 't' }), update: jest.fn().mockResolvedValue({}) },
    };
    const svc = new RootConsoleService(prisma, {} as any, {} as any, {} as any, {} as any);
    await expect(svc.setTeamInternal('t1', true, 'u1')).resolves.toEqual({ teamId: 't1', slug: 't', isInternal: true });
    expect(prisma.team.update).toHaveBeenCalledWith({ where: { id: 't1' }, data: { isInternal: true } });
  });

  it('answers 404 for an unknown organization and writes nothing', async () => {
    const prisma: any = { team: { findUnique: jest.fn().mockResolvedValue(null), update: jest.fn() } };
    const svc = new RootConsoleService(prisma, {} as any, {} as any, {} as any, {} as any);
    await expect(svc.setTeamInternal('nope', true, 'u1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.team.update).not.toHaveBeenCalled();
  });
});

describe('PATCH /admin/console/teams/:id/internal', () => {
  const ID = '3f2c6d3e-1b1a-4c5e-9d2b-0a1b2c3d4e5f';

  it('sits behind JwtAuthGuard + RootRoleGuard', () => {
    const guards: any[] = Reflect.getMetadata(GUARDS_METADATA, RootConsoleController);
    expect(guards).toEqual(expect.arrayContaining([JwtAuthGuard, RootRoleGuard]));
  });

  it('is refused for a non-root user and allowed for ROOT', async () => {
    const run = (role: string) => {
      const prisma: any = { user: { findUnique: jest.fn().mockResolvedValue({ role }) } };
      const ctx: any = { switchToHttp: () => ({ getRequest: () => ({ user: { sub: 'u1' } }) }) };
      return new RootRoleGuard(prisma).canActivate(ctx);
    };
    await expect(run('ADMIN')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(run('USER')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(run('ROOT')).resolves.toBe(true);
  });

  it('rejects a body that is not a boolean', () => {
    const svc: any = { setTeamInternal: jest.fn() };
    const ctl = new RootConsoleController(svc, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    expect(() => ctl.setTeamInternal(ID, { isInternal: 'yes' }, { sub: 'u1' } as any)).toThrow('isInternal must be true or false');
    expect(svc.setTeamInternal).not.toHaveBeenCalled();
    ctl.setTeamInternal(ID, { isInternal: true }, { sub: 'u1' } as any);
    expect(svc.setTeamInternal).toHaveBeenCalledWith(ID, true, 'u1');
  });

  it('is audited as a named event and is not on the audit skip list', () => {
    expect(classifyHttpAudit({ method: 'PATCH', path: `/api/admin/console/teams/${ID}/internal`, success: true, statusCode: 200 })).toEqual({
      severity: 'MEDIUM', event: 'team.internal.changed', resourceType: 'team', resourceId: ID,
    });
    expect(classifyHttpAudit({ method: 'PATCH', path: `/api/admin/console/teams/${ID}/internal`, success: false, statusCode: 403 }).event).toBe('team.internal.changed.failed');
    expect(isSkippedPollingRead('PATCH', `/api/admin/console/teams/${ID}/internal`, true)).toBe(false);
  });
});
