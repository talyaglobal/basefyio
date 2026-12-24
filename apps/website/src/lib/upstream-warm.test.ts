import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fetchFirstJson } from "./upstream-json.ts";

const realFetch = globalThis.fetch;
const apis = new Map<string, () => Promise<Response>>();
before(() => {
  globalThis.fetch = ((url: string) => (apis.get(url) as () => Promise<Response>)()) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Answer = { n: number };
const accept = (v: Answer) => typeof v?.n === "number";

/** An address of its own for each test (the timers of the others keep running): answers 1, 2, 3, … after `delayMs`; `up` switches it off. */
function upstream(name: string, delayMs = 0) {
  const api = { n: 0, up: true };
  apis.set(`http://upstream.test/${name}`, async () => {
    api.n += 1;
    const n = api.n;
    if (delayMs) await wait(delayMs);
    return api.up ? Response.json({ n }) : new Response("", { status: 503 });
  });
  return api;
}
const read = (name: string, revalidate: number, options: Parameters<typeof fetchFirstJson>[5]) =>
  fetchFirstJson<Answer>(name, [`http://upstream.test/${name}`], { next: { revalidate } } as RequestInit, 2000, accept, options);

test("a warm answer is renewed before it expires, so nobody waits", async () => {
  upstream("warm", 60);
  await read("warm", 0.3, { staleOnErrorMs: 0, warmMs: 5000 });
  await wait(700); // More than twice the lifetime without a visitor.
  const t0 = performance.now();
  const answer = await read("warm", 0.3, { staleOnErrorMs: 0, warmMs: 5000 });
  assert.ok(performance.now() - t0 < 40, "the visitor waited");
  assert.ok(answer && answer.n > 1, "the answer is the renewed one");
});

test("the renewal stops when nobody asks any more", async () => {
  const api = upstream("idle");
  await read("idle", 0.05, { warmMs: 120 });
  await wait(400);
  const seen = api.n;
  assert.ok(seen > 1);
  await wait(200);
  assert.equal(api.n, seen);
});

test("a warm status is not shown past its lifetime while the API is down", async () => {
  const api = upstream("status");
  assert.deepEqual(await read("status", 0.1, { staleOnErrorMs: 0, warmMs: 5000 }), { n: 1 });
  api.up = false;
  await wait(250);
  assert.equal(await read("status", 0.1, { staleOnErrorMs: 0, warmMs: 5000 }), null);
});

test("two loaders of one address share the answer, each by its own lifetime", async () => {
  const api = upstream("shared");
  await read("shared", 60, {});
  await wait(80);
  assert.deepEqual(await read("shared", 60, {}), { n: 1 });
  assert.deepEqual(await read("shared", 0.05, { staleOnErrorMs: 0 }), { n: 2 });
  assert.equal(api.n, 2);
});
