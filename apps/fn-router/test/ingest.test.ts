// Log batches are bound to the project of the sandbox that sends them (security review 2026-12-15, F5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRouter } from '../src/router.ts';
import { projectRuntimeToken, verifyRequest } from '../src/fn-wire.ts';
import type { RuntimeDriver } from '../src/driver.ts';

const KEY = 'router-key-0123456789abcdef';
const RT = 'runtime-token-0123456789abcdef';

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function setup(driver?: RuntimeDriver) {
  const got: Array<{ events: Array<{ project: string }> }> = [];
  const api = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      assert.equal(verifyRequest(KEY, 'POST', '/api/internal/functions/ingest', req.headers as Record<string, string>).ok, true);
      got.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.writeHead(202).end();
    });
  });
  const apiUrl = await listen(api);
  const router = createRouter({ key: KEY, runtimeUrls: ['http://127.0.0.1:1'], runtimeToken: RT, ingestUrl: `${apiUrl}/api/internal/functions/ingest`, driver, log: () => {} });
  const url = await listen(router);
  const post = (headers: Record<string, string>, events: unknown[]) =>
    fetch(`${url}/v1/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ events }) });
  return { got, post, close: () => { api.close(); router.close(); } };
}

const EVENTS = [
  { type: 'log', project: 'p1', slug: 'a', ts: new Date().toISOString(), message: 'mine' },
  { type: 'log', project: 'p2', slug: 'a', ts: new Date().toISOString(), message: 'forged for another project' },
  { type: 'end', project: 'p2', slug: 'a', ts: new Date().toISOString(), invocationId: '00000000-0000-4000-8000-000000000000', cpuMs: 1 },
];

test('a sandbox token binds every event to its own project', async () => {
  const s = await setup();
  const r = await s.post({ 'x-bf-runtime-token': projectRuntimeToken(RT, 'p1'), 'x-bf-runtime-project': 'p1' }, EVENTS);
  assert.equal(r.status, 202);
  assert.deepEqual(s.got[0].events.map((e) => e.project), ['p1', 'p1', 'p1']);
  s.close();
});

test("a sandbox token of one project cannot claim another project, and a wrong token is refused", async () => {
  const s = await setup();
  assert.equal((await s.post({ 'x-bf-runtime-token': projectRuntimeToken(RT, 'p1'), 'x-bf-runtime-project': 'p2' }, EVENTS)).status, 401);
  assert.equal((await s.post({ 'x-bf-runtime-token': 'nope', 'x-bf-runtime-project': 'p1' }, EVENTS)).status, 401);
  assert.equal((await s.post({}, EVENTS)).status, 401);
  assert.equal(s.got.length, 0);
  s.close();
});

test('with the kubernetes driver the shared runtime token is not accepted for log batches', async () => {
  const fake: RuntimeDriver = {
    kind: 'kubernetes',
    target: async () => ({ base: 'http://127.0.0.1:1', token: 'x' }),
    buildTarget: async () => ({ base: 'http://127.0.0.1:1', token: 'x', release: async () => {} }),
    unload: async () => null,
    touch: () => {},
    close: async () => {},
  };
  const s = await setup(fake);
  assert.equal((await s.post({ 'x-bf-runtime-token': RT }, EVENTS)).status, 401);
  // The static driver (one trust domain) keeps accepting it.
  const t = await setup();
  assert.equal((await t.post({ 'x-bf-runtime-token': RT }, EVENTS)).status, 202);
  assert.deepEqual(t.got[0].events.map((e) => e.project), ['p1', 'p2', 'p2']);
  s.close();
  t.close();
});
