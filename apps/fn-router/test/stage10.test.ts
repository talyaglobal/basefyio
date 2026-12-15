// Stage 10: router metrics, the project list the API's orphan sweep reads, unload of build pods, sandbox max age.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRouter } from '../src/router.ts';
import { KubernetesDriver, type Pod } from '../src/k8s-driver.ts';
import { RouterMetrics } from '../src/metrics.ts';
import { createHash } from 'node:crypto';
import { sha256Hex, signRequest, UNSIGNED_PAYLOAD } from '../src/fn-wire.ts';

/** The driver's own image label for image 'img' (pods of another image are recycled by a different rule). */
const IMG = createHash('sha256').update('img').digest('hex').slice(0, 12);

const KEY = 'k'.repeat(32);
const TOKEN = 'runtime-token-for-tests-0123456789';
const PROJECT = 'proj-secret-name-1';

// ------------------------------------------------------------------ router with the static driver

let runtime: http.Server;
let router: http.Server;
let url = '';
const metrics = new RouterMetrics();
const METRICS_TOKEN = 'metrics-token-123456';

before(async () => {
  runtime = http.createServer((req, res) => {
    if (req.url?.startsWith(`/v1/invoke/${PROJECT}/cold`)) {
      res.writeHead(200, { 'x-bf-cold-start': '1', 'content-type': 'text/plain' });
      return res.end('ok');
    }
    if (req.url?.startsWith(`/v1/invoke/${PROJECT}/warm`)) {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('ok');
    }
    res.writeHead(200).end('{}');
  });
  await new Promise<void>((r) => runtime.listen(0, '127.0.0.1', r));
  router = createRouter({ key: KEY, runtimeUrls: [`http://127.0.0.1:${(runtime.address() as AddressInfo).port}`], runtimeToken: TOKEN, log: () => undefined, metrics, metricsToken: METRICS_TOKEN });
  await new Promise<void>((r) => router.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(router.address() as AddressInfo).port}`;
});

after(() => {
  router.closeAllConnections();
  router.close();
  runtime.close();
});

function signed(method: string, path: string, body: Buffer | null, extra: Record<string, string> = {}) {
  const headers = { ...extra, ...signRequest(KEY, method, path, body ? sha256Hex(body) : UNSIGNED_PAYLOAD, Date.now(), extra) };
  return fetch(`${url}${path}`, { method, headers, body: body && method !== 'GET' ? body : undefined });
}

test('GET /metrics counts calls, cold starts, durations and relay codes, never a project id', async () => {
  for (const slug of ['cold', 'warm', 'warm']) {
    const r = await signed('GET', `/v1/invoke/${PROJECT}/${slug}`, null, { 'x-bf-wall-clock-ms': '5000' });
    assert.equal(r.status, 200);
    await r.text();
  }
  const denied = await fetch(`${url}/v1/invoke/${PROJECT}/warm`);
  assert.equal(denied.status, 401);
  await denied.text();
  await new Promise((r) => setTimeout(r, 50)); // close events
  const m = await fetch(`${url}/metrics`, { headers: { authorization: `Bearer ${METRICS_TOKEN}` } });
  assert.equal(m.status, 200);
  const text = await m.text();
  assert.match(text, /basefyio_fn_router_calls_total\{status_class="2xx"\} 3/);
  assert.match(text, /basefyio_fn_router_cold_starts_total 1/);
  assert.match(text, /basefyio_fn_router_call_duration_seconds_count\{status_class="2xx"\} 3/);
  assert.match(text, /basefyio_fn_router_relay_errors_total\{code="unauthorized"\} 1/);
  assert.doesNotMatch(text, new RegExp(PROJECT));
  assert.doesNotMatch(text, /basefyio_fn_router_pods/, 'the static driver has no pod count');
});

test('GET /metrics is closed without a configured token, and needs the bearer token with one', async () => {
  const closed = createRouter({ key: KEY, runtimeUrls: ['http://127.0.0.1:1'], runtimeToken: TOKEN, log: () => undefined });
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
  try {
    assert.equal((await fetch(`http://127.0.0.1:${(closed.address() as AddressInfo).port}/metrics`)).status, 404);
  } finally {
    closed.closeAllConnections();
    closed.close();
  }
  const s = createRouter({ key: KEY, runtimeUrls: ['http://127.0.0.1:1'], runtimeToken: TOKEN, log: () => undefined, metricsToken: 'metrics-token-123456' });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const u = `http://127.0.0.1:${(s.address() as AddressInfo).port}/metrics`;
  try {
    assert.equal((await fetch(u)).status, 401);
    assert.equal((await fetch(u, { headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await fetch(u, { headers: { authorization: 'Bearer metrics-token-123456' } })).status, 200);
  } finally {
    s.closeAllConnections();
    s.close();
  }
});

test('GET /v1/projects is signed; the static driver holds no pods of its own', async () => {
  const r = await signed('GET', '/v1/projects', Buffer.alloc(0));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { projects: [] });
  const unsigned = await fetch(`${url}/v1/projects`);
  assert.equal(unsigned.status, 401);
  await unsigned.text();
});

test('capacity refusals are counted apart from other relay answers', () => {
  const m = new RouterMetrics();
  m.relay(429, 'team_capacity', true);
  m.relay(503, 'runtime_unavailable', true);
  m.relay(503, 'runtime_unavailable', false);
  m.relay(400, 'some_new_code');
  const t = m.render({ sandbox: 2, build: 1 });
  assert.match(t, /basefyio_fn_router_capacity_refusals_total\{status="429"\} 1/);
  assert.match(t, /basefyio_fn_router_capacity_refusals_total\{status="503"\} 1/);
  assert.match(t, /basefyio_fn_router_relay_errors_total\{code="runtime_unavailable"\} 2/);
  assert.match(t, /basefyio_fn_router_relay_errors_total\{code="other"\} 1/);
  assert.match(t, /basefyio_fn_router_pods\{role="sandbox"\} 2/);
  assert.match(t, /basefyio_fn_router_pods\{role="build"\} 1/);
});

// ------------------------------------------------------------------ kubernetes driver against a fake API (no runtimes)

function fakeKube(pods: Map<string, Pod>) {
  const deleted: string[] = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://kube');
    const m = /^\/api\/v1\/namespaces\/ns\/pods(?:\/([^/]+))?$/.exec(u.pathname);
    if (!m) return res.writeHead(404).end('{}');
    if (req.method === 'GET' && !m[1]) {
      const sel = (u.searchParams.get('labelSelector') ?? '').split(',').filter(Boolean).map((kv) => kv.split('='));
      const items = [...pods.values()].filter((p) => sel.every(([k, v]) => p.metadata.labels?.[k] === v));
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ items }));
    }
    if (req.method === 'DELETE' && m[1]) {
      deleted.push(m[1]);
      pods.delete(m[1]);
      return res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    }
    res.writeHead(405).end('{}');
  });
  return { server, deleted };
}

const pod = (name: string, role: 'sandbox' | 'build', project: string, created: number, extra: Record<string, string> = {}, annotations: Record<string, string> = {}): Pod => ({
  metadata: {
    name,
    labels: { 'app.kubernetes.io/part-of': 'basefyio-functions', 'basefyio.com/role': role, ...extra },
    annotations: { 'basefyio.com/project': project, ...annotations },
    creationTimestamp: new Date(created).toISOString(),
  },
  status: { phase: 'Running' },
});

async function withDriver(pods: Map<string, Pod>, fn: (d: KubernetesDriver, deleted: string[]) => Promise<void>, opts: Partial<ConstructorParameters<typeof KubernetesDriver>[0]> = {}) {
  const { server, deleted } = fakeKube(pods);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const d = new KubernetesDriver({
    apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    namespace: 'ns',
    image: 'img',
    master: TOKEN,
    logSinkUrl: 'http://127.0.0.1:1/v1/ingest',
    token: () => 'sa-token',
    unsafeForTests: true,
    sweepIntervalMs: 0,
    log: () => undefined,
    ...opts,
  } as any);
  try {
    await fn(d, deleted);
  } finally {
    await d.close();
    server.closeAllConnections();
    server.close();
  }
}

test('unload deletes the project sandbox and its build pods, nothing of other projects', async () => {
  const now = Date.now();
  const h = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 40);
  const pods = new Map<string, Pod>([
    ['fn-p-a', pod('fn-p-a', 'sandbox', 'proj-a', now, { 'basefyio.com/project-hash': h('proj-a') })],
    ['fn-b-a', pod('fn-b-a', 'build', 'proj-a', now, { 'basefyio.com/project-hash': h('proj-a') })],
    ['fn-p-b', pod('fn-p-b', 'sandbox', 'proj-b', now, { 'basefyio.com/project-hash': h('proj-b') })],
  ]);
  await withDriver(pods, async (d, deleted) => {
    assert.deepEqual(await d.projects(), ['proj-a', 'proj-b']);
    assert.equal(await d.unload('proj-a'), null);
    assert.deepEqual(deleted.sort(), ['fn-b-a', 'fn-p-a']);
    assert.deepEqual(await d.projects(), ['proj-b']);
  });
});

test('the sweep recycles a sandbox past its maximum age once quiet, keeps a busy or young one, and counts pods', async () => {
  const now = Date.now();
  const day = 24 * 3_600_000;
  const pods = new Map<string, Pod>([
    // Old and quiet (last use 5 minutes ago on another replica): recycled.
    ['fn-p-old', pod('fn-p-old', 'sandbox', 'proj-old', now - day - 60_000, { 'basefyio.com/image-hash': IMG }, { 'basefyio.com/in-use-until': new Date(now - 5 * 60_000).toISOString() })],
    // Old but in a call on another replica (in-use-until ahead): kept.
    ['fn-p-busy', pod('fn-p-busy', 'sandbox', 'proj-busy', now - day - 60_000, { 'basefyio.com/image-hash': IMG }, { 'basefyio.com/in-use-until': new Date(now + 60_000).toISOString() })],
    // Young: kept.
    ['fn-p-young', pod('fn-p-young', 'sandbox', 'proj-young', now - 60_000, { 'basefyio.com/image-hash': IMG }, { 'basefyio.com/in-use-until': new Date(now + 60_000).toISOString() })],
    ['fn-b-new', pod('fn-b-new', 'build', 'proj-young', now - 1_000)],
  ]);
  await withDriver(
    pods,
    async (d) => {
      assert.equal(d.stats(), null);
      const gone = await d.sweep(now);
      assert.deepEqual(gone, ['fn-p-old']);
      assert.deepEqual(d.stats(), { sandbox: 2, build: 1 });
    },
    { idleMs: 10 * day },
  );
});

test('sandboxMaxAgeMs 0 never recycles by age', async () => {
  const now = Date.now();
  const pods = new Map<string, Pod>([['fn-p-old', pod('fn-p-old', 'sandbox', 'proj-old', now - 30 * 24 * 3_600_000, { 'basefyio.com/image-hash': IMG }, { 'basefyio.com/in-use-until': new Date(now - 5 * 60_000).toISOString() })]]);
  await withDriver(pods, async (d) => assert.deepEqual(await d.sweep(now), []), { idleMs: 365 * 24 * 3_600_000, sandboxMaxAgeMs: 0 });
});
