import { RealtimeDataService } from '../realtime-data.service';
import { WalGatesService } from './wal-gates.service';
import { WalLifecycleService } from './wal-lifecycle.service';
import { hasUsableReplicaIdentity, planPublications, WalPublicationService, type TableFacts } from './wal-publication.service';

const t = (schema: string, name: string, replident: string, hasPk: boolean, hasIdentityIndex = false): TableFacts => ({
  schema,
  name,
  replident,
  hasPk,
  hasIdentityIndex,
});

describe('replica identity and publication membership (R1)', () => {
  it('a table is safe in the full publication only with a usable replica identity', () => {
    expect(hasUsableReplicaIdentity(t('public', 'a', 'd', true))).toBe(true);
    expect(hasUsableReplicaIdentity(t('public', 'a', 'd', false))).toBe(false);
    expect(hasUsableReplicaIdentity(t('public', 'a', 'f', false))).toBe(true);
    expect(hasUsableReplicaIdentity(t('public', 'a', 'i', false, true))).toBe(true);
    expect(hasUsableReplicaIdentity(t('public', 'a', 'i', false, false))).toBe(false);
    expect(hasUsableReplicaIdentity(t('public', 'a', 'n', true))).toBe(false);
  });

  it('splits bound tables into full, insert-only and missing; other schemas never published', () => {
    const plan = planPublications(
      [
        { schema: 'public', name: 'orders' },
        { schema: 'public', name: 'log' },
        { schema: 'nosql', name: 'posts' },
        { schema: 'public', name: 'gone' },
        { schema: 'auth', name: 'users' },
        { schema: 'public', name: 'orders' },
      ],
      [t('public', 'orders', 'd', true), t('public', 'log', 'd', false), t('nosql', 'posts', 'f', false), t('auth', 'users', 'd', true)],
    );
    expect(plan).toEqual({ full: ['nosql.posts', 'public.orders'], insertOnly: ['public.log'], missing: ['public.gone'] });
  });
});

function gates(mode: string) {
  const config = { get: jest.fn((k: string) => (k === 'realtimeWal.mode' ? mode : undefined)) } as any;
  const prisma = { $queryRawUnsafe: jest.fn(), project: { findFirst: jest.fn() } } as any;
  const flags = { all: jest.fn(async () => ({ realtime_wal: true })) } as any;
  return { g: new WalGatesService(config, prisma, flags, { can: jest.fn() } as any, undefined), prisma, flags, config };
}

describe('WalPublicationService.requestReconcile', () => {
  it('REALTIME_WAL_MODE=off: returns at once, no database, no flag read', () => {
    const { g, prisma, flags, config } = gates('off');
    const svc = new WalPublicationService(config, prisma, g);
    svc.requestReconcile('p1');
    expect(flags.all).not.toHaveBeenCalled();
    expect(prisma.project.findFirst).not.toHaveBeenCalled();
  });

  it('gates closed for the project: nothing is reconciled', async () => {
    const { g, prisma, config } = gates('inline');
    jest.spyOn(g, 'evaluate').mockResolvedValue({ available: false, blockedBy: 'project' });
    const svc = new WalPublicationService(config, prisma, g);
    const reconcile = jest.spyOn(svc, 'reconcile');
    svc.requestReconcile('p1');
    await new Promise((r) => setTimeout(r, 5));
    expect(reconcile).not.toHaveBeenCalled();
  });
});

describe('RealtimeDataService.setBinding', () => {
  it('asks for a publication reconcile after the binding changed', async () => {
    const prisma = { realtimeBinding: { upsert: jest.fn(async () => ({})), deleteMany: jest.fn(async () => ({})) } } as any;
    const fanout = { setLocalDeliverer: jest.fn() } as any;
    const pubs = { requestReconcile: jest.fn() } as any;
    const svc = new RealtimeDataService(prisma, fanout, {} as any, {} as any, undefined, undefined, pubs);
    await expect(svc.setBinding('p1', 'table', 'orders', true)).resolves.toEqual({ kind: 'table', entity: 'orders', enabled: true });
    await svc.setBinding('p1', 'table', 'orders', false);
    expect(pubs.requestReconcile).toHaveBeenCalledTimes(2);
    expect(pubs.requestReconcile).toHaveBeenCalledWith('p1');
  });
});

describe('WalLifecycleService', () => {
  it('hold and release make no Redis call with REALTIME_WAL_MODE=off', async () => {
    const { g, config } = gates('off');
    const redis = { isReady: jest.fn(() => true), set: jest.fn(), del: jest.fn() } as any;
    const decoder = { stopProject: jest.fn() } as any;
    const l = new WalLifecycleService(config, g, decoder, redis);
    await l.withHold('p1', async () => 1);
    expect(redis.set).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
    expect(decoder.stopProject).not.toHaveBeenCalled();
  });

  it('hold sets the key, stops a local stream, and is released even when the work fails', async () => {
    const { g, config } = gates('inline');
    const redis = { isReady: jest.fn(() => true), set: jest.fn(async () => undefined), del: jest.fn(async () => undefined) } as any;
    const decoder = { stopProject: jest.fn(async () => undefined) } as any;
    const l = new WalLifecycleService(config, g, decoder, redis);
    await expect(l.withHold('p1', async () => { throw new Error('restore failed'); })).rejects.toThrow('restore failed');
    expect(redis.set).toHaveBeenCalledWith('rt:wal:hold:p1', '1', 600);
    expect(decoder.stopProject).toHaveBeenCalledWith('p1', 'lifecycle_hold', false);
    expect(redis.del).toHaveBeenCalledWith('rt:wal:hold:p1');
  });

  it('beforeDatabaseGone with no slot is one read on the caller connection and never throws', async () => {
    const { g, config } = gates('off');
    const l = new WalLifecycleService(config, g);
    const c = { query: jest.fn(async () => ({ rows: [] })) } as any;
    expect(await l.beforeDatabaseGone(c, 'kb_x')).toEqual([]);
    expect(c.query).toHaveBeenCalledTimes(1);
    const bad = { query: jest.fn(async () => { throw new Error('down'); }) } as any;
    expect(await l.beforeDatabaseGone(bad, 'kb_x')).toEqual([]);
  });
});
