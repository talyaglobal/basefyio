import { BadRequestException } from '@nestjs/common';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { EdgeFunctionsService } from './edge-functions.service';
import { NullFunctionRuntime } from './function-runtime';
import { fakePrisma, gateDeps } from './edge-functions.fakespec';
import { FunctionEnvStampService } from './function-env-stamp.service';
import { invokeOptionsOf, originAllowed, parseCorsOptions, parseRateLimitOptions } from './function-invoke-options';
import { FunctionsGatewayService, clientIp, drainBudgetMs, isAppLink, isPreflight } from './functions-gateway.service';
import { isFunctionPathAnyForm } from '../../common/middleware/supabase-paths.middleware';

/** The durable Redis surface the env stamp and the rate limit use, in memory. */
function fakeRedis(fail = false) {
  const kv = new Map<string, number>();
  const durable = {
    get: jest.fn(async (k: string) => {
      if (fail) throw new Error('down');
      return kv.has(k) ? String(kv.get(k)) : null;
    }),
    incr: jest.fn(async (k: string) => {
      if (fail) throw new Error('down');
      kv.set(k, (kv.get(k) ?? 0) + 1);
      return kv.get(k)!;
    }),
    expire: jest.fn(async () => 1),
  };
  return { kv, durable, redis: { durable: () => durable } as any };
}

describe('Stage 15: invoke options (cors, rateLimit)', () => {
  it('parses custom CORS options and normalises them', () => {
    expect(parseCorsOptions({ origins: ['https://App.example.com/', 'https://*.example.com', 'capacitor://localhost'], headers: ['X-Custom'], methods: ['post'], maxAge: 600 })).toEqual({
      mode: 'custom',
      origins: ['https://app.example.com', 'https://*.example.com', 'capacitor://localhost'],
      headers: ['x-custom'],
      methods: ['POST'],
      maxAge: 600,
    });
    expect(parseCorsOptions({})).toEqual({ mode: 'custom', origins: ['*'] });
    expect(parseCorsOptions({ mode: 'function', origins: ['https://x.test'] })).toEqual({ mode: 'function' });
    expect(parseCorsOptions(null)).toBeNull();
  });

  it.each([
    ['not an object', 'x'],
    ['a list', []],
    ['an unknown mode', { mode: 'open' }],
    ['a path in an origin', { origins: ['https://x.test/path'] }],
    ['a bad header name', { headers: ['x y'] }],
    ['an unknown method', { methods: ['TRACE'] }],
    ['a max age past a day', { maxAge: 86_401 }],
    ['too many origins', { origins: Array.from({ length: 51 }, (_, i) => `https://a${i}.test`) }],
  ])('refuses %s', (_what, raw) => {
    expect(() => parseCorsOptions(raw)).toThrow(BadRequestException);
  });

  it('rateLimit is 1 to 100000 calls a minute, or null', () => {
    expect(parseRateLimitOptions({ perMinute: 60 })).toEqual({ perMinute: 60 });
    expect(parseRateLimitOptions(null)).toBeNull();
    for (const bad of [{ perMinute: 0 }, { perMinute: 1.5 }, { perMinute: 100_001 }, {}, 5]) expect(() => parseRateLimitOptions(bad)).toThrow(BadRequestException);
  });

  it('a malformed stored value reads as no options (platform defaults)', () => {
    expect(invokeOptionsOf(null)).toEqual({ cors: null, rateLimit: null });
    expect(invokeOptionsOf({ cors: { mode: 'weird' }, rateLimit: { perMinute: -1 } })).toEqual({ cors: null, rateLimit: null });
    expect(invokeOptionsOf({ rateLimit: { perMinute: 5 } })).toEqual({ cors: null, rateLimit: { perMinute: 5 } });
  });

  it('origin matching: exact, wildcard, and one leading label', () => {
    expect(originAllowed(['*'], 'https://any.test')).toBe(true);
    expect(originAllowed(['https://app.example.com'], 'https://APP.example.com')).toBe(true);
    expect(originAllowed(['https://app.example.com'], 'https://app.example.com.evil.test')).toBe(false);
    expect(originAllowed(['https://*.example.com'], 'https://a.example.com')).toBe(true);
    expect(originAllowed(['https://*.example.com'], 'https://example.com')).toBe(false);
    expect(originAllowed(['https://*.example.com'], 'https://evil-example.com')).toBe(false);
    expect(originAllowed(['https://*.example.com'], 'http://a.example.com')).toBe(false);
    expect(originAllowed(['https://app.example.com'], undefined)).toBe(false);
  });

  it('PATCH: cors and rateLimit are stored, kept when absent and removed with null; rateLimit needs a public function', async () => {
    const prisma = fakePrisma();
    const { config, flags } = gateDeps();
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const svc = new EdgeFunctionsService(prisma, gates, { ensurePlatformBucket: async () => undefined } as any, new NullFunctionRuntime());
    await svc.create('proj-a', { slug: 'hook' }, 'owner-a');
    await expect(svc.update('proj-a', 'hook', { rateLimit: { perMinute: 10 } }, 'owner-a')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('proj-a', 'hook', { cors: { origins: ['https://app.example.com'] } }, 'owner-a')).resolves.toMatchObject({
      cors: { mode: 'custom', origins: ['https://app.example.com'] },
      rateLimit: null,
    });
    await expect(svc.update('proj-a', 'hook', { authMode: 'public', rateLimit: { perMinute: 10 } }, 'owner-a')).resolves.toMatchObject({
      cors: { mode: 'custom' },
      rateLimit: { perMinute: 10 },
    });
    await expect(svc.update('proj-a', 'hook', { name: 'Hook' }, 'owner-a')).resolves.toMatchObject({ rateLimit: { perMinute: 10 }, cors: { mode: 'custom' } });
    await expect(svc.update('proj-a', 'hook', { cors: null, rateLimit: null }, 'owner-a')).resolves.toMatchObject({ cors: null, rateLimit: null });
    await expect(svc.update('proj-a', 'hook', { cors: { mode: 'nope' } }, 'owner-a')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('Gateway helpers', () => {
  it('M6b: an app link is a custom scheme; web, script and local schemes are not', () => {
    for (const ok of ['myapp://callback?code=1', 'com.example.app:/oauth2redirect', 'exp+my-app://expo-auth-session', 'fb123://authorize']) expect(isAppLink(ok)).toBe(true);
    for (const bad of ['https://evil.test', 'http://x', 'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc', 'blob:x', '//evil.test', '/path', 'myapp://a\r\nset-cookie: x', 'ws://x', 'about:blank']) {
      expect(isAppLink(bad)).toBe(false);
    }
  });

  it('H8: the client address comes from Express req.ip only (trusted hops applied there)', () => {
    expect(clientIp({ ip: '203.0.113.5', headers: { 'x-forwarded-for': '6.6.6.6' } })).toBe('203.0.113.5');
    expect(clientIp({ ip: '::ffff:10.0.0.1' })).toBe('10.0.0.1');
    expect(clientIp({ ip: '2001:db8::1' })).toBe('2001:db8::1');
    expect(clientIp({ ip: 'not-an-ip' })).toBeNull();
    expect(clientIp({})).toBeNull();
  });

  it('a preflight is OPTIONS with an Origin and Access-Control-Request-Method', () => {
    expect(isPreflight({ method: 'OPTIONS', headers: { origin: 'https://a.test', 'access-control-request-method': 'POST' } })).toBe(true);
    expect(isPreflight({ method: 'OPTIONS', headers: { origin: 'https://a.test' } })).toBe(false);
    expect(isPreflight({ method: 'POST', headers: { origin: 'https://a.test', 'access-control-request-method': 'POST' } })).toBe(false);
  });

  it('function paths in every form get the function CORS policy; other paths do not', () => {
    for (const u of ['/functions/v1/x', '/api/functions/v1/x/sub?y=1', '/api/p/proj-a/functions/v1/x', '/p/proj-a/functions/v1/x']) expect(isFunctionPathAnyForm(u)).toBe(true);
    for (const u of ['/functions/v1/', '/api/projects/x', '/api/functionsx/v1/x', '/rest/v1/functions/v1/x']) expect(isFunctionPathAnyForm(u)).toBe(false);
  });

  it('Stage 13: the drain budget reads SHUTDOWN_DRAIN_MS within 5 s .. 10 min, default 25 s', () => {
    const old = process.env.SHUTDOWN_DRAIN_MS;
    try {
      delete process.env.SHUTDOWN_DRAIN_MS;
      expect(drainBudgetMs()).toBe(25_000);
      process.env.SHUTDOWN_DRAIN_MS = '175000';
      expect(drainBudgetMs()).toBe(175_000);
      process.env.SHUTDOWN_DRAIN_MS = '100';
      expect(drainBudgetMs()).toBe(25_000);
      process.env.SHUTDOWN_DRAIN_MS = '9999999';
      expect(drainBudgetMs()).toBe(600_000);
    } finally {
      if (old === undefined) delete process.env.SHUTDOWN_DRAIN_MS;
      else process.env.SHUTDOWN_DRAIN_MS = old;
    }
  });
});

describe('E3/E9: environment stamp', () => {
  it('a bump through one replica is seen by another through Redis', async () => {
    const { redis } = fakeRedis();
    const a = new FunctionEnvStampService(redis);
    const b = new FunctionEnvStampService(redis);
    const before = await b.read('proj-a');
    expect(before).toBe('0');
    await a.bump('proj-a');
    expect(await b.read('proj-a')).not.toBe(before);
    expect(b.changedSince('proj-a', 0)).toBe(false);
    expect(a.changedSince('proj-a', Date.now() - 1_000)).toBe(true);
  });

  it('without Redis, or with Redis failing, read is null (the gateway falls back to one second) and bump never throws', async () => {
    expect(await new FunctionEnvStampService().read('p')).toBeNull();
    const failing = new FunctionEnvStampService(fakeRedis(true).redis);
    await expect(failing.bump('p')).resolves.toBeUndefined();
    expect(await failing.read('p')).toBeNull();
    expect(failing.changedSince('p', Date.now() - 1_000)).toBe(true);
  });
});

describe('Gateway: rate limit and shutdown (unit)', () => {
  const gw = (redis?: any) =>
    new FunctionsGatewayService({} as any, { get: () => undefined } as any, {} as any, {} as any, {} as any, {} as any, {} as any, undefined, undefined, undefined, undefined, undefined, redis);

  it('counts per function and address in Redis; past the limit 429 with Retry-After', async () => {
    const r = fakeRedis();
    const g = gw(r.redis) as any;
    const req = { ip: '198.51.100.7', headers: {} };
    await g.assertRate('fn-1', req, 2);
    await g.assertRate('fn-1', req, 2);
    await expect(g.assertRate('fn-1', req, 2)).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    try {
      await g.assertRate('fn-1', req, 2);
    } catch (e: any) {
      expect(e.retryAfter).toBeGreaterThanOrEqual(1);
      expect(e.retryAfter).toBeLessThanOrEqual(60);
    }
    // Another address and another function each have their own count.
    await expect(g.assertRate('fn-1', { ip: '198.51.100.8', headers: {} }, 2)).resolves.toBeUndefined();
    await expect(g.assertRate('fn-2', req, 2)).resolves.toBeUndefined();
    expect([...r.kv.keys()].every((k) => k.startsWith('fn:rl:'))).toBe(true);
  });

  it('with Redis failing it counts on this process', async () => {
    const g = gw(fakeRedis(true).redis) as any;
    const req = { ip: '198.51.100.7', headers: {} };
    await g.assertRate('fn-1', req, 1);
    await expect(g.assertRate('fn-1', req, 1)).rejects.toMatchObject({ status: 429 });
  });

  it('a 429 relay answer carries Retry-After', () => {
    const g = gw() as any;
    const headers: Record<string, string> = {};
    const res = { status: jest.fn(), setHeader: (k: string, v: string) => (headers[k] = v), end: jest.fn() };
    g.sendRelay(res, Object.assign(new Error('x'), { status: 429, code: 'rate_limited', message: 'x', retryAfter: 17 }));
    expect(headers['retry-after']).toBe('17');
  });

  it('Stage 13: shutdown waits for scheduled runs in flight, and no longer than needed', async () => {
    const g = gw() as any;
    const t0 = Date.now();
    await g.beforeApplicationShutdown();
    expect(Date.now() - t0).toBeLessThan(100);
    g.scheduledInflight = 1;
    setTimeout(() => (g.scheduledInflight = 0), 450);
    const t1 = Date.now();
    await g.beforeApplicationShutdown();
    expect(Date.now() - t1).toBeGreaterThanOrEqual(400);
    expect(g.scheduledInflightCount()).toBe(0);
  });
});
