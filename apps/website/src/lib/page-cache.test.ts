import assert from "node:assert/strict";
import { test } from "node:test";
import { pageCache, type CachedPage } from "./page-cache.ts";

const page = (text: string, partial = false): CachedPage => ({ gzip: new TextEncoder().encode(text), id: text, headers: {}, partial });
const text = (a: { page: CachedPage } | null) => a && a.page.id;

function setup(max = 10) {
  const clock = { t: 1_000_000 };
  const get = pageCache({ freshMs: 30, maxAgeMs: 60, partialMs: 5, retryMs: 10, max, now: () => clock.t });
  let n = 0;
  return { clock, get, make: async () => page(`#${++n}`), count: () => n };
}

test("callers at the same time share one render; keys do not mix", async () => {
  const { get } = setup();
  let renders = 0;
  const make = (key: string) => async () => {
    renders++;
    await new Promise((r) => setTimeout(r, Math.random() * 5));
    return page(key);
  };
  const keys = Array.from({ length: 200 }, (_, i) => ["en", "tr", "de"][i % 3]);
  const answers = await Promise.all(keys.map((k) => get(k, make(k))));
  answers.forEach((a, i) => assert.equal(text(a), keys[i]));
  assert.equal(renders, 3);
});

test("fresh, then stale with one refresh, never older than the limit", async () => {
  const { get, make, clock, count } = setup();
  assert.equal((await get("k", make))?.state, "miss");
  clock.t += 29;
  assert.equal((await get("k", make))?.state, "hit");
  clock.t += 1;
  const [a, b] = await Promise.all([get("k", make), get("k", make)]);
  assert.deepEqual([a?.state, text(a), text(b)], ["stale", "#1", "#1"]);
  await a?.refresh;
  assert.equal(count(), 2);
  assert.equal(text(await get("k", make)), "#2");
  clock.t += 60;
  const late = await get("k", make);
  assert.deepEqual([late?.state, text(late)], ["miss", "#3"]);
});

test("a page with data missing is kept for seconds and never served stale", async () => {
  const { get, make, clock } = setup();
  await get("k", async () => page("partial", true));
  clock.t += 4;
  assert.equal(text(await get("k", make)), "partial");
  clock.t += 1;
  assert.deepEqual([text(await get("k", make))], ["#1"]);
});

test("a failed render is not kept, answers null and rests before the next try", async (t) => {
  t.mock.method(console, "error", () => {});
  const { get, make, clock, count } = setup();
  const fail = async () => { throw new Error("no"); };
  assert.deepEqual(await Promise.all([get("k", fail), get("k", fail)]), [null, null]);
  assert.equal(await get("k", make), null);
  assert.equal(count(), 0);
  clock.t += 10;
  assert.equal(text(await get("k", make)), "#1");
  // A failing refresh leaves the old page until its limit.
  clock.t += 30;
  await (await get("k", fail))?.refresh;
  assert.equal(text(await get("k", make)), "#1");
  assert.equal(count(), 1);
});

test("keeps at most `max` pages, the least recently asked for goes first", async () => {
  const { get, make, count } = setup(2);
  await get("a", make);
  await get("b", make);
  await get("a", make);
  await get("c", make);
  assert.equal(count(), 3);
  assert.equal((await get("a", make))?.state, "hit");
  assert.equal((await get("b", make))?.state, "miss");
});
