import assert from "node:assert/strict";
import test from "node:test";
import { clampDescription } from "./seo/clamp-description.ts";

/** A description that is cut right after `word`. */
const long = (word: string) => `${"a ".repeat((156 - word.length) / 2)}${word} and more text that does not fit`;

test("a short description is left alone", () => {
  assert.equal(clampDescription("Databases, auth and storage."), "Databases, auth and storage.");
});

test("the cut keeps a final s and drops trailing punctuation and space", () => {
  assert.ok(clampDescription(long("projects")).endsWith(" projects…"));
  assert.ok(clampDescription(long("bills.")).endsWith(" bills…"));
  assert.ok(clampDescription(long("hosted, -")).endsWith(" hosted…"));
});
