import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

// One apostrophe before { } < or # starts an ICU quotation, which prints the argument's name instead
// of its value. The quotation mark itself is written twice: ''{command}''.
test("no English message quotes an argument away by accident", () => {
  const folder = `${root}/messages/en`;
  const check = (value: unknown, at: string): void => {
    if (typeof value === "string") assert.doesNotMatch(value, /(?<!')'(?=[{}<#])(?!'')/, at);
    else for (const [key, below] of Object.entries(value as object)) check(below, `${at}.${key}`);
  };
  for (const file of readdirSync(folder)) check(read(`${folder}/${file}`), file);
});
