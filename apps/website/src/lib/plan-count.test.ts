import assert from "node:assert/strict";
import test from "node:test";
import { cappedCount } from "./plan-count.ts";

test("a capped limit is the number itself", () => {
  assert.equal(cappedCount("2", 2), 2);
  assert.equal(cappedCount("1,000", 1000), 1000);
  assert.equal(cappedCount("0", 0), 0);
});

test("an uncapped limit has no number to count with", () => {
  assert.equal(cappedCount("No limit", null), null);
  assert.equal(cappedCount("No limit", -1), null);
});
