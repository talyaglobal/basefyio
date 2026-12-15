import { RealtimeDataService } from '../realtime-data.service';
import { WalGatesService, walSwitchOn } from './wal-gates.service';
import { WalSourceService } from './wal-source.service';
import { walLiveKey } from './wal.constants';

function gates(mode: string, flagOn = false, walLevel = 'logical') {
  const config = { get: jest.fn((k: string) => (k === 'realtimeWal.mode' ? mode : undefined)) } as any;
  const prisma = {
    $queryRawUnsafe: jest.fn(async () => [{ wal_level: walLevel }]),
    project: { findFirst: jest.fn(async () => ({ modules: { realtime_wal: true } })) },
  } as any;
  const flags = { all: jest.fn(async () => ({ realtime_wal: flagOn })) } as any;
  const entitlement = { can: jest.fn(async () => true) } as any;
  const redis = { isReady: jest.fn(() => true), get: jest.fn(async () => null), set: jest.fn(), del: jest.fn(async () => undefined) } as any;
  return { g: new WalGatesService(config, prisma, flags, entitlement, redis), prisma, flags, entitlement, redis };
}

describe('WalGatesService', () => {
  it('reads mode off by default and for unknown values', () => {
    expect(gates('').g.mode).toBe('off');
    expect(gates('on').g.mode).toBe('off');
    expect(gates('inline').g.mode).toBe('inline');
    expect(gates('WORKER').g.mode).toBe('worker');
  });

  it('mode off: blocked by server without touching Postgres, Redis or the flags', async () => {
    const { g, prisma, flags, redis } = gates('off', true);
    expect(await g.evaluate('p1')).toEqual({ available: false, blockedBy: 'server' });
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(flags.all).not.toHaveBeenCalled();
    expect(redis.get).not.toHaveBeenCalled();
  });

  it('closes on wal_level, flag, breaker, project switch and plan, in that order', async () => {
    expect((await gates('inline', true, 'replica').g.evaluate('p1')).blockedBy).toBe('wal_level');
    expect((await gates('inline', false).g.evaluate('p1')).blockedBy).toBe('flag');
    const b = gates('inline', true);
    b.redis.get.mockResolvedValueOnce('1');
    expect((await b.g.evaluate('p1')).blockedBy).toBe('breaker');
    const p = gates('inline', true);
    p.prisma.project.findFirst.mockResolvedValueOnce({ modules: {} });
    expect((await p.g.evaluate('p1')).blockedBy).toBe('project');
    const e = gates('inline', true);
    e.entitlement.can.mockResolvedValueOnce(false);
    expect((await e.g.evaluate('p1')).blockedBy).toBe('plan');
    expect(await gates('worker', true).g.evaluate('p1')).toEqual({ available: true, blockedBy: null });
  });

  it('project switch opens only on an explicit true', () => {
    expect(walSwitchOn(undefined)).toBe(false);
    expect(walSwitchOn({})).toBe(false);
    expect(walSwitchOn({ realtime_wal: 'true' })).toBe(false);
    expect(walSwitchOn([true])).toBe(false);
    expect(walSwitchOn({ realtime_wal: true })).toBe(true);
  });
});

describe('WalSourceService (arbiter)', () => {
  it('gates closed (mode off): the API publishes and Redis is never read', async () => {
    const { g, redis, flags } = gates('off', true);
    const s = new WalSourceService(g, redis);
    expect(await s.apiShouldPublish('p1')).toBe(true);
    expect(redis.get).not.toHaveBeenCalled();
    expect(flags.all).not.toHaveBeenCalled();
  });

  it('flag off: the API publishes and Redis is never read', async () => {
    const { g, redis } = gates('inline', false);
    const s = new WalSourceService(g, redis);
    expect(await s.apiShouldPublish('p1')).toBe(true);
    expect(redis.get).not.toHaveBeenCalled();
  });

  it('gates open: the API steps aside only while the live key exists', async () => {
    const { g, redis } = gates('inline', true);
    const s = new WalSourceService(g, redis);
    expect(await s.apiShouldPublish('p1')).toBe(true);
    expect(redis.get).toHaveBeenCalledWith(walLiveKey('p1'));
    redis.get.mockResolvedValueOnce('decoder-1');
    expect(await s.apiShouldPublish('p1')).toBe(false);
  });

  it('a failing Redis read keeps the API publishing', async () => {
    const { g, redis } = gates('inline', true);
    redis.get.mockRejectedValueOnce(new Error('down'));
    expect(await new WalSourceService(g, redis).apiShouldPublish('p1')).toBe(true);
    redis.isReady.mockReturnValue(false);
    expect(await new WalSourceService(g, redis).apiShouldPublish('p1')).toBe(true);
  });

  it('markLive writes the key with a 15 s TTL; clearLive removes it', async () => {
    const { g, redis } = gates('inline', true);
    const s = new WalSourceService(g, redis);
    await s.markLive('p1', 'h');
    expect(redis.set).toHaveBeenCalledWith(walLiveKey('p1'), 'h', 15);
    await s.clearLive('p1');
    expect(redis.del).toHaveBeenCalledWith(walLiveKey('p1'));
  });
});

describe('RealtimeDataService.publishChange with the arbiter', () => {
  function build(apiShouldPublish: boolean | undefined) {
    const prisma = { realtimeBinding: { findMany: jest.fn().mockResolvedValue([{ kind: 'table', entity: 'orders' }]) } } as any;
    const fanout = {
      setLocalDeliverer: jest.fn(),
      hasAnySubscribers: jest.fn().mockResolvedValue(true),
      publish: jest.fn(),
    } as any;
    const policy = { tableMeta: jest.fn(async () => ({ rls: false, pk: ['id'] })) } as any;
    const walSource =
      apiShouldPublish === undefined ? undefined : ({ apiShouldPublish: jest.fn(async () => apiShouldPublish) } as any);
    const svc = new RealtimeDataService(prisma, fanout, policy, {} as any, undefined, walSource);
    return { svc, fanout, walSource };
  }
  const flush = () => new Promise((r) => setTimeout(r, 5));

  it('publishes as before without the arbiter', async () => {
    const { svc, fanout } = build(undefined);
    svc.publishChange('p1', { type: 'INSERT', kind: 'table', entity: 'orders', new: { id: 1 } });
    await flush();
    expect(fanout.publish).toHaveBeenCalledTimes(1);
  });

  it('publishes when the arbiter says so', async () => {
    const { svc, fanout, walSource } = build(true);
    svc.publishChange('p1', { type: 'INSERT', kind: 'table', entity: 'orders', new: { id: 1 } });
    await flush();
    expect(walSource.apiShouldPublish).toHaveBeenCalledWith('p1');
    expect(fanout.publish).toHaveBeenCalledTimes(1);
  });

  it('skips its own publish while a log stream is live', async () => {
    const { svc, fanout } = build(false);
    svc.publishChange('p1', { type: 'INSERT', kind: 'table', entity: 'orders', new: { id: 1 } });
    await flush();
    expect(fanout.publish).not.toHaveBeenCalled();
  });
});
