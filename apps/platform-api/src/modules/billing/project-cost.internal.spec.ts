import { ProjectCostService } from './project-cost.service';

const GB = 1024 ** 3;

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
const pick = <T extends { isInternal: boolean }>(rows: T[], where: any) => {
  const f = internalFilter(where);
  return f === undefined ? rows : rows.filter((r) => r.isInternal === f);
};

const projectRow = (id: string) => ({
  id,
  name: id,
  slug: id,
  status: 'ACTIVE',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  infrastructure: null,
  usage: {
    dbSizeBytes: BigInt(GB),
    storageBytes: BigInt(0),
    apiRequestsMonth: 1000,
    bandwidthMonth: BigInt(1e6),
    dbSizeCalculatedAt: new Date(),
    storageCalculatedAt: new Date(),
  },
});

const teams = [
  { id: 'c1', name: 'Customer', slug: 'customer', isInternal: false, projects: [projectRow('p-c1')], subscription: { status: 'ACTIVE', currentPeriodStart: null, currentPeriodEnd: null, plan: { name: 'pro', displayName: 'Pro', priceMonthly: 4000 } } },
  { id: 'i1', name: 'Ours', slug: 'ours', isInternal: true, projects: [projectRow('p-i1'), projectRow('p-i2')], subscription: { status: 'ACTIVE', currentPeriodStart: null, currentPeriodEnd: null, plan: { name: 'pro', displayName: 'Pro', priceMonthly: 9900 } } },
];
const subscriptions = teams.map((t) => ({ isInternal: t.isInternal, status: t.subscription.status, plan: { priceMonthly: t.subscription.plan.priceMonthly } }));

function build(flagged: boolean) {
  const rows = teams.map((t) => ({ ...t, isInternal: t.id === 'i1' ? flagged : false }));
  const subs = subscriptions.map((s, i) => ({ ...s, isInternal: rows[i].isInternal }));
  const prisma: any = {
    systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
    team: {
      findMany: jest.fn(async ({ where }: any) => pick(rows, where)),
      count: jest.fn(async ({ where }: any) => pick(rows, where).length),
    },
    project: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn(async ({ where }: any) => pick(rows, where).reduce((n, t) => n + t.projects.length, 0)),
    },
    subscription: {
      findMany: jest.fn(async ({ where }: any) => pick(subs, where)),
      count: jest.fn(async ({ where }: any) => pick(subs, where).length),
    },
  };
  const usage: any = { getLiveProjectCounters: jest.fn().mockResolvedValue(new Map()), refreshProjectDbSizes: jest.fn() };
  return new ProjectCostService(prisma, usage);
}

describe('ProjectCostService.getPlatformReport internal teams', () => {
  it('leaves internal teams, their projects and subscriptions out of the customer figures and counts them apart', async () => {
    const report = await build(true).getPlatformReport();
    expect(report.teams.map((t) => t.teamId)).toEqual(['c1']);
    expect(report.summary.teams).toBe(1);
    expect(report.summary.projects).toBe(1);
    expect(report.summary.payingTeams).toBe(1);
    expect(report.summary.planRevenueUsd).toBe(40);
    expect(report.summary.scope).toBe('customer teams only');
    expect(report.summary.internal).toEqual({ teams: 1, projects: 2, payingSubscriptions: 1 });
  });

  it('counts every team in the figures when nothing is marked internal', async () => {
    const report = await build(false).getPlatformReport();
    expect(report.teams.map((t) => t.teamId).sort()).toEqual(['c1', 'i1']);
    expect(report.summary.teams).toBe(2);
    expect(report.summary.projects).toBe(3);
    expect(report.summary.payingTeams).toBe(2);
    expect(report.summary.planRevenueUsd).toBe(139);
    expect(report.summary.internal).toEqual({ teams: 0, projects: 0, payingSubscriptions: 0 });
  });
});
