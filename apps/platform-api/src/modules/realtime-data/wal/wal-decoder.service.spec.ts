import { RealtimeDataService } from '../realtime-data.service';
import type { FanoutMessage } from '../realtime-data.types';
import { WalDecoderService } from './wal-decoder.service';
import { WalGatesService } from './wal-gates.service';

function build(mode: string, env: Record<string, string> = {}) {
  const config = {
    get: jest.fn((k: string) => {
      if (k === 'realtimeWal.mode') return mode;
      if (k === 'realtimeWal.maxStreams') return 2;
      if (k === 'database.host') return 'pg';
      if (k === 'database.port') return 5432;
      return undefined;
    }),
  } as any;
  const prisma = {
    $queryRawUnsafe: jest.fn(async (q: string) => (q.includes('wal_level') ? [{ wal_level: 'logical' }] : [{ max_slot_wal_keep_size: '-1' }])),
    project: { findMany: jest.fn(async () => []), findFirst: jest.fn() },
  } as any;
  const flags = { all: jest.fn(async () => ({ realtime_wal: true })) } as any;
  const entitlement = { can: jest.fn(async () => true) } as any;
  const redis = {
    isReady: jest.fn(() => true),
    get: jest.fn(async () => null),
    set: jest.fn(),
    del: jest.fn(async () => undefined),
    getClient: jest.fn(() => ({ eval: jest.fn(async () => 1) })),
  } as any;
  const gates = new WalGatesService(config, prisma, flags, entitlement, redis);
  const source = { markLive: jest.fn(async () => undefined), clearLive: jest.fn(async () => undefined) } as any;
  Object.assign(process.env, env);
  const svc = new WalDecoderService(config, prisma, gates, source, {} as any, {} as any, entitlement, redis);
  return { svc, prisma, redis, flags, source };
}

describe('WalDecoderService', () => {
  afterEach(() => {
    delete process.env.BASEFYIO_WAL_WORKER;
  });

  it('REALTIME_WAL_MODE=off: no timer, no Redis, no Postgres, nothing runs', async () => {
    jest.useFakeTimers();
    try {
      const { svc, prisma, redis, flags } = build('off');
      svc.onApplicationBootstrap();
      jest.advanceTimersByTime(60_000);
      expect(redis.getClient).not.toHaveBeenCalled();
      expect(redis.get).not.toHaveBeenCalled();
      expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
      expect(prisma.project.findMany).not.toHaveBeenCalled();
      expect(flags.all).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
      await svc.onModuleDestroy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('worker mode does nothing inside an API process', () => {
    jest.useFakeTimers();
    try {
      const { svc, redis } = build('worker');
      expect(svc.runsHere()).toBe(false);
      svc.onApplicationBootstrap();
      expect(redis.getClient).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('worker mode runs inside the wal-worker entry', () => {
    const { svc } = build('worker', { BASEFYIO_WAL_WORKER: '1' });
    expect(svc.runsHere()).toBe(true);
  });

  it('inline: one tick takes the lease, checks the gates and finds no switched-on project', async () => {
    const { svc, prisma } = build('inline');
    await svc.tick();
    expect(svc.isLeader()).toBe(true);
    expect(prisma.project.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'ACTIVE', dbHost: 'pg', modules: { path: ['realtime_wal'], equals: true } } }),
    );
    expect(svc.status()).toEqual([]);
  });

  it('inline with the flag off: the tick stops before looking for projects', async () => {
    const { svc, prisma, flags } = build('inline');
    flags.all.mockResolvedValue({ realtime_wal: false });
    await svc.tick();
    expect(prisma.project.findMany).not.toHaveBeenCalled();
  });

  it('slot kind: temporary without a server-side cap, persistent with one', async () => {
    const { svc, prisma } = build('inline');
    expect(await svc.useTemporarySlots()).toBe(true);
    const b = build('inline');
    b.prisma.$queryRawUnsafe.mockResolvedValue([{ max_slot_wal_keep_size: '8GB' }]);
    expect(await b.svc.useTemporarySlots()).toBe(false);
    expect(prisma).toBeDefined();
  });
});

describe('system frames (stream_gap, changes_skipped)', () => {
  it('reach every subscriber of the project, as `warning`, and are not filtered by policy', () => {
    let deliverer: ((m: FanoutMessage) => void) | null = null;
    const fanout = {
      setLocalDeliverer: jest.fn((fn) => (deliverer = fn)),
      onLocalSubscriberAdded: jest.fn(),
      onLocalSubscriberRemoved: jest.fn(),
    } as any;
    const policy = { filterByPolicy: jest.fn() } as any;
    const svc = new RealtimeDataService({} as any, fanout, policy, { join: jest.fn() } as any);
    const all = { write: jest.fn() } as any;
    const orders = { write: jest.fn() } as any;
    const posts = { write: jest.fn() } as any;
    svc.subscribe('p1', [], all);
    svc.subscribe('p1', ['table:orders'], orders);
    svc.subscribe('p1', ['collection:posts'], posts);
    const frame = { frame: 'warning', data: { code: 'stream_gap', message: 'm' } };
    deliverer!({ v: 1, origin: 'x', kind: 'system', projectId: 'p1', channel: '*', event: frame });
    deliverer!({ v: 1, origin: 'x', kind: 'system', projectId: 'p1', channel: 'table:orders', event: { frame: 'warning', data: { code: 'changes_skipped', message: 'n' } } });
    const last = (r: any) => r.write.mock.calls.map(([s]: [string]) => s).filter((s: string) => s.startsWith('event: warning'));
    expect(last(all)).toHaveLength(2);
    expect(last(orders)).toHaveLength(2);
    expect(last(posts)).toEqual([`event: warning\ndata: ${JSON.stringify({ code: 'stream_gap', message: 'm' })}\n\n`]);
    expect(policy.filterByPolicy).not.toHaveBeenCalled();
  });
});
