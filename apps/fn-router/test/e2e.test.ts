/**
 * End to end on one machine: real deno runtime (apps/fn-runtime/supervisor.ts), this router, this egress
 * proxy and a local upstream. Needs `deno` on PATH; skipped without it. The first build downloads esbuild
 * into FN_TEST_BUILD_DENO_DIR (default ~/.cache/bf-fn-test-deno).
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
import { createEgressProxy } from '../src/egress.ts';
import { createRouter } from '../src/router.ts';
import { mintEgressToken, sha256Hex, signRequest, UNSIGNED_PAYLOAD } from '../src/fn-wire.ts';

const hasDeno = spawnSync('deno', ['--version']).status === 0;
const ROUTER_KEY = 'r'.repeat(32);
const EGRESS_KEY = 'e'.repeat(32);
const RUNTIME_TOKEN = 'runtime-token-for-tests-0123456789';
const P = 'proj_e2e';

let upstream: http.Server;
let upPort = 0;
let egress: http.Server;
let egressPort = 0;
let router: http.Server;
let routerUrl = '';
let runtime: ChildProcess | null = null;
let runtimePort = 0;
let work = '';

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

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const p = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return p;
}

function signed(method: string, p: string, body: Buffer | null, extra: Record<string, string> = {}, key = ROUTER_KEY, now = Date.now()) {
  const headers = { ...extra, ...signRequest(key, method, p, body ? sha256Hex(body) : UNSIGNED_PAYLOAD, now, extra) };
  return fetch(`${routerUrl}${p}`, { method, headers, body: body ?? undefined });
}

async function deploy(slug: string, code: string, limits: Record<string, number> = {}, hosts = ['*']) {
  const source = ustar({ 'index.ts': code });
  const b = await signed('POST', '/v1/build', source, { 'x-bf-project': P, 'x-bf-entrypoint': 'index.ts' });
  const built = (await b.json()) as { status: string; log: string; bundle: string };
  assert.equal(built.status, 'READY', built.log);
  const bundle = Buffer.from(built.bundle, 'base64');
  const proxy = `http://${P}:${mintEgressToken(EGRESS_KEY, { p: P, h: hosts, x: Math.floor(Date.now() / 1000) + 3600 })}@127.0.0.1:${egressPort}`;
  const env = { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, BASEFYIO_PROJECT_ID: P };
  const versionId = `v${Date.now().toString(36)}`;
  const body = Buffer.from(JSON.stringify({ versionId, envDigest: 'd1', bundle: built.bundle, bundleSha256: sha256Hex(bundle), env, limits }));
  const r = await signed('PUT', `/v1/fn/${P}/${slug}`, body, { 'content-type': 'application/json' });
  assert.equal(r.status, 200, await r.text());
  return { versionId, envDigest: 'd1' };
}

function call(slug: string, v: { versionId: string; envDigest: string }, sub = '') {
  return signed('GET', `/v1/invoke/${P}/${slug}${sub}`, null, { 'x-bf-version-id': v.versionId, 'x-bf-env-digest': v.envDigest, 'x-bf-wall-clock-ms': '10000' });
}

before(async () => {
  if (!hasDeno) return;
  upstream = http.createServer((req, res) => {
    if (req.url === '/sse') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let n = 0;
      const t = setInterval(() => {
        res.write(`data: ${n++}\n\n`);
        if (n === 5) {
          clearInterval(t);
          res.end();
        }
      }, 200);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`upstream saw ${req.url}`);
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upPort = (upstream.address() as AddressInfo).port;
  egress = createEgressProxy({
    key: EGRESS_KEY,
    testPublicAddresses: ['127.0.0.1'],
    allowedPorts: [80, 443, upPort],
    log: () => undefined,
    resolve: async (h) => {
      if (h === 'up.example.com') return ['127.0.0.1'];
      if (h === 'internal.example.com') return ['10.1.2.3'];
      throw new Error('NXDOMAIN');
    },
  });
  await new Promise<void>((r) => egress.listen(0, '127.0.0.1', r));
  egressPort = (egress.address() as AddressInfo).port;

  runtimePort = await freePort();
  work = mkdtempSync(path.join(tmpdir(), 'bf-fn-e2e-'));
  const supervisor = path.resolve(import.meta.dirname, '../../fn-runtime/supervisor.ts');
  runtime = spawn('deno', ['run', '-A', supervisor], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      FN_RUNTIME_PORT: String(runtimePort),
      FN_RUNTIME_HOST: '127.0.0.1',
      FN_RUNTIME_TOKEN: RUNTIME_TOKEN,
      FN_WORK_DIR: work,
      FN_SOCK_DIR: `/tmp/bff-e${runtimePort}`,
      FN_BUILD_DENO_DIR: process.env.FN_TEST_BUILD_DENO_DIR ?? `${process.env.HOME}/.cache/bf-fn-test-deno`,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${runtimePort}/healthz`)).ok) break;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  router = createRouter({ key: ROUTER_KEY, runtimeUrls: [`http://127.0.0.1:${runtimePort}`], runtimeToken: RUNTIME_TOKEN, log: () => undefined });
  await new Promise<void>((r) => router.listen(0, '127.0.0.1', r));
  routerUrl = `http://127.0.0.1:${(router.address() as AddressInfo).port}`;
});

after(async () => {
  if (!hasDeno) return;
  runtime?.kill('SIGTERM');
  router.closeAllConnections();
  router.close();
  egress.closeAllConnections();
  egress.close();
  upstream.closeAllConnections();
  upstream.close();
  rmSync(work, { recursive: true, force: true });
});

test('the router refuses unsigned, wrongly keyed and stale requests', { skip: !hasDeno }, async () => {
  assert.equal((await fetch(`${routerUrl}/v1/invoke/${P}/x`)).status, 401);
  assert.equal((await signed('GET', `/v1/invoke/${P}/x`, null, {}, 'w'.repeat(32))).status, 401);
  assert.equal((await signed('GET', `/v1/invoke/${P}/x`, null, {}, ROUTER_KEY, Date.now() - 300_000)).status, 401);
  // A signed body that was swapped in transit.
  const body = Buffer.from('{}');
  const h = signRequest(ROUTER_KEY, 'PUT', `/v1/fn/${P}/x`, sha256Hex(body));
  const r = await fetch(`${routerUrl}/v1/fn/${P}/x`, { method: 'PUT', headers: h, body: '{"other":1}' });
  assert.equal(r.status, 401);
});

test('a function reaches a public host only through the egress proxy, and nothing private', { skip: !hasDeno }, async () => {
  const v = await deploy(
    'egress',
    `import http from "node:http";
    async function attempt(f: () => Promise<string>) { try { return await f(); } catch (e) { return "ERR " + ((e as Error).name ?? e); } }
    function nodeGet(url: string) { return new Promise<string>((resolve, reject) => {
      http.get(url, (res) => { let b = ""; res.on("data", (d) => b += d); res.on("end", () => resolve(String(res.statusCode) + " " + b)); }).on("error", reject);
    }); }
    export default { async fetch() {
      const out: Record<string, string> = {};
      out.fetchPublic = await attempt(async () => { const r = await fetch("http://up.example.com:${'${UP}'}/hi"); return r.status + " " + await r.text(); });
      out.nodeHttpPublic = await attempt(() => nodeGet("http://up.example.com:${'${UP}'}/node"));
      out.fetchPrivateName = await attempt(async () => { const r = await fetch("http://internal.example.com/"); return String(r.status); });
      out.fetchPrivateIp = await attempt(async () => { const r = await fetch("http://10.1.2.3/"); return String(r.status); });
      out.httpsPrivate = await attempt(async () => { const r = await fetch("https://10.1.2.3/"); return String(r.status); });
      out.metadata = await attempt(async () => { const r = await fetch("http://169.254.169.254/latest/meta-data/"); return String(r.status); });
      out.badPort = await attempt(async () => { const r = await fetch("http://up.example.com:2222/"); return String(r.status); });
      return Response.json(out);
    } };`.replaceAll('${UP}', String(upPort)),
  );
  const r = await call('egress', v);
  assert.equal(r.status, 200);
  const j = (await r.json()) as Record<string, string>;
  assert.equal(j.fetchPublic, '200 upstream saw /hi');
  assert.equal(j.nodeHttpPublic, '200 upstream saw /node', 'node:http goes through the proxy (NODE_USE_ENV_PROXY=1)');
  assert.equal(j.fetchPrivateName, '403');
  assert.equal(j.fetchPrivateIp, '403');
  assert.match(j.httpsPrivate, /^ERR|^403$/);
  assert.match(j.metadata, /^ERR NotCapable|^403$/);
  assert.equal(j.badPort, '403');
});

test('the allow-list in the egress token narrows what a project reaches', { skip: !hasDeno }, async () => {
  const v = await deploy(
    'narrow',
    `export default { async fetch() { const r = await fetch("http://up.example.com:${upPort}/x"); return new Response(String(r.status)); } };`,
    {},
    ['api.stripe.com'],
  );
  assert.equal(await (await call('narrow', v)).text(), '403');
});

test('server-sent events stream through the proxy and the router without buffering', { skip: !hasDeno }, async () => {
  const v = await deploy(
    'sse',
    `export default { async fetch() { const r = await fetch("http://up.example.com:${upPort}/sse"); return new Response(r.body, { headers: { "content-type": "text/event-stream" } }); } };`,
  );
  const r = await call('sse', v);
  assert.equal(r.status, 200);
  const times: number[] = [];
  for await (const _chunk of r.body as unknown as AsyncIterable<Uint8Array>) times.push(Date.now());
  assert.ok(times.length >= 3, `chunks: ${times.length}`);
  assert.ok(times[times.length - 1] - times[0] >= 400, 'chunks arrived over time, not at once');
});

test('identical calls run in parallel up to the concurrency cap; the rest are refused with 429 (QA #533, #544)', { skip: !hasDeno }, async () => {
  const v = await deploy('qa-sleep', `export default { async fetch() { await new Promise((r) => setTimeout(r, 1500)); return new Response("slept"); } };`, { concurrency: 4, wallClockMs: 10_000 });
  // Warm the process so the cold start does not blur the timing.
  assert.equal(await (await call('qa-sleep', v)).text(), 'slept');
  const t0 = Date.now();
  const done = await Promise.all(
    Array.from({ length: 6 }, async () => {
      const r = await call('qa-sleep', v);
      const body = await r.text();
      return { status: r.status, body, at: Date.now() - t0 };
    }),
  );
  const ok = done.filter((d) => d.status === 200);
  const refused = done.filter((d) => d.status === 429);
  assert.equal(ok.length, 4, JSON.stringify(done));
  assert.equal(refused.length, 2, JSON.stringify(done));
  // One after another, four calls would end at about 1.5, 3, 4.5 and 6 s; in parallel all end near 1.5 s.
  for (const d of ok) assert.ok(d.at < 2_900, `a call ended at ${d.at} ms: the calls were serialised (${JSON.stringify(done)})`);
  for (const d of refused) assert.ok(d.at < 1_000, `a refused call waited ${d.at} ms instead of being refused at once`);
});

test('the router answers 503 runtime_unavailable when no runtime is reachable', { skip: !hasDeno }, async () => {
  const dead = createRouter({ key: ROUTER_KEY, runtimeUrls: ['http://127.0.0.1:9'], runtimeToken: RUNTIME_TOKEN, log: () => undefined });
  await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(dead.address() as AddressInfo).port}`;
  const p = `/v1/invoke/${P}/x`;
  const r = await fetch(`${url}${p}`, { headers: signRequest(ROUTER_KEY, 'GET', p, UNSIGNED_PAYLOAD) });
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('x-bf-relay-error'), 'true');
  assert.equal(((await r.json()) as { code: string }).code, 'runtime_unavailable');
  dead.close();
});
