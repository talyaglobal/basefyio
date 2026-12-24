import assert from "node:assert/strict";
import { test } from "node:test";
import { readRelease, withTranslatedReleases } from "./changelog-read.ts";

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

test("translated entries stand in for their English ones; what does not name its language is not one", () => {
  const english = [{ slug: "b", title: "B" }, { slug: "a", title: "A" }];
  assert.deepEqual(withTranslatedReleases<{ slug: string; title: string; lang?: string }>(english, [{ slug: "a", title: "Bir", lang: "tr" }], "tr"), [english[0], { slug: "a", title: "Bir", lang: "tr" }]);
  // A dashboard of the release before answers with the whole English list.
  assert.equal(withTranslatedReleases(english, english, "tr"), english);
  assert.equal(withTranslatedReleases(english, null, "tr"), english);
});
