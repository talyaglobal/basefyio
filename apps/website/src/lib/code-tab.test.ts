import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { codeTabId } from "./docs/code-tab.ts";

test("a code tab is remembered by an id that no language changes", () => {
  // A shell tab shows "Terminal" in English and another word elsewhere; its id stays.
  assert.equal(codeTabId({ lang: "bash" }), "Terminal");
  assert.equal(codeTabId({ lang: "typescript" }), "TypeScript");
  assert.equal(codeTabId({ lang: "yaml" }), "yaml");
  assert.equal(codeTabId({ lang: "bash", title: "curl" }), "curl");
});

test("choices saved before the id existed are still found: they are the English labels", () => {
  const terminal = JSON.parse(fs.readFileSync(new URL("../../messages/en/ui.json", import.meta.url), "utf8")).code.terminal;
  assert.equal(codeTabId({ lang: "bash" }), terminal);
});
