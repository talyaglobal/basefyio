import assert from "node:assert/strict";
import { test } from "node:test";
import { readRelease } from "./changelog-read.ts";

const list = [{ slug: "release-2" }, { slug: "release-1" }];

test("an entry that answered is found, whatever the list says", () => {
  assert.deepEqual(readRelease("release-3", { slug: "release-3" }, null), { state: "found", entry: { slug: "release-3" } });
});

test("a release is missing only when the list was read and does not name it", () => {
  assert.deepEqual(readRelease("release-9", null, list), { state: "missing" });
});

test("a listed release whose notes did not answer is not reported as missing", () => {
  assert.deepEqual(readRelease("release-1", null, list), { state: "unanswered", listed: { slug: "release-1" } });
});

test("nothing answered at all: not missing either", () => {
  assert.deepEqual(readRelease("release-1", null, null), { state: "unanswered", listed: null });
});
