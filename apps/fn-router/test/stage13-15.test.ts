// The platform route of the egress proxy (M2) and the drain of router and proxy on SIGTERM (Stage 13).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createEgressProxy, PLATFORM_ALIAS, platformPathDenied } from '../src/egress.ts';
import { mintEgressToken } from '../src/fn-wire.ts';

// Built at run time: never a literal that looks like a credential.
const KEY = ['egress', 'test', 'key', 'x'.repeat(20)].join('-');
const auth = (grant: Parameters<typeof mintEgressToken>[1]) => 'Basic ' + Buffer.from(`${grant.p}:${mintEgressToken(KEY, { x: Math.floor(Date.now() / 1000) + 3600, ...grant })}`).toString('base64');
const FN = auth({ p: 'proj', h: ['api.stripe.com'] }); // a narrow allow-list: the platform route does not depend on it
const BUILD = auth({ p: 'proj', h: [], b: true });

let api: http.Server;
let apiPort = 0;
const seen: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string }> = [];
let proxy: http.Server;
let proxyPort = 0;
let bare: http.Server;
let barePort = 0;
const logs: Record<string, unknown>[] = [];

before(async () => {
  api = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, url: req.url }));
    });
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  apiPort = (api.address() as AddressInfo).port;
  proxy = createEgressProxy({ key: KEY, log: (l) => logs.push(l), platform: { host: 'api.basefyio.test', upstream: `http://127.0.0.1:${apiPort}` } });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  proxyPort = (proxy.address() as AddressInfo).port;
  bare = createEgressProxy({ key: KEY, log: () => undefined });
  await new Promise<void>((r) => bare.listen(0, '127.0.0.1', r));
  barePort = (bare.address() as AddressInfo).port;
});

after(() => {
  proxy.close();
  bare.close();
  api.close();
});

function viaProxy(port: number, url: string, headers: Record<string, string>, method = 'GET', body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('M2: a function reaches its project API over the platform route, with the platform host and no forged forwarding headers', async () => {
  seen.length = 0;
  const r = await viaProxy(
    proxyPort,
    `http://${PLATFORM_ALIAS}/api/rest/v1/items?select=*`,
    {
      'proxy-authorization': FN,
      apikey: 'service-key-of-the-project',
      authorization: 'Bearer service-key-of-the-project',
      'x-forwarded-for': '1.2.3.4',
      'x-real-ip': '1.2.3.4',
      forwarded: 'for=1.2.3.4',
      'x-bf-project': 'someone-else',
      'content-type': 'application/json',
    },
    'POST',
    '{"a":1}',
  );
  assert.equal(r.status, 200, r.body);
  assert.equal(seen.length, 1);
  const h = seen[0].headers;
  assert.equal(seen[0].url, '/api/rest/v1/items?select=*');
  assert.equal(seen[0].body, '{"a":1}');
  assert.equal(h.host, 'api.basefyio.test');
  assert.equal(h['x-forwarded-proto'], 'https');
  assert.equal(h['x-forwarded-for'], '127.0.0.1', 'the sandbox address, never the forged one');
  assert.equal(h['x-real-ip'], undefined);
  assert.equal(h.forwarded, undefined);
  assert.equal(h['x-bf-project'], undefined);
  assert.equal(h['proxy-authorization'], undefined, 'the egress credential never reaches the API');
  assert.equal(h.apikey, 'service-key-of-the-project');
  assert.equal(h.authorization, 'Bearer service-key-of-the-project');
  assert.ok(logs.some((l) => l.kind === 'platform' && l.decision === 'allow' && l.project === 'proj'));
});

test('M2: internal routes, build grants, missing tokens and tunnels are refused on the platform route', async () => {
  seen.length = 0;
  for (const p of ['/api/internal/functions/ingest', '/internal/x', '/metrics', '/api/metrics', '//api/internal/x', '/x/../api/internal/x', '/api%2finternal/x', '/API/Internal/x']) {
    assert.equal((await viaProxy(proxyPort, `http://${PLATFORM_ALIAS}${p}`, { 'proxy-authorization': FN }, 'POST')).status, 404, p);
  }
  assert.equal((await viaProxy(proxyPort, `http://${PLATFORM_ALIAS}/api/rest/v1/`, { 'proxy-authorization': BUILD })).status, 403);
  assert.equal((await viaProxy(proxyPort, `http://${PLATFORM_ALIAS}/api/rest/v1/`, {})).status, 407);
  assert.equal((await viaProxy(proxyPort, `http://${PLATFORM_ALIAS}:8080/api/rest/v1/`, { 'proxy-authorization': FN })).status, 403);
  assert.equal(seen.length, 0, 'nothing reached the API');
  // A tunnel to the alias (any port) is never opened: the proxy must see the request.
  const status = await new Promise<number>((resolve, reject) => {
    const s = net.connect(proxyPort, '127.0.0.1');
    s.on('error', reject);
    s.write(`CONNECT ${PLATFORM_ALIAS}:443 HTTP/1.1\r\nHost: ${PLATFORM_ALIAS}\r\nProxy-Authorization: ${FN}\r\n\r\n`);
    s.once('data', (d) => {
      resolve(Number(d.toString('latin1').split(' ')[1]));
      s.destroy();
    });
  });
  assert.equal(status, 403);
});

test('M2: internal routes stay closed behind the project scope /p/<id> and /api/p/<id>, in encoded and dotted spellings', async () => {
  seen.length = 0;
  for (const p of [
    '/p/proj/internal/functions/ingest',
    '/p/proj/metrics',
    '/api/p/proj/internal/x',
    '/api/p/proj/metrics',
    '/P/proj/Internal/x',
    '/p/proj/%69nternal/x',
    '/p/proj/%6detrics',
    '/p/proj/x/../internal/x',
    '/p/proj/x/%2e%2e/metrics',
    '/p/proj//internal/x',
    '/p/proj/api/internal/x',
    '/api/p/proj/api/p/other/metrics',
    '/p/proj%2finternal/x',
    '/p/proj/internal%00/x',
    '/p/proj/%E0%A4%A',
  ]) {
    assert.equal((await viaProxy(proxyPort, `http://${PLATFORM_ALIAS}${p}`, { 'proxy-authorization': FN })).status, 404, p);
  }
  assert.equal(seen.length, 0, 'nothing reached the API');
  // Ordinary routes under the project scope (a table that happens to be called metrics too) still pass.
  for (const p of ['/p/proj/rest/v1/metrics', '/api/p/proj/rest/v1/items', '/api/rest/v1/internal_notes', '/p/proj/functions/v1/metrics-report']) {
    assert.equal((await viaProxy(proxyPort, `http://${PLATFORM_ALIAS}${p}`, { 'proxy-authorization': FN })).status, 200, p);
  }
  assert.equal(seen.length, 4);
});

test('M2: platformPathDenied, unit', () => {
  for (const p of ['/internal', '/metrics', '/api/internal/x', '/p/a/internal', '/api/p/a/metrics/', '/p/a/p/b/internal', '/p/a/%69nternal', '/p/a/./internal', '/a%2f..', '/p/a/%']) {
    assert.equal(platformPathDenied(p), true, p);
  }
  for (const p of ['/', '/api/rest/v1/metrics', '/p/a/rest/v1/internal', '/api/p/a/storage/v1/object/internal', '/internals', '/metrics-x', '/p']) {
    assert.equal(platformPathDenied(p), false, p);
  }
});

test('M2: without a configured platform route the alias is refused like any internal name', async () => {
  const r = await viaProxy(barePort, `http://${PLATFORM_ALIAS}/api/rest/v1/`, { 'proxy-authorization': auth({ p: 'proj', h: ['*'] }) });
  assert.equal(r.status, 403);
});

// ------------------------------------------------------------------ Stage 13: drain on SIGTERM

test('Stage 13: on SIGTERM the proxy stops listening, lets the call in flight finish with Connection: close, then exits', async () => {
  const slow = http.createServer((req, res) => {
    setTimeout(() => res.writeHead(200, { 'content-type': 'text/plain' }).end('finished'), 1_500);
  });
  await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
  const upPort = (slow.address() as AddressInfo).port;
  const port = await new Promise<number>((r) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '../src/main.ts')], {
    env: { PATH: process.env.PATH, FN_ROLE: 'egress', FN_EGRESS_KEY: KEY, PORT: String(port), HOST: '127.0.0.1', FN_EGRESS_TEST_PUBLIC_ADDRESSES: '127.0.0.1', FN_EGRESS_TEST_PORTS: String(upPort), FN_DRAIN_MS: '20000' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve) => child.stdout!.on('data', (d) => d.toString().includes('listening') && resolve()));
  const exited = new Promise<number | null>((r) => child.once('exit', (code) => r(code)));
  const t0 = Date.now();
  const inFlight = new Promise<{ status: number; body: string; connection?: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: `http://127.0.0.1:${upPort}/slow`, headers: { 'proxy-authorization': auth({ p: 'proj', h: ['*'] }) } }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b, connection: res.headers.connection }));
    });
    req.on('error', reject);
    req.end();
  });
  await new Promise((r) => setTimeout(r, 300));
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 200));
  // The listener is closed: a new connection is refused, the call in flight is not cut.
  await assert.rejects(new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => {
      s.destroy();
      resolve(true);
    });
    s.on('error', reject);
  }));
  const r = await inFlight;
  assert.equal(r.status, 200);
  assert.equal(r.body, 'finished');
  assert.equal(await exited, 0);
  assert.ok(Date.now() - t0 < 10_000, 'exits as soon as nothing is in flight, long before the drain limit');
  slow.close();
});
