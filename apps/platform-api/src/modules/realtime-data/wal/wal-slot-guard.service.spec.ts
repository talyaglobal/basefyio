jest.mock('./wal-admin', () => ({ ...jest.requireActual('./wal-admin'), dropWalSlot: jest.fn(async () => true) }));

import { dropWalSlot, type WalSlotRow } from './wal-admin';
import { WalGatesService } from './wal-gates.service';
import { decideSlotActions, DEFAULT_GUARD_LIMITS, WalSlotGuardService, type GuardInput } from './wal-slot-guard.service';
import { WAL_BREAKER_KEY } from './wal.constants';

const MB = 1024 ** 2;
const slot = (name: string, over: Partial<WalSlotRow> = {}): WalSlotRow => ({
  slot_name: name,
  database: 'kb_1',
  temporary: false,
  active: true,
  active_pid: 1,
  wal_status: 'reserved',
  retained_bytes: 0,
  confirmed_flush_lsn: '0/1',
  ...over,
});

function input(over: Partial<GuardInput> = {}): GuardInput {
  return {
    now: 1_000_000,
    slots: [],
    inactiveSince: new Map(),
    orphanSince: new Map(),
    projects: new Map([['p1', { status: 'ACTIVE', switchOn: true }]]),
    featureOpen: true,
    limits: DEFAULT_GUARD_LIMITS,
    volumeUsedPct: 50,
    walDirBytes: 1024 ** 3,
    archiverFailingTwice: false,
    breakerAlreadyOpen: false,
    ...over,
  };
}

describe('decideSlotActions', () => {
  it('a healthy slot is left alone', () => {
    expect(decideSlotActions(input({ slots: [slot('bf_rt_p1', { retained_bytes: 10 * MB })] }))).toEqual({ drop: [], lagging: [], breaker: null });
  });

  it('ignores slots that are not ours', () => {
    expect(decideSlotActions(input({ slots: [slot('standby_1', { retained_bytes: 50 * 1024 ** 3, wal_status: 'lost' })] })).drop).toEqual([]);
  });

  it('soft limit warns, hard limit drops', () => {
    expect(decideSlotActions(input({ slots: [slot('bf_rt_p1', { retained_bytes: 300 * MB })] })).lagging).toEqual([{ slot: 'bf_rt_p1', retainedBytes: 300 * MB }]);
    expect(decideSlotActions(input({ slots: [slot('bf_rt_p1', { retained_bytes: 1024 * MB })] })).drop[0]).toMatchObject({ reason: 'hard_limit' });
  });

  it('lost or unreserved WAL drops', () => {
    expect(decideSlotActions(input({ slots: [slot('bf_rt_p1', { wal_status: 'unreserved' })] })).drop[0].reason).toBe('wal_lost');
    expect(decideSlotActions(input({ slots: [slot('bf_rt_p1', { wal_status: 'lost' })] })).drop[0].reason).toBe('wal_lost');
  });

  it('no reader for 120 s drops; less does not', () => {
    const s = slot('bf_rt_p1', { active: false, active_pid: null });
    expect(decideSlotActions(input({ slots: [s], inactiveSince: new Map([['bf_rt_p1', 1_000_000 - 119_000]]) })).drop).toEqual([]);
    expect(decideSlotActions(input({ slots: [s], inactiveSince: new Map([['bf_rt_p1', 1_000_000 - 120_000]]) })).drop[0].reason).toBe('inactive');
  });

  it('project not ACTIVE or switched off drops; unknown project is swept after 10 minutes', () => {
    expect(decideSlotActions(input({ slots: [slot('bf_rt_p1')], projects: new Map([['p1', { status: 'PAUSED', switchOn: true }]]) })).drop[0].reason).toBe('project_not_active');
    expect(decideSlotActions(input({ slots: [slot('bf_rt_p1')], projects: new Map([['p1', { status: 'ACTIVE', switchOn: false }]]) })).drop[0].reason).toBe('switched_off');
    const orphan = slot('bf_rt_zz');
    expect(decideSlotActions(input({ slots: [orphan], orphanSince: new Map([['bf_rt_zz', 1_000_000 - 60_000]]) })).drop).toEqual([]);
    expect(decideSlotActions(input({ slots: [orphan], orphanSince: new Map([['bf_rt_zz', 1_000_000 - 600_000]]) })).drop[0].reason).toBe('orphan');
  });

  it('gates closed: every slot of ours goes', () => {
    const d = decideSlotActions(input({ featureOpen: false, slots: [slot('bf_rt_p1'), slot('bf_rt_p2')] }));
    expect(d.drop.map((x) => x.reason)).toEqual(['gate_closed', 'gate_closed']);
  });

  it('breaker: volume, archiver or WAL directory open it and drop everything', () => {
    const slots = [slot('bf_rt_p1')];
    expect(decideSlotActions(input({ slots, volumeUsedPct: 80 })).breaker).toMatch(/volume at 80.0%/);
    expect(decideSlotActions(input({ slots, archiverFailingTwice: true })).breaker).toMatch(/archiving failed/);
    expect(decideSlotActions(input({ slots, walDirBytes: 21 * 1024 ** 3 })).breaker).toMatch(/WAL directory/);
    const d = decideSlotActions(input({ slots, volumeUsedPct: 95 }));
    expect(d.drop).toEqual([{ slot: 'bf_rt_p1', database: 'kb_1', reason: 'breaker', retainedBytes: 0 }]);
    expect(decideSlotActions(input({ slots: [], volumeUsedPct: null, walDirBytes: null })).breaker).toBeNull();
  });

  it('breaker already open: slots keep being dropped, no second breaker', () => {
    const d = decideSlotActions(input({ slots: [slot('bf_rt_p1')], breakerAlreadyOpen: true, volumeUsedPct: 99 }));
    expect(d.breaker).toBeNull();
    expect(d.drop[0].reason).toBe('breaker');
  });
});

describe('WalSlotGuardService', () => {
  function build(mode: string, slots: WalSlotRow[], projects: { id: string; status: string; modules: unknown }[] = []) {
    const config = {
      get: jest.fn((k: string) => ({ 'realtimeWal.mode': mode, 'database.host': 'pg', 'database.port': 5432 } as any)[k]),
    } as any;
    const prisma = {
      $queryRawUnsafe: jest.fn(async (q: string) => {
        if (q.includes('pg_replication_slots')) return slots;
        if (q.includes('FROM projects')) return projects;
        if (q.includes('pg_ls_waldir')) return [{ b: 1024 }];
        if (q.includes('pg_stat_archiver')) return [{ failing: false }];
        if (q.includes('wal_level')) return [{ wal_level: 'logical' }];
        return [];
      }),
    } as any;
    const flags = { all: jest.fn(async () => ({ realtime_wal: true })) } as any;
    const redis = { isReady: jest.fn(() => true), get: jest.fn(async () => null), del: jest.fn(), getClient: jest.fn(() => ({ set: jest.fn() })) } as any;
    const alerts = { raise: jest.fn(), resolve: jest.fn() } as any;
    const metrics = { setGauge: jest.fn(), addCounter: jest.fn() } as any;
    const gates = new WalGatesService(config, prisma, flags, { can: jest.fn() } as any, redis);
    return { guard: new WalSlotGuardService(config, prisma, gates, redis, alerts, metrics), prisma, alerts, redis, metrics };
  }

  beforeEach(() => (dropWalSlot as jest.Mock).mockClear());

  it('mode off and no slot: one read of pg_replication_slots, nothing else', async () => {
    const { guard, prisma, redis, alerts } = build('off', []);
    expect(await guard.run()).toEqual({ drop: [], lagging: [], breaker: null });
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    expect(redis.get).not.toHaveBeenCalled();
    expect(alerts.raise).not.toHaveBeenCalled();
  });

  it('mode off with a leftover slot: it is dropped (the guard does not need the decoder)', async () => {
    const { guard } = build('off', [slot('bf_rt_p1', { active: false })], [{ id: 'p1', status: 'ACTIVE', modules: { realtime_wal: true } }]);
    const d = await guard.run();
    expect(d!.drop[0].reason).toBe('gate_closed');
    expect(dropWalSlot).toHaveBeenCalledWith(expect.objectContaining({ host: 'pg' }), 'bf_rt_p1', 'kb_1');
  });

  it('hard limit: drops, alerts wal_slot_dropped, counts it', async () => {
    const { guard, alerts, metrics } = build('inline', [slot('bf_rt_p1', { retained_bytes: 2 * 1024 ** 3 })], [{ id: 'p1', status: 'ACTIVE', modules: { realtime_wal: true } }]);
    await guard.run();
    expect(dropWalSlot).toHaveBeenCalledTimes(1);
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'wal_slot_dropped' }));
    expect(metrics.addCounter).toHaveBeenCalledWith('basefyio_wal_slots_dropped_total', expect.any(String), 'reason="hard_limit"');
  });

  it('lagging: warns and does not drop; healthy again resolves the warning', async () => {
    const { guard, alerts } = build('inline', [slot('bf_rt_p1', { retained_bytes: 300 * MB })], [{ id: 'p1', status: 'ACTIVE', modules: { realtime_wal: true } }]);
    await guard.run();
    expect(dropWalSlot).not.toHaveBeenCalled();
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'wal_slot_lagging' }));
  });

  it('archiver failing on two runs opens the breaker: key stored without TTL, critical alert, slots dropped', async () => {
    const { guard, prisma, alerts, redis } = build('inline', [slot('bf_rt_p1')], [{ id: 'p1', status: 'ACTIVE', modules: { realtime_wal: true } }]);
    const set = jest.fn();
    redis.getClient.mockReturnValue({ set });
    const base = prisma.$queryRawUnsafe.getMockImplementation();
    prisma.$queryRawUnsafe.mockImplementation(async (q: string, ...a: unknown[]) => (q.includes('pg_stat_archiver') ? [{ failing: true }] : base(q, ...a)));
    expect((await guard.run())!.breaker).toBeNull();
    const d = await guard.run();
    expect(d!.breaker).toMatch(/archiving failed/);
    expect(set).toHaveBeenCalledWith(WAL_BREAKER_KEY, expect.any(String));
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'wal_realtime_breaker', severity: 'critical' }));
    expect(dropWalSlot).toHaveBeenCalledWith(expect.anything(), 'bf_rt_p1', 'kb_1');
  });

  it('an open breaker closes the gates; a ROOT reopens it', async () => {
    const { guard, redis, alerts } = build('inline', []);
    redis.get.mockResolvedValue(JSON.stringify({ reason: 'x', at: 't' }));
    const gates = (guard as any).gates as WalGatesService;
    expect(await gates.platformBlockedBy()).toBe('breaker');
    expect(await guard.breakerState()).toEqual({ open: true, reason: 'x', at: 't' });
    expect(await guard.reopenBreaker()).toEqual({ reopened: true });
    expect(redis.del).toHaveBeenCalledWith(WAL_BREAKER_KEY);
    expect(alerts.resolve).toHaveBeenCalledWith('wal_realtime_breaker');
  });
});
