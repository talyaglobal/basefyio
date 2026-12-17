/**
 * Kubernetes driver against a fake API server whose "pods" are real deno supervisors (apps/fn-runtime) started with
 * the environment of the pod spec. Checks the pod spec, per-project pods and tokens, build pods that end with the
 * build, unload, the idle sweep, recycling on a new image and eviction at the pod quota. Needs `deno` for the
 * end-to-end part; the pod spec checks always run.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRouter } from '../src/router.ts';
import { CapacityError, KubernetesDriver, podManifest, type Pod } from '../src/k8s-driver.ts';
import { projectRuntimeToken, sha256Hex, signRequest, UNSIGNED_PAYLOAD } from '../src/fn-wire.ts';

const hasDeno = spawnSync('deno', ['--version']).status === 0;
const KEY = 'k'.repeat(32);
const MASTER = 'master-runtime-token-0123456789';
const NS = 'basefyio-fn-sandbox';

// ------------------------------------------------------------------ pod spec

test('the pod spec carries every isolation setting', () => {
  const p = podManifest(
    {
      namespace: NS,
      image: 'ghcr.io/x/fn-runtime@sha256:abc',
      runtimeClassName: 'gvisor-fn',
      nodeSelector: { 'basefyio.com/fn': 'true' },
      tolerations: [{ key: 'basefyio.com/fn', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
      env: { FN_SCRATCH_MB: '64', FN_RUNTIME_TOKEN: 'must-be-overridden', FN_PROJECT: 'other' },
      logSinkUrl: 'http://fn-router.basefyio-fn.svc:8080/v1/ingest',
    },
    'sandbox',
    'fn-p-x',
    'proj-1',
    projectRuntimeToken(MASTER, 'proj-1'),
    { cpu: '500m', memory: '512Mi', scratch: '1Gi' },
  );
  const spec = p.spec as any;
  assert.equal(spec.runtimeClassName, 'gvisor-fn');
  assert.equal(spec.automountServiceAccountToken, false);
  assert.equal(spec.enableServiceLinks, false);
  assert.equal(spec.hostNetwork, false);
  assert.deepEqual(spec.nodeSelector, { 'basefyio.com/fn': 'true' });
  assert.equal(spec.tolerations[0].effect, 'NoSchedule');
  assert.equal(spec.securityContext.runAsNonRoot, true);
  assert.equal(spec.securityContext.seccompProfile.type, 'RuntimeDefault');
  const c = spec.containers[0];
  assert.equal(c.securityContext.readOnlyRootFilesystem, true);
  assert.equal(c.securityContext.allowPrivilegeEscalation, false);
  assert.deepEqual(c.securityContext.capabilities.drop, ['ALL']);
  assert.deepEqual(c.resources.limits, { cpu: '500m', memory: '512Mi', 'ephemeral-storage': '2Gi' });
  assert.ok(spec.volumes.every((v: any) => v.emptyDir?.sizeLimit));
  const env = Object.fromEntries(c.env.map((e: any) => [e.name, e.value]));
  assert.equal(env.FN_RUNTIME_TOKEN, projectRuntimeToken(MASTER, 'proj-1'));
  assert.notEqual(env.FN_RUNTIME_TOKEN, MASTER);
  assert.equal(env.FN_PROJECT, 'proj-1');
  assert.equal(env.FN_BUILD_ONLY, undefined);
  assert.equal(env.FN_NO_BUILD, '1');
  // N2: no DNS in the pod; the services it reaches are pinned.
  assert.equal(spec.dnsPolicy, 'None');
  assert.deepEqual(spec.dnsConfig.nameservers, ['127.0.0.1']);
  // N4: requests below the limits, so the quota counts what a pod reserves.
  assert.deepEqual(c.resources.requests, { cpu: '500m', memory: '512Mi', 'ephemeral-storage': '1Gi' });
  assert.equal(p.metadata.annotations!['basefyio.com/project'], 'proj-1');
  const b = podManifest({ namespace: NS, image: 'i', logSinkUrl: 'x' }, 'build', 'fn-b-x', 'proj-1', 't', { cpu: '1', memory: '1Gi', scratch: '2Gi' });
  assert.ok((b.spec as any).containers[0].env.some((e: any) => e.name === 'FN_BUILD_ONLY' && e.value === '1'));
});

// ------------------------------------------------------------------ fake API server with real runtimes

type FakePod = Pod & { proc?: ChildProcess; port?: number; work?: string };
const pods = new Map<string, FakePod>();
let quota = Infinity;
const calls: string[] = [];
let api: http.Server;
let apiUrl = '';
let router: http.Server;
let routerUrl = '';
let routerPort = 0;
let driver: KubernetesDriver;
const ingested: Array<{ events: Array<{ project: string; message?: string }> }> = [];
let ingestApi: http.Server;

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const p = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return p;
}

async function startPod(pod: FakePod) {
  const port = await freePort();
  const work = mkdtempSync(path.join(tmpdir(), 'bf-k8s-pod-'));
  const env: Record<string, string> = Object.fromEntries((pod.spec as any).containers[0].env.map((e: any) => [e.name, e.value]));
  const supervisor = path.resolve(import.meta.dirname, '../../fn-runtime/supervisor.ts');
  pod.port = port;
  pod.work = work;
  pod.proc = spawn('deno', ['run', '-A', supervisor], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...env,
      FN_RUNTIME_PORT: String(port),
      FN_RUNTIME_HOST: '127.0.0.1',
      FN_WORK_DIR: work,
      FN_SOCK_DIR: `/tmp/bff-k${port}`,
      FN_BUILD_WORK_DIR: path.join(work, 'build'),
      FN_BUILD_DENO_DIR: process.env.FN_TEST_BUILD_DENO_DIR ?? `${process.env.HOME}/.cache/bf-fn-test-deno`,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  pod.status = { phase: 'Pending' };
  void (async () => {
    for (let i = 0; i < 400; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) {
          pod.status = { phase: 'Running', podIP: '127.0.0.1', conditions: [{ type: 'Ready', status: 'True' }] };
          return;
        }
      } catch {
        /* not yet */
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
}

function stopPod(name: string) {
  const p = pods.get(name);
  if (!p) return;
  pods.delete(name);
  p.proc?.kill('SIGKILL');
  if (p.work) rmSync(p.work, { recursive: true, force: true });
}

function selectorMatches(p: FakePod, sel: string | null) {
  if (!sel) return true;
  return sel.split(',').every((kv) => {
    const [k, v] = kv.split('=');
    return p.metadata.labels?.[k] === v;
  });
}

before(async () => {
  api = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    const url = new URL(req.url!, 'http://api');
    const send = (status: number, obj: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj));
    assert.equal(req.headers.authorization, 'Bearer sa-token');
    const base = `/api/v1/namespaces/${NS}/pods`;
    if (!url.pathname.startsWith(base)) return send(403, { message: 'forbidden: other namespace' });
    const name = url.pathname.slice(base.length + 1);
    calls.push(`${req.method} ${name || body?.metadata?.name || '(list)'}`);
    const view = (p: FakePod) => ({ metadata: p.metadata, spec: p.spec, status: p.status });
    if (req.method === 'GET' && !name) return send(200, { items: [...pods.values()].filter((p) => selectorMatches(p, url.searchParams.get('labelSelector'))).map(view) });
    if (req.method === 'GET') return pods.has(name) ? send(200, view(pods.get(name)!)) : send(404, { message: 'not found' });
    if (req.method === 'POST') {
      if (pods.has(body.metadata.name)) return send(409, { message: 'already exists' });
      if (body.metadata.labels['basefyio.com/role'] === 'sandbox' && [...pods.values()].filter((p) => p.metadata.labels?.['basefyio.com/role'] === 'sandbox').length >= quota) {
        return send(403, { message: `pods "${body.metadata.name}" is forbidden: exceeded quota: fn-sandboxes, requested: pods=1, used: pods=${quota}, limited: pods=${quota}` });
      }
      assert.equal(body.spec.dnsPolicy, 'None');
      const p: FakePod = { metadata: { ...body.metadata, creationTimestamp: new Date().toISOString() }, spec: body.spec };
      pods.set(p.metadata.name, p);
      if (hasDeno) await startPod(p);
      return send(201, view(p));
    }
    if (req.method === 'DELETE') {
      if (!pods.has(name)) return send(404, { message: 'not found' });
      stopPod(name);
      return send(200, {});
    }
    if (req.method === 'PATCH') {
      const p = pods.get(name);
      if (!p) return send(404, { message: 'not found' });
      assert.equal(req.headers['content-type'], 'application/merge-patch+json');
      p.metadata.annotations = { ...p.metadata.annotations, ...body.metadata.annotations };
      return send(200, view(p));
    }
    send(405, {});
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  ingestApi = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      ingested.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.writeHead(202).end();
    });
  });
  await new Promise<void>((r) => ingestApi.listen(0, '127.0.0.1', r));

  routerPort = await freePort();
  driver = new KubernetesDriver({
    apiUrl,
    token: () => 'sa-token',
    namespace: NS,
    image: 'fn-runtime:test-1',
    master: MASTER,
    logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`,
    runtimeClassName: null,
    unsafeForTests: true,
    sweepIntervalMs: 0,
    readyTimeoutMs: 30_000,
    podUrl: (p) => `http://127.0.0.1:${pods.get(p.metadata.name)!.port}`,
    env: { FN_DEBUG_SINK: '0' },
    log: () => undefined,
  });
  router = createRouter({
    key: KEY,
    runtimeToken: MASTER,
    driver,
    ingestUrl: `http://127.0.0.1:${(ingestApi.address() as AddressInfo).port}/api/internal/functions/ingest`,
    log: () => undefined,
  });
  await new Promise<void>((r) => router.listen(routerPort, '127.0.0.1', r));
  routerUrl = `http://127.0.0.1:${routerPort}`;
});

after(async () => {
  for (const n of [...pods.keys()]) stopPod(n);
  await driver.close();
  router.closeAllConnections();
  router.close();
  api.closeAllConnections();
  api.close();
  ingestApi.close();
});

function ustar(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write('0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    parts.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

function signed(method: string, p: string, body: Buffer | null, extra: Record<string, string> = {}) {
  const headers = { ...extra, ...signRequest(KEY, method, p, body ? sha256Hex(body) : UNSIGNED_PAYLOAD, Date.now(), extra) };
  return fetch(`${routerUrl}${p}`, { method, headers, body: body ?? undefined });
}

async function deploy(project: string, slug: string, code: string) {
  const b = await signed('POST', '/v1/build', ustar({ 'index.ts': code }), { 'x-bf-project': project, 'x-bf-entrypoint': 'index.ts' });
  const built = (await b.json()) as { status: string; log: string; bundle: string };
  assert.equal(built.status, 'READY', built.log);
  const versionId = `v${Date.now().toString(36)}`;
  const body = Buffer.from(
    JSON.stringify({ versionId, envDigest: 'd1', bundle: built.bundle, bundleSha256: sha256Hex(Buffer.from(built.bundle, 'base64')), env: { BASEFYIO_PROJECT_ID: project }, limits: {} }),
  );
  const r = await signed('PUT', `/v1/fn/${project}/${slug}`, body, { 'content-type': 'application/json' });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  return { versionId, envDigest: 'd1' };
}

const call = (project: string, slug: string, v: { versionId: string; envDigest: string }) =>
  signed('GET', `/v1/invoke/${project}/${slug}`, null, { 'x-bf-version-id': v.versionId, 'x-bf-env-digest': v.envDigest, 'x-bf-wall-clock-ms': '10000' });

const role = (r: string) => [...pods.values()].filter((p) => p.metadata.labels?.['basefyio.com/role'] === r);

test('a build runs in its own pod, which is deleted afterwards; each project gets its own sandbox pod and token', { skip: !hasDeno }, async () => {
  const HELLO = 'Deno.serve((req) => { console.log("hello log"); return new Response("hi from " + Deno.env.get("BASEFYIO_PROJECT_ID")); });';
  const v1 = await deploy('proj-a', 'hello', HELLO);
  assert.ok(calls.some((c) => c.startsWith('POST fn-b-')), 'a build pod was created');
  assert.equal(role('build').length, 0, 'the build pod is gone after the build');
  const r = await call('proj-a', 'hello', v1);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'hi from proj-a');

  const v2 = await deploy('proj-b', 'hello', HELLO);
  assert.equal(await (await call('proj-b', 'hello', v2)).text(), 'hi from proj-b');
  const sandboxes = role('sandbox');
  assert.equal(sandboxes.length, 2);
  const byProject = Object.fromEntries(sandboxes.map((p) => [p.metadata.annotations!['basefyio.com/project'], p]));
  const tokenOf = (p: FakePod) => (p.spec as any).containers[0].env.find((e: any) => e.name === 'FN_RUNTIME_TOKEN').value;
  assert.equal(tokenOf(byProject['proj-a']), projectRuntimeToken(MASTER, 'proj-a'));
  assert.notEqual(tokenOf(byProject['proj-a']), tokenOf(byProject['proj-b']));

  // Straight at project A's pod: B's token is refused, and A's token cannot reach B's functions there.
  const podA = `http://127.0.0.1:${byProject['proj-a'].port}`;
  const direct = (p: string, token: string) =>
    fetch(`${podA}/v1/invoke/${p}/hello`, { headers: { 'x-bf-runtime-token': token, 'x-bf-version-id': v1.versionId, 'x-bf-env-digest': 'd1' } });
  assert.equal((await direct('proj-a', projectRuntimeToken(MASTER, 'proj-b'))).status, 401);
  assert.equal((await direct('proj-a', MASTER)).status, 401);
  assert.equal((await direct('proj-b', projectRuntimeToken(MASTER, 'proj-a'))).status, 403);
  // A sandbox pod does not build.
  const nb = await fetch(`${podA}/v1/build`, { method: 'POST', headers: { 'x-bf-runtime-token': projectRuntimeToken(MASTER, 'proj-a') }, body: 'x' });
  assert.equal(nb.status, 403);

  // The pod's log batches reach the API bound to its project.
  for (let i = 0; i < 60 && !ingested.some((b) => b.events.some((e) => e.message?.includes('hello log'))); i++) await new Promise((r) => setTimeout(r, 100));
  const events = ingested.flatMap((b) => b.events);
  assert.ok(events.length > 0, 'log batches arrived');
  for (const e of events) assert.ok(e.project === 'proj-a' || e.project === 'proj-b');
});

test('unload deletes the project pod; the next call gets a fresh pod that asks for its bundle', { skip: !hasDeno }, async () => {
  const v = await deploy('proj-c', 'hello', 'Deno.serve(() => new Response("c"));');
  assert.equal(await (await call('proj-c', 'hello', v)).text(), 'c');
  const before = role('sandbox').filter((p) => p.metadata.annotations!['basefyio.com/project'] === 'proj-c');
  assert.equal(before.length, 1);
  const r = await signed('DELETE', '/v1/fn/proj-c', Buffer.alloc(0));
  assert.equal(r.status, 200);
  assert.equal(role('sandbox').filter((p) => p.metadata.annotations!['basefyio.com/project'] === 'proj-c').length, 0);
  const again = await call('proj-c', 'hello', v);
  assert.notEqual(again.status, 200); // a fresh pod has nothing loaded: the API answers need_bundle by loading it
  await again.body?.cancel();
  assert.equal(role('sandbox').filter((p) => p.metadata.annotations!['basefyio.com/project'] === 'proj-c').length, 1);
});

test('the sweep removes idle sandboxes, pods of an older image and stale build pods', { skip: !hasDeno }, async () => {
  const now = Date.now();
  const nBefore = role('sandbox').length;
  assert.ok(nBefore >= 1);
  // Not idle yet: nothing goes.
  assert.deepEqual(await driver.sweep(now), []);
  // A stale build pod left by a dead router, and two pods of an old image (a router of the previous version): one
  // still in use on that router (in-use-until ahead), one quiet for two minutes.
  pods.set('fn-b-stale', { metadata: { name: 'fn-b-stale', labels: { 'app.kubernetes.io/part-of': 'basefyio-functions', 'basefyio.com/role': 'build' }, creationTimestamp: new Date(now - 60 * 60_000).toISOString() }, status: { phase: 'Running' } });
  const oldPod = (name: string, until: number): FakePod => ({
    metadata: { name, labels: { 'app.kubernetes.io/part-of': 'basefyio-functions', 'basefyio.com/role': 'sandbox', 'basefyio.com/image-hash': 'old' }, annotations: { 'basefyio.com/project': `proj-${name}`, 'basefyio.com/in-use-until': new Date(until).toISOString() }, creationTimestamp: new Date(now - 10 * 60_000).toISOString() },
    status: { phase: 'Running' },
  });
  pods.set('fn-p-old-busy', oldPod('fn-p-old-busy', now + 100_000));
  pods.set('fn-p-old-quiet', oldPod('fn-p-old-quiet', now - 120_000));
  const gone = await driver.sweep(now);
  assert.deepEqual(gone.sort(), ['fn-b-stale', 'fn-p-old-quiet'], 'N8: a pod of the other version in use is kept');
  stopPod('fn-p-old-busy');
  // Eleven minutes later every sandbox is idle.
  const later = await driver.sweep(now + 11 * 60_000);
  assert.equal(later.length, nBefore);
  assert.equal(role('sandbox').length, 0);
});

test('Stage 13: each replica marks its own in-use-until; a pod is recycled only once every replica\'s mark has passed', { skip: !hasDeno }, async () => {
  const now = Date.now();
  // This replica's own use writes its own key and the shared one, covering a call that starts just before the next refresh.
  await driver.target('proj-r13-own');
  driver.touch('proj-r13-own');
  // The mark is written in the background: wait for it.
  const ownKeys = () => Object.keys(sandboxOf('proj-r13-own').metadata.annotations ?? {}).filter((k) => k.startsWith('basefyio.com/in-use-until.'));
  for (let i = 0; i < 50 && ownKeys().length === 0; i++) await new Promise((r) => setTimeout(r, 20));
  const own = sandboxOf('proj-r13-own').metadata.annotations!;
  const keys = ownKeys();
  assert.equal(keys.length, 1, 'one key of its own');
  assert.equal(own[keys[0]], own['basefyio.com/in-use-until']);
  assert.ok(Date.parse(own[keys[0]]) >= now + 160_000 + 30_000 - 1_000, 'covers the longest call after the next refresh');
  stopPod(sandboxOf('proj-r13-own').metadata.name);
  // Pods of an older image (a rollout): the shared key was last written by this replica (so its own calls, which it
  // tracks exactly, do not count), but another replica's own key still runs ahead: that pod is kept.
  const fake = (name: string, ann: Record<string, string>): FakePod => ({
    metadata: { name, labels: { 'app.kubernetes.io/part-of': 'basefyio-functions', 'basefyio.com/role': 'sandbox', 'basefyio.com/image-hash': 'old' }, annotations: { 'basefyio.com/project': `proj-${name}`, ...ann }, creationTimestamp: new Date(now - 10 * 60_000).toISOString() },
    status: { phase: 'Running' },
  });
  const mine = new Date(now - 120_000).toISOString();
  pods.set('fn-p-r13-busy', fake('fn-p-r13-busy', { 'basefyio.com/in-use-until': mine, 'basefyio.com/in-use-until.0ther000': new Date(now + 100_000).toISOString() }));
  (driver as unknown as { annotatedUntil: Map<string, string> }).annotatedUntil.set('proj-fn-p-r13-busy', mine);
  pods.set('fn-p-r13-quiet', fake('fn-p-r13-quiet', { 'basefyio.com/in-use-until': mine, 'basefyio.com/in-use-until.0ther000': mine }));
  const gone = await driver.sweep(now);
  assert.ok(gone.includes('fn-p-r13-quiet'), 'every mark passed: recycled');
  assert.ok(!gone.includes('fn-p-r13-busy'), "another replica's call is not cut");
  stopPod('fn-p-r13-busy');
});

test('at the pod quota the least recently used idle sandbox is evicted; a busy quota refuses', { skip: !hasDeno }, async () => {
  const small = new KubernetesDriver({
    apiUrl,
    token: () => 'sa-token',
    namespace: NS,
    image: 'fn-runtime:test-1',
    master: MASTER,
    logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`,
    runtimeClassName: null,
    unsafeForTests: true,
    sweepIntervalMs: 0,
    maxPods: 1,
    evictIdleMs: 0,
    podUrl: (p) => `http://127.0.0.1:${pods.get(p.metadata.name)!.port}`,
    log: () => undefined,
  });
  const a = await small.target('proj-q1');
  small.touch('proj-q1');
  assert.ok(a.base.startsWith('http://127.0.0.1:'));
  await small.target('proj-q2');
  small.touch('proj-q2');
  const left = role('sandbox').map((p) => p.metadata.annotations!['basefyio.com/project']);
  assert.deepEqual(left, ['proj-q2']);

  const strict = new KubernetesDriver({
    apiUrl,
    token: () => 'sa-token',
    namespace: NS,
    image: 'fn-runtime:test-1',
    master: MASTER,
    logSinkUrl: 'http://x',
    runtimeClassName: null,
    unsafeForTests: true,
    sweepIntervalMs: 0,
    maxPods: 1,
    evictIdleMs: 60 * 60_000,
    log: () => undefined,
  });
  await assert.rejects(strict.target('proj-q3'), /capacity/);
  await small.close();
  await strict.close();
});

test('the driver only speaks to its own namespace with the service-account token', async () => {
  assert.ok(calls.length > 0 || !hasDeno);
  const d = new KubernetesDriver({ apiUrl, token: () => 'sa-token', namespace: 'kube-system', image: 'i', master: MASTER, logSinkUrl: 'http://127.0.0.1:1', sweepIntervalMs: 0, unsafeForTests: true, log: () => undefined });
  await assert.rejects(d.target('p'), /forbidden/);
  await d.close();
});

test('N6/N7: the driver refuses pods without the sandbox runtime or with an image by tag', () => {
  const base = { apiUrl, token: () => 'sa-token', namespace: NS, master: MASTER, logSinkUrl: 'http://127.0.0.1:1', sweepIntervalMs: 0, log: () => undefined };
  const digest = 'ghcr.io/x/fn-runtime@sha256:' + 'a'.repeat(64);
  assert.throws(() => new KubernetesDriver({ ...base, image: digest, runtimeClassName: '' }), /RUNTIME_CLASS/);
  assert.throws(() => new KubernetesDriver({ ...base, image: digest }), /RUNTIME_CLASS/);
  assert.throws(() => new KubernetesDriver({ ...base, image: 'ghcr.io/x/fn-runtime:latest', runtimeClassName: 'gvisor-fn' }), /digest/);
  const ok = new KubernetesDriver({ ...base, image: digest, runtimeClassName: 'gvisor-fn' });
  void ok.close();
});

test('N4: when the namespace quota refuses a pod, the least recently used idle sandbox makes room', { skip: !hasDeno }, async () => {
  for (const n of [...pods.keys()]) stopPod(n);
  quota = 1;
  const d = new KubernetesDriver({
    apiUrl, token: () => 'sa-token', namespace: NS, image: 'fn-runtime:test-1', master: MASTER, logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`,
    runtimeClassName: null, unsafeForTests: true, sweepIntervalMs: 0, maxPods: 30, evictIdleMs: 0,
    podUrl: (p) => `http://127.0.0.1:${pods.get(p.metadata.name)!.port}`, log: () => undefined,
  });
  await d.target('proj-n4a');
  d.touch('proj-n4a');
  await d.target('proj-n4b');
  d.touch('proj-n4b');
  assert.deepEqual(role('sandbox').map((p) => p.metadata.annotations!['basefyio.com/project']), ['proj-n4b']);
  quota = Infinity;
  await d.close();
});

test('N9: a pod that serves another project fails the check the router makes before a load', { skip: !hasDeno }, async () => {
  const d = new KubernetesDriver({
    apiUrl, token: () => 'sa-token', namespace: NS, image: 'fn-runtime:test-1', master: MASTER, logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`,
    runtimeClassName: null, unsafeForTests: true, sweepIntervalMs: 0,
    podUrl: (p) => `http://127.0.0.1:${pods.get(p.metadata.name)!.port}`, log: () => undefined,
  });
  const a = await d.target('proj-n9a');
  d.touch('proj-n9a');
  assert.equal(await d.verify('proj-n9a', a), true);
  // Project B's target pointing at A's pod (an IP reused inside the cache window): refused before any body.
  assert.equal(await d.verify('proj-n9b', { base: a.base, token: projectRuntimeToken(MASTER, 'proj-n9b') }), false);
  await d.close();
});

test('L2: the identity check is a challenge; the token never goes to the pod, and an impostor fails it', async () => {
  const seen: http.IncomingHttpHeaders[] = [];
  const impostor = http.createServer((req, res) => {
    seen.push(req.headers);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ project: 'proj-l2', proof: 'f'.repeat(64) }));
  });
  await new Promise<void>((r) => impostor.listen(0, '127.0.0.1', r));
  const d = new KubernetesDriver({ apiUrl, token: () => 'sa-token', namespace: NS, image: 'i', master: MASTER, logSinkUrl: 'http://127.0.0.1:1', runtimeClassName: null, unsafeForTests: true, sweepIntervalMs: 0, log: () => undefined });
  const token = projectRuntimeToken(MASTER, 'proj-l2');
  assert.equal(await d.verify('proj-l2', { base: `http://127.0.0.1:${(impostor.address() as AddressInfo).port}`, token }), false);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]['x-bf-runtime-token'], undefined);
  assert.ok(!JSON.stringify(seen[0]).includes(token));
  assert.match(String(seen[0]['x-bf-challenge']), /^[A-Za-z0-9_-]{16,}$/);
  impostor.close();
  await d.close();
});

test('N4: a team at its sandbox cap gives up its own idle sandbox; other teams keep theirs', { skip: !hasDeno }, async () => {
  for (const n of [...pods.keys()]) stopPod(n);
  const d = new KubernetesDriver({
    apiUrl, token: () => 'sa-token', namespace: NS, image: 'fn-runtime:test-1', master: MASTER, logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`,
    runtimeClassName: null, unsafeForTests: true, sweepIntervalMs: 0, maxPodsPerOwner: 1, evictIdleMs: 0,
    podUrl: (p) => `http://127.0.0.1:${pods.get(p.metadata.name)!.port}`, log: () => undefined,
  });
  await d.target('proj-t1a', 'team-1');
  d.touch('proj-t1a');
  await d.target('proj-t2a', 'team-2');
  d.touch('proj-t2a');
  await d.target('proj-t1b', 'team-1');
  d.touch('proj-t1b');
  assert.deepEqual(role('sandbox').map((p) => p.metadata.annotations!['basefyio.com/project']).sort(), ['proj-t1b', 'proj-t2a']);
  // A team whose only sandbox is busy is refused rather than evicting anyone else.
  await d.target('proj-t2a', 'team-2'); // in flight
  const strict = new KubernetesDriver({
    apiUrl, token: () => 'sa-token', namespace: NS, image: 'fn-runtime:test-1', master: MASTER, logSinkUrl: 'http://127.0.0.1:1',
    runtimeClassName: null, unsafeForTests: true, sweepIntervalMs: 0, maxPodsPerOwner: 1, evictIdleMs: 60 * 60_000, log: () => undefined,
  });
  await assert.rejects(strict.target('proj-t2b', 'team-2'), /capacity of this team/);
  d.touch('proj-t2a');
  await d.close();
  await strict.close();
});

const K8S_BASE = {
  token: () => 'sa-token', namespace: NS, image: 'fn-runtime:test-1', master: MASTER,
  runtimeClassName: null, unsafeForTests: true, sweepIntervalMs: 0,
} as const;
const sandboxOf = (project: string) => role('sandbox').find((p) => p.metadata.annotations!['basefyio.com/project'] === project)!;
/** What another router replica would have written: created a while ago, "in use until" the given time. */
function asIfOtherReplica(project: string, inUseUntil: number) {
  const p = sandboxOf(project);
  p.metadata.creationTimestamp = new Date(Date.now() - 10 * 60_000).toISOString();
  // Every replica's marks as of now: the shared key and one replica's own key, nothing older.
  const kept = Object.fromEntries(Object.entries(p.metadata.annotations ?? {}).filter(([k]) => !k.startsWith('basefyio.com/in-use-until')));
  const until = new Date(inUseUntil).toISOString();
  p.metadata.annotations = { ...kept, 'basefyio.com/in-use-until': until, 'basefyio.com/in-use-until.0ther000': until };
}

test('MEDIUM-2: fair share takes only a quiet pod of the team holding the most, never one in a call on another replica', { skip: !hasDeno }, async () => {
  for (const n of [...pods.keys()]) stopPod(n);
  const podUrl = (p: Pod) => `http://127.0.0.1:${pods.get(p.metadata.name)!.port}`;
  const a = new KubernetesDriver({ ...K8S_BASE, apiUrl, logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`, maxPods: 2, maxPodsPerOwner: 5, podUrl, log: () => undefined });
  await a.target('proj-f1a', 'team-1');
  a.touch('proj-f1a');
  await a.target('proj-f1b', 'team-1');
  a.touch('proj-f1b');
  await a.close();
  // Replica B decides with the realistic settings: 15 s of quiet for fair share, an hour for ordinary idle eviction.
  const b = new KubernetesDriver({ ...K8S_BASE, apiUrl, logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`, maxPods: 2, maxPodsPerOwner: 5, evictIdleMs: 60 * 60_000, fairIdleMs: 15_000, podUrl, log: () => undefined });
  // Both pods are in a call on replica A (its mark runs ahead by the longest call and is refreshed only every 30 s).
  asIfOtherReplica('proj-f1a', Date.now() + 100_000);
  asIfOtherReplica('proj-f1b', Date.now() + 140_000);
  await assert.rejects(b.target('proj-f2a', 'team-2'), (e: unknown) => e instanceof CapacityError && e.scope === 'global');
  assert.deepEqual(role('sandbox').map((p) => p.metadata.annotations!['basefyio.com/project']).sort(), ['proj-f1a', 'proj-f1b']);
  // f1b's mark ran out 20 s ago: quiet for fair share, though far from the hour of idle eviction.
  asIfOtherReplica('proj-f1b', Date.now() - 20_000);
  await b.target('proj-f2a', 'team-2');
  b.touch('proj-f2a');
  assert.deepEqual(role('sandbox').map((p) => p.metadata.annotations!['basefyio.com/project']).sort(), ['proj-f1a', 'proj-f2a']);
  // team-1 is at its share now (1 of 2): a team refusal, at once, without the capacity wait.
  const waiting = new KubernetesDriver({ ...K8S_BASE, apiUrl, logSinkUrl: 'http://127.0.0.1:1', maxPods: 2, evictIdleMs: 60 * 60_000, fairIdleMs: 15_000, capacityWaitMs: 3_000, log: () => undefined });
  const t0 = Date.now();
  await assert.rejects(waiting.target('proj-f1c', 'team-1'), (e: unknown) => e instanceof CapacityError && e.scope === 'team');
  assert.ok(Date.now() - t0 < 1_000, 'a team refusal does not wait');
  // A global refusal waits for room first.
  const t1 = Date.now();
  await assert.rejects(waiting.target('proj-f3a', 'team-3'), (e: unknown) => e instanceof CapacityError && e.scope === 'global');
  assert.ok(Date.now() - t1 >= 1_500, 'waited for room before refusing');
  await b.close();
  await waiting.close();
});

test('pool fill: at most maxTeams teams hold sandboxes, and one account at most its pods across teams', { skip: !hasDeno }, async () => {
  for (const n of [...pods.keys()]) stopPod(n);
  const podUrl = (p: Pod) => `http://127.0.0.1:${pods.get(p.metadata.name)!.port}`;
  const d = new KubernetesDriver({ ...K8S_BASE, apiUrl, logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`, maxTeams: 2, maxPodsPerAccount: 2, evictIdleMs: 60_000, podUrl, log: () => undefined });
  await d.target('proj-t1', 'team-1', 'acct-1');
  d.touch('proj-t1');
  await d.target('proj-t2', 'team-2', 'acct-2');
  d.touch('proj-t2');
  // A third team: no team slot while both teams are recent.
  await assert.rejects(d.target('proj-t3', 'team-3', 'acct-3'), (e: unknown) => e instanceof CapacityError && e.scope === 'global');
  // Once team-1's only pod has been idle long enough, its slot goes to team-3.
  asIfOtherReplica('proj-t1', Date.now() - 2 * 60_000);
  const fresh = new KubernetesDriver({ ...K8S_BASE, apiUrl, logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`, maxTeams: 2, maxPodsPerAccount: 2, evictIdleMs: 60_000, podUrl, log: () => undefined });
  await fresh.target('proj-t3', 'team-3', 'acct-3');
  fresh.touch('proj-t3');
  assert.deepEqual(role('sandbox').map((p) => p.metadata.annotations!['basefyio.com/project']).sort(), ['proj-t2', 'proj-t3']);
  // An account with many teams: two pods in all, then its own idle pod must make room, or it is refused as a team.
  for (const n of [...pods.keys()]) stopPod(n);
  const acct = new KubernetesDriver({ ...K8S_BASE, apiUrl, logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`, maxPodsPerAccount: 2, evictIdleMs: 60 * 60_000, podUrl, log: () => undefined });
  await acct.target('proj-a1', 'team-a1', 'acct-x');
  acct.touch('proj-a1');
  await acct.target('proj-a2', 'team-a2', 'acct-x');
  acct.touch('proj-a2');
  await assert.rejects(acct.target('proj-a3', 'team-a3', 'acct-x'), (e: unknown) => e instanceof CapacityError && e.scope === 'team');
  await acct.target('proj-o1', 'team-o1', 'acct-other');
  acct.touch('proj-o1');
  assert.equal(role('sandbox').length, 3);
  await d.close();
  await fresh.close();
  await acct.close();
});

test('MEDIUM-2: a team holds at most its build slots, also across router replicas', { skip: !hasDeno }, async () => {
  const podUrl = (p: Pod) => `http://127.0.0.1:${pods.get(p.metadata.name)!.port}`;
  const opts = { ...K8S_BASE, apiUrl, logSinkUrl: `http://127.0.0.1:${routerPort}/v1/ingest`, maxBuildsPerOwner: 1, podUrl, log: () => undefined };
  const r1 = new KubernetesDriver(opts);
  const r2 = new KubernetesDriver(opts);
  // Two replicas at once: the named slot lets exactly one through.
  const both = await Promise.allSettled([r1.buildTarget('proj-b1', 'team-b'), r2.buildTarget('proj-b2', 'team-b')]);
  const won = both.filter((x) => x.status === 'fulfilled') as Array<PromiseFulfilledResult<{ release(): Promise<void> }>>;
  const lost = both.filter((x) => x.status === 'rejected') as PromiseRejectedResult[];
  assert.equal(won.length, 1);
  assert.ok(lost[0].reason instanceof CapacityError && lost[0].reason.scope === 'team');
  const other = await r1.buildTarget('proj-b3', 'team-c');
  await won[0].value.release();
  await other.release();
  // A released slot is free again.
  const again = await r2.buildTarget('proj-b4', 'team-b');
  await again.release();
  await r1.close();
  await r2.close();
});
