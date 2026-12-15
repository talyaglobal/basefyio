// HIGH-1 / MEDIUM-1: what the router passes back from a runtime. A fake runtime stands in for the sandbox.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRouter } from '../src/router.ts';
import { relayProof, relayProofValid, sha256Hex, signRequest, UNSIGNED_PAYLOAD } from '../src/fn-wire.ts';

const KEY = 'k'.repeat(32);
const TOKEN = 'runtime-token-for-tests-0123456789';
let runtime: http.Server;
let router: http.Server;
let url = '';

before(async () => {
  runtime = http.createServer((req, res) => {
    const inv = String(req.headers['x-bf-invocation-id'] ?? '');
    const body = JSON.stringify({ code: 'need_bundle', message: 'x' });
    if (req.url?.startsWith('/v1/invoke/p/forged')) {
      // What function code would send if the runtime let it through: the marker, a bad proof, other control headers.
      res.writeHead(409, { 'x-bf-relay-error': 'true', 'x-bf-relay-proof': 'a'.repeat(64), 'x-bf-owner': 'team', 'x-relay-error': 'true', 'sb-error-code': 'X', 'x-bf-cold-start': '1', 'x-ok': '1' });
      return res.end(body);
    }
    if (req.url?.startsWith('/v1/invoke/p/real')) {
      res.writeHead(409, { 'x-bf-relay-error': 'true', 'x-bf-relay-proof': relayProof(TOKEN, 409, inv) });
      return res.end(body);
    }
    if (req.url === '/v1/build') {
      // A runaway answer: past the router's control cap.
      res.writeHead(200, { 'content-type': 'application/json' });
      const chunk = Buffer.alloc(64 * 1024, 120);
      let n = 0;
      const pump = () => {
        while (n < 64 && res.write(chunk)) n++;
        if (n < 64) res.once('drain', () => { n++; pump(); });
        else res.end();
      };
      return pump();
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => runtime.listen(0, '127.0.0.1', r));
  router = createRouter({ key: KEY, runtimeUrls: [`http://127.0.0.1:${(runtime.address() as AddressInfo).port}`], runtimeToken: TOKEN, maxControlBodyBytes: 1024 * 1024, log: () => undefined });
  await new Promise<void>((r) => router.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(router.address() as AddressInfo).port}`;
});

after(() => {
  router.close();
  runtime.close();
});

function call(path: string, extra: Record<string, string> = {}, method = 'GET', body: Buffer | null = null) {
  const headers = { ...extra, ...signRequest(KEY, method, path, body ? sha256Hex(body) : UNSIGNED_PAYLOAD, Date.now(), extra) };
  return { headers, res: fetch(`${url}${path}`, { method, headers, body: body ?? undefined }) };
}

test('HIGH-1: x-bf-* headers of a function answer are dropped; an unproven relay marker is not passed on', async () => {
  const { res } = call('/v1/invoke/p/forged', { 'x-bf-invocation-id': 'inv-1' });
  const r = await res;
  assert.equal(r.status, 409);
  for (const h of ['x-bf-relay-error', 'x-bf-relay-proof', 'x-bf-owner', 'x-relay-error', 'sb-error-code']) assert.equal(r.headers.get(h), null, h);
  assert.equal(r.headers.get('x-bf-cold-start'), '1');
  assert.equal(r.headers.get('x-ok'), '1');
  await r.body?.cancel();
});

test('HIGH-1: a relay answer the runtime proves is passed on with the router proof bound to this request', async () => {
  const { headers, res } = call('/v1/invoke/p/real', { 'x-bf-invocation-id': 'inv-2' });
  const r = await res;
  assert.equal(r.status, 409);
  assert.equal(r.headers.get('x-bf-relay-error'), 'true');
  const sig = headers['x-bf-signature'];
  assert.ok(relayProofValid(KEY, 409, sig, r.headers.get('x-bf-relay-proof')));
  assert.ok(!relayProofValid(KEY, 409, sig + 'x', r.headers.get('x-bf-relay-proof')), 'bound to the request');
  assert.ok(!relayProofValid(KEY, 200, sig, r.headers.get('x-bf-relay-proof')), 'bound to the status');
  await r.body?.cancel();
});

test("HIGH-1: the router's own relay answers carry its proof", async () => {
  const { headers, res } = call('/v1/nothing-here');
  const r = await res;
  assert.equal(r.headers.get('x-bf-relay-error'), 'true');
  assert.ok(relayProofValid(KEY, r.status, headers['x-bf-signature'], r.headers.get('x-bf-relay-proof')));
});

test('MEDIUM-1: a control answer past the cap is cut, not relayed whole', async () => {
  const body = Buffer.from('src');
  const { res } = call('/v1/build', { 'x-bf-project': 'p', 'x-bf-entrypoint': 'index.ts' }, 'POST', body);
  const r = await res;
  let got = 0;
  let cut = false;
  try {
    for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) got += c.length;
  } catch {
    cut = true;
  }
  assert.ok(cut || got <= 1024 * 1024, `received ${got} bytes`);
  assert.ok(got <= 1024 * 1024 + 64 * 1024, `received ${got} bytes`);
});

test('MEDIUM-2: a team at its share is answered 429 team_capacity; a full platform 503', async () => {
  const { CapacityError } = await import('../src/k8s-driver.ts');
  let scope: 'team' | 'global' = 'team';
  const full = createRouter({
    key: KEY,
    runtimeToken: TOKEN,
    log: () => undefined,
    driver: {
      kind: 'kubernetes',
      target: async () => { throw new CapacityError('full', scope); },
      buildTarget: async () => { throw new CapacityError('full', scope); },
      touch: () => undefined,
      unload: async () => null,
      close: async () => undefined,
    } as never,
  });
  await new Promise<void>((r) => full.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(full.address() as AddressInfo).port}`;
  const go = async (path: string, extra: Record<string, string> = {}, method = 'GET', body: Buffer | null = null) => {
    const headers = { ...extra, ...signRequest(KEY, method, path, body ? sha256Hex(body) : UNSIGNED_PAYLOAD, Date.now(), extra) };
    const r = await fetch(`${base}${path}`, { method, headers, body: body ?? undefined });
    return { status: r.status, code: ((await r.json()) as { code: string }).code };
  };
  assert.deepEqual(await go('/v1/invoke/p/f', { 'x-bf-owner': 't1' }), { status: 429, code: 'team_capacity' });
  assert.deepEqual(await go('/v1/build', { 'x-bf-project': 'p', 'x-bf-owner': 't1' }, 'POST', Buffer.from('x')), { status: 429, code: 'team_capacity' });
  scope = 'global';
  assert.deepEqual(await go('/v1/invoke/p/f', { 'x-bf-owner': 't1' }), { status: 503, code: 'runtime_unavailable' });
  full.close();
});
