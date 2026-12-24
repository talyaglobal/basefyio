import assert from "node:assert/strict";
import { test } from "node:test";
import { keep } from "./keep.ts";

test("makes a value once, also for callers at the same time", async () => {
  let made = 0;
  const get = keep(10, async (k) => ({ k, n: ++made }));
  const [a, b] = await Promise.all([get("x"), get("x")]);
  assert.equal(a, b);
  assert.equal((await get("x")).n, 1);
  assert.equal((await get("y")).n, 2);
});

test("drops the oldest above the limit and never keeps a failure", async () => {
  let made = 0;
  const get = keep(2, async (k) => { made++; if (k === "bad" && made === 1) throw new Error("once"); return made; });
  await assert.rejects(get("bad"));
  assert.equal(await get("bad"), 2);
  await get("b");
  await get("c");
  assert.equal(await get("bad"), 5);
});

test("the one not asked for the longest goes first", async () => {
  let made = 0;
  const get = keep(2, async () => ++made);
  await get("a");
  await get("b");
  await get("a");
  await get("c");
  assert.equal(await get("a"), 1);
  assert.equal(await get("b"), 4);
});
