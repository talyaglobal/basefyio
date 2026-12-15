/**
 * Stage 10: the Functions canary probe, the orphan sweep, the sandbox unload on project and team delete, the
 * router calls behind them, and the Prometheus series of the gateway.
 */
import { createHash } from 'crypto';
import { FunctionsProbeService, FUNCTIONS_PROBE_ALERT, probeConfig } from './functions-probe.service';
import { FunctionsOrphanSweepService, ORPHAN_SWEEP_BATCH } from './functions-orphan-sweep.service';
import { EdgeFunctionsCleanupService } from './edge-functions-cleanup.service';
import { RouterFunctionRuntime } from './router-function-runtime';
import { recordColdStart, recordFunctionCall, recordRelayError } from './functions-metrics';
import { MetricsService } from '../health/metrics.service';
import { verifyRequest } from '../../common/net/fn-wire';
import { fakePrisma } from './edge-functions.fakespec';

const KEY = 'sb_secret_probe_key_0123456789abcdef';

function probeSetup(opts: { env?: Record<string, string>; open?: boolean; answers?: Array<Response | Error> } = {}) {
  const env: Record<string, string> = opts.env ?? { FUNCTIONS_PROBE_PROJECT_ID: 'proj-canary', FUNCTIONS_PROBE_FUNCTION: 'hello', FUNCTIONS_PROBE_KEY: KEY };
  const config = { get: (k: string) => (k === 'publicApiUrl' ? 'https://api.example.com' : env[k]) };
  const gates = { evaluate: jest.fn(async () => ({ available: opts.open !== false, blockedBy: opts.open === false ? 'server' : null })) };
  const raised: any[] = [];
  const alerts = { raise: jest.fn(async (a: any) => void raised.push(a)), resolve: jest.fn(async () => ({ resolved: 1 })) };
  const metrics = new MetricsService();
  const svc = new FunctionsProbeService(config as any, gates as any, alerts as any, metrics);
  const answers = opts.answers ?? [new Response('ok', { status: 200 })];
  let i = 0;
  const calls: Array<{ url: string; init: any }> = [];
  svc.fetchImpl = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    const a = answers[Math.min(i++, answers.length - 1)];
    if (a instanceof Error) throw a;
    return a.clone();
  }) as any;
  return { svc, gates, alerts, raised, calls, metrics };
}

const relay = (status: number, code: string) =>
  new Response(JSON.stringify({ code }), { status, headers: { 'x-bf-relay-error': 'true', 'sb-error-code': code.toUpperCase() } });

describe('FunctionsProbeService', () => {
  it('is a no-op without its three settings, and with malformed ones', async () => {
    for (const env of [{}, { FUNCTIONS_PROBE_PROJECT_ID: 'p', FUNCTIONS_PROBE_FUNCTION: 'hello' }, { FUNCTIONS_PROBE_PROJECT_ID: 'p/../x', FUNCTIONS_PROBE_FUNCTION: 'hello', FUNCTIONS_PROBE_KEY: KEY }]) {
      const { svc, calls, gates } = probeSetup({ env: env as any });
      await expect(svc.run()).resolves.toBe('skipped');
      expect(calls).toHaveLength(0);
      expect(gates.evaluate).not.toHaveBeenCalled();
    }
  });

  it('is a no-op while a Functions gate is closed for the canary project', async () => {
    const { svc, calls, alerts } = probeSetup({ open: false, answers: [new Error('down')] });
    await svc.run();
    await svc.run();
    expect(calls).toHaveLength(0);
    expect(alerts.raise).not.toHaveBeenCalled();
  });

  it('calls the canary through the public path with the key only in the apikey header', async () => {
    const { svc, calls } = probeSetup();
    await expect(svc.run()).resolves.toBeNull();
    expect(calls[0].url).toBe('https://api.example.com/api/p/proj-canary/functions/v1/hello');
    expect(calls[0].init.headers.apikey).toBe(KEY);
    expect(calls[0].url).not.toContain(KEY);
  });

  it('raises functions_probe_failed after two failing runs, never with the key, and clears it on success', async () => {
    const { svc, raised, alerts, metrics } = probeSetup({ answers: [new Response('ok'), relay(503, 'runtime_unavailable'), new Error(`connect ECONNREFUSED apikey=${KEY}`), new Response('ok')] });
    await svc.run(); // passes: clears whatever an earlier process left
    expect(alerts.resolve).toHaveBeenCalledTimes(1);
    await expect(svc.run()).resolves.toBe('HTTP 503 (runtime_unavailable)');
    expect(raised).toHaveLength(0);
    await expect(svc.run()).resolves.toBe('the gateway could not be reached');
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ kind: FUNCTIONS_PROBE_ALERT, severity: 'critical' });
    expect(JSON.stringify(raised[0])).not.toContain(KEY);
    expect(metrics.render()).toContain('basefyio_functions_probe_ok 0');
    await svc.run();
    expect(alerts.resolve).toHaveBeenCalledTimes(2);
    expect(alerts.resolve).toHaveBeenLastCalledWith(FUNCTIONS_PROBE_ALERT);
    expect(metrics.render()).toContain('basefyio_functions_probe_ok 1');
    expect(metrics.render()).not.toContain(KEY);
  });

  it('a single failure between passes does not alert; a function answer that is not 2xx fails', async () => {
    const { svc, raised } = probeSetup({ answers: [new Response('x', { status: 500 }), new Response('ok'), new Response('x', { status: 500 })] });
    await expect(svc.run()).resolves.toBe('HTTP 500');
    await svc.run();
    await svc.run();
    expect(raised).toHaveLength(0);
  });

  it('probeConfig takes FUNCTIONS_PROBE_URL over the public API URL and keeps only its origin', () => {
    expect(probeConfig({ FUNCTIONS_PROBE_PROJECT_ID: 'p1', FUNCTIONS_PROBE_FUNCTION: 'hello', FUNCTIONS_PROBE_KEY: 'k', FUNCTIONS_PROBE_URL: 'http://localhost:4000/api' }, 'https://api.x')).toMatchObject({
      origin: 'http://localhost:4000',
    });
    expect(probeConfig({ FUNCTIONS_PROBE_PROJECT_ID: 'p1', FUNCTIONS_PROBE_FUNCTION: 'hello', FUNCTIONS_PROBE_KEY: 'k' }, 'not a url')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------- orphan sweep

function sweepSetup(opts: { enabled?: boolean; orphanRows?: string[]; held?: string[]; projects?: Array<{ id: string; status: string; modules: unknown }> } = {}) {
  const prisma: any = {
    $queryRaw: jest.fn(async () => (opts.orphanRows ?? []).map((project_id) => ({ project_id }))),
    project: { findMany: jest.fn(async ({ where }: any) => (opts.projects ?? []).filter((p) => where.id.in.includes(p.id))) },
  };
  const gates = { serverEnabled: () => opts.enabled !== false };
  const cleanup = { removeProjectData: jest.fn(async (id: string) => (id === 'broken' ? Promise.reject(new Error('storage down')) : { functions: 1 })) };
  const runtime = { kind: 'router', available: () => true, build: jest.fn(), listProjects: jest.fn(async () => opts.held ?? []), unload: jest.fn(async () => undefined) };
  return { svc: new FunctionsOrphanSweepService(prisma, gates as any, cleanup as any, runtime as any), prisma, cleanup, runtime };
}

describe('FunctionsOrphanSweepService', () => {
  it('does nothing while the server gate is off', async () => {
    const { svc, prisma, runtime } = sweepSetup({ enabled: false, orphanRows: ['gone'], held: ['gone'] });
    await expect(svc.run()).resolves.toEqual({ rows: [], pods: [] });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(runtime.listProjects).not.toHaveBeenCalled();
  });

  it('cleans the Functions data of projects that no longer exist; one failure does not stop the rest', async () => {
    const { svc, cleanup } = sweepSetup({ orphanRows: ['gone-1', 'broken', 'gone-2'] });
    const out = await svc.run();
    expect(out.rows).toEqual(['gone-1', 'gone-2']);
    expect(cleanup.removeProjectData).toHaveBeenCalledTimes(3);
  });

  it('the orphan query only reads the four Functions tables against projects, in bounded batches', async () => {
    const { svc, prisma } = sweepSetup();
    await svc.run();
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
    const sql = strings.join('?');
    for (const t of ['edge_functions', 'edge_function_versions', 'project_function_secrets', 'edge_function_schedules']) expect(sql).toContain(t);
    expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM projects p WHERE p\.id = t\.project_id\)/);
    expect(values).toEqual([ORPHAN_SWEEP_BATCH]);
  });

  it('unloads pods of missing, deleted or switched-off projects and keeps the live ones', async () => {
    const { svc, runtime } = sweepSetup({
      held: ['live', 'missing', 'trashed', 'switched-off'],
      projects: [
        { id: 'live', status: 'ACTIVE', modules: { edge_functions: true } },
        { id: 'trashed', status: 'DELETED', modules: { edge_functions: true } },
        { id: 'switched-off', status: 'ACTIVE', modules: {} },
      ],
    });
    const out = await svc.run();
    expect(out.pods.sort()).toEqual(['missing', 'switched-off', 'trashed']);
    expect(runtime.unload).not.toHaveBeenCalledWith('live');
  });

  it('a runtime without a project list (no router) only sweeps rows', async () => {
    const { svc, runtime } = sweepSetup({ held: ['x'] });
    delete (runtime as any).listProjects;
    await expect(svc.run()).resolves.toEqual({ rows: [], pods: [] });
  });
});

// ---------------------------------------------------------------------------------------------- unload on delete

describe('EdgeFunctionsCleanupService unloads the sandbox', () => {
  const storage = { listPlatformObjects: jest.fn(async () => []), removePlatformObject: jest.fn(async () => undefined) };

  it('unloads at the router for a project with functions, and a router failure does not hold up the delete', async () => {
    const prisma = fakePrisma();
    prisma.edgeFunction.rows.push({ id: 'f1', projectId: 'proj-a', slug: 'hello' });
    const runtime = { unload: jest.fn(async () => { throw new Error('router down'); }) };
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any, undefined, runtime as any);
    await expect(svc.removeProjectData('proj-a')).resolves.toMatchObject({ functions: 1 });
    expect(runtime.unload).toHaveBeenCalledWith('proj-a');
  });

  it('never calls the router for a project without functions (gates off: project delete unchanged)', async () => {
    const prisma = fakePrisma();
    prisma.projectFunctionSecret.rows.push({ id: 's', projectId: 'proj-b', name: 'A', valueEnc: 'e', digest: 'd' });
    const runtime = { unload: jest.fn(async () => undefined) };
    const svc = new EdgeFunctionsCleanupService(prisma, storage as any, undefined, runtime as any);
    await svc.removeProjectData('proj-b');
    await svc.removeProjectData('proj-none');
    expect(runtime.unload).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------- router calls

describe('RouterFunctionRuntime unload and listProjects', () => {
  const ROUTER_KEY = 'r'.repeat(32);
  function runtime(answer: Response) {
    const seen: Array<{ url: string; init: any }> = [];
    const rt = new RouterFunctionRuntime({
      url: 'http://fn-router:8080',
      key: ROUTER_KEY,
      fetchImpl: (async (url: any, init: any) => {
        seen.push({ url: String(url), init });
        return answer;
      }) as any,
    });
    return { rt, seen };
  }

  it('DELETE /v1/fn/<project> is signed over an empty body', async () => {
    const { rt, seen } = runtime(new Response('{"unloaded":true}', { status: 200 }));
    await rt.unload('proj-a');
    expect(seen[0].url).toBe('http://fn-router:8080/v1/fn/proj-a');
    expect(seen[0].init.method).toBe('DELETE');
    const v = verifyRequest(ROUTER_KEY, 'DELETE', '/v1/fn/proj-a', seen[0].init.headers);
    expect(v.ok).toBe(true);
    expect(v.ok && v.bodyHash).toBe(createHash('sha256').update(Buffer.alloc(0)).digest('hex'));
  });

  it('unload refuses a malformed id and throws on a router error', async () => {
    await expect(runtime(new Response('', { status: 200 })).rt.unload('../x')).rejects.toThrow('invalid project id');
    await expect(runtime(new Response('', { status: 500 })).rt.unload('proj-a')).rejects.toThrow('500');
  });

  it('GET /v1/projects returns only well-formed ids', async () => {
    const { rt, seen } = runtime(new Response(JSON.stringify({ projects: ['p1', '../evil', 7, 'p2'] }), { status: 200 }));
    await expect(rt.listProjects()).resolves.toEqual(['p1', 'p2']);
    expect(verifyRequest(ROUTER_KEY, 'GET', '/v1/projects', seen[0].init.headers).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------- metrics

describe('Functions Prometheus series', () => {
  it('render calls, durations, relay codes, cold starts and capacity refusals with fixed labels', () => {
    const m = new MetricsService();
    recordFunctionCall(m, 'http', 'ok', 120);
    recordFunctionCall(m, 'cron', 'timeout', 151_000);
    recordFunctionCall(m, 'http', 'whatever', 5);
    recordRelayError(m, 429, 'team_capacity');
    recordRelayError(m, 503, 'runtime_unavailable');
    recordRelayError(m, 429, 'quota_exceeded');
    recordRelayError(m, 400, 'a-code-from-function-code');
    recordColdStart(m, 'http');
    const t = m.render();
    expect(t).toContain('basefyio_functions_calls_total{trigger="http",status="ok"} 1');
    expect(t).toContain('basefyio_functions_calls_total{trigger="http",status="other"} 1');
    expect(t).toContain('basefyio_functions_call_duration_seconds_bucket{trigger="http",status="ok",le="0.25"} 1');
    expect(t).toContain('basefyio_functions_call_duration_seconds_bucket{trigger="cron",status="timeout",le="150"} 0');
    expect(t).toContain('basefyio_functions_call_duration_seconds_bucket{trigger="cron",status="timeout",le="+Inf"} 1');
    expect(t).toContain('# TYPE basefyio_functions_call_duration_seconds histogram');
    expect(t).toContain('basefyio_functions_relay_errors_total{code="other"} 1');
    expect(t).toContain('basefyio_functions_capacity_refusals_total{status="429",code="team_capacity"} 1');
    expect(t).toContain('basefyio_functions_capacity_refusals_total{status="503",code="runtime_unavailable"} 1');
    expect(t).not.toMatch(/capacity_refusals_total\{status="429",code="quota_exceeded"\}/);
    expect(t).toContain('basefyio_functions_cold_starts_total{trigger="http"} 1');
  });

  it('nothing is rendered for Functions while no call happened (gates off)', () => {
    expect(new MetricsService().render()).not.toContain('basefyio_functions_');
  });
});
