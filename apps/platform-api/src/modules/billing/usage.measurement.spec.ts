import { UsageService, monthStartUtc } from './usage.service';
import { normalizeApiPath, UsageTrackingMiddleware } from '../../common/middleware/usage-tracking.middleware';
import { rewriteSupabasePaths } from '../../common/middleware/supabase-paths.middleware';

function makeUsage(overrides: { prisma?: any; counters?: any; mau?: any } = {}) {
  const counters = {
    get: jest.fn().mockResolvedValue(null),
    getdel: jest.fn().mockResolvedValue(null),
    incr: jest.fn(),
    incrby: jest.fn().mockResolvedValue(1),
    expire: jest.fn(),
    mget: jest.fn().mockResolvedValue([]),
    hincrby: jest.fn().mockResolvedValue(1),
    takeHash: jest.fn().mockResolvedValue({}),
    hashes: jest.fn(async (keys: string[]) => keys.map(() => ({}))),
    ...overrides.counters,
  };
  const prisma = {
    project: { findMany: jest.fn().mockResolvedValue([]) },
    team: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    teamUsage: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      upsert: jest.fn().mockResolvedValue({}),
    },
    projectUsage: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      upsert: jest.fn(),
    },
    projectUsageDay: { upsert: jest.fn() },
    usageRecord: { create: jest.fn(), createMany: jest.fn() },
    ...overrides.prisma,
  };
  // An interactive transaction: a throw inside rolls back, which the tests
  // check by asserting what was (not) written before the throw.
  (prisma as any).$transaction = jest.fn(async (fn: (tx: any) => unknown) => fn(prisma));
  const redis = { durable: () => counters } as any;
  const service = new UsageService(prisma as any, redis, { get: () => undefined } as any, overrides.mau);
  return { service, prisma, counters };
}

describe('monthStartUtc', () => {
  it('is the first instant of the UTC month', () => {
    expect(monthStartUtc(new Date('2026-11-23T09:00:00Z')).toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(monthStartUtc(new Date('2026-12-01T00:00:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
});

describe('UsageService.measureMau', () => {
  it('writes each organization the distinct users of all its realms', async () => {
    const mau = { count: jest.fn().mockImplementation(async (realms: string[]) => realms.length * 10) };
    const { service, prisma } = makeUsage({ mau });
    prisma.project.findMany.mockResolvedValue([
      { teamId: 't1', keycloakRealm: 'r1' },
      { teamId: 't1', keycloakRealm: 'r2' },
      { teamId: 't2', keycloakRealm: 'r3' },
      { teamId: 't3', keycloakRealm: '' },
    ]);
    await service.measureMau('2026-11');
    expect(mau.count).toHaveBeenCalledWith(['r1', 'r2'], '2026-11');
    expect(prisma.teamUsage.updateMany).toHaveBeenCalledWith({ where: { teamId: 't1' }, data: { mauCount: 20 } });
    expect(prisma.teamUsage.updateMany).toHaveBeenCalledWith({ where: { teamId: 't2' }, data: { mauCount: 10 } });
    expect(prisma.teamUsage.updateMany).toHaveBeenCalledTimes(2);
  });

  it('is a no-op without a tracker and survives a failing team', async () => {
    const { service } = makeUsage();
    await expect(service.measureMau()).resolves.toBe(0);
    const mau = { count: jest.fn().mockRejectedValueOnce(new Error('redis')).mockResolvedValue(3) };
    const second = makeUsage({ mau });
    second.prisma.project.findMany.mockResolvedValue([
      { teamId: 't1', keycloakRealm: 'r1' },
      { teamId: 't2', keycloakRealm: 'r2' },
    ]);
    await expect(second.service.measureMau('2026-11')).resolves.toBe(1);
  });
});

describe('UsageService monthly reset', () => {
  const now = new Date('2026-12-01T00:00:05Z');
  const monthStart = new Date('2026-12-01T00:00:00Z');

  const row = (teamId: string, apiRequestsMonth = 10) => ({
    teamId,
    apiRequestsMonth,
    bandwidthMonth: BigInt(5),
    storageBytes: BigInt(0),
    dbSizeBytes: BigInt(0),
    mauCount: 3,
    periodStart: new Date('2026-11-01T00:00:00Z'),
  });
  const redisWith = (values: Record<string, string>) => ({
    get: jest.fn(async (k: string) => values[k] ?? null),
  });

  it('closes only rows of an earlier month, records and reset in one transaction, guarded on the recorded figures', async () => {
    const { service, prisma, counters } = makeUsage({
      counters: redisWith({ 'usage:api_requests:t1': '2', 'usage:bandwidth:t1': '1' }),
    });
    prisma.teamUsage.findMany.mockResolvedValue([row('t1')]);
    await service.resetMonthlyCounters(now);
    expect(prisma.teamUsage.findMany).toHaveBeenCalledWith({ where: { periodStart: { lt: monthStart } } });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.teamUsage.updateMany).toHaveBeenCalledWith({
      where: { teamId: 't1', periodStart: { lt: monthStart }, apiRequestsMonth: 10, bandwidthMonth: BigInt(5) },
      data: expect.objectContaining({ apiRequestsMonth: 0, mauCount: 0, periodStart: monthStart }),
    });
    const data = prisma.usageRecord.createMany.mock.calls[0][0].data;
    expect(data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ teamId: 't1', metric: 'api_requests', value: BigInt(12) }),
        expect.objectContaining({ teamId: 't1', metric: 'bandwidth', value: BigInt(6) }),
        expect.objectContaining({ teamId: 't1', metric: 'mau', value: BigInt(3) }),
      ]),
    );
    expect(data).toHaveLength(5);
    // The counters are read, never taken; only what was recorded is subtracted, after the commit.
    expect(counters.getdel).not.toHaveBeenCalled();
    expect(counters.incrby).toHaveBeenCalledWith('usage:api_requests:t1', -2);
    expect(counters.incrby).toHaveBeenCalledWith('usage:bandwidth:t1', -1);
  });

  it('a failed database write loses no usage, and one team failing does not stop the others', async () => {
    const { service, prisma, counters } = makeUsage({
      counters: redisWith({ 'usage:api_requests:t1': '2', 'usage:api_requests:t2': '7' }),
    });
    prisma.teamUsage.findMany.mockResolvedValue([row('t1'), row('t2')]);
    prisma.usageRecord.createMany.mockRejectedValueOnce(new Error('db down')).mockResolvedValue({ count: 5 });
    await expect(service.resetMonthlyCounters(now)).resolves.toBeUndefined();
    // t1 rolled back: its counters are untouched and it stays in the old month for the catch-up.
    expect(counters.incrby).not.toHaveBeenCalledWith('usage:api_requests:t1', expect.anything());
    // t2 closed.
    expect(prisma.usageRecord.createMany).toHaveBeenCalledTimes(2);
    expect(counters.incrby).toHaveBeenCalledWith('usage:api_requests:t2', -7);
  });

  it('a second run writes nothing for a row another run closed', async () => {
    const { service, prisma, counters } = makeUsage();
    prisma.teamUsage.findMany.mockResolvedValue([row('t1')]);
    prisma.teamUsage.updateMany.mockResolvedValueOnce({ count: 0 });
    prisma.teamUsage.findUnique.mockResolvedValueOnce({ ...row('t1', 0), periodStart: monthStart });
    await service.resetMonthlyCounters(now);
    expect(prisma.usageRecord.createMany).not.toHaveBeenCalled();
    expect(counters.incrby).not.toHaveBeenCalled();
  });

  it('a flush that lands meanwhile is recorded: the close repeats with fresh figures, once', async () => {
    const { service, prisma } = makeUsage();
    prisma.teamUsage.findMany.mockResolvedValue([row('t1', 10)]);
    prisma.teamUsage.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    prisma.teamUsage.findUnique.mockResolvedValueOnce(row('t1', 15));
    await service.resetMonthlyCounters(now);
    expect(prisma.teamUsage.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ apiRequestsMonth: 15 }) }),
    );
    expect(prisma.usageRecord.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.usageRecord.createMany.mock.calls[0][0].data[0]).toMatchObject({ metric: 'api_requests', value: BigInt(15) });
  });

  it('closes each project in its own transaction, guarded the same way', async () => {
    const { service, prisma, counters } = makeUsage({ counters: redisWith({ 'usage:api_requests:project:p1': '4' }) });
    prisma.projectUsage.findMany.mockResolvedValue([
      { ...row('t1', 20), projectId: 'p1' },
      { ...row('t1', 1), projectId: 'p2' },
    ]);
    prisma.usageRecord.createMany.mockResolvedValueOnce({ count: 4 }).mockRejectedValueOnce(new Error('db down'));
    await service.resetMonthlyCounters(now);
    expect(prisma.projectUsage.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'p1', periodStart: { lt: monthStart }, apiRequestsMonth: 20, bandwidthMonth: BigInt(5) },
      data: expect.objectContaining({ apiRequestsMonth: 0, periodStart: monthStart }),
    });
    expect(prisma.usageRecord.createMany.mock.calls[0][0].data[0]).toMatchObject({ projectId: 'p1', value: BigInt(24) });
    expect(counters.incrby).toHaveBeenCalledWith('usage:api_requests:project:p1', -4);
    expect(prisma.projectUsage.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ where: { periodStart: { lt: monthStart } } }));
  });

  it('catches up a missed reset, and does nothing when every row is current', async () => {
    const { service, prisma } = makeUsage();
    const reset = jest.spyOn(service, 'resetMonthlyCounters').mockResolvedValue();
    prisma.teamUsage.count.mockResolvedValueOnce(0);
    await expect(service.catchUpMonthlyReset(now)).resolves.toBe(false);
    expect(reset).not.toHaveBeenCalled();
    prisma.teamUsage.count.mockResolvedValueOnce(4);
    await expect(service.catchUpMonthlyReset(now)).resolves.toBe(true);
    expect(reset).toHaveBeenCalledWith(now);
    // A project whose close failed is caught up too, when every organization is current.
    reset.mockClear();
    prisma.projectUsage.count.mockResolvedValueOnce(1);
    await expect(service.catchUpMonthlyReset(now)).resolves.toBe(true);
    expect(reset).toHaveBeenCalledWith(now);
  });
});

describe('UsageService counter flush', () => {
  it('puts the Redis counters back when the database write fails', async () => {
    const { service, prisma, counters } = makeUsage();
    prisma.team.findUnique.mockResolvedValue({ projects: [], members: [{ id: 'm' }] });
    counters.getdel.mockResolvedValueOnce('40').mockResolvedValueOnce('1000');
    prisma.teamUsage.upsert.mockRejectedValue(new Error('db down'));
    await expect(service.recalculateTeamUsage('t1')).rejects.toThrow('db down');
    expect(counters.incrby).toHaveBeenCalledWith('usage:api_requests:t1', 40);
    expect(counters.incrby).toHaveBeenCalledWith('usage:bandwidth:t1', 1000);
  });

  it('puts a project counter back when its write fails', async () => {
    const { service, prisma, counters } = makeUsage();
    prisma.project.findMany.mockResolvedValue([{ id: 'p1', teamId: 't1' }]);
    counters.getdel.mockResolvedValueOnce('3').mockResolvedValueOnce('200');
    prisma.projectUsage.upsert.mockRejectedValue(new Error('db down'));
    await expect(service.flushProjectCounters()).rejects.toThrow('db down');
    expect(counters.incrby).toHaveBeenCalledWith('usage:api_requests:project:p1', 3);
    expect(counters.incrby).toHaveBeenCalledWith('usage:bandwidth:project:p1', 200);
  });

  it('does not touch the counters again when the write succeeds', async () => {
    const { service, prisma, counters } = makeUsage();
    prisma.team.findUnique.mockResolvedValue({ projects: [], members: [] });
    counters.getdel.mockResolvedValueOnce('40').mockResolvedValueOnce('1000');
    await service.recalculateTeamUsage('t1');
    expect(counters.incrby).not.toHaveBeenCalled();
  });
});

describe('UsageService hourly measurements', () => {
  it('measures database sizes and MAU every hour, each step on its own', async () => {
    const { service } = makeUsage();
    const catchUp = jest.spyOn(service, 'catchUpMonthlyReset').mockRejectedValue(new Error('x'));
    const db = jest.spyOn(service, 'refreshProjectDbSizes').mockResolvedValue(3);
    const mau = jest.spyOn(service, 'measureMau').mockResolvedValue(1);
    await expect(service.hourlyMeasurements()).resolves.toBeUndefined();
    expect(catchUp).toHaveBeenCalled();
    expect(db).toHaveBeenCalledWith();
    expect(mau).toHaveBeenCalled();
  });
});

describe('normalizeApiPath (what the usage middleware counts)', () => {
  it.each([
    ['/api/rest/v1/todos?select=*', '/api/rest/v1/todos'],
    ['/rest/v1/todos', '/api/rest/v1/todos'],
    ['/storage/v1/object/public/b/x.png', '/api/storage/v1/object/public/b/x.png'],
    ['/auth/v1/token', '/api/auth/v1/token'],
    ['/p/abc/auth/v1/authorize', '/api/auth/v1/authorize'],
    ['/api/p/abc/rest/v1/t', '/api/rest/v1/t'],
    ['/dashboard', '/dashboard'],
  ])('%s → %s', (input, out) => {
    expect(normalizeApiPath(input)).toBe(out);
  });

  it('counts a bare-host storage download against its project', async () => {
    const prisma = { project: { findUnique: jest.fn().mockResolvedValue({ id: 'p1', teamId: 't1' }) } } as any;
    const usage = { trackApiRequest: jest.fn().mockResolvedValue(undefined), trackBandwidth: jest.fn().mockResolvedValue(undefined) } as any;
    const mw = new UsageTrackingMiddleware(prisma, usage);
    clearInterval((mw as any).evictionTimer);
    const req = { originalUrl: '/storage/v1/object/public/b/x.png', url: '/api/storage/v1/object/public/b/x.png', headers: {}, bfPathProjectId: 'p1' } as any;
    const res = { write: jest.fn(), end: jest.fn() } as any;
    const next = jest.fn();
    await mw.use(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(usage.trackApiRequest).toHaveBeenCalledWith('t1', 'p1');
  });

  it('bills the project of the API key, not a project the caller names in x-project-id (#334)', async () => {
    const prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: 'victim', teamId: 't-victim' }),
        findFirst: jest.fn().mockResolvedValue({ id: 'own', teamId: 't-own' }),
      },
    } as any;
    const usage = { trackApiRequest: jest.fn().mockResolvedValue(undefined), trackBandwidth: jest.fn().mockResolvedValue(undefined) } as any;
    const mw = new UsageTrackingMiddleware(prisma, usage);
    clearInterval((mw as any).evictionTimer);
    const req = { originalUrl: '/api/rest/v1/t', url: '/api/rest/v1/t', headers: { apikey: 'anon-own', 'x-project-id': 'victim' } } as any;
    await mw.use(req, { write: jest.fn(), end: jest.fn() } as any, jest.fn());
    expect(usage.trackApiRequest).toHaveBeenCalledWith('t-own', 'own');
    expect(prisma.project.findUnique).not.toHaveBeenCalled();
  });

  it('never charges a key-less request to the project a client names in x-project-id (N5)', async () => {
    const prisma = { project: { findUnique: jest.fn().mockResolvedValue({ id: 'victim', teamId: 't-victim' }) } } as any;
    const usage = { trackApiRequest: jest.fn().mockResolvedValue(undefined), trackBandwidth: jest.fn().mockResolvedValue(undefined) } as any;
    const enforcement = { checkTraffic: jest.fn().mockResolvedValue(null) } as any;
    const mw = new UsageTrackingMiddleware(prisma, usage, enforcement);
    clearInterval((mw as any).evictionTimer);
    const req = { originalUrl: '/api/rest/v1/t', url: '/api/rest/v1/t', headers: { 'x-project-id': 'victim' } } as any;
    const res = { write: jest.fn(), end: jest.fn() } as any;
    const next = jest.fn();
    await mw.use(req, res, next);
    res.end('{"big":"response"}');
    expect(next).toHaveBeenCalled();
    expect(prisma.project.findUnique).not.toHaveBeenCalled();
    expect(enforcement.checkTraffic).not.toHaveBeenCalled();
    expect(usage.trackApiRequest).not.toHaveBeenCalled();
    expect(usage.trackBandwidth).not.toHaveBeenCalled();
  });

  it('a forged x-project-id on a plain path is not taken for the path project; /api/p/<id>/ still counts', async () => {
    const prisma = { project: { findUnique: jest.fn().mockResolvedValue({ id: 'p1', teamId: 't1' }) } } as any;
    const usage = { trackApiRequest: jest.fn().mockResolvedValue(undefined), trackBandwidth: jest.fn().mockResolvedValue(undefined) } as any;
    const mw = new UsageTrackingMiddleware(prisma, usage);
    clearInterval((mw as any).evictionTimer);
    const forged: any = { url: '/rest/v1/t', originalUrl: '/rest/v1/t', method: 'GET', headers: { 'x-project-id': 'p1', 'x-bf-project': 'p1' }, complete: true };
    rewriteSupabasePaths(forged, {}, () => undefined);
    await mw.use(forged, { write: jest.fn(), end: jest.fn() } as any, jest.fn());
    expect(usage.trackApiRequest).not.toHaveBeenCalled();

    const scoped: any = { url: '/api/p/p1/storage/v1/object/public/b/x.png', originalUrl: '/api/p/p1/storage/v1/object/public/b/x.png', method: 'GET', headers: {}, complete: true };
    rewriteSupabasePaths(scoped, {}, () => undefined);
    await mw.use(scoped, { write: jest.fn(), end: jest.fn() } as any, jest.fn());
    expect(usage.trackApiRequest).toHaveBeenCalledWith('t1', 'p1');
  });

  function egressHarness() {
    const prisma = { project: { findUnique: jest.fn().mockResolvedValue({ id: 'p1', teamId: 't1' }) } } as any;
    const usage = { trackApiRequest: jest.fn().mockResolvedValue(undefined), trackBandwidth: jest.fn().mockResolvedValue(undefined) } as any;
    const mw = new UsageTrackingMiddleware(prisma, usage);
    clearInterval((mw as any).evictionTimer);
    return { mw, usage };
  }

  it('counts only response bytes as egress: an upload body is ingress (#179)', async () => {
    const { mw, usage } = egressHarness();
    const req = { originalUrl: '/api/storage/v1/object/b/x.bin', url: '/api/storage/v1/object/b/x.bin', headers: { 'content-length': String(2 * 1024 * 1024) }, bfPathProjectId: 'p1' } as any;
    const res = { write: jest.fn(), end: jest.fn() } as any;
    await mw.use(req, res, jest.fn());
    res.end('{"Key":"b/x.bin"}');
    expect(usage.trackBandwidth).toHaveBeenCalledTimes(1);
    expect(usage.trackBandwidth).toHaveBeenCalledWith('t1', Buffer.byteLength('{"Key":"b/x.bin"}'), 'p1');
  });

  it('counts a streamed download in full', async () => {
    const { mw, usage } = egressHarness();
    const req = { originalUrl: '/api/storage/v1/object/b/x.bin', url: '/api/storage/v1/object/b/x.bin', headers: {}, bfPathProjectId: 'p1' } as any;
    const res = { write: jest.fn(), end: jest.fn() } as any;
    await mw.use(req, res, jest.fn());
    res.write(Buffer.alloc(1000));
    res.write(Buffer.alloc(500));
    res.end();
    expect(usage.trackBandwidth).toHaveBeenCalledWith('t1', 1500, 'p1');
  });

  it('records no egress for an upload answered with an empty body', async () => {
    const { mw, usage } = egressHarness();
    const req = { originalUrl: '/api/rest/v1/t', url: '/api/rest/v1/t', headers: { 'content-length': '4096' }, bfPathProjectId: 'p1' } as any;
    const res = { write: jest.fn(), end: jest.fn() } as any;
    await mw.use(req, res, jest.fn());
    res.end();
    expect(usage.trackBandwidth).not.toHaveBeenCalled();
  });
});
