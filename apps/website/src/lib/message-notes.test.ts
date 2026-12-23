import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Nothing reads messages-notes at run time, so a note about a renamed key would go unnoticed.
const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

test("every translator note names a key of its English catalog", () => {
  const folder = `${root}/messages-notes`;
  for (const file of existsSync(folder) ? readdirSync(folder) : []) {
    const catalog = read(`${root}/messages/en/${file}`);
    for (const path of Object.keys(read(`${folder}/${file}`))) {
      const node = path.split(".").reduce((at, part) => at?.[part], catalog);
      assert.notEqual(node, undefined, `${file}: no message under "${path}"`);
    }
  }
});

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
