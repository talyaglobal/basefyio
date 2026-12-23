import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

// An apostrophe also starts an ICU quotation before < (a tag) and # (a plural's number). The braces are
// checked by scripts/i18n-verify.mjs, for every language.
test("no English message quotes a tag or a plural number away by accident", () => {
  const folder = `${root}/messages/en`;
  const check = (value: unknown, at: string): void => {
    if (typeof value === "string") assert.doesNotMatch(value, /(?<!')'(?=[<#])/, at);
    else for (const [key, below] of Object.entries(value as object)) check(below, `${at}.${key}`);
  };
  for (const file of readdirSync(folder)) check(read(`${folder}/${file}`), file);
});
