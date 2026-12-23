import { RealtimeDataService, PRESENCE_FRAMES_MEMBERS_ONLY_ENV } from './realtime-data.service';
import { PRESENCE_KEY_PIN_ENV, parsePresence } from './realtime-data.controller';
import { CHANNEL_ACCESS_MODULE_KEY, ChannelAccessSettings } from './realtime-channel-access';
import type { ApiKeyPayload } from '../../common/guards/api-key.guard';

const channels = ['broadcast:room'];
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const userA: ApiKeyPayload = { projectId: 'p1', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub: A } };
const anon: ApiKeyPayload = { projectId: 'p1', role: 'anon', dbRole: 'anon' };
const service: ApiKeyPayload = { projectId: 'p1', role: 'service', dbRole: 'service_role' as any };

describe('presence key of a signed-in member (#604)', () => {
  const on = { [PRESENCE_KEY_PIN_ENV]: 'on' };

  it('switch off (default): the key stays as sent, verified_user_id names the real user', () => {
    expect(parsePresence(B, '{"role":"admin"}', userA, channels, {})).toEqual({
      key: B,
      meta: { role: 'admin', verified_user_id: A },
    });
  });

  it("switch on: another user's id is stored under the caller's own id", () => {
    expect(parsePresence(B, '{"role":"admin"}', userA, channels, on)).toEqual({
      key: `${A}:${B}`,
      meta: { role: 'admin', verified_user_id: A },
    });
    expect(parsePresence('tab-1', undefined, userA, channels, on)!.key).toBe(`${A}:tab-1`);
  });

  it('switch on: the own id, auto and an already prefixed key are kept', () => {
    expect(parsePresence('auto', undefined, userA, channels, on)!.key).toBe(A);
    expect(parsePresence(A, undefined, userA, channels, on)!.key).toBe(A);
    expect(parsePresence(`${A}:tab-1`, undefined, userA, channels, on)!.key).toBe(`${A}:tab-1`);
  });

  it('switch on: the anon key and the service key keep their keys (no user id to pin to)', () => {
    expect(parsePresence('alice', undefined, anon, channels, on)).toEqual({ key: 'alice', meta: undefined });
    expect(parsePresence('worker-1', undefined, { ...service, jwtClaims: { sub: A } }, channels, on)!.key).toBe('worker-1');
  });
});

describe('who receives presence frames (#605)', () => {
  const built: RealtimeDataService[] = [];
  const saved = process.env[PRESENCE_FRAMES_MEMBERS_ONLY_ENV];
  afterEach(() => {
    for (const s of built.splice(0)) s.closeAllForDrain();
    if (saved === undefined) delete process.env[PRESENCE_FRAMES_MEMBERS_ONLY_ENV];
    else process.env[PRESENCE_FRAMES_MEMBERS_ONLY_ENV] = saved;
  });

  function build() {
    const prisma = { realtimeBinding: { findMany: jest.fn().mockResolvedValue([]) }, project: { findMany: jest.fn() } } as any;
    let deliverer: any;
    const fanout = {
      setLocalDeliverer: jest.fn((fn) => (deliverer = fn)),
      onLocalSubscriberAdded: jest.fn(),
      onLocalSubscriberRemoved: jest.fn(),
      hasAnySubscribers: jest.fn().mockResolvedValue(false),
      publish: jest.fn(),
      publishLocal: jest.fn(),
    } as any;
    const presence = { join: jest.fn().mockResolvedValue(undefined), heartbeat: jest.fn(), leave: jest.fn().mockResolvedValue(undefined) } as any;
    const svc = new RealtimeDataService(prisma, fanout, {} as any, presence);
    built.push(svc);
    const res = () => ({ write: jest.fn(), end: jest.fn() }) as any;
    const got = (r: any) => r.write.mock.calls.some(([s]: [string]) => s.startsWith('event: presence'));
    const join = { kind: 'presence', projectId: 'p1', channel: 'broadcast:room', event: { type: 'join', key: A, meta: { verified_user_id: A } } };
    return { svc, prisma, res, got, join, deliver: (m: any) => deliverer({ ...m, v: 1, origin: 'x' }) };
  }
  // The conservative default: anyone may listen, only service and signed-in users are presence members.
  const rulesOn: ChannelAccessSettings = { enabled: true, rules: [] };

  function room(rules: ChannelAccessSettings | null) {
    const b = build();
    const anonL = b.res();
    const userL = b.res();
    const serviceL = b.res();
    const inspector = b.res();
    b.svc.subscribe('p1', channels, anonL, { role: 'anon', channelAccess: true, channelAccessSettings: rules });
    b.svc.subscribe('p1', channels, userL, { role: 'authenticated', jwtClaims: { sub: B }, channelAccess: true, channelAccessSettings: rules });
    b.svc.subscribe('p1', channels, serviceL, { role: 'service_role', channelAccess: true, channelAccessSettings: rules });
    b.svc.subscribe('p1', channels, inspector, { role: 'service_role' });
    return { ...b, anonL, userL, serviceL, inspector };
  }

  it('switch off (default): every listener still receives them, as before', () => {
    const { deliver, join, got, anonL, userL } = room(rulesOn);
    deliver(join);
    expect(got(anonL)).toBe(true);
    expect(got(userL)).toBe(true);
  });

  it('switch on: a listener that may not be a presence member receives none', () => {
    process.env[PRESENCE_FRAMES_MEMBERS_ONLY_ENV] = 'on';
    const { deliver, join, got, anonL, userL, serviceL, inspector } = room(rulesOn);
    deliver(join);
    deliver({ ...join, event: { type: 'leave', key: A } });
    expect(got(anonL)).toBe(false);
    expect(got(userL)).toBe(true);
    expect(got(serviceL)).toBe(true);
    expect(got(inspector)).toBe(true);
  });

  it("switch on: a project with its rules off is not affected, and a joiner's own sync always arrives", () => {
    process.env[PRESENCE_FRAMES_MEMBERS_ONLY_ENV] = 'on';
    const off = room(null);
    off.deliver(off.join);
    expect(off.got(off.anonL)).toBe(true);

    const denyAll: ChannelAccessSettings = {
      enabled: true,
      rules: [{ pattern: 'broadcast:*', join: ['anon', 'authenticated', 'service'], send: [], presence: [] }],
    };
    const b = build();
    const joiner = b.res();
    const id = b.svc.subscribe('p1', channels, joiner, { role: 'anon', channelAccess: true, channelAccessSettings: denyAll });
    b.deliver({ kind: 'presence', projectId: 'p1', channel: 'broadcast:room', event: { type: 'sync', members: [] }, only: id });
    expect(b.got(joiner)).toBe(true);
  });

  it('switch on: the sweep refreshes the rules a stream judges presence frames by', async () => {
    process.env[PRESENCE_FRAMES_MEMBERS_ONLY_ENV] = 'on';
    const b = build();
    const listener = b.res();
    b.svc.subscribe('p1', ['table:orders'], listener, { role: 'anon', channelAccess: true, channelAccessSettings: null });
    b.deliver({ ...b.join, channel: 'table:orders' });
    expect(b.got(listener)).toBe(true);
    listener.write.mockClear();

    b.prisma.project.findMany.mockResolvedValue([{ id: 'p1', modules: { [CHANNEL_ACCESS_MODULE_KEY]: { enabled: true } } }]);
    expect(await b.svc.sweepChannelAccess()).toBe(0); // listening stays allowed
    b.deliver({ ...b.join, channel: 'table:orders' });
    expect(b.got(listener)).toBe(false);
  });
});
