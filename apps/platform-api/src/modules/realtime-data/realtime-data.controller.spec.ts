import 'reflect-metadata';
import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import {
  RealtimeDataStreamController,
  assertDataApiAllowsChannels,
  lastEventIdOf,
  parseChannels,
  requireValidChannels,
  parsePresence,
} from './realtime-data.controller';
import { ApiKeyGuard, ApiKeyPayload } from '../../common/guards/api-key.guard';
import { QueryAccessTokenGuard } from './query-access-token.guard';

/**
 * The stream route's inputs and its guards.
 *
 * The route used to look the key up itself; it now sits behind ApiKeyGuard,
 * the guard that protects rest/v1, so what it accepts and refuses is settled
 * in one place. These tests pin that, and the parsing of the new parameters.
 */
const anon: ApiKeyPayload = { projectId: 'p1', role: 'anon', dbRole: 'anon' };
const user: ApiKeyPayload = { projectId: 'p1', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub: 'user-1' } };

describe('requireValidChannels', () => {
  it('refuses an unknown channel instead of reading it as every table', () => {
    expect(() => requireValidChannels('foo:bar')).toThrow(BadRequestException);
    expect(() => requireValidChannels('table:orders,nonsense')).toThrow(/"nonsense"/);
  });
  it('accepts valid lists, schema-qualified names and an empty list', () => {
    expect(requireValidChannels('table:public.orders,collection:nosql.posts,table:orders')).toEqual(['table:orders', 'collection:posts']);
    expect(requireValidChannels(undefined)).toEqual([]);
  });
});

describe('lastEventIdOf', () => {
  it('reads the header, then the query, and ignores an invalid id', () => {
    expect(lastEventIdOf({ headers: { 'last-event-id': 'abc-1' }, query: {} } as any)).toBe('abc-1');
    expect(lastEventIdOf({ headers: {}, query: { last_event_id: 'x2' } } as any)).toBe('x2');
    expect(lastEventIdOf({ headers: { 'last-event-id': 'a b' }, query: {} } as any)).toBeUndefined();
  });
});

describe('parseChannels', () => {
  it('keeps table, collection and broadcast channels and drops everything else', () => {
    expect(parseChannels('table:orders, collection:posts,broadcast:room-1,user:x,table:bad-name,,broadcast:')).toEqual([
      'table:orders',
      'collection:posts',
      'broadcast:room-1',
    ]);
  });
  it('allows a colon inside a broadcast channel name but not inside an entity name', () => {
    expect(parseChannels('broadcast:room:42')).toEqual(['broadcast:room:42']);
    expect(parseChannels('table:a:b')).toEqual([]);
  });
  it('returns no channels for no input', () => {
    expect(parseChannels(undefined)).toEqual([]);
    expect(parseChannels('')).toEqual([]);
  });
});

describe('parsePresence', () => {
  const channels = ['broadcast:room'];

  it('is absent when no presence key is given', () => {
    expect(parsePresence(undefined, undefined, anon, channels)).toBeUndefined();
    expect(parsePresence('  ', undefined, anon, channels)).toBeUndefined();
  });
  it('uses the given key, with optional metadata', () => {
    expect(parsePresence('alice', '{"color":"red"}', anon, channels)).toEqual({ key: 'alice', meta: { color: 'red' } });
    expect(parsePresence('alice', undefined, anon, channels)).toEqual({ key: 'alice', meta: undefined });
  });
  it('"auto" takes the signed-in user\'s id and refuses an anonymous caller', () => {
    expect(parsePresence('auto', undefined, user, channels)).toEqual({ key: 'user-1', meta: undefined });
    expect(() => parsePresence('auto', undefined, anon, channels)).toThrow(BadRequestException);
  });
  it('refuses a key outside the alphabet, or presence without explicit channels', () => {
    expect(() => parsePresence('bad key!', undefined, anon, channels)).toThrow(BadRequestException);
    expect(() => parsePresence('a'.repeat(129), undefined, anon, channels)).toThrow(BadRequestException);
    expect(() => parsePresence('alice', undefined, anon, [])).toThrow(/explicit channels/);
  });
  it('refuses metadata that is not a small JSON object', () => {
    expect(() => parsePresence('alice', '[1,2]', anon, channels)).toThrow(BadRequestException);
    expect(() => parsePresence('alice', 'not json', anon, channels)).toThrow(BadRequestException);
    expect(() => parsePresence('alice', JSON.stringify({ x: 'y'.repeat(1100) }), anon, channels)).toThrow(/1024 bytes/);
  });
});

describe('RealtimeDataStreamController', () => {
  it('puts the stream behind QueryAccessTokenGuard then ApiKeyGuard, in that order', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, RealtimeDataStreamController.prototype.stream);
    expect(guards).toEqual([QueryAccessTokenGuard, ApiKeyGuard]);
  });

  it('puts broadcast behind ApiKeyGuard', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, RealtimeDataStreamController.prototype.broadcast);
    expect(guards).toEqual([ApiKeyGuard]);
  });

  it('broadcast hands the guard\'s payload, the body and the client address Express resolved to the service', async () => {
    const broadcastService = { broadcastFromClient: jest.fn().mockResolvedValue({ ok: true, eventId: 'e' }) };
    const ctl = new RealtimeDataStreamController({} as any, broadcastService as any);
    // `req.ip` is what Express derived behind `trust proxy`; the raw header,
    // which the client writes, is deliberately not consulted.
    const req: any = { apiKeyPayload: anon, headers: { 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }, ip: '203.0.113.9' };
    const body = { channel: 'room', event: 'ping', payload: 1 };
    await expect(ctl.broadcast(body, req)).resolves.toEqual({ ok: true, eventId: 'e' });
    expect(broadcastService.broadcastFromClient).toHaveBeenCalledWith(anon, body, '203.0.113.9');
  });

  it('broadcast without a guard payload is refused', async () => {
    const ctl = new RealtimeDataStreamController({} as any, { broadcastFromClient: jest.fn() } as any);
    await expect(ctl.broadcast({}, { headers: {} } as any)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('stream subscribes with the role and claims the guard resolved, and the presence it parsed', async () => {
    const realtime = { subscribe: jest.fn().mockReturnValue('sub-1'), heartbeat: jest.fn(), unsubscribe: jest.fn() };
    const ctl = new RealtimeDataStreamController(realtime as any, {} as any);
    const req: any = { apiKeyPayload: user, headers: {}, on: jest.fn() };
    const res: any = { setHeader: jest.fn(), flushHeaders: jest.fn(), end: jest.fn() };
    jest.useFakeTimers();
    await ctl.stream('table:orders,broadcast:room', 'auto', '{"a":1}', req, res);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream');
    expect(realtime.subscribe).toHaveBeenCalledWith('p1', ['table:orders', 'broadcast:room'], res, {
      role: 'authenticated',
      jwtClaims: { sub: 'user-1' },
      presenceKey: 'user-1',
      presenceMeta: { a: 1 },
    });
    const close = req.on.mock.calls.find(([evt]: [string]) => evt === 'close')[1];
    close();
    expect(realtime.unsubscribe).toHaveBeenCalledWith('sub-1');
    expect(res.end).toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('stream refuses a bad presence request before any header is written', async () => {
    const realtime = { subscribe: jest.fn() };
    const ctl = new RealtimeDataStreamController(realtime as any, {} as any);
    const res: any = { setHeader: jest.fn(), flushHeaders: jest.fn() };
    await expect(ctl.stream(undefined, 'alice', undefined, { apiKeyPayload: anon, headers: {} } as any, res)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(realtime.subscribe).not.toHaveBeenCalled();
  });

  describe('when the project\'s Data API is off (#315)', () => {
    const off = { id: 'p1', dataApiEnabled: false };
    const service: ApiKeyPayload = { projectId: 'p1', role: 'service_role', dbRole: 'service_role' } as any;
    const run = (channels: string | undefined, payload: ApiKeyPayload = anon) => {
      const realtime = { subscribe: jest.fn().mockReturnValue('sub-1'), heartbeat: jest.fn(), unsubscribe: jest.fn(), isEnabled: jest.fn().mockResolvedValue(true) };
      const ctl = new RealtimeDataStreamController(realtime as any, {} as any);
      const req: any = { apiKeyPayload: payload, apiKeyProject: off, headers: {}, query: {}, on: jest.fn() };
      const res: any = { setHeader: jest.fn(), flushHeaders: jest.fn(), end: jest.fn() };
      return { realtime, res, done: ctl.stream(channels, undefined, undefined, req, res) };
    };

    it.each([['table:orders'], ['collection:posts'], ['broadcast:room,table:orders'], [undefined]])(
      'refuses %s with 403 DATA_API_DISABLED before any header is written',
      async (channels) => {
        const { realtime, res, done } = run(channels);
        const err = await done.catch((e) => e);
        expect(err).toBeInstanceOf(ForbiddenException);
        expect(err.getStatus()).toBe(403);
        expect(err.getResponse()).toMatchObject({ code: 'DATA_API_DISABLED' });
        expect(res.setHeader).not.toHaveBeenCalled();
        expect(realtime.subscribe).not.toHaveBeenCalled();
      },
    );

    it('refuses the service key too, as rest/v1 does', async () => {
      await expect(run('table:orders', service).done).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('keeps broadcast-only streams open', async () => {
      jest.useFakeTimers();
      const { realtime, done } = run('broadcast:room,broadcast:lobby');
      await done;
      expect(realtime.subscribe).toHaveBeenCalledWith('p1', ['broadcast:room', 'broadcast:lobby'], expect.anything(), expect.anything());
      jest.useRealTimers();
    });
  });
});

describe('assertDataApiAllowsChannels', () => {
  it('lets everything through when the Data API is on or unknown', () => {
    expect(() => assertDataApiAllowsChannels({ dataApiEnabled: true }, [])).not.toThrow();
    expect(() => assertDataApiAllowsChannels(undefined, ['table:orders'])).not.toThrow();
    expect(() => assertDataApiAllowsChannels({ dataApiEnabled: null }, ['table:orders'])).not.toThrow();
  });
  it('allows only broadcast channels when it is off', () => {
    expect(() => assertDataApiAllowsChannels({ dataApiEnabled: false }, ['broadcast:room'])).not.toThrow();
    expect(() => assertDataApiAllowsChannels({ dataApiEnabled: false }, [])).toThrow(ForbiddenException);
    expect(() => assertDataApiAllowsChannels({ dataApiEnabled: false }, ['collection:posts'])).toThrow(ForbiddenException);
  });
});
