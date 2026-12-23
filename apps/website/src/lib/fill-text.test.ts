import assert from "node:assert/strict";
import test from "node:test";
import { fillParts, fillText } from "./fill-text.ts";

test("fills each place with its value", () => {
  assert.equal(
    fillText("Nothing for “{query}”. Showing results for “{corrected}”.", { query: "atuh", corrected: "auth" }),
    "Nothing for “atuh”. Showing results for “auth”.",
  );
  assert.equal(fillText("{tab} pages", { tab: "Guides" }), "Guides pages");
});

test("shows a value as typed", () => {
  assert.equal(fillText("“{query}” {corrected}", { query: "{corrected} $& $1", corrected: "x" }), "“{corrected} $& $1” x");
});

test("keeps a place that has no value", () => {
  assert.equal(fillText("{keys} to move {toString}", {}), "{keys} to move {toString}");
});

test("puts other things than text into a place, wherever the translation has it", () => {
  const keys = { key: "↑" };
  assert.deepEqual(fillParts("{keys} to move", { keys }), ["", keys, " to move"]);
  assert.deepEqual(fillParts("move: {keys}", { keys }), ["move: ", keys, ""]);
});
