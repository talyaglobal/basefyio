/**
 * Unit checks of the Stage 2/3 pieces that the end-to-end spec does not reach: router driver breaker and
 * signing, egress allow-list, plan limits, quota admission and metering flush, log ingest validation and
 * daily cap, the signed ingest route, and the insights read side's project binding.
 */
import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { BREAKER_OPEN_MS, BREAKER_THRESHOLD, BUILD_RESPONSE_MAX, readCapped, RELAY_BODY_MAX, RouterFunctionRuntime } from './router-function-runtime';
import { egressAllowList, parseEgressAllowList, EGRESS_MODULE_KEY } from './function-egress';
import { limitsForPlan, PLAN_FUNCTION_LIMITS, SERVER_FUNCTION_CAPS } from './function-limits';
import { FunctionUsageService } from './function-usage.service';
import { FunctionInvocationsService, LOG_LINES_PER_PROJECT_PER_DAY } from './function-invocations.service';
import { FunctionsIngestController } from './functions-gateway.controller';
import { FunctionsInsightsService } from './functions-insights.service';
import { FunctionsGatewayService } from './functions-gateway.service';
import { encryptRequired, resetFieldCryptoKeyCacheForTests } from '../../common/crypto/field-crypto';
import { fakePrisma, gateDeps } from './edge-functions.fakespec';
import { relayProof, sha256Hex, signRequest, verifyRequest, verifyEgressToken } from '../../common/net/fn-wire';
import { isFunctionInvoke, isJsonBody, rewriteSupabasePaths } from '../../common/middleware/supabase-paths.middleware';

const KEY = 'router-key-0123456789abcdef';
// Built at run time so that secret scanners do not read a made-up test key as a credential.
const EGRESS_TEST_KEY = ['egress', 'test', 'k'.repeat(16)].join('-');

function fakeRedis() {
  const store = new Map<string, number>();
  const d = {
    incr: jest.fn(async (k: string) => {
      store.set(k, (store.get(k) ?? 0) + 1);
      return store.get(k)!;
    }),
    incrby: jest.fn(async (k: string, n: number) => {
      store.set(k, (store.get(k) ?? 0) + n);
      return store.get(k)!;
    }),
    expire: jest.fn(async () => 1),
    get: jest.fn(async (k: string) => (store.has(k) ? String(store.get(k)) : null)),
    mget: jest.fn(async (...ks: string[]) => ks.map((k) => (store.has(k) ? String(store.get(k)) : null))),
    keys: jest.fn(async () => {
      throw new Error('KEYS blocks the durable Redis; use SCAN');
    }),
    scan: jest.fn(async (pattern: string) => {
      const re = new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      return [...store.keys()].filter((k) => re.test(k));
    }),
  };
  return { store, d, redis: { durable: () => d } as any };
}

describe('RouterFunctionRuntime', () => {
  it('signs every call so the router can verify it (method, path with query, body hash)', async () => {
    const seen: any[] = [];
    const rt = new RouterFunctionRuntime({
      url: 'http://router',
      key: KEY,
      fetchImpl: (async (url: string, init: any) => {
        seen.push({ url, init });
        return new Response('ok');
      }) as any,
    });
    await rt.invoke({ projectId: 'p1', slug: 'hello', subpath: '/a', search: '?x=1', method: 'POST', headers: { 'x-y': '1' }, body: Buffer.from('b'), wallClockMs: 1000 } as any);
    const { url, init } = seen[0];
    expect(url).toBe('http://router/v1/invoke/p1/hello/a?x=1');
    expect(verifyRequest(KEY, 'POST', '/v1/invoke/p1/hello/a?x=1', init.headers).ok).toBe(true);
    expect(verifyRequest('another-key-0123456789', 'POST', '/v1/invoke/p1/hello/a?x=1', init.headers).ok).toBe(false);
    expect(verifyRequest(KEY, 'POST', '/v1/invoke/p2/hello/a?x=1', init.headers).ok).toBe(false);

    await rt.load({ projectId: 'p1', slug: 'hello', versionId: 'v', envDigest: 'd', bundle: Buffer.from('js'), bundleSha256: 'h', env: { A: '1' }, limits: {} } as any);
    const load = seen[1];
    const v = verifyRequest(KEY, 'PUT', '/v1/fn/p1/hello', load.init.headers);
    expect(v.ok).toBe(true);
    expect(v.ok && v.bodyHash).toBe(sha256Hex(load.init.body));
  });

  it('opens the breaker after consecutive network failures and closes it after the open window', async () => {
    let now = 1_000_000;
    let up = false;
    const rt = new RouterFunctionRuntime({
      url: 'http://router',
      key: KEY,
      now: () => now,
      fetchImpl: (async () => {
        if (!up) throw new TypeError('fetch failed');
        return new Response('ok');
      }) as any,
    });
    const call = () => rt.invoke({ projectId: 'p', slug: 's', subpath: '', search: '', method: 'GET', headers: {}, body: null, wallClockMs: 1 } as any);
    for (let i = 0; i < BREAKER_THRESHOLD - 1; i++) await expect(call()).rejects.toThrow();
    expect(rt.available()).toBe(true);
    await expect(call()).rejects.toThrow();
    expect(rt.available()).toBe(false);
    now += BREAKER_OPEN_MS;
    expect(rt.available()).toBe(true);
    up = true;
    await expect(call()).resolves.toBeInstanceOf(Response);
  });

  it('an aborted call (the gateway wall clock or a gone client) does not count against the router', async () => {
    const rt = new RouterFunctionRuntime({
      url: 'http://router',
      key: KEY,
      fetchImpl: (async () => {
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      }) as any,
    });
    for (let i = 0; i < BREAKER_THRESHOLD + 2; i++) {
      await expect(rt.invoke({ projectId: 'p', slug: 's', subpath: '', search: '', method: 'GET', headers: {}, body: null, wallClockMs: 1 } as any)).rejects.toThrow();
    }
    expect(rt.available()).toBe(true);
  });

  it('a build gets a short-lived registry-only egress grant, never a general one', async () => {
    let headers: any;
    const rt = new RouterFunctionRuntime({
      url: 'http://router',
      key: KEY,
      egressKey: EGRESS_TEST_KEY,
      egressProxyUrl: 'http://egress:3128',
      now: () => 1_700_000_000_000,
      fetchImpl: (async (_u: string, init: any) => {
        headers = init.headers;
        return Response.json({ status: 'FAILED', log: 'x' });
      }) as any,
    });
    await rt.build({ projectId: 'p1', functionId: 'f', versionId: 'v', slug: 's', entrypoint: 'index.ts', source: Buffer.from('x') } as any);
    const proxy = new URL(headers['x-bf-build-proxy']);
    const grant = verifyEgressToken(EGRESS_TEST_KEY, decodeURIComponent(proxy.password), 1_700_000_000_000);
    expect(grant).toMatchObject({ p: 'p1', h: [], b: true });
    expect(grant!.x).toBe(1_700_000_000 + 600);
    expect(verifyEgressToken(EGRESS_TEST_KEY, decodeURIComponent(proxy.password), (1_700_000_000 + 601) * 1000)).toBeNull();
  });
});

describe('egress allow-list', () => {
  it('defaults to any public host and drops stored garbage', () => {
    expect(egressAllowList(undefined)).toEqual(['*']);
    expect(egressAllowList({})).toEqual(['*']);
    expect(egressAllowList({ [EGRESS_MODULE_KEY]: ['api.example.com', 'bad host', 42, '*.example.org'] })).toEqual(['api.example.com', '*.example.org']);
    expect(egressAllowList({ [EGRESS_MODULE_KEY]: [] })).toEqual([]);
  });

  it('accepts host names and suffix patterns only', () => {
    expect(parseEgressAllowList({ hosts: [' API.Example.com ', 'api.example.com', '*.stripe.com'] })).toEqual(['api.example.com', '*.stripe.com']);
    for (const bad of ['http://x.com', 'x.com:8080', '10.0.0.1/8', '*.*.com', 'a b', '', 'exa*mple.com']) {
      expect(() => parseEgressAllowList({ hosts: [bad] })).toThrow(BadRequestException);
    }
    expect(() => parseEgressAllowList({ hosts: 'x.com' })).toThrow(BadRequestException);
    expect(() => parseEgressAllowList({ hosts: Array.from({ length: 51 }, (_, i) => `h${i}.example.com`) })).toThrow(BadRequestException);
  });
});

describe('limitsForPlan', () => {
  it('uses the named plan, free for an unknown one, and clamps overrides to the server caps', () => {
    expect(limitsForPlan('pro')).toEqual(PLAN_FUNCTION_LIMITS.pro);
    expect(limitsForPlan('something-else')).toEqual(PLAN_FUNCTION_LIMITS.free);
    expect(limitsForPlan(null)).toEqual(PLAN_FUNCTION_LIMITS.free);
    const l = limitsForPlan('free', { edge_functions_limits: { wallClockMs: 10 ** 9, memoryMb: 64, cpuMs: 'lots' } });
    expect(l.wallClockMs).toBe(SERVER_FUNCTION_CAPS.wallClockMs);
    expect(l.memoryMb).toBe(64);
    expect(l.cpuMs).toBe(PLAN_FUNCTION_LIMITS.free.cpuMs);
  });
});

describe('FunctionUsageService', () => {
  it('admits up to the monthly quota, admits on a Redis failure, and flushes absolute values (idempotent)', async () => {
    const prisma = fakePrisma();
    prisma.projectUsage = { updateMany: jest.fn(async () => ({ count: 1 })) };
    prisma.teamUsage = { updateMany: jest.fn(async () => ({ count: 1 })) };
    const { config, flags } = gateDeps();
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const { redis, d } = fakeRedis();
    const usage = new FunctionUsageService(prisma, gates, redis);
    const limits = { ...PLAN_FUNCTION_LIMITS.free, invocationsMonth: 2 };
    expect(await usage.admit('proj-a', limits)).toBe(true);
    expect(await usage.admit('proj-a', limits)).toBe(true);
    expect(await usage.admit('proj-a', limits)).toBe(false);
    await usage.recordCompute('proj-a', 120.4);
    await usage.recordCompute('proj-a', 30);
    expect(await usage.current('proj-a')).toEqual({ invocationsMonth: 3, computeMsMonth: 150 });

    await usage.flush();
    await usage.flush();
    expect(prisma.projectUsage.updateMany).toHaveBeenLastCalledWith({ where: { projectId: 'proj-a' }, data: { functionInvocationsMonth: 3n, functionComputeMsMonth: 150n } });
    expect(prisma.teamUsage.updateMany).toHaveBeenLastCalledWith({ where: { teamId: 'team-a' }, data: { functionInvocationsMonth: 3n, functionComputeMsMonth: 150n } });

    d.incr.mockRejectedValueOnce(new Error('down'));
    expect(await usage.admit('proj-a', limits)).toBe(true);
  });

  it('flush is a no-op while the server switch is off', async () => {
    const prisma = fakePrisma();
    const { config, flags } = gateDeps({ server: true });
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const { redis, d } = fakeRedis();
    expect(await new FunctionUsageService(prisma, gates, redis).flush()).toBe(0);
    expect(d.scan).not.toHaveBeenCalled();
  });
});

describe('FunctionInvocationsService.ingest', () => {
  function setup() {
    const prisma = fakePrisma();
    prisma.$executeRawUnsafe = jest.fn(async () => 1);
    const { config, flags } = gateDeps();
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const r = fakeRedis();
    return { prisma, r, svc: new FunctionInvocationsService(prisma, gates, r.redis) };
  }
  const ts = new Date().toISOString();
  const inv = '6f1c2a4e-1111-4222-8333-444455556666';

  it('stores valid log lines, updates CPU time bound to the project, and skips malformed events', async () => {
    const { prisma, svc } = setup();
    const out = await svc.ingest({
      events: [
        { type: 'log', project: 'proj-a', slug: 'hello', ts, level: 'error', message: 'boom', invocationId: inv },
        { type: 'log', project: 'proj-a', slug: 'hello', ts, level: 'weird', message: 'x'.repeat(100_000) },
        { type: 'log', project: "proj-a'; DROP TABLE x", slug: 'hello', ts, message: 'bad id' },
        { type: 'log', project: 'proj-a', slug: 'hello', ts: 'not a date', message: 'bad ts' },
        { type: 'end', project: 'proj-a', slug: 'hello', ts, invocationId: inv, cpuMs: 12.6 },
        { type: 'end', project: 'proj-a', slug: 'hello', ts, invocationId: 'nope', cpuMs: 5 },
        null,
      ],
    });
    expect(out).toEqual({ logs: 2, ends: 1, dropped: 0 });
    const calls = prisma.$executeRawUnsafe.mock.calls;
    const update = calls.find((c: any[]) => String(c[0]).startsWith('UPDATE'));
    expect(update.slice(1)).toEqual([13, inv, 'proj-a']);
    expect(String(update[0])).toContain('project_id = $3');
    const insert = calls.find((c: any[]) => String(c[0]).startsWith('INSERT INTO function_logs'));
    // Values go as parameters, never into the SQL text.
    expect(String(insert[0])).not.toContain('boom');
    expect(insert).toContain('boom');
    expect(insert).toContain('log'); // unknown level normalised
    expect(insert.find((x: unknown) => typeof x === 'string' && x.startsWith('xxx')).length).toBeLessThan(100_000);
  });

  it('L3: idle CPU between calls is metered as compute, capped per event, and bad values are ignored', async () => {
    const { prisma, r } = setup();
    const usage = { recordCompute: jest.fn(async () => undefined) };
    const { config, flags } = gateDeps();
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const svc = new FunctionInvocationsService(prisma, gates, r.redis, usage as any);
    await svc.ingest({
      events: [
        { type: 'idle', project: 'proj-a', slug: 'hello', ts, cpuMs: 300.4 },
        { type: 'idle', project: 'proj-a', slug: 'hello', ts, cpuMs: 10_000_000 },
        { type: 'idle', project: 'proj-a', slug: 'hello', ts, cpuMs: -5 },
        { type: 'idle', project: 'proj-a', slug: 'hello', ts, cpuMs: 'x' },
        { type: 'idle', project: "bad'id", slug: 'hello', ts, cpuMs: 50 },
      ],
    });
    expect(usage.recordCompute.mock.calls).toEqual([['proj-a', 300], ['proj-a', 60_000]]);
  });

  it('refuses a body that is not an event list', async () => {
    const { svc } = setup();
    await expect(svc.ingest({})).rejects.toThrow(BadRequestException);
    await expect(svc.ingest({ events: new Array(5001).fill(null) })).rejects.toThrow(BadRequestException);
  });

  it('applies the daily line cap per project and counts what it drops', async () => {
    const { svc, r } = setup();
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const capKey = [...['fn:loglines:proj-a:']].join('');
    // Pretend the project already stored all but one line today.
    r.store.set(`${capKey}${day}`, LOG_LINES_PER_PROJECT_PER_DAY - 1);
    r.store.set(`${capKey}${new Date().toISOString().slice(0, 10)}`, LOG_LINES_PER_PROJECT_PER_DAY - 1);
    const out = await svc.ingest({
      events: [
        { type: 'log', project: 'proj-a', slug: 'h', ts, message: '1' },
        { type: 'log', project: 'proj-a', slug: 'h', ts, message: '2' },
        { type: 'log', project: 'proj-a', slug: 'h', ts, message: '3' },
        { type: 'log', project: 'proj-b', slug: 'h', ts, message: 'other project unaffected' },
      ],
    });
    expect(out.logs).toBe(2);
    expect(out.dropped).toBe(2);
    expect(await svc.dropped('proj-a')).toBe(2);
    expect(await svc.dropped('proj-b')).toBe(0);
  });
});

describe('FunctionsIngestController', () => {
  const body = { events: [] };
  const raw = Buffer.from(JSON.stringify(body));
  const path = '/api/internal/functions/ingest';
  function make(enabled = true) {
    const invocations = { ingest: jest.fn(async () => ({ logs: 0, ends: 0, dropped: 0 })) };
    const config = { get: (k: string) => ({ 'edgeFunctions.routerKey': KEY, 'edgeFunctions.enabled': enabled })[k] };
    return { invocations, ctl: new FunctionsIngestController(config as any, invocations as any) };
  }

  it('accepts a batch signed with the router key over the raw body', async () => {
    const { ctl, invocations } = make();
    const headers = signRequest(KEY, 'POST', path, sha256Hex(raw));
    await ctl.ingest({ originalUrl: path, headers, rawBody: raw, body });
    expect(invocations.ingest).toHaveBeenCalled();
  });

  it('refuses a wrong key, a swapped body, a stale signature, and everything while the server switch is off', async () => {
    const { ctl, invocations } = make();
    await expect(ctl.ingest({ originalUrl: path, headers: signRequest('other-key-0123456789', 'POST', path, sha256Hex(raw)), rawBody: raw, body })).rejects.toThrow(UnauthorizedException);
    await expect(ctl.ingest({ originalUrl: path, headers: signRequest(KEY, 'POST', path, sha256Hex(raw)), rawBody: Buffer.from('{"events":[1]}'), body })).rejects.toThrow(UnauthorizedException);
    await expect(ctl.ingest({ originalUrl: path, headers: signRequest(KEY, 'POST', path, sha256Hex(raw), Date.now() - 10 * 60_000), rawBody: raw, body })).rejects.toThrow(UnauthorizedException);
    await expect(ctl.ingest({ originalUrl: path, headers: {}, rawBody: raw, body })).rejects.toThrow(UnauthorizedException);
    const off = make(false);
    await expect(off.ctl.ingest({ originalUrl: path, headers: signRequest(KEY, 'POST', path, sha256Hex(raw)), rawBody: raw, body })).rejects.toThrow(UnauthorizedException);
    expect(invocations.ingest).not.toHaveBeenCalled();
  });
});

describe('FunctionsInsightsService', () => {
  function setup(closed: Partial<Record<'server' | 'kill_switch', boolean>> = {}) {
    const prisma = fakePrisma();
    prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hello', deletedAt: null });
    prisma.edgeFunctionVersion.rows.push({ id: 'v1', functionId: 'fn-a', projectId: 'proj-a', number: 1, sourceKey: 'proj-a/fn-a/v1.tar.gz', sourceSize: 10 });
    // jsonb_set on one key of Project.modules, as Postgres does it.
    prisma.$executeRawUnsafe = jest.fn(async (sql: string, key: string, json: string, id: string) => {
      expect(sql).toMatch(/^UPDATE "projects" SET "modules" = jsonb_set\(/);
      const row = prisma.project.rows.find((r: any) => r.id === id);
      if (row) row.modules = { ...(row.modules ?? {}), [key]: JSON.parse(json) };
      return row ? 1 : 0;
    });
    const { config, flags } = gateDeps(closed);
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const invocations = { list: jest.fn(async () => ({ items: [], nextBefore: null })), get: jest.fn(async () => null), logs: jest.fn(async () => ({ items: [], dropped: 0 })) };
    const storage = { getPlatformObject: jest.fn(async () => ({ stream: null })) };
    const svc = new FunctionsInsightsService(prisma, gates, storage as any, invocations as any, { current: async () => ({ invocationsMonth: 1, computeMsMonth: 2 }) } as any, { forProject: async () => PLAN_FUNCTION_LIMITS.pro } as any);
    return { prisma, svc, invocations, storage };
  }

  it('is a plain 404 while the server switch is off', async () => {
    const { svc } = setup({ server: true });
    await expect(svc.usage('proj-a', 'owner-a')).rejects.toThrow(NotFoundException);
  });

  it("another team's member reads nothing of this project", async () => {
    const { svc, invocations, storage } = setup();
    await expect(svc.list('proj-a', 'hello', {}, 'owner-b')).rejects.toThrow(ForbiddenException);
    await expect(svc.logs('proj-a', 'hello', {}, 'owner-b')).rejects.toThrow(ForbiddenException);
    await expect(svc.source('proj-a', 'hello', '1', 'owner-b')).rejects.toThrow(ForbiddenException);
    await expect(svc.egress('proj-a', 'owner-b')).rejects.toThrow(ForbiddenException);
    // Their own project does not hold this function: no cross-project lookup by slug.
    await expect(svc.source('proj-b', 'hello', '1', 'owner-b')).rejects.toThrow(NotFoundException);
    expect(invocations.list).not.toHaveBeenCalled();
    expect(storage.getPlatformObject).not.toHaveBeenCalled();
  });

  it('only a member who can manage credentials changes the egress list', async () => {
    const { svc, prisma } = setup();
    await expect(svc.setEgress('proj-a', { hosts: ['api.example.com'] }, 'member-a')).rejects.toThrow(ForbiddenException);
    expect(await svc.setEgress('proj-a', { hosts: ['api.example.com'] }, 'owner-a')).toEqual({ hosts: ['api.example.com'] });
    expect(prisma.project.rows[0].modules).toMatchObject({ edge_functions: true, [EGRESS_MODULE_KEY]: ['api.example.com'] });
    expect(await svc.egress('proj-a', 'member-a')).toEqual({ hosts: ['api.example.com'], tcp: { available: false, ports: [] } });
    // F12: a single statement that touches one key; the values travel as parameters.
    const call = prisma.$executeRawUnsafe.mock.calls.at(-1);
    expect(call.slice(1)).toEqual([EGRESS_MODULE_KEY, JSON.stringify(['api.example.com']), 'proj-a']);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('source download is bound to the function of this project', async () => {
    const { svc, storage } = setup();
    await svc.source('proj-a', 'hello', '1', 'owner-a');
    expect(storage.getPlatformObject).toHaveBeenCalledWith(expect.any(String), 'proj-a/fn-a/v1.tar.gz');
    await expect(svc.source('proj-a', 'hello', '2', 'owner-a')).rejects.toThrow(NotFoundException);
    await expect(svc.source('proj-a', 'hello', '../1', 'owner-a')).rejects.toThrow(NotFoundException);
  });
});

describe('path rewrite and body parsers for function calls', () => {
  it('routes every invoke form to /api/functions/v1 and keeps bodies away from the JSON parser', () => {
    for (const [inUrl, out, project] of [
      ['/functions/v1/hello?x=1', '/api/functions/v1/hello?x=1', undefined],
      ['/api/p/proj_1/functions/v1/hello/sub', '/api/functions/v1/hello/sub', 'proj_1'],
      ['/p/proj_1/functions/v1/hello', '/api/functions/v1/hello', 'proj_1'],
    ] as const) {
      const req: any = { url: inUrl, headers: {}, method: 'POST', setTimeout: () => undefined, on: () => undefined };
      rewriteSupabasePaths(req, { setTimeout: () => undefined, on: () => undefined } as any, () => undefined);
      expect(req.url).toBe(out);
      expect(req.headers['x-bf-project']).toBe(project);
      expect(isFunctionInvoke(req)).toBe(true);
      expect(isJsonBody({ ...req, headers: { 'content-type': 'application/json' } })).toBe(false);
    }
    expect(isFunctionInvoke({ url: '/api/functions/hello' })).toBe(false);
    expect(isJsonBody({ url: '/api/projects/x/functions', method: 'POST', headers: { 'content-type': 'application/json' } } as any)).toBe(true);
  });
});

describe('security review 2026-12-15', () => {
  function gateway(rows: Array<{ name: string; valueEnc: string }>, cfg: Record<string, unknown> = {}) {
    const prisma = { projectFunctionSecret: { findMany: jest.fn(async () => rows) } };
    const config = { get: (k: string) => ({ publicApiUrl: 'https://api.example.test', 'edgeFunctions.egressKey': EGRESS_TEST_KEY, 'edgeFunctions.egressProxyUrl': 'http://egress:3128', ...cfg })[k] };
    return new FunctionsGatewayService(prisma as any, config as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  }

  it('F2: a stored secret with a loader or runtime name never reaches the environment', async () => {
    process.env.DB_CRED_ENC_KEY = Buffer.alloc(32, 3).toString('base64');
    resetFieldCryptoKeyCacheForTests();
    const rows = ['LD_PRELOAD', 'GCONV_PATH', 'NODE_OPTIONS', 'HTTPS_PROXY', 'HOME', 'API_TOKEN'].map((name) => ({ name, valueEnc: encryptRequired('/tmp/x.so') }));
    const env = await gateway(rows).buildEnv('proj-a', 'hello', { id: 'proj-a', anonKey: 'a', serviceKey: 's', supabaseCompat: false, modules: {} } as any, rows, ['*']);
    expect(env.API_TOKEN).toBe('/tmp/x.so');
    for (const k of ['LD_PRELOAD', 'GCONV_PATH', 'NODE_OPTIONS', 'HOME']) expect(env[k]).toBeUndefined();
    // The proxy variables are the platform's own, never the secret's value.
    expect(env.HTTPS_PROXY).toMatch(/^http:\/\/proj-a:/);
  });

  it('F9: the egress grant in a function environment expires within a day and a half and renews with the digest', async () => {
    const svc = gateway([]);
    const env = await svc.buildEnv('proj-a', 'hello', { id: 'proj-a', anonKey: 'a', serviceKey: 's', supabaseCompat: false, modules: {} } as any, [], ['*']);
    const grant = verifyEgressToken(EGRESS_TEST_KEY, decodeURIComponent(new URL(env.HTTPS_PROXY).password));
    expect(grant?.x).toBeGreaterThan(Date.now() / 1000 + 12 * 3600 - 5);
    expect(grant!.x!).toBeLessThanOrEqual(Date.now() / 1000 + 36 * 3600);
    const p = { id: 'proj-a', anonKey: 'a', serviceKey: 's', supabaseCompat: false, modules: {} } as any;
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now');
    spy.mockReturnValue(now);
    const d1 = svc.envDigest('v1', p, [], ['*'], PLAN_FUNCTION_LIMITS.pro);
    spy.mockReturnValue(now + 13 * 3_600_000);
    const d2 = svc.envDigest('v1', p, [], ['*'], PLAN_FUNCTION_LIMITS.pro);
    spy.mockRestore();
    expect(d2).not.toBe(d1);
  });

  it('F11: every x-bf-* header is covered by the router signature', () => {
    const control = { 'x-bf-project': 'p1', 'x-bf-wall-clock-ms': '1000', 'content-type': 'application/json' };
    const signed = { ...control, ...signRequest(KEY, 'POST', '/v1/build', 'UNSIGNED-PAYLOAD', Date.now(), control) };
    expect(verifyRequest(KEY, 'POST', '/v1/build', signed).ok).toBe(true);
    // A changed or added control header breaks it; other headers do not matter.
    expect(verifyRequest(KEY, 'POST', '/v1/build', { ...signed, 'x-bf-project': 'p2' }).ok).toBe(false);
    expect(verifyRequest(KEY, 'POST', '/v1/build', { ...signed, 'x-bf-build-proxy': 'http://evil' }).ok).toBe(false);
    expect(verifyRequest(KEY, 'POST', '/v1/build', { ...signed, 'X-BF-Wall-Clock-Ms': '999999' } as any).ok).toBe(false);
    expect(verifyRequest(KEY, 'POST', '/v1/build', { ...signed, 'content-type': 'text/plain' }).ok).toBe(true);
  });

  it('F11: the router driver signs the headers it sends', async () => {
    const seen: any[] = [];
    const rt = new RouterFunctionRuntime({ url: 'http://router', key: KEY, fetchImpl: (async (_u: string, init: any) => (seen.push(init), new Response('ok'))) as any });
    await rt.invoke({ projectId: 'p1', slug: 's', subpath: '', search: '', method: 'GET', headers: { 'x-bf-version-id': 'v1', 'x-bf-env-digest': 'd' }, body: null, wallClockMs: 1234 } as any);
    const h = seen[0].headers;
    expect(verifyRequest(KEY, 'GET', '/v1/invoke/p1/s', h).ok).toBe(true);
    expect(verifyRequest(KEY, 'GET', '/v1/invoke/p1/s', { ...h, 'x-bf-wall-clock-ms': '400000' }).ok).toBe(false);
  });

  it("N4: calls and loads name the project's team for the router's per-team cap, signed", async () => {
    const seen: any[] = [];
    const rt = new RouterFunctionRuntime({ url: 'http://router', key: KEY, fetchImpl: (async (_u: string, init: any) => (seen.push(init), new Response('{}'))) as any });
    await rt.invoke({ projectId: 'p1', slug: 's', subpath: '', search: '', method: 'GET', headers: {}, body: null, wallClockMs: 1000, ownerId: 'team-1' } as any);
    await rt.load({ projectId: 'p1', slug: 's', versionId: 'v', envDigest: 'd', bundle: Buffer.from('x'), bundleSha256: 'h', env: {}, limits: {} as any, ownerId: 'team-1' });
    for (const init of seen) expect(init.headers['x-bf-owner']).toBe('team-1');
    expect(verifyRequest(KEY, 'GET', '/v1/invoke/p1/s', { ...seen[0].headers, 'x-bf-owner': 'team-2' }).ok).toBe(false);
    // An odd id is not sent at all.
    await rt.invoke({ projectId: 'p1', slug: 's', subpath: '', search: '', method: 'GET', headers: {}, body: null, wallClockMs: 1000, ownerId: '../x' } as any);
    expect(seen[2].headers['x-bf-owner']).toBeUndefined();
  });
});

describe('source review 2026-12-15 (hardening 2)', () => {
  /** A writable stand-in for the Express response. */
  function fakeRes() {
    const { Writable } = require('stream');
    const chunks: Buffer[] = [];
    const headers: Record<string, string> = {};
    const res: any = new Writable({
      write(c: Buffer, _e: string, cb: () => void) {
        chunks.push(Buffer.from(c));
        cb();
      },
    });
    res.statusCode = 200;
    res.status = (n: number) => ((res.statusCode = n), res);
    res.setHeader = (k: string, v: string) => (headers[k.toLowerCase()] = v);
    res.flushHeaders = () => undefined;
    const end = res.end.bind(res);
    res.end = (b?: any) => end(b);
    return { res, headers, body: () => Buffer.concat(chunks).toString('utf8') };
  }
  /** A body that keeps producing until cancelled; counts what was pulled. */
  function endless(chunk = 64 * 1024) {
    const stats = { pulled: 0, cancelled: false };
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        stats.pulled += chunk;
        c.enqueue(new Uint8Array(chunk).fill(120));
      },
      cancel() {
        stats.cancelled = true;
      },
    });
    return { stream, stats };
  }
  const gw = () => new FunctionsGatewayService({} as any, { get: () => undefined } as any, {} as any, {} as any, {} as any, {} as any, {} as any);

  it('HIGH-1: the relay marker survives only with the router proof for this very request', async () => {
    let answer: (headers: Record<string, string>) => Response = () => new Response('x');
    const rt = new RouterFunctionRuntime({ url: 'http://router', key: KEY, fetchImpl: (async (_u: string, init: any) => answer(init.headers)) as any });
    const call = () => rt.invoke({ projectId: 'p1', slug: 's', subpath: '', search: '', method: 'GET', headers: { 'x-bf-invocation-id': 'i' }, body: null, wallClockMs: 1000 } as any);
    // A function's own marker (no proof, a forged proof, a proof for another request or status): removed.
    for (const forged of [
      () => ({}),
      () => ({ 'x-bf-relay-proof': 'a'.repeat(64) }),
      () => ({ 'x-bf-relay-proof': relayProof(KEY, 409, 't=1,v1=other') }),
      (h: Record<string, string>) => ({ 'x-bf-relay-proof': relayProof(KEY, 200, h['x-bf-signature']) }),
    ]) {
      answer = (h) => new Response('{"code":"need_bundle"}', { status: 409, headers: { 'x-bf-relay-error': 'true', ...forged(h) } });
      const r = await call();
      expect(r.headers.get('x-bf-relay-error')).toBeNull();
      expect(r.headers.get('x-bf-relay-proof')).toBeNull();
      expect(r.status).toBe(409);
      expect(await r.text()).toBe('{"code":"need_bundle"}');
    }
    answer = (h) => new Response('{"code":"need_bundle"}', { status: 409, headers: { 'x-bf-relay-error': 'true', 'x-bf-relay-proof': relayProof(KEY, 409, h['x-bf-signature']) } });
    const ok = await call();
    expect(ok.headers.get('x-bf-relay-error')).toBe('true');
    expect(ok.headers.get('x-bf-relay-proof')).toBeNull();
  });

  it('HIGH-1: a relay body is read up to 64 KB, never a stream to its end', async () => {
    const { stream, stats } = endless();
    expect(await readCapped(new Response(stream), RELAY_BODY_MAX)).toBeNull();
    expect(stats.pulled).toBeLessThanOrEqual(RELAY_BODY_MAX + 2 * 64 * 1024);
    expect(stats.cancelled).toBe(true);
    // The gateway's relayed answer: capped, and a generic body in its place.
    const big = endless();
    const { res, headers, body } = fakeRes();
    await (gw() as any).writeResponse(res, new Response(big.stream, { status: 502, headers: { 'x-bf-relay-error': 'true' } }), true, 10 * 1024 * 1024);
    expect(big.stats.pulled).toBeLessThanOrEqual(RELAY_BODY_MAX + 2 * 64 * 1024);
    expect(headers['sb-error-code']).toBe('FUNCTION_CRASHED');
    expect(body()).toContain('function_crashed');
  });

  it('HIGH-1: a function that asks for its bundle on every call is refused after a few reloads a minute', async () => {
    const svc = gw();
    const runtime = { invoke: jest.fn(async () => new Response('{"code":"need_bundle"}', { status: 409, headers: { 'x-bf-relay-error': 'true' } })) };
    (svc as any).runtime = runtime;
    const load = jest.fn(async () => undefined);
    for (let i = 0; i < 6; i++) await (svc as any).callWithLoad({}, load, 'p1/s');
    await expect((svc as any).callWithLoad({}, load, 'p1/s')).rejects.toMatchObject({ status: 503, code: 'runtime_unavailable' });
    expect(load).toHaveBeenCalledTimes(6);
    // Another function is not affected.
    await (svc as any).callWithLoad({}, load, 'p1/other');
    expect(load).toHaveBeenCalledTimes(7);
  });

  it('MEDIUM-1: a build answer past the bundle limit is cut while it streams', async () => {
    const { stream, stats } = endless(1024 * 1024);
    const rt = new RouterFunctionRuntime({ url: 'http://router', key: KEY, fetchImpl: (async () => new Response(stream, { status: 200 })) as any });
    const out = await rt.build({ projectId: 'p1', functionId: 'f', slug: 's', versionId: 'v', versionNumber: 1, sourceSha256: 'x', entrypoint: 'index.ts', source: Buffer.from('x') } as any);
    expect(out.status).toBe('FAILED');
    expect(out.log).toMatch(/larger than the limit/);
    expect(stats.pulled).toBeLessThanOrEqual(BUILD_RESPONSE_MAX + 2 * 1024 * 1024);
    expect(stats.cancelled).toBe(true);
  });

  it('LOW-2: on the shared origin a function cannot set HSTS, Alt-Svc or a redirect to another origin', async () => {
    const send = async (h: Record<string, string>, shared = true) => {
      const { res, headers } = fakeRes();
      await (gw() as any).writeResponse(res, new Response('ok', { status: 302, headers: h }), shared, 1024);
      return headers;
    };
    const h = await send({ 'strict-transport-security': 'max-age=0', 'alt-svc': 'h3=":443"', location: 'https://evil.example', refresh: '0;url=https://evil', 'x-ok': '1' });
    expect(h['strict-transport-security']).toBeUndefined();
    expect(h['alt-svc']).toBeUndefined();
    expect(h.location).toBeUndefined();
    expect(h.refresh).toBeUndefined();
    expect(h['x-ok']).toBe('1');
    for (const bad of ['//evil.example', '/\\evil.example', 'javascript:alert(1)']) expect((await send({ location: bad })).location).toBeUndefined();
    expect((await send({ location: '/functions/v1/next?x=1' })).location).toBe('/functions/v1/next?x=1');
    // On the customer's own domain they are the customer's to send.
    expect((await send({ location: 'https://elsewhere.example', 'strict-transport-security': 'max-age=1' }, false)).location).toBe('https://elsewhere.example');
  });

  it('LOW-3: the host given to the function is the one the API was reached on, not a client header', () => {
    const out = (gw() as any).forwardHeaders({ headers: { host: 'api.example.test', 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'http' }, protocol: 'https', ip: '1.2.3.4' }, true, 'i', 'v', 'd');
    expect(out['x-bf-forwarded-host']).toBe('api.example.test');
    expect(out['x-bf-forwarded-proto']).toBe('https');
    expect(out['x-forwarded-host']).toBeUndefined();
  });

  it('pool fill: without the plan feature a call never reaches the runtime, a scheduled run neither', async () => {
    const prisma = fakePrisma({ planFeatures: {} });
    prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hello', deletedAt: null, enabled: true, activeVersionId: 'v1', authMode: 'public' });
    const { config, flags } = gateDeps();
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const runtime = { kind: 'router', available: () => true, build: jest.fn(), load: jest.fn(), invoke: jest.fn(async () => new Response('ok')) };
    const svc = new FunctionsGatewayService(prisma, { get: () => undefined } as any, gates, {} as any, { forProject: async () => PLAN_FUNCTION_LIMITS.pro } as any, {} as any, runtime as any);
    const { res, headers, body } = fakeRes();
    await svc.handle({ method: 'GET', url: '/functions/v1/hello', headers: { 'x-bf-project': 'proj-a', host: 'api.example.test' } }, res, 'hello', '');
    expect(res.statusCode).toBe(403);
    expect(headers['sb-error-code']).toBe('FUNCTIONS_DISABLED');
    expect(body()).toContain('plan');
    expect((await svc.invokeScheduled('proj-a', 'fn-a', null)).status).toBe('skipped');
    expect(runtime.invoke).not.toHaveBeenCalled();
    expect(runtime.load).not.toHaveBeenCalled();
  });

  it("pool fill: calls, loads and builds name the team's account for the router's per-account cap, signed", async () => {
    const seen: any[] = [];
    const rt = new RouterFunctionRuntime({ url: 'http://router', key: KEY, fetchImpl: (async (_u: string, init: any) => (seen.push(init), new Response('{}'))) as any });
    await rt.invoke({ projectId: 'p1', slug: 's', subpath: '', search: '', method: 'GET', headers: {}, body: null, wallClockMs: 1000, ownerId: 'team-1', accountId: 'user-1' } as any);
    await rt.load({ projectId: 'p1', slug: 's', versionId: 'v', envDigest: 'd', bundle: Buffer.from('x'), bundleSha256: 'h', env: {}, limits: {} as any, ownerId: 'team-1', accountId: 'user-1' });
    await rt.build({ projectId: 'p1', functionId: 'f', slug: 's', versionId: 'v', versionNumber: 1, sourceSha256: 'x', entrypoint: 'index.ts', source: Buffer.from('x'), ownerId: 'team-1', accountId: 'user-1' } as any);
    for (const init of seen) expect(init.headers['x-bf-account']).toBe('user-1');
    expect(verifyRequest(KEY, 'GET', '/v1/invoke/p1/s', { ...seen[0].headers, 'x-bf-account': 'user-2' }).ok).toBe(false);
  });

  it('the gateway reads the account (first team owner) with the project', async () => {
    const prisma = { project: { findUnique: jest.fn(async () => ({ id: 'proj-a', teamId: 'team-a', team: { members: [{ userId: 'owner-a' }] } })) }, projectFunctionSecret: { findMany: jest.fn(async () => []) } };
    const svc = new FunctionsGatewayService(prisma as any, { get: () => undefined } as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const { project } = await (svc as any).projectState('proj-a');
    expect(project.accountId).toBe('owner-a');
    expect((prisma.project.findUnique.mock.calls[0] as any)[0].select.team.select.members.where).toEqual({ role: 'OWNER' });
  });

  it('LOW: reload counters of quiet functions are pruned, never cleared wholesale (the limit holds)', async () => {
    const svc = gw();
    (svc as any).runtime = { invoke: jest.fn(async () => new Response('{"code":"need_bundle"}', { status: 409, headers: { 'x-bf-relay-error': 'true' } })) };
    const load = jest.fn(async () => undefined);
    for (let i = 0; i < 6; i++) await (svc as any).callWithLoad({}, load, 'hot');
    const old = Date.now() - 120_000;
    for (let i = 0; i < 1200; i++) (svc as any).reloads.set(`cold-${i}`, [old]);
    await (svc as any).callWithLoad({}, load, 'new');
    expect((svc as any).reloads.size).toBeLessThan(10);
    await expect((svc as any).callWithLoad({}, load, 'hot')).rejects.toMatchObject({ status: 503 });
  });

  it("LOW-4: the plan's response cap holds: a declared size past it is refused, a stream past it is cut", async () => {
    const { res } = fakeRes();
    await expect((gw() as any).writeResponse(res, new Response('x'.repeat(2048), { headers: { 'content-length': '2048' } }), true, 1024)).rejects.toMatchObject({ code: 'response_too_large' });
    const { stream, stats } = endless(1024);
    const cut = fakeRes();
    await (gw() as any).writeResponse(cut.res, new Response(stream), true, 8 * 1024);
    expect(cut.res.destroyed).toBe(true);
    expect(cut.body().length).toBeLessThanOrEqual(9 * 1024);
    expect(stats.pulled).toBeLessThan(64 * 1024);
    expect(cut.res.__bfTooLarge).toBe(8 * 1024);
  });

  it('#613: the length the runtime passes as x-bf-body-length refuses an oversized answer before anything is sent, with the function\'s own CORS answer', async () => {
    const { res, headers } = fakeRes();
    res.removeHeader = (k: string) => delete headers[k.toLowerCase()];
    const cors = { mode: 'custom', origins: ['https://app.example.test'] } as any;
    await expect(
      (gw() as any).writeResponse(res, new Response('x', { headers: { 'x-bf-body-length': '4096' } }), true, 1024, cors, 'https://app.example.test'),
    ).rejects.toMatchObject({ code: 'response_too_large', status: 502 });
    expect(headers['access-control-allow-origin']).toBe('https://app.example.test');
    expect(res.statusCode).toBe(200); // nothing written: the gateway's catch sends the 502
  });
});
