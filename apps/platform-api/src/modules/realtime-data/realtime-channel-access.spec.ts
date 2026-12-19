import 'reflect-metadata';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  CHANNEL_ACCESS_MODULE_KEY,
  CONSERVATIVE_DEFAULT,
  ChannelAccessSettings,
  ChannelAction,
  ChannelActor,
  MAX_CHANNEL_RULES,
  channelAccessFromModules,
  channelAccessFromStored,
  channelActorOf,
  channelAllows,
  channelPatternMatches,
  channelPatternProblem,
  parseChannelAccessInput,
} from './realtime-channel-access';
import { RealtimeBindingsController, RealtimeDataStreamController, assertChannelAccess, tokenExpiryOf } from './realtime-data.controller';
import { RealtimeBroadcastService } from './realtime-broadcast.service';
import { RealtimeDataService } from './realtime-data.service';
import type { ApiKeyPayload } from '../../common/guards/api-key.guard';
import { SCOPES_KEY } from '../api-tokens/scopes.decorator';

/**
 * Per-channel access rules for broadcast and presence (#437).
 *
 * With the switch off (every existing project) nothing changes. With it on, joins, sends and presence
 * are decided on the server, by the first rule whose pattern matches the channel, else the default.
 */

const anon: ApiKeyPayload = { projectId: 'p1', role: 'anon', dbRole: 'anon' };
const user: ApiKeyPayload = { projectId: 'p1', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub: 'u1' } };
const service: ApiKeyPayload = { projectId: 'p1', role: 'service', dbRole: 'service_role' };
const ACTORS: ChannelActor[] = ['service', 'authenticated', 'anon'];
const ACTIONS: ChannelAction[] = ['join', 'send', 'presence'];

const on = (rules: ChannelAccessSettings['rules'] = [], def?: ChannelAccessSettings['default']): ChannelAccessSettings => ({
  enabled: true,
  rules,
  ...(def ? { default: def } : {}),
});

describe('channel pattern matching', () => {
  it.each([
    ['broadcast:room-1', 'broadcast:room-1', true],
    ['broadcast:room-*', 'broadcast:room-1', true],
    ['broadcast:room-*', 'broadcast:room-', true],
    ['broadcast:room-*', 'broadcast:room', false],
    ['broadcast:*', 'broadcast:a:b.c', true],
    ['broadcast:*', 'table:orders', false],
    ['*', 'table:orders', true],
    ['broadcast:*-admin', 'broadcast:team-7-admin', true],
    ['broadcast:*-admin', 'broadcast:team-7-admins', false],
    ['broadcast:a*b*c', 'broadcast:aXXbYYc', true],
    ['broadcast:a*b*c', 'broadcast:aXXcYYb', false],
    ['broadcast:Room', 'broadcast:room', false],
    ['table:orders', 'table:orders_archive', false],
    ['broadcast:room.1', 'broadcast:roomX1', false],
  ])('%s vs %s → %s', (pattern, name, want) => {
    expect(channelPatternMatches(pattern, name)).toBe(want);
  });

  it('answers a hostile name without regex backtracking', () => {
    const name = `broadcast:${'a'.repeat(128)}`;
    expect(channelPatternMatches('broadcast:*a*a*b', name)).toBe(false);
    expect(channelPatternMatches('broadcast:*a*a*a', name)).toBe(true);
  });

  it.each([
    ['', /non-empty/],
    ['broadcast:(a|b)+', /not regular expressions/],
    ['broadcast:a**', /\*\* is the same/],
    ['broadcast:*a*b*c*', /at most 3/],
    ['room-*', /start with broadcast:/],
    ['broadcast:', /start with broadcast:/],
    ['presence:x', /start with broadcast:/],
    [`broadcast:${'x'.repeat(140)}`, /at most 140/],
  ])('refuses the pattern %j', (pattern, why) => {
    expect(channelPatternProblem(pattern)).toMatch(why);
  });

  it.each(['*', 'broadcast:*', 'broadcast:private-*', 'table:orders', 'collection:posts', 'broadcast:a:b'])('accepts %s', (p) => {
    expect(channelPatternProblem(p)).toBeNull();
  });

  it.each([
    ['table:auth.users', /without a schema/],
    ['table:public.orders', /without a schema/],
    ['collection:my-posts', /without a schema/],
    ['table:a:b', /without a schema/],
  ])('refuses the table/collection pattern %j that a stream could never name', (pattern, why) => {
    expect(channelPatternProblem(pattern)).toMatch(why);
  });

  it('normalises the public and nosql schemas on input, so the rule matches what a stream subscribes to', () => {
    const s = parseChannelAccessInput({
      enabled: true,
      rules: [
        { pattern: 'table:public.orders', join: [], send: [], presence: ['authenticated'] },
        { pattern: 'collection:nosql.posts', join: [], send: [], presence: [] },
      ],
    });
    expect(s.rules.map((r) => r.pattern)).toEqual(['table:orders', 'collection:posts']);
    expect(channelAllows(s, 'anon', 'presence', 'table:orders')).toBe(false);
    expect(channelAllows(s, 'authenticated', 'presence', 'table:orders')).toBe(true);
    expect(() =>
      parseChannelAccessInput({
        enabled: true,
        rules: [
          { pattern: 'table:public.orders', join: [], send: [], presence: [] },
          { pattern: 'table:orders', join: [], send: [], presence: [] },
        ],
      }),
    ).toThrow(/listed twice/);
  });
});

describe('switch off equals today', () => {
  it.each([[undefined], [null], [{ enabled: false, rules: [] }]])('allows every actor every action on every channel (%j)', (settings) => {
    for (const actor of ACTORS) for (const action of ACTIONS) {
      for (const ch of ['broadcast:room', 'broadcast:private-x', 'table:orders']) {
        expect(channelAllows(settings as any, actor, action, ch)).toBe(true);
      }
    }
  });

  it('reads absent, malformed or disabled module values as off', () => {
    expect(channelAccessFromModules(undefined)).toBeNull();
    expect(channelAccessFromModules({})).toBeNull();
    expect(channelAccessFromModules({ [CHANNEL_ACCESS_MODULE_KEY]: 'yes' })).toBeNull();
    expect(channelAccessFromModules({ [CHANNEL_ACCESS_MODULE_KEY]: { enabled: 'true' } })).toBeNull();
    expect(channelAccessFromModules({ [CHANNEL_ACCESS_MODULE_KEY]: { enabled: false, rules: [{ pattern: '*', join: [], send: [], presence: [] }] } })).toBeNull();
  });

  it('the stream check refuses nothing with the switch off', () => {
    expect(() => assertChannelAccess(null, anon, ['broadcast:x', 'table:t'], true)).not.toThrow();
  });
});

describe('role × action × rule matrix', () => {
  it('who is who', () => {
    expect(channelActorOf(service)).toBe('service');
    expect(channelActorOf(user)).toBe('authenticated');
    expect(channelActorOf(anon)).toBe('anon');
    expect(channelActorOf({ dbRole: 'service_role' })).toBe('service');
  });

  it('the conservative default (switch on, no rule): anon listens only; signed-in users and the service key do everything', () => {
    const s = on();
    const want: Record<ChannelActor, Record<ChannelAction, boolean>> = {
      service: { join: true, send: true, presence: true },
      authenticated: { join: true, send: true, presence: true },
      anon: { join: true, send: false, presence: false },
    };
    for (const actor of ACTORS) for (const action of ACTIONS) {
      expect([actor, action, channelAllows(s, actor, action, 'broadcast:room')]).toEqual([actor, action, want[actor][action]]);
    }
    expect(CONSERVATIVE_DEFAULT.send).not.toContain('anon');
  });

  it('a matching rule decides each actor and action exactly as listed', () => {
    const lists: ChannelActor[][] = [[], ['service'], ['authenticated'], ['anon'], ['service', 'authenticated'], ['service', 'authenticated', 'anon']];
    for (const list of lists) for (const action of ACTIONS) {
      const rule: any = { pattern: 'broadcast:private-*', join: [], send: [], presence: [] };
      rule[action] = list;
      const s = on([rule]);
      for (const actor of ACTORS) {
        expect(channelAllows(s, actor, action, 'broadcast:private-1')).toBe(list.includes(actor));
      }
    }
  });

  it('first matching rule wins, then the stored default, then the conservative one', () => {
    const s = on(
      [
        { pattern: 'broadcast:public-*', join: ['service', 'authenticated', 'anon'], send: ['service', 'authenticated', 'anon'], presence: ['service', 'authenticated', 'anon'] },
        { pattern: 'broadcast:*', join: ['service', 'authenticated'], send: ['service'], presence: ['service'] },
      ],
      { join: ['service'], send: ['service'], presence: ['service'] },
    );
    expect(channelAllows(s, 'anon', 'send', 'broadcast:public-chat')).toBe(true);
    expect(channelAllows(s, 'anon', 'join', 'broadcast:other')).toBe(false);
    expect(channelAllows(s, 'authenticated', 'join', 'broadcast:other')).toBe(true);
    expect(channelAllows(s, 'authenticated', 'send', 'broadcast:other')).toBe(false);
    // table channel: no rule matches → stored default for presence
    expect(channelAllows(s, 'authenticated', 'presence', 'table:orders')).toBe(false);
    expect(channelAllows(on(), 'anon', 'presence', 'table:orders')).toBe(false);
  });

  it('join and send govern broadcast channels only; tables stay under row level security', () => {
    const s = on([{ pattern: '*', join: [], send: [], presence: [] }]);
    expect(channelAllows(s, 'anon', 'join', 'table:orders')).toBe(true);
    expect(channelAllows(s, 'anon', 'join', 'collection:posts')).toBe(true);
    expect(channelAllows(s, 'anon', 'join', 'broadcast:x')).toBe(false);
    expect(channelAllows(s, 'service', 'presence', 'table:orders')).toBe(false);
  });
});

describe('admin input validation', () => {
  it('accepts a full document and keeps rule order', () => {
    const s = parseChannelAccessInput({
      enabled: true,
      default: { join: ['service', 'authenticated'], send: ['service'], presence: [] },
      rules: [
        { pattern: 'broadcast:lobby', join: ['anon', 'anon'], send: ['authenticated'], presence: ['authenticated'] },
        { pattern: 'broadcast:*', join: ['service'], send: ['service'], presence: ['service'] },
      ],
    });
    expect(s.rules.map((r) => r.pattern)).toEqual(['broadcast:lobby', 'broadcast:*']);
    expect(s.rules[0].join).toEqual(['anon']);
    expect(s.default).toEqual({ join: ['service', 'authenticated'], send: ['service'], presence: [] });
  });

  it.each([
    [null],
    [{}],
    [{ enabled: 'yes' }],
    [{ enabled: true, extra: 1 }],
    [{ enabled: true, rules: 'x' }],
    [{ enabled: true, rules: [{ pattern: 'broadcast:a', join: ['admin'], send: [], presence: [] }] }],
    [{ enabled: true, rules: [{ pattern: 'broadcast:a', join: [], send: [] }] }],
    [{ enabled: true, rules: [{ pattern: 'broadcast:a', join: [], send: [], presence: [], listen: [] }] }],
    [{ enabled: true, rules: [{ pattern: 'broadcast:a', join: [], send: [], presence: [] }, { pattern: 'broadcast:a', join: [], send: [], presence: [] }] }],
    [{ enabled: true, rules: [{ pattern: '^broadcast:.*$', join: [], send: [], presence: [] }] }],
    [{ enabled: true, default: { pattern: '*', join: [], send: [], presence: [] } }],
    [{ enabled: true, rules: Array.from({ length: MAX_CHANNEL_RULES + 1 }, (_, i) => ({ pattern: `broadcast:r${i}`, join: [], send: [], presence: [] })) }],
  ])('refuses %j with 400', (body) => {
    expect(() => parseChannelAccessInput(body)).toThrow(BadRequestException);
  });

  it('reads a damaged stored value leniently: bad rules are skipped, a bad default falls back', () => {
    const s = channelAccessFromStored({ enabled: true, default: 'x', rules: [{ pattern: '(.*)', join: [] }, { pattern: 'broadcast:ok', join: ['anon'], send: [], presence: [] }] });
    expect(s.enabled).toBe(true);
    expect(s.default).toBeUndefined();
    expect(s.rules.map((r) => r.pattern)).toEqual(['broadcast:ok']);
  });
});

describe('the stream route enforces the rules at join', () => {
  const setup = (payload: ApiKeyPayload, settings: ChannelAccessSettings | null, tickets?: any, query: Record<string, unknown> = {}) => {
    const realtime = { currentSource: jest.fn().mockResolvedValue('api'), subscribe: jest.fn().mockReturnValue('sub-1'), heartbeat: jest.fn(), unsubscribe: jest.fn(), isEnabled: jest.fn().mockResolvedValue(true) };
    const ctl = new RealtimeDataStreamController(realtime as any, {} as any, tickets);
    const req: any = { apiKeyPayload: payload, apiKeyProject: { id: payload.projectId, realtimeChannelAccess: settings }, headers: {}, query, on: jest.fn() };
    const res: any = { setHeader: jest.fn(), flushHeaders: jest.fn(), end: jest.fn() };
    return { realtime, ctl, req, res };
  };
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const privateOnly = on([{ pattern: 'broadcast:private-*', join: ['service', 'authenticated'], send: ['service', 'authenticated'], presence: ['authenticated'] }]);

  it('switch off: an anon presence member on any broadcast channel opens as today', async () => {
    const { realtime, ctl, req, res } = setup(anon, null);
    await ctl.stream('broadcast:private-1', 'someone', undefined, req, res);
    expect(realtime.subscribe).toHaveBeenCalled();
  });

  it('refuses anon on a private channel with 403 CHANNEL_FORBIDDEN before any header', async () => {
    const { realtime, ctl, req, res } = setup(anon, privateOnly);
    const err = await ctl.stream('broadcast:lobby,broadcast:private-1', undefined, undefined, req, res).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({ code: 'CHANNEL_FORBIDDEN', channel: 'broadcast:private-1', action: 'join' });
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(realtime.subscribe).not.toHaveBeenCalled();
  });

  it('refuses an anon presence member under the conservative default, but lets it listen', async () => {
    const a = setup(anon, on());
    const err = await a.ctl.stream('broadcast:room', '11111111-1111-1111-1111-111111111111', undefined, a.req, a.res).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'CHANNEL_FORBIDDEN', action: 'presence' });
    const b = setup(anon, on());
    await b.ctl.stream('broadcast:room', undefined, undefined, b.req, b.res);
    expect(b.realtime.subscribe.mock.calls[0][3]).toMatchObject({ channelAccess: true });
  });

  it('presence is checked on table channels too, and table channels alone are never refused for joining', async () => {
    const a = setup(anon, on());
    await expect(a.ctl.stream('table:orders', 'k', undefined, a.req, a.res)).rejects.toBeInstanceOf(ForbiddenException);
    const b = setup(anon, on([{ pattern: '*', join: [], send: [], presence: [] }]));
    await b.ctl.stream('table:orders', undefined, undefined, b.req, b.res);
    expect(b.realtime.subscribe).toHaveBeenCalled();
  });

  it('a signed-in user joins and tracks; the token expiry still ends the stream', async () => {
    const exp = 2_000_000_000;
    const signed: ApiKeyPayload = { ...user, jwtClaims: { sub: 'u1', exp } };
    const { realtime, ctl, req, res } = setup(signed, privateOnly);
    await ctl.stream('broadcast:private-1', 'auto', undefined, req, res);
    expect(realtime.subscribe.mock.calls[0][3]).toMatchObject({ role: 'authenticated', presenceKey: 'u1', expiresAt: exp * 1000, channelAccess: true });
  });

  it('after the token expires, a reconnect without a token is anon and refused again', async () => {
    expect(tokenExpiryOf({ ...user, jwtClaims: { sub: 'u1', exp: 1 } })).toBe(1000);
    const { ctl, req, res } = setup(anon, privateOnly);
    await expect(ctl.stream('broadcast:private-1', undefined, undefined, req, res)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('decides on the role a stream ticket names, not the bare anon key', async () => {
    const tickets = { redeem: jest.fn().mockResolvedValue({ projectId: 'p1', dbRole: 'authenticated', jwtClaims: { sub: 'u9' } }) };
    const { realtime, ctl, req, res } = setup(anon, privateOnly, tickets, { ticket: 't'.repeat(43) });
    await ctl.stream('broadcast:private-1', undefined, undefined, req, res);
    expect(realtime.subscribe.mock.calls[0][3]).toMatchObject({ role: 'authenticated' });
  });

  it('the service key passes the default and is held to a rule that leaves it out', async () => {
    const a = setup(service, on());
    await a.ctl.stream('broadcast:x', 'srv', undefined, a.req, a.res);
    expect(a.realtime.subscribe).toHaveBeenCalled();
    const b = setup(service, on([{ pattern: 'broadcast:x', join: ['authenticated'], send: [], presence: [] }]));
    await expect(b.ctl.stream('broadcast:x', undefined, undefined, b.req, b.res)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('broadcast send is checked on every message', () => {
  function build() {
    const client = { incr: jest.fn().mockResolvedValue(1), expire: jest.fn().mockResolvedValue(1) };
    const redis = { isReady: () => true, getClient: () => client } as any;
    const fanout = { publish: jest.fn() } as any;
    const svc = new RealtimeBroadcastService(redis, fanout, { get: () => undefined } as any);
    return { svc, fanout, client };
  }
  const msg = (channel: string) => ({ channel, event: 'e', payload: 1 });

  it('switch off: anon sends anywhere, as today', async () => {
    const { svc, fanout } = build();
    await svc.broadcastFromClient(anon, msg('private-1'), '1.1.1.1', null);
    await svc.broadcastFromClient(anon, msg('private-1'), '1.1.1.1');
    expect(fanout.publish).toHaveBeenCalledTimes(2);
  });

  it('conservative default: anon is refused before any rate counter, signed-in and service send', async () => {
    const { svc, fanout, client } = build();
    const err = await svc.broadcastFromClient(anon, msg('room'), '1.1.1.1', on()).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({ code: 'CHANNEL_FORBIDDEN', action: 'send', channel: 'broadcast:room' });
    expect(client.incr).not.toHaveBeenCalled();
    await svc.broadcastFromClient(user, msg('room'), '1.1.1.1', on());
    await svc.broadcastFromClient(service, msg('room'), '1.1.1.1', on());
    expect(fanout.publish).toHaveBeenCalledTimes(2);
  });

  it('a rule opens one channel to anon and closes another to signed-in users', async () => {
    const { svc, fanout } = build();
    const s = on([
      { pattern: 'broadcast:public-*', join: ['anon'], send: ['anon', 'authenticated', 'service'], presence: [] },
      { pattern: 'broadcast:announce', join: ['anon', 'authenticated', 'service'], send: ['service'], presence: [] },
    ]);
    await svc.broadcastFromClient(anon, msg('public-chat'), '1.1.1.1', s);
    await expect(svc.broadcastFromClient(user, msg('announce'), '1.1.1.1', s)).rejects.toBeInstanceOf(ForbiddenException);
    await svc.broadcastFromClient(service, msg('announce'), '1.1.1.1', s);
    expect(fanout.publish).toHaveBeenCalledTimes(2);
  });

  it('the route passes the rules of the key\'s own project', async () => {
    const broadcastService = { broadcastFromClient: jest.fn().mockResolvedValue({ ok: true, eventId: 'e' }) };
    const ctl = new RealtimeDataStreamController({} as any, broadcastService as any);
    const settings = on();
    await ctl.broadcast(msg('room'), { apiKeyPayload: anon, apiKeyProject: { id: 'p1', realtimeChannelAccess: settings }, headers: {}, ip: '1.1.1.1' } as any);
    expect(broadcastService.broadcastFromClient).toHaveBeenCalledWith(anon, msg('room'), '1.1.1.1', settings);
  });
});

describe('open streams are checked again, per project', () => {
  // Every stream opened here is closed again: an open one keeps the service's 30 s sweep
  // timer alive, and it would then fire inside whichever spec this worker runs next.
  const built: RealtimeDataService[] = [];
  afterEach(() => {
    for (const s of built.splice(0)) {
      s.closeAllForDrain();
      expect((s as any).heldSweep).toBeUndefined();
    }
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
    const frames = (r: any) => r.write.mock.calls.map(([s]: [string]) => s);
    return { svc, prisma, res, frames, deliver: (m: any) => deliverer({ ...m, v: 1, origin: 'x' }) };
  }
  const mods = (settings: unknown) => ({ [CHANNEL_ACCESS_MODULE_KEY]: settings });

  it('closes a stream a tightened rule no longer admits, only in that project; a failed lookup closes nothing', async () => {
    const { svc, prisma, res, frames } = build();
    const a = res();
    const b = res();
    const inspector = res();
    svc.subscribe('p1', ['broadcast:room'], a, { role: 'anon', channelAccess: true });
    svc.subscribe('p2', ['broadcast:room'], b, { role: 'anon', channelAccess: true });
    svc.subscribe('p1', ['broadcast:room'], inspector, { role: 'service_role' });
    const closed = { enabled: true, rules: [{ pattern: 'broadcast:room', join: ['authenticated'], send: [], presence: [] }] };

    prisma.project.findMany.mockRejectedValueOnce(new Error('db down'));
    expect(await svc.sweepChannelAccess()).toBe(0);

    prisma.project.findMany.mockResolvedValue([{ id: 'p1', modules: mods(closed) }, { id: 'p2', modules: {} }]);
    expect(await svc.sweepChannelAccess()).toBe(1);
    expect(a.end).toHaveBeenCalled();
    expect(frames(a).some((f: string) => f.startsWith('event: closed') && f.includes('channel_forbidden'))).toBe(true);
    expect(b.end).not.toHaveBeenCalled();
    expect(inspector.end).not.toHaveBeenCalled();
    // The inspector (dashboard) is not a public stream and is never looked at.
    const where = prisma.project.findMany.mock.calls[1][0].where;
    expect(where.id.in.sort()).toEqual(['p1', 'p2']);
    // Only projects with the switch on are read.
    expect(where.modules).toEqual({ path: [CHANNEL_ACCESS_MODULE_KEY, 'enabled'], equals: true });
  });

  it('a presence member the rules no longer allow is closed; a table-only stream costs no query', async () => {
    const { svc, prisma, res } = build();
    const t = res();
    svc.subscribe('p1', ['table:orders'], t, { role: 'anon', channelAccess: true });
    expect(await svc.sweepChannelAccess()).toBe(0);
    expect(prisma.project.findMany).not.toHaveBeenCalled();
    const m = res();
    svc.subscribe('p1', ['table:orders'], m, { role: 'anon', presenceKey: 'k', channelAccess: true });
    prisma.project.findMany.mockResolvedValue([{ id: 'p1', modules: mods({ enabled: true }) }]);
    expect(await svc.sweepChannelAccess()).toBe(1);
    expect(m.end).toHaveBeenCalled();
    expect(t.end).not.toHaveBeenCalled();
  });

  it('a broadcast of project A never reaches project B on the same channel name', () => {
    const { svc, res, frames, deliver } = build();
    const a = res();
    const b = res();
    svc.subscribe('pA', ['broadcast:room'], a, { role: 'anon', channelAccess: true });
    svc.subscribe('pB', ['broadcast:room'], b, { role: 'anon', channelAccess: true });
    deliver({ kind: 'broadcast', projectId: 'pA', channel: 'broadcast:room', event: { eventId: 'e1' } });
    expect(frames(a).some((f: string) => f.includes('event: broadcast'))).toBe(true);
    expect(frames(b).some((f: string) => f.includes('event: broadcast'))).toBe(false);
  });
});

describe('dashboard API for the rules', () => {
  function build(modules: unknown = {}) {
    const prisma = {
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: 'p1', teamId: 't1', modules }),
        update: jest.fn().mockResolvedValue({}),
      },
      teamMember: { findUnique: jest.fn().mockResolvedValue({ role: 'DEVELOPER' }) },
      $executeRawUnsafe: jest.fn().mockResolvedValue(1),
    } as any;
    const keyCache = { invalidateProject: jest.fn() };
    const ctl = new (RealtimeBindingsController as any)({} as any, prisma, ...Array(10).fill(undefined), keyCache) as RealtimeBindingsController;
    return { ctl, prisma, keyCache };
  }
  const me = { sub: 'u1' } as any;

  it('reads off for an existing project, with the default in force and the limits', async () => {
    const { ctl } = build({ realtime_wal: true });
    await expect(ctl.channelAccess('p1', me)).resolves.toMatchObject({
      enabled: false,
      default: null,
      rules: [],
      effectiveDefault: CONSERVATIVE_DEFAULT,
      limits: { maxRules: MAX_CHANNEL_RULES },
    });
  });

  it('writes only its own key of modules (jsonb_set) and drops the project from the API-key cache', async () => {
    const { ctl, prisma, keyCache } = build({ realtime_wal: true });
    const body = { enabled: true, rules: [{ pattern: 'broadcast:private-*', join: ['authenticated'], send: ['authenticated'], presence: ['authenticated'] }] };
    await ctl.setChannelAccess('p1', body, me);
    const [sql, key, value, id] = prisma.$executeRawUnsafe.mock.calls[0];
    expect(sql).toMatch(/jsonb_set\(/);
    expect(sql).toMatch(/"status" <> 'DELETED'/);
    expect([key, JSON.parse(value), id]).toEqual([CHANNEL_ACCESS_MODULE_KEY, { enabled: true, rules: body.rules }, 'p1']);
    expect(prisma.project.update).not.toHaveBeenCalled();
    expect(keyCache.invalidateProject).toHaveBeenCalledWith('p1');
  });

  it('a deleted project is a 404 and nothing is invalidated', async () => {
    const { ctl, prisma, keyCache } = build();
    prisma.$executeRawUnsafe.mockResolvedValueOnce(0);
    await expect(ctl.setChannelAccess('p1', { enabled: false }, me)).rejects.toBeInstanceOf(NotFoundException);
    expect(keyCache.invalidateProject).not.toHaveBeenCalled();
  });

  it('refuses a non-member and invalid input without writing', async () => {
    const { ctl, prisma } = build();
    prisma.teamMember.findUnique.mockResolvedValueOnce(null);
    await expect(ctl.setChannelAccess('p1', { enabled: true }, me)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctl.setChannelAccess('p1', { enabled: true, rules: [{ pattern: '.*' }] }, me)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it('carries the same guards and scopes as the other realtime settings routes', () => {
    const proto = RealtimeBindingsController.prototype as any;
    const scopes = (fn: unknown) => Reflect.getMetadata(SCOPES_KEY, fn as object);
    expect(scopes(proto.channelAccess)).toEqual(['realtime:read']);
    expect(scopes(proto.channelAccess)).toEqual(scopes(proto.list));
    expect(scopes(proto.setChannelAccess)).toEqual(scopes(proto.set));
  });
});
