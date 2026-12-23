import { ObservabilityService } from './observability.service';

function build(total: number) {
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn().mockResolvedValue(total);
  const none = () => ({ findMany: jest.fn().mockResolvedValue([]) });
  const prisma = { auditLog: { findMany, count }, user: none(), project: none(), team: none(), platformApiToken: none() };
  return { svc: new ObservabilityService(prisma as any, {} as any), findMany, count };
}

describe('ObservabilityService.listAuditLogs paging', () => {
  it('pins every page to the snapshot time and clamps a page past the end', async () => {
    const { svc, findMany } = build(120);
    const res = await svc.listAuditLogs({ page: 99, limit: 50, asOf: '2026-11-09T10:00:00.000Z' });
    expect(res.page).toBe(3);
    expect(res.asOf).toBe('2026-11-09T10:00:00.000Z');
    expect(findMany.mock.calls[0][0].where.AND[0]).toEqual({ createdAt: { lte: new Date('2026-11-09T10:00:00.000Z') } });
  });

  it('reads the last page from the oldest end and returns it newest first', async () => {
    const { svc, findMany } = build(120);
    findMany.mockResolvedValue([{ id: 'oldest' }, { id: 'newer' }]);
    const res = await svc.listAuditLogs({ page: 3, limit: 50 });
    expect(findMany.mock.calls[0][0]).toMatchObject({ orderBy: { createdAt: 'asc' }, take: 20, skip: 0 });
    expect(res.data.map((r: any) => r.id)).toEqual(['newer', 'oldest']);
  });

  it('escapes wildcards in the search term', async () => {
    const { svc, findMany } = build(0);
    await svc.listAuditLogs({ search: '50%_' });
    const or = findMany.mock.calls[0][0].where.AND.find((c: any) => c.OR).OR;
    expect(or[0].action.contains).toBe('50\\%\\_');
  });
});

describe('ObservabilityService.listAuditLogs search and dates (#189)', () => {
  it('scans the id columns only for a term that can be part of an id (#428)', async () => {
    const text = build(0);
    await text.svc.listAuditLogs({ search: 'POST /api/teams' });
    const textOr = text.findMany.mock.calls[0][0].where.AND.find((c: any) => c.OR).OR;
    expect(textOr.map((c: any) => Object.keys(c)[0])).toEqual(['action', 'resourceType']);

    const hex = build(0);
    await hex.svc.listAuditLogs({ search: '3f2c6d3e-1b1a' });
    const hexOr = hex.findMany.mock.calls[0][0].where.AND.find((c: any) => c.OR).OR;
    expect(hexOr.map((c: any) => Object.keys(c)[0])).toEqual(['action', 'resourceType', 'traceId', 'actorUserId', 'resourceId']);
  });

  it('matches actors by e-mail or name through the user table', async () => {
    const { svc, findMany } = build(0);
    const prisma = (svc as any).prisma;
    prisma.user.findMany.mockResolvedValueOnce([{ id: 'u-1' }]);
    await svc.listAuditLogs({ search: 'faruk@x.io' });
    const userWhere = prisma.user.findMany.mock.calls[0][0].where.OR;
    expect(userWhere[0].email.contains).toBe('faruk@x.io');
    const or = findMany.mock.calls[0][0].where.AND.find((c: any) => c.OR).OR;
    expect(or[0]).toEqual({ actorUserId: { in: ['u-1'] } });
  });

  it('matches projects, teams and API tokens by name (#188)', async () => {
    const { svc, findMany } = build(0);
    const prisma = (svc as any).prisma;
    prisma.project.findMany.mockResolvedValueOnce([{ id: 'p-1' }]);
    prisma.platformApiToken.findMany.mockResolvedValueOnce([{ id: 't-1' }]);
    await svc.listAuditLogs({ search: 'nightly' });
    expect(prisma.project.findMany.mock.calls[0][0].where.name.contains).toBe('nightly');
    const or = findMany.mock.calls[0][0].where.AND.find((c: any) => c.OR).OR;
    expect(or).toContainEqual({ resourceId: { in: ['p-1', 't-1'] } });
  });

  it('accepts ISO datetimes and ignores garbage instead of failing', async () => {
    const { svc, findMany } = build(0);
    await svc.listAuditLogs({ dateFrom: '2026-10-21T20:00:00Z', dateTo: 'nonsense' });
    const and = findMany.mock.calls[0][0].where.AND;
    expect(and[1]).toEqual({ createdAt: { gte: new Date('2026-10-21T20:00:00Z') } });
    expect(and).toHaveLength(2);
  });

  it('limits a text search with no start date to the last 7 days and says so (#6)', async () => {
    const { svc, findMany } = build(0);
    const asOf = '2026-12-19T12:00:00.000Z';
    const res = await svc.listAuditLogs({ search: 'info@mappsoft', asOf });
    const and = findMany.mock.calls[0][0].where.AND;
    expect(and).toContainEqual({ createdAt: { gte: new Date('2026-12-12T12:00:00.000Z') } });
    expect(res.defaultWindow).toEqual({ from: '2026-12-12T12:00:00.000Z', days: 7 });
  });

  it('counts the default window back from the end date when only that is given', async () => {
    const { svc, findMany } = build(0);
    const res = await svc.listAuditLogs({ search: 'invit', dateTo: '2026-12-10' });
    expect(findMany.mock.calls[0][0].where.AND).toContainEqual({ createdAt: { gte: new Date('2026-12-03T23:59:59.999Z') } });
    expect(res.defaultWindow?.days).toBe(7);
  });

  it('leaves a search alone when the user gave a start date, and a list with no search', async () => {
    const dated = build(0);
    const a = await dated.svc.listAuditLogs({ search: 'invit', dateFrom: '2026-01-01' });
    expect(a.defaultWindow).toBeNull();
    expect(dated.findMany.mock.calls[0][0].where.AND).toContainEqual({ createdAt: { gte: new Date('2026-01-01T00:00:00.000Z') } });
    const plain = build(0);
    expect((await plain.svc.listAuditLogs({})).defaultWindow).toBeNull();
  });

  it('a day-only range covers the whole of both days (#382)', async () => {
    const { svc, findMany } = build(0);
    await svc.listAuditLogs({ dateFrom: '2026-12-08', dateTo: '2026-12-08', severity: 'HIGH' });
    const and = findMany.mock.calls[0][0].where.AND;
    expect(and).toContainEqual({ severity: 'HIGH' });
    expect(and).toContainEqual({ createdAt: { gte: new Date('2026-12-08T00:00:00.000Z') } });
    expect(and).toContainEqual({ createdAt: { lte: new Date('2026-12-08T23:59:59.999Z') } });
  });

  it('shows the real role for rows stored as UNKNOWN', async () => {
    const { svc, findMany } = build(1);
    const prisma = (svc as any).prisma;
    findMany.mockResolvedValue([{ id: 'r', actorUserId: 'u-root', actorRole: 'UNKNOWN', resourceType: 'x', resourceId: null }]);
    prisma.user.findMany.mockResolvedValue([{ id: 'u-root', email: 'r@x.io', firstName: 'R', lastName: null, role: 'ROOT' }]);
    const res = await svc.listAuditLogs({});
    expect((res.data[0] as any).actorRole).toBe('ROOT');
  });
});

describe('ObservabilityService.listAuditLogs time budget (#304)', () => {
  function withTx(countImpl: () => Promise<number>, rowsImpl: () => Promise<any[]> = async () => []) {
    const executed: string[] = [];
    const tx = {
      $executeRawUnsafe: jest.fn(async (sql: string) => executed.push(sql)),
      auditLog: { count: jest.fn(countImpl), findMany: jest.fn(rowsImpl) },
    };
    const prisma: any = {
      auditLog: tx.auditLog,
      user: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      team: { findMany: jest.fn().mockResolvedValue([]) },
      platformApiToken: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
      $queryRawUnsafe: jest.fn(async () => [{ n: BigInt(2_500_000) }]),
    };
    return { svc: new ObservabilityService(prisma, {} as any), prisma, tx, executed };
  }

  it('runs the count and the page under a statement timeout', async () => {
    const { svc, executed } = withTx(async () => 10);
    const res = await svc.listAuditLogs({});
    expect(executed).toEqual(['SET LOCAL statement_timeout = 3000', 'SET LOCAL statement_timeout = 10000']);
    expect(res).toMatchObject({ total: 10, totalExact: true });
  });

  it('uses the table estimate when the exact count is over budget', async () => {
    const { svc, tx } = withTx(async () => {
      throw new Error('canceling statement due to statement timeout');
    });
    const res = await svc.listAuditLogs({ page: 3, limit: 50 });
    expect(res).toMatchObject({ total: 2_500_000, totalExact: false, page: 3, totalPages: 50_000 });
    // Never the oldest-end trick on an estimate.
    expect((tx.auditLog.findMany.mock.calls as any)[0][0]).toMatchObject({ orderBy: { createdAt: 'desc' }, skip: 100, take: 50 });
  });

  it('a filtered list over budget pages forward from what it reads', async () => {
    const { svc } = withTx(
      async () => {
        throw new Error('timeout');
      },
      async () => Array.from({ length: 50 }, (_, i) => ({ id: `r${i}`, actorUserId: 'u', resourceType: null, resourceId: null })),
    );
    const res = await svc.listAuditLogs({ search: 'login', page: 2, limit: 50 });
    expect(res).toMatchObject({ total: 100, totalExact: false, page: 2, totalPages: 3 });
  });

  it('answers 503 with a way forward when even the page cannot be read', async () => {
    const { svc } = withTx(async () => 5, async () => {
      throw new Error('timeout');
    });
    await expect(svc.listAuditLogs({})).rejects.toThrow(/Narrow the date range/);
  });
});

/**
 * `?page=abc` or `?limit=abc` reached Prisma as NaN; Prisma refuses a NaN `take`/`skip`
 * ("Argument `take` is missing") and the read's catch answered 503 "could not be read in
 * time" (five such 503s on 2026-12-19). A bad value is a 400 at the route and never NaN below it.
 */
describe('audit log paging parameters', () => {
  /** Rejects like Prisma does for a NaN or out-of-range take/skip. */
  function strictFindMany() {
    return jest.fn(async (args: any) => {
      for (const k of ['take', 'skip'] as const) {
        if (args[k] !== undefined && !Number.isSafeInteger(args[k])) throw new Error(`Argument \`${k}\` is missing.`);
      }
      return [];
    });
  }

  it.each([
    [{ page: NaN }],
    [{ limit: NaN }],
    [{ page: NaN, limit: NaN }],
  ])('reads a page for %j instead of failing', async (opts) => {
    const t = build(120);
    t.findMany.mockImplementation(strictFindMany());
    await expect(t.svc.listAuditLogs(opts as any)).resolves.toMatchObject({ page: 1, limit: 50 });
  });

  it('caps a huge page when the filtered count is over budget (no total to clamp it to)', async () => {
    const t = build(0);
    t.count.mockRejectedValue(new Error('canceling statement due to statement timeout'));
    t.findMany.mockImplementation(strictFindMany());
    await expect(t.svc.listAuditLogs({ page: 1e20, search: 'POST /api/teams' })).resolves.toMatchObject({ limit: 50 });
  });

  it('keeps root alert listing on its default for a bad limit', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = { rootAlert: { findMany }, auditLog: { findMany: jest.fn() } };
    const svc = new ObservabilityService(prisma as any, {} as any);
    await svc.listRootAlerts(NaN);
    expect(findMany.mock.calls[0][0].take).toBe(100);
  });

  it('answers 400 at the route for a page or limit that is not a number', async () => {
    const { ObservabilityController } = await import('./observability.controller');
    const { BadRequestException } = await import('@nestjs/common');
    const observability = { listAuditLogs: jest.fn(async () => ({})), listRootAlerts: jest.fn(async () => []) };
    const ctrl = new ObservabilityController(observability as any, {} as any);
    await expect(ctrl.listAuditLogs('abc')).rejects.toBeInstanceOf(BadRequestException);
    await expect(ctrl.listAuditLogs('1', 'x')).rejects.toBeInstanceOf(BadRequestException);
    await expect(ctrl.listRootAlerts('many')).rejects.toBeInstanceOf(BadRequestException);
    expect(observability.listAuditLogs).not.toHaveBeenCalled();
    await ctrl.listAuditLogs('2', '25');
    expect(observability.listAuditLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 2, limit: 25 }));
  });
});
