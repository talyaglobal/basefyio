import { CapacitySamplerService } from './capacity-sampler.service';
import { CapacityModelService } from './capacity-model.service';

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

const GB = 1024 ** 3;
const projects = (flagged: boolean) => [
  { id: 'p1', status: 'ACTIVE', databaseType: 'SQL', isInternal: false, dbBytes: 2 * GB, storageBytes: GB },
  { id: 'p2', status: 'ACTIVE', databaseType: 'NOSQL', isInternal: flagged, dbBytes: 6 * GB, storageBytes: 3 * GB },
  { id: 'p3', status: 'PAUSED', databaseType: 'SQL', isInternal: flagged, dbBytes: 0, storageBytes: 0 },
];

function fakePrisma(flagged: boolean) {
  const ps = projects(flagged);
  const teams = [{ isInternal: false }, { isInternal: flagged }, { isInternal: flagged }];
  const subs = [
    { isInternal: false, status: 'ACTIVE' },
    { isInternal: flagged, status: 'ACTIVE' },
  ];
  const usage = (key: 'dbBytes' | 'storageBytes') => async ({ where }: any) => ({
    _sum: { dbSizeBytes: BigInt(pick(ps, where).reduce((n, p) => n + p[key], 0)), storageBytes: BigInt(pick(ps, where).reduce((n, p) => n + p[key], 0)) },
  });
  return {
    team: { count: jest.fn(async ({ where }: any) => pick(teams, where).length) },
    subscription: { count: jest.fn(async ({ where }: any) => pick(subs, where).length) },
    project: {
      groupBy: jest.fn(async ({ where }: any) => {
        const rows = pick(ps, where);
        return [...new Set(rows.map((r) => r.status))].map((status) => ({ status, _count: { _all: rows.filter((r) => r.status === status).length } }));
      }),
      count: jest.fn(async ({ where }: any) => {
        const nosql = where?.databaseType === 'NOSQL';
        return pick(ps, where).filter((p) => (nosql ? p.databaseType === 'NOSQL' : true) && p.status !== 'DELETED').length;
      }),
    },
    teamUsage: { aggregate: jest.fn(async () => ({ _sum: { apiRequestsMonth: 100 } })) },
    projectUsage: {
      aggregate: jest.fn(async (args: any) => (args._sum.dbSizeBytes ? usage('dbBytes')(args) : usage('storageBytes')(args))),
    },
    capacitySample: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

function sampler(prisma: any) {
  const s: any = Object.create(CapacitySamplerService.prototype);
  s.prisma = prisma;
  s.sleep = { preview: jest.fn().mockResolvedValue({ wouldSleep: [], wouldWarn: [] }) };
  s.sleepPreview = null;
  return s;
}

describe('CapacitySamplerService.tenancyStats internal teams', () => {
  it('counts customer organizations and projects only and reports the internal ones apart', async () => {
    const t = await sampler(fakePrisma(true)).tenancyStats();
    expect(t.organizations).toBe(1);
    expect(t.payingOrganizations).toBe(1);
    expect(t.projects).toEqual({ awake: 1, asleep: 0, nosql: 0, total: 1 });
    expect(t.internal).toEqual({ organizations: 2, projects: 2 });
  });

  it('counts everything when no team is marked internal', async () => {
    const t = await sampler(fakePrisma(false)).tenancyStats();
    expect(t.organizations).toBe(3);
    expect(t.payingOrganizations).toBe(2);
    expect(t.projects).toEqual({ awake: 2, asleep: 1, nosql: 1, total: 3 });
    expect(t.internal).toEqual({ organizations: 0, projects: 0 });
  });
});

describe('CapacityModelService.profileFrom internal teams', () => {
  const run = (flagged: boolean) => {
    const prisma = fakePrisma(flagged);
    const svc: any = Object.create(CapacityModelService.prototype);
    svc.prisma = prisma;
    return svc.profileFrom(new Date(), {} as any, true) as Promise<{ dbGb: number; storageGb: number }>;
  };

  it('averages per customer project: internal databases and storage are in neither the sums nor the count', async () => {
    const p = await run(true);
    expect(p.dbGb).toBeCloseTo(2, 5); // 2 GB over 1 customer project
    expect(p.storageGb).toBeCloseTo(1, 5);
  });

  it('averages over every project when nothing is internal', async () => {
    const p = await run(false);
    expect(p.dbGb).toBeCloseTo(8 / 3, 5); // 8 GB over 3 projects
    expect(p.storageGb).toBeCloseTo(4 / 3, 5);
  });
});
