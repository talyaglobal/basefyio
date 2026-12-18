import { RealtimeDataService } from './realtime-data.service';
import type { FanoutMessage } from './realtime-data.types';

/**
 * The service that owns the SSE connections: who gets which frame.
 */
function build() {
  const prisma = {
    realtimeBinding: { findMany: jest.fn().mockResolvedValue([{ kind: 'table', entity: 'orders' }]) },
  } as any;
  let deliverer: ((m: FanoutMessage) => void) | null = null;
  const fanout = {
    setLocalDeliverer: jest.fn((fn) => (deliverer = fn)),
    onLocalSubscriberAdded: jest.fn(),
    onLocalSubscriberRemoved: jest.fn(),
    hasAnySubscribers: jest.fn().mockResolvedValue(false),
    publish: jest.fn(),
    publishLocal: jest.fn(),
    instanceId: 'me',
  } as any;
  const policy = {
    filterByPolicy: jest.fn(async (_p: string, event: any, candidates: any[]) => ({ deliverTo: candidates, event })),
  } as any;
  const presence = {
    join: jest.fn().mockResolvedValue(undefined),
    heartbeat: jest.fn().mockResolvedValue(undefined),
    leave: jest.fn().mockResolvedValue(undefined),
  } as any;
  const svc = new RealtimeDataService(prisma, fanout, policy, presence);
  const res = () => ({ write: jest.fn() }) as any;
  const frames = (r: any) => r.write.mock.calls.map(([s]: [string]) => s);
  const deliver = (m: Omit<FanoutMessage, 'v' | 'origin'>) => deliverer!({ ...m, v: 1, origin: 'other' });
  const flush = () => new Promise((r) => setImmediate(r));
  return { svc, prisma, fanout, policy, presence, res, frames, deliver, flush };
}

const change = (entity = 'orders') => ({
  kind: 'data_change' as const,
  projectId: 'p1',
  channel: `table:${entity}`,
  event: { eventId: 'e1', type: 'INSERT', kind: 'table', entity, new: { id: 1 }, old: null, commitTimestamp: 't' },
});

describe('RealtimeDataService', () => {
  it('registers itself as the fan-out\'s local deliverer', () => {
    const { fanout } = build();
    expect(fanout.setLocalDeliverer).toHaveBeenCalledTimes(1);
  });

  it('writes a ready frame with the subscription id, channels and role, and counts the subscriber', () => {
    const { svc, res, frames, fanout } = build();
    const r = res();
    const id = svc.subscribe('p1', [], r, { role: 'authenticated', jwtClaims: { sub: 'u1' } });
    expect(frames(r)[0]).toBe(`event: ready\ndata: ${JSON.stringify({ subscriptionId: id, channels: ['*'], role: 'authenticated' })}\n\n`);
    expect(fanout.onLocalSubscriberAdded).toHaveBeenCalledWith('p1');
    expect(svc.getSubscriber(id)).toMatchObject({ role: 'authenticated', jwtClaims: { sub: 'u1' } });
    expect(svc.getSubscriber(id)!.policyGroup).toHaveLength(32);
  });

  it('names the source of change events in ready when it is known', async () => {
    const { prisma, fanout, policy, presence, res, frames } = build();
    const walSource = { apiShouldPublish: jest.fn().mockResolvedValue(false) } as any;
    const svc = new RealtimeDataService(prisma, fanout, policy, presence, undefined, walSource);
    const source = await svc.currentSource('p1');
    expect(source).toBe('database_log');
    const r = res();
    svc.subscribe('p1', [], r, { source });
    expect(JSON.parse(frames(r)[0].split('data: ')[1])).toMatchObject({ source: 'database_log' });
    walSource.apiShouldPublish.mockRejectedValueOnce(new Error('redis down'));
    expect(await svc.currentSource('p1')).toBe('api');
    expect(await build().svc.currentSource('p1')).toBeUndefined();
  });

  it('policy-checked subscribers receive the reduced copy of an event, the others the full one', async () => {
    const { svc, res, frames, deliver, flush, policy } = build();
    const rChecked = res();
    const rSvc = res();
    const checkedId = svc.subscribe('p1', [], rChecked, { role: 'authenticated', jwtClaims: { sub: 'u1' } });
    svc.subscribe('p1', [], rSvc, { role: 'service_role' });
    const checkedSub = svc.getSubscriber(checkedId)!;
    policy.filterByPolicy.mockImplementationOnce(async (_p: string, event: any, candidates: any[]) => ({
      deliverTo: candidates,
      event,
      checkedEvent: { ...event, old: { id: 1 } },
      checked: new Set([checkedSub]),
    }));
    deliver({ ...change(), event: { ...change().event, type: 'UPDATE', old: { id: 1, body: 'secret' } } } as any);
    await flush();
    await flush();
    const last = (r: any) => JSON.parse(frames(r).at(-1).split('data: ')[1]);
    expect(last(rChecked).old).toEqual({ id: 1 });
    expect(last(rSvc).old).toEqual({ id: 1, body: 'secret' });
  });

  it('a subscriber with its own copy (columns its role may not read removed) receives that copy', async () => {
    const { svc, res, frames, deliver, flush, policy } = build();
    const rAnon = res();
    const rSvc = res();
    const anonId = svc.subscribe('p1', [], rAnon, { role: 'anon' });
    svc.subscribe('p1', [], rSvc, { role: 'service_role' });
    const anonSub = svc.getSubscriber(anonId)!;
    policy.filterByPolicy.mockImplementationOnce(async (_p: string, event: any, candidates: any[]) => ({
      deliverTo: candidates,
      event,
      perSubscriber: new Map([[anonSub, { ...event, new: { id: 1 } }]]),
    }));
    deliver({ ...change(), event: { ...change().event, new: { id: 1, body: 'secret' } } } as any);
    await flush();
    await flush();
    const last = (r: any) => JSON.parse(frames(r).at(-1).split('data: ')[1]);
    expect(last(rAnon).new).toEqual({ id: 1 });
    expect(last(rSvc).new).toEqual({ id: 1, body: 'secret' });
  });

  it('defaults to the anon role', () => {
    const { svc, res } = build();
    const id = svc.subscribe('p1', ['table:orders'], res());
    expect(svc.getSubscriber(id)!.role).toBe('anon');
  });

  it('delivers a data change to wildcard and exact-channel subscribers of the project only', async () => {
    const { svc, res, frames, deliver, flush } = build();
    const all = res();
    const exact = res();
    const otherChannel = res();
    const otherProject = res();
    svc.subscribe('p1', [], all);
    svc.subscribe('p1', ['table:orders'], exact);
    svc.subscribe('p1', ['table:users'], otherChannel);
    svc.subscribe('p2', [], otherProject);
    deliver(change());
    await flush();
    expect(frames(all)).toHaveLength(2);
    expect(frames(all)[1]).toMatch(/^id: e1\nevent: data_change\n/);
    expect(frames(exact)).toHaveLength(2);
    expect(frames(otherChannel)).toHaveLength(1);
    expect(frames(otherProject)).toHaveLength(1);
  });

  it('runs every data change through the policy filter and writes what it returns', async () => {
    const { svc, res, frames, deliver, flush, policy } = build();
    const a = res();
    const b = res();
    const idA = svc.subscribe('p1', ['table:orders'], a);
    svc.subscribe('p1', ['table:orders'], b);
    policy.filterByPolicy.mockImplementationOnce(async (_p: string, event: any, c: any[]) => ({
      deliverTo: c.filter((s) => s.id === idA),
      event: { ...event, new: { id: 1, filtered: true } },
    }));
    deliver(change());
    await flush();
    expect(frames(a)).toHaveLength(2);
    expect(frames(a)[1]).toContain('"filtered":true');
    expect(frames(b)).toHaveLength(1);
    expect(policy.filterByPolicy).toHaveBeenCalledWith('p1', expect.objectContaining({ eventId: 'e1' }), expect.any(Array));
  });

  it('keeps data changes in publish order even when an earlier check finishes later', async () => {
    const { svc, res, frames, deliver, flush, policy } = build();
    const r = res();
    svc.subscribe('p1', ['table:orders'], r);
    let releaseFirst!: () => void;
    policy.filterByPolicy
      .mockImplementationOnce((_p: string, event: any, c: any[]) =>
        new Promise((resolve) => (releaseFirst = () => resolve({ deliverTo: c, event }))))
      .mockImplementationOnce(async (_p: string, event: any, c: any[]) => ({ deliverTo: c, event }));
    deliver({ ...change(), event: { ...change().event, eventId: 'first' } });
    deliver({ ...change(), event: { ...change().event, eventId: 'second' } });
    await flush();
    expect(frames(r)).toHaveLength(1);
    releaseFirst();
    await flush();
    expect(frames(r).slice(1).map((f: string) => JSON.parse(f.split('data: ')[1]).eventId)).toEqual(['first', 'second']);
  });

  it('delivers broadcast and presence frames at once, honouring exclude and only, and never to the wildcard', () => {
    const { svc, res, frames, deliver } = build();
    const sender = res();
    const other = res();
    const wildcard = res();
    const senderId = svc.subscribe('p1', ['broadcast:room'], sender);
    const otherId = svc.subscribe('p1', ['broadcast:room'], other);
    svc.subscribe('p1', [], wildcard);
    deliver({ kind: 'broadcast', projectId: 'p1', channel: 'broadcast:room', event: { x: 1 }, exclude: senderId });
    expect(frames(sender)).toHaveLength(1);
    expect(frames(other)).toHaveLength(2);
    expect(frames(other)[1]).toBe('event: broadcast\ndata: {"x":1}\n\n');
    expect(frames(wildcard)).toHaveLength(1);
    deliver({ kind: 'presence', projectId: 'p1', channel: 'broadcast:room', event: { type: 'sync' }, only: otherId });
    expect(frames(sender)).toHaveLength(1);
    expect(frames(other)).toHaveLength(3);
  });

  it('drops a subscriber whose connection cannot be written, and tells the fan-out', async () => {
    const { svc, res, frames, deliver, flush, fanout } = build();
    const broken = res();
    const fine = res();
    svc.subscribe('p1', ['table:orders'], broken);
    svc.subscribe('p1', ['table:orders'], fine);
    broken.write.mockImplementation(() => {
      throw new Error('EPIPE');
    });
    deliver(change());
    await flush();
    expect(fanout.onLocalSubscriberRemoved).toHaveBeenCalledWith('p1');
    expect(svc.hasSubscribers('p1')).toBe(true);
    expect(frames(fine)).toHaveLength(2);
    deliver(change());
    await flush();
    expect(broken.write).toHaveBeenCalledTimes(2); // ready + the failed write, nothing after
  });

  it('a heartbeat pings, and drops a dead connection', () => {
    const { svc, res, frames, fanout } = build();
    const r = res();
    const id = svc.subscribe('p1', [], r);
    svc.heartbeat(id);
    expect(frames(r)[1]).toMatch(/^event: ping\n/);
    r.write.mockImplementation(() => {
      throw new Error('closed');
    });
    svc.heartbeat(id);
    expect(svc.getSubscriber(id)).toBeUndefined();
    expect(fanout.onLocalSubscriberRemoved).toHaveBeenCalledTimes(1);
  });

  it('publishChange does nothing when no instance has a subscriber', async () => {
    const { svc, prisma, fanout } = build();
    svc.publishChange('p1', { type: 'INSERT', kind: 'table', entity: 'orders', new: { id: 1 } });
    await new Promise((r) => setImmediate(r));
    expect(prisma.realtimeBinding.findMany).not.toHaveBeenCalled();
    expect(fanout.publish).not.toHaveBeenCalled();
  });

  it('publishChange skips an entity that is not bound, and fans a bound one out', async () => {
    const { svc, res, fanout } = build();
    svc.subscribe('p1', [], res());
    svc.publishChange('p1', { type: 'INSERT', kind: 'table', entity: 'users', new: { id: 1 } });
    await new Promise((r) => setImmediate(r));
    expect(fanout.publish).not.toHaveBeenCalled();
    svc.publishChange('p1', { type: 'UPDATE', kind: 'table', entity: 'orders', new: { id: 1 }, old: { id: 1 } });
    await new Promise((r) => setImmediate(r));
    expect(fanout.publish).toHaveBeenCalledTimes(1);
    expect(fanout.publish.mock.calls[0][0]).toMatchObject({
      kind: 'data_change',
      projectId: 'p1',
      channel: 'table:orders',
      event: expect.objectContaining({ type: 'UPDATE', entity: 'orders', new: { id: 1 }, old: { id: 1 } }),
    });
  });

  it('an UPDATE without an old row carries the primary key as old; a table without one gets null', async () => {
    const { svc, res, fanout, policy } = build();
    svc.subscribe('p1', [], res());
    policy.tableMeta = jest.fn().mockResolvedValueOnce({ pk: ['id'] }).mockResolvedValueOnce({ pk: [] });
    svc.publishChange('p1', { type: 'UPDATE', kind: 'table', entity: 'orders', new: { id: 42, status: 'paid' } });
    await new Promise((r) => setImmediate(r));
    expect(fanout.publish.mock.calls[0][0].event.old).toEqual({ id: 42 });
    svc.publishChange('p1', { type: 'UPDATE', kind: 'table', entity: 'orders', new: { id: 42 } });
    await new Promise((r) => setImmediate(r));
    expect(fanout.publish.mock.calls[1][0].event.old).toBeNull();
  });

  it('names the columns a written row does not carry in partial (#429, #430), after a fresh catalogue read', async () => {
    const { svc, res, fanout, policy } = build();
    svc.subscribe('p1', [], res());
    policy.tableMeta = jest.fn().mockResolvedValue({ rls: true, pk: ['id'], cols: ['id', 'owner', 'total'] });
    const tick = () => new Promise((r) => setImmediate(r));

    svc.publishChange('p1', { type: 'DELETE', kind: 'table', entity: 'orders', old: { id: 7 } });
    await tick();
    expect(fanout.publish.mock.calls[0][0].event).toMatchObject({ old: { id: 7 }, partial: ['owner', 'total'] });
    expect(policy.tableMeta).toHaveBeenCalledWith('p1', 'public', 'orders', true);

    svc.publishChange('p1', { type: 'INSERT', kind: 'table', entity: 'orders', new: { id: 8, owner: 'u1', total: 1 } });
    await tick();
    expect(fanout.publish.mock.calls[1][0].event.partial).toBeUndefined();

    // Unknown columns (catalogue unreadable): nothing is claimed.
    policy.tableMeta = jest.fn().mockResolvedValue(null);
    svc.publishChange('p1', { type: 'DELETE', kind: 'table', entity: 'orders', old: { id: 9 } });
    await tick();
    expect(fanout.publish.mock.calls[2][0].event.partial).toBeUndefined();
  });

  it('data changes and broadcasts are written with an SSE id; other frames are not', async () => {
    const { svc, res, frames, deliver, flush } = build();
    const r = res();
    svc.subscribe('p1', ['table:orders'], r);
    deliver(change());
    await flush();
    expect(frames(r)[0]).toMatch(/^event: ready/);
    expect(frames(r)[1]).toMatch(/^id: e1\nevent: data_change\n/);
  });

  it('a subscriber of a channel whose realtime is off is told in ready and in a warning frame', () => {
    const { svc, res, frames } = build();
    const r = res();
    svc.subscribe('p1', ['table:ghost'], r, { inactive: ['table:ghost'] });
    expect(frames(r)[0]).toContain('"inactive":["table:ghost"]');
    expect(frames(r)[1]).toMatch(/^event: warning\ndata: .*channel_not_enabled/);
  });

  it('publishChange asks the fan-out about other instances when nobody is local', async () => {
    const { svc, fanout } = build();
    fanout.hasAnySubscribers.mockResolvedValueOnce(true);
    svc.publishChange('p1', { type: 'DELETE', kind: 'table', entity: 'orders', old: { id: 1 } });
    await new Promise((r) => setImmediate(r));
    expect(fanout.hasAnySubscribers).toHaveBeenCalledWith('p1');
    expect(fanout.publish).toHaveBeenCalledTimes(1);
  });

  it('joins, heartbeats and leaves presence for a subscriber with a presence key', async () => {
    const { svc, res, presence } = build();
    const id = svc.subscribe('p1', ['broadcast:room'], res(), { presenceKey: 'alice', presenceMeta: { a: 1 } });
    expect(presence.join).toHaveBeenCalledWith({
      id,
      projectId: 'p1',
      channels: ['broadcast:room'],
      presenceKey: 'alice',
      presenceMeta: { a: 1 },
    });
    svc.heartbeat(id);
    expect(presence.heartbeat).toHaveBeenCalledWith(id);
    svc.unsubscribe(id);
    expect(presence.leave).toHaveBeenCalledWith(id);
  });

  it('a subscriber without a presence key never touches presence', () => {
    const { svc, res, presence } = build();
    const id = svc.subscribe('p1', ['broadcast:room'], res());
    svc.heartbeat(id);
    svc.unsubscribe(id);
    expect(presence.join).not.toHaveBeenCalled();
    expect(presence.heartbeat).not.toHaveBeenCalled();
    expect(presence.leave).not.toHaveBeenCalled();
  });
});

describe('held projects (#314)', () => {
  it('closeProject ends only that project\'s streams with a closed frame', () => {
    const { svc, res, frames } = build();
    const a = { ...res(), end: jest.fn() };
    const b = { ...res(), end: jest.fn() };
    svc.subscribe('p1', [], a as any);
    svc.subscribe('p2', [], b as any);
    expect(svc.closeProject('p1')).toBe(1);
    expect(a.end).toHaveBeenCalled();
    expect(frames(a).some((f: string) => f.startsWith('event: closed'))).toBe(true);
    expect(b.end).not.toHaveBeenCalled();
    expect(svc.localSubscriberCount('p1')).toBe(0);
    expect(svc.localSubscriberCount('p2')).toBe(1);
    svc.closeProject('p2');
  });

  it('the sweep closes streams of projects a team member deactivated, and tolerates a failed lookup', async () => {
    const { svc, prisma, res } = build();
    const a = { ...res(), end: jest.fn() };
    const b = { ...res(), end: jest.fn() };
    svc.subscribe('p1', [], a as any);
    svc.subscribe('p2', [], b as any);
    prisma.project = { findMany: jest.fn().mockResolvedValue([{ id: 'p2' }]) };
    expect(await svc.sweepHeldProjects()).toBe(1);
    const where = prisma.project.findMany.mock.calls[0][0].where;
    expect(where.id.in.sort()).toEqual(['p1', 'p2']);
    expect(where.OR).toEqual([{ status: 'DEACTIVATED' }, { status: 'PAUSED', deactivatedAt: { not: null } }]);
    expect(b.end).toHaveBeenCalled();
    expect(a.end).not.toHaveBeenCalled();

    prisma.project.findMany.mockRejectedValueOnce(new Error('db down'));
    expect(await svc.sweepHeldProjects()).toBe(0);
    expect(a.end).not.toHaveBeenCalled();
    svc.closeProject('p1');
  });
});

describe('row filters (#432)', () => {
  const notif = (eventId: string, userId: string, type = 'INSERT') => ({
    kind: 'data_change' as const,
    projectId: 'p1',
    channel: 'table:notifications',
    event: {
      eventId,
      type,
      kind: 'table',
      entity: 'notifications',
      new: type === 'DELETE' ? null : { id: 1, user_id: userId },
      old: type === 'DELETE' ? { id: 1, user_id: userId } : null,
      commitTimestamp: 't',
    },
  });

  it('a filtered subscriber receives only the matching rows, before any policy check', async () => {
    const { svc, res, frames, deliver, flush, policy } = build();
    const mine = res();
    const all = res();
    svc.subscribe('p1', ['table:notifications'], mine, { filters: [{ column: 'user_id', op: 'eq', values: ['u1'] }] });
    svc.subscribe('p1', ['table:notifications'], all);
    deliver(notif('a', 'u1'));
    deliver(notif('b', 'u2'));
    deliver(notif('c', 'u1', 'DELETE'));
    await flush();
    await flush();
    const ids = (r: any) => frames(r).slice(1).map((f: string) => JSON.parse(f.split('data: ')[1]).eventId);
    expect(ids(mine)).toEqual(['a', 'c']);
    expect(ids(all)).toEqual(['a', 'b', 'c']);
    const checked = policy.filterByPolicy.mock.calls.find((c: any[]) => c[1].eventId === 'b')[2];
    expect(checked).toHaveLength(1);
  });
});

describe('token expiry (#436)', () => {
  afterEach(() => jest.useRealTimers());

  it('ends a signed-in stream with a token_expired frame when its token expires', () => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000_000);
    const { svc, res, frames, fanout } = build();
    const r = { ...res(), end: jest.fn() };
    const id = svc.subscribe('p1', ['table:orders'], r as any, {
      role: 'authenticated',
      jwtClaims: { sub: 'u' },
      expiresAt: 1_000_000 + 30_000,
    });
    expect(frames(r)[0]).toContain('"expiresAt"');
    jest.advanceTimersByTime(29_999);
    expect(r.end).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(frames(r).at(-1)).toMatch(/^event: token_expired\n/);
    expect(r.end).toHaveBeenCalled();
    expect(svc.getSubscriber(id)).toBeUndefined();
    expect(fanout.onLocalSubscriberRemoved).toHaveBeenCalledWith('p1');
  });

  it('a signed-out session ends its open streams; other users, anon and a Redis failure keep theirs (#436, #445)', async () => {
    const { prisma, fanout, policy, presence, res, frames } = build();
    prisma.project = { findMany: jest.fn().mockResolvedValue([{ id: 'p1', keycloakRealm: 'r1' }]) };
    // sid s1 was signed out; everything else is not.
    const mget = jest.fn(async (...keys: string[]) => keys.map((k) => (k === 'bf:revoked:sid:r1:s1' ? '1' : null)));
    const redis = { durable: () => ({ mget, set: jest.fn() }) } as any;
    const svc = new RealtimeDataService(prisma, fanout, policy, presence, undefined, undefined, undefined, redis);
    const stream = () => ({ ...res(), end: jest.fn() }) as any;
    const [tabA, tabB, other, anon] = [stream(), stream(), stream(), stream()];
    const a = svc.subscribe('p1', ['table:orders'], tabA, { role: 'authenticated', jwtClaims: { sub: 'u1', sid: 's1', iat: 1 } });
    const b = svc.subscribe('p1', ['table:orders'], tabB, { role: 'authenticated', jwtClaims: { sub: 'u1', sid: 's1', iat: 1 } });
    const o = svc.subscribe('p1', ['table:orders'], other, { role: 'authenticated', jwtClaims: { sub: 'u2', sid: 's2', iat: 1 } });
    const n = svc.subscribe('p1', ['table:orders'], anon, { role: 'anon' });

    expect(await svc.sweepRevokedSessions()).toBe(2);
    expect(mget).toHaveBeenCalledTimes(2); // one lookup per distinct token
    for (const r of [tabA, tabB]) {
      expect(frames(r).at(-1)).toMatch(/^event: token_expired\ndata: \{"reason":"session_revoked"/);
      expect(r.end).toHaveBeenCalled();
    }
    expect(svc.getSubscriber(a)).toBeUndefined();
    expect(svc.getSubscriber(b)).toBeUndefined();
    expect(svc.getSubscriber(o)).toBeDefined();
    expect(svc.getSubscriber(n)).toBeDefined();

    mget.mockRejectedValue(new Error('redis down'));
    svc.subscribe('p1', ['table:orders'], stream(), { role: 'authenticated', jwtClaims: { sub: 'u1', sid: 's1', iat: 1 } });
    expect(await svc.sweepRevokedSessions()).toBe(0);
    expect(await build().svc.sweepRevokedSessions()).toBe(0); // no Redis: nothing to check
  });

  it('a stream that closes first leaves no expiry timer behind', () => {
    jest.useFakeTimers();
    const { svc, res } = build();
    const r = { ...res(), end: jest.fn() };
    const id = svc.subscribe('p1', ['table:orders'], r as any, { role: 'authenticated', expiresAt: Date.now() + 60_000 });
    const before = jest.getTimerCount();
    svc.unsubscribe(id);
    expect(jest.getTimerCount()).toBeLessThan(before);
    jest.advanceTimersByTime(120_000);
    expect(r.end).not.toHaveBeenCalled();
  });
});

describe('binding lookups (#452)', () => {
  it('concurrent lookups of one project share one query; a binding change is not undone by a stale one', async () => {
    const { svc, prisma } = build();
    let release!: (rows: unknown[]) => void;
    prisma.realtimeBinding.findMany = jest.fn(() => new Promise((r) => (release = r)));
    prisma.realtimeBinding.upsert = jest.fn().mockResolvedValue({});
    const all = Promise.all(Array.from({ length: 20 }, () => svc.isEnabled('p1', 'table', 'orders')));
    expect(prisma.realtimeBinding.findMany).toHaveBeenCalledTimes(1);
    await svc.setBinding('p1', 'table', 'orders', true);
    release([]);
    expect(await all).toEqual(Array(20).fill(false));
    // The answer from before the change was not cached: the next lookup reads again.
    prisma.realtimeBinding.findMany = jest.fn().mockResolvedValue([{ kind: 'table', entity: 'orders' }]);
    expect(await svc.isEnabled('p1', 'table', 'orders')).toBe(true);
  });
});

describe('upsert events (#434)', () => {
  it('an INSERT written as an upsert carries upsert: true; a plain one does not', async () => {
    const { svc, res, fanout } = build();
    svc.subscribe('p1', [], res());
    svc.publishChange('p1', { type: 'INSERT', kind: 'table', entity: 'orders', new: { id: 1 }, upsert: true });
    svc.publishChange('p1', { type: 'INSERT', kind: 'table', entity: 'orders', new: { id: 2 } });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const events = fanout.publish.mock.calls.map((c: any[]) => c[0].event);
    expect(events.find((e: any) => e.new.id === 1).upsert).toBe(true);
    expect('upsert' in events.find((e: any) => e.new.id === 2)).toBe(false);
  });
});
