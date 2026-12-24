import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// Owner, 2026-12-23: the feature names are translated like any other word, in labels and in prose.
const messages = new URL("../../../messages/", import.meta.url);
const english = /(?<![A-Za-z0-9_{.])(Auth|Storage|Realtime|Advisors|Flows|Functions)(?![A-Za-z0-9_}])/;

function strings(value: unknown, path: string): Array<[string, string]> {
  if (typeof value === "string") return [[path, value]];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => strings(v, `${path}.${k}`));
}

test("no translated catalog keeps a feature name in English", () => {
  const left: string[] = [];
  for (const dir of readdirSync(messages, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name === "en" || dir.name.startsWith(".")) continue;
    for (const file of readdirSync(new URL(`${dir.name}/`, messages))) {
      const catalog = JSON.parse(readFileSync(new URL(`${dir.name}/${file}`, messages), "utf8"));
      for (const [key, text] of strings(catalog, `${dir.name}/${file}`)) if (english.test(text)) left.push(key);
    }
  }
  assert.deepEqual(left, []);
});
