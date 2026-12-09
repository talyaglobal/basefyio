import { UsageService } from './usage.service';
import { ProjectCostService } from './project-cost.service';

/**
 * #180, #69: the Billing Usage card and the project cost rows come from one path.
 * File storage and database size on the card are the sum of the listed projects,
 * so a project moved to the trash stops counting at once; requests and traffic of
 * projects that are no longer listed are shown as their own rows, not hidden.
 */
const GB = 1024 ** 3;

function usageService(opts: { teamUsage?: any; footprint?: any; aggregateFails?: boolean; live?: Record<string, string> } = {}) {
  const counters = {
    get: jest.fn(async (k: string) => opts.live?.[k] ?? null),
    mget: jest.fn(async (...keys: string[]) => keys.map((k) => opts.live?.[k] ?? null)),
  };
  const prisma = {
    teamUsage: { findUnique: jest.fn().mockResolvedValue(opts.teamUsage ?? null) },
    projectUsage: {
      aggregate: opts.aggregateFails
        ? jest.fn().mockRejectedValue(new Error('db down'))
        : jest.fn().mockResolvedValue({ _sum: opts.footprint ?? { storageBytes: null, dbSizeBytes: null } }),
      upsert: jest.fn().mockResolvedValue({}),
    },
  };
  const svc = new UsageService(prisma as any, { durable: () => counters } as any, { get: () => undefined } as any);
  jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
  return { svc, prisma };
}

const teamRow = {
  teamId: 't1',
  projectCount: 2,
  memberCount: 1,
  // The six-hourly snapshot still holds the 1.3 GB of projects trashed today.
  storageBytes: BigInt(Math.round(1.3 * GB)),
  dbSizeBytes: BigInt(40 * 1024 * 1024),
  apiRequestsMonth: 600,
  bandwidthMonth: BigInt(1000),
  mauCount: 0,
};

describe('UsageService.getTeamUsage', () => {
  it('reports file storage and database size as the sum of the billable projects', async () => {
    const { svc, prisma } = usageService({
      teamUsage: teamRow,
      footprint: { storageBytes: BigInt(0), dbSizeBytes: BigInt(18 * 1024 * 1024) },
      live: { 'usage:api_requests:t1': '79' },
    });
    const u = await svc.getTeamUsage('t1');
    expect(u!.storageBytes).toBe(BigInt(0));
    expect(u!.dbSizeBytes).toBe(BigInt(18 * 1024 * 1024));
    expect(prisma.projectUsage.aggregate).toHaveBeenCalledWith({
      where: { project: { teamId: 't1', status: { in: ['ACTIVE', 'PAUSED'] } } },
      _sum: { storageBytes: true, dbSizeBytes: true },
    });
  });

  it('keeps the snapshot when the sum cannot be read, rather than reporting zero', async () => {
    const { svc } = usageService({ teamUsage: teamRow, aggregateFails: true });
    const u = await svc.getTeamUsage('t1');
    expect(u!.storageBytes).toBe(teamRow.storageBytes);
  });
});

describe('UsageService.addStorageBytes (#322)', () => {
  it('adds an upload to the project figure the quota reads', async () => {
    const { svc, prisma } = usageService();
    await svc.addStorageBytes('p1', 't1', 100 * 1024 * 1024);
    expect(prisma.projectUsage.upsert).toHaveBeenCalledWith({
      where: { projectId: 'p1' },
      update: { storageBytes: { increment: BigInt(100 * 1024 * 1024) } },
      create: { projectId: 'p1', teamId: 't1', storageBytes: BigInt(100 * 1024 * 1024) },
    });
  });

  it('ignores empty or invalid sizes', async () => {
    const { svc, prisma } = usageService();
    await svc.addStorageBytes('p1', 't1', 0);
    await svc.addStorageBytes('p1', 't1', NaN);
    expect(prisma.projectUsage.upsert).not.toHaveBeenCalled();
  });
});

describe('ProjectCostService.getTeamReport reconciliation', () => {
  const row = (id: string, api: number, bw: number, storage: number) => ({
    id,
    name: id,
    slug: id,
    status: 'ACTIVE',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    infrastructure: null,
    usage: {
      dbSizeBytes: BigInt(9 * 1024 * 1024),
      storageBytes: BigInt(storage),
      apiRequestsMonth: api,
      bandwidthMonth: BigInt(bw),
      dbSizeCalculatedAt: new Date(),
      storageCalculatedAt: new Date(),
    },
  });

  function build(team: any, active: any[], inactive: any[]) {
    const prisma: any = {
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      subscription: { findUnique: jest.fn().mockResolvedValue(null) },
      project: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn(async ({ where }: any) =>
          where.status.in.includes('DELETED') ? inactive : active,
        ),
      },
    };
    const usage: any = {
      getLiveProjectCounters: jest.fn().mockResolvedValue(new Map()),
      getTeamUsage: jest.fn().mockResolvedValue(team),
    };
    return new ProjectCostService(prisma, usage);
  }

  it('splits the Usage card into the rows, trashed or deactivated projects, and the rest', async () => {
    const active = [row('a', 100, 1000, 0), row('b', 20, 500, 0)];
    const trashed = [
      { id: 'x', usage: { apiRequestsMonth: 500, bandwidthMonth: BigInt(3000) } },
      { id: 'y', usage: { apiRequestsMonth: 0, bandwidthMonth: BigInt(0) } },
    ];
    const team = {
      apiRequestsMonth: 679,
      bandwidthMonth: BigInt(5000),
      storageBytes: BigInt(0),
      dbSizeBytes: BigInt(18 * 1024 * 1024),
    };
    const r = (await build(team, active, trashed).getTeamReport('t1')).reconciliation!;
    expect(r.rows).toEqual({ apiRequests: 120, bandwidthBytes: 1500, storageBytes: 0, dbSizeBytes: 18 * 1024 * 1024 });
    expect(r.team.storageBytes).toBe(r.rows.storageBytes);
    expect(r.team.dbSizeBytes).toBe(r.rows.dbSizeBytes);
    expect(r.inactive).toEqual({ projects: 1, apiRequests: 500, bandwidthBytes: 3000 });
    expect(r.other).toEqual({ apiRequests: 59, bandwidthBytes: 500 });
    expect(r.rows.apiRequests + r.inactive.apiRequests + r.other.apiRequests).toBe(r.team.apiRequests);
  });

  it('never lets the parts pass the team counter', async () => {
    const team = { apiRequestsMonth: 150, bandwidthMonth: BigInt(100), storageBytes: BigInt(0), dbSizeBytes: BigInt(0) };
    const r = (
      await build(team, [row('a', 100, 100, 0)], [{ id: 'x', usage: { apiRequestsMonth: 500, bandwidthMonth: BigInt(9) } }]).getTeamReport('t1')
    ).reconciliation!;
    expect(r.inactive.apiRequests).toBe(50);
    expect(r.inactive.bandwidthBytes).toBe(0);
    expect(r.other).toEqual({ apiRequests: 0, bandwidthBytes: 0 });
  });

  // Regression scan 2026-12-04: every project of the organization in the trash. The
  // dashboard drew "No active projects" and hid the rows that explain the Usage card.
  it('accounts for the whole Usage card when no project is listed', async () => {
    const team = { apiRequestsMonth: 679, bandwidthMonth: BigInt(4096), storageBytes: BigInt(0), dbSizeBytes: BigInt(0) };
    const report = await build(team, [], [
      { id: 'x', usage: { apiRequestsMonth: 600, bandwidthMonth: BigInt(4096) } },
    ]).getTeamReport('t1');
    expect(report.projects).toEqual([]);
    expect(report.totals).toEqual({ amountUsd: 0, projectedUsd: 0 });
    const r = report.reconciliation!;
    expect(r.rows).toEqual({ apiRequests: 0, bandwidthBytes: 0, storageBytes: 0, dbSizeBytes: 0 });
    expect(r.inactive).toEqual({ projects: 1, apiRequests: 600, bandwidthBytes: 4096 });
    expect(r.other).toEqual({ apiRequests: 79, bandwidthBytes: 0 });
  });

  it('is null when the team usage cannot be read, and the report still renders', async () => {
    const report = await build(null, [row('a', 1, 1, 0)], []).getTeamReport('t1');
    expect(report.reconciliation).toBeNull();
    expect(report.projects).toHaveLength(1);
  });
});
