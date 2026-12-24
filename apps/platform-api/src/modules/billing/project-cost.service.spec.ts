import { ProjectCostService, isPayingSubscription } from './project-cost.service';

const GB = 1024 ** 3;

const project = (id: string, dbGb: number, api: number, bytes: number) => ({
  id,
  name: id,
  slug: id,
  status: 'ACTIVE',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  infrastructure: null,
  usage: {
    dbSizeBytes: BigInt(Math.round(dbGb * GB)),
    storageBytes: BigInt(0),
    apiRequestsMonth: api,
    bandwidthMonth: BigInt(bytes),
    dbSizeCalculatedAt: new Date(),
    storageCalculatedAt: new Date(),
  },
});

describe('ProjectCostService.getTeamReport', () => {
  const build = (rows: any[]) => {
    const prisma: any = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      subscription: { findUnique: jest.fn().mockResolvedValue(null) },
      project: { findMany: jest.fn().mockResolvedValue(rows), count: jest.fn().mockResolvedValue(0) },
    };
    const usage: any = { getLiveProjectCounters: jest.fn().mockResolvedValue(new Map()) };
    return new ProjectCostService(prisma, usage);
  };

  it('totals are the sum of the cents shown on the rows', async () => {
    // At this instant the unrounded rows add to 232 cents while the rounded rows show 231.
    jest.useFakeTimers({ now: new Date('2026-11-09T12:00:00Z') });
    const rows = [project('a', 0.71, 10_000, 1e8), project('b', 0.73, 10_000, 1e8), project('c', 0.77, 10_000, 1e8)];
    const report = await build(rows).getTeamReport('t1');
    const shown = report.projects.reduce((s, p) => s + Math.round(p.amountUsd * 100), 0);
    expect(Math.round(report.totals.amountUsd * 100)).toBe(shown);
    const projected = report.projects.reduce((s, p) => s + Math.round(p.projectedUsd * 100), 0);
    expect(Math.round(report.totals.projectedUsd * 100)).toBe(projected);
    jest.useRealTimers();
  });

  it('reports what the projects metered, for reconciling with the team Usage card', async () => {
    const rows = [project('a', 0, 10_000, 5), project('b', 0, 590, 7)];
    const report = await build(rows).getTeamReport('t1');
    
  });
});

describe('ProjectCostService: a project a request opened again', () => {
  const report = async (projectActivityLog: any) => {
    jest.useFakeTimers({ now: new Date('2026-11-11T00:00:00Z') });
    try {
      const prisma: any = {
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
        subscription: { findUnique: jest.fn().mockResolvedValue(null) },
        project: { findMany: jest.fn().mockResolvedValue([project('a', 1, 0, 0), project('b', 1, 0, 0)]), count: jest.fn().mockResolvedValue(0) },
        projectActivityLog,
      };
      const usage: any = { getLiveProjectCounters: jest.fn().mockResolvedValue(new Map()) };
      return await new ProjectCostService(prisma, usage).getTeamReport('t1');
    } finally {
      jest.useRealTimers();
    }
  };

  it('is not charged compute for the days it was closed', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { projectId: 'a', title: 'Project deactivated', createdAt: new Date('2026-11-02T00:00:00Z') },
      { projectId: 'a', title: 'Project activated by a request', createdAt: new Date('2026-11-07T00:00:00Z') },
    ]);
    const hours = Object.fromEntries((await report({ findMany })).projects.map((p) => [p.projectId, p.activeHours]));
    expect(hours).toEqual({ a: 120, b: 240 });
    expect(findMany.mock.calls[0][0].where).toMatchObject({ projectId: { in: ['a', 'b'] }, createdAt: { gte: new Date('2026-11-01T00:00:00Z') } });
  });

  it('is still reported when the log cannot be read', async () => {
    const out = await report({ findMany: jest.fn().mockRejectedValue(new Error('timeout')) });
    expect(out.projects.map((p) => p.activeHours)).toEqual([240, 240]);
  });
});

describe('isPayingSubscription', () => {
  it('counts live priced subscriptions only, whatever the team has in projects', () => {
    expect(isPayingSubscription('ACTIVE', 4000)).toBe(true);
    expect(isPayingSubscription('TRIALING', 4000)).toBe(true);
    expect(isPayingSubscription('PAST_DUE', 4000)).toBe(true);
    expect(isPayingSubscription('CANCELED', 4000)).toBe(false);
    expect(isPayingSubscription('ACTIVE', 0)).toBe(false);
  });
});

describe('ProjectCostService.getPublicRates', () => {
  it('lists the same rates the Billing page shows, without any team context', async () => {
    const prisma: any = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      subscription: { findUnique: jest.fn().mockResolvedValue(null) },
      project: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    };
    const usage: any = { getLiveProjectCounters: jest.fn().mockResolvedValue(new Map()) };
    const svc = new ProjectCostService(prisma, usage);
    const rates = await svc.getPublicRates();
    expect(rates.computeTiers.length).toBeGreaterThan(0);
    expect(rates.diskUsdPerGbMonth).toBeGreaterThan(0);
    expect(rates).toEqual((await svc.getTeamReport('t1')).rates);
  });
});

describe('ProjectCostService.getPlatformReport past-due split', () => {
  it('keeps past-due teams inside the contracted MRR and reports them separately', async () => {
    const prisma: any = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      team: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      project: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      subscription: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([
          { status: 'ACTIVE', plan: { priceMonthly: 4000 } },
          { status: 'TRIALING', plan: { priceMonthly: 2500 } },
          { status: 'PAST_DUE', plan: { priceMonthly: 4000 } },
        ]),
      },
    };
    const usage: any = { getLiveProjectCounters: jest.fn().mockResolvedValue(new Map()) };
    const report = await new ProjectCostService(prisma, usage).getPlatformReport();
    expect(report.summary.planRevenueUsd).toBe(105);
    expect(report.summary.payingTeams).toBe(3);
    expect(report.summary.pastDueTeams).toBe(1);
    expect(report.summary.pastDueRevenueUsd).toBe(40);
  });
});
