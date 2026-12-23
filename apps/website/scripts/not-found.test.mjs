// The root not-found.tsx draws nothing in a page whose address has no parameter (its comment says why). A page there
// that called notFound() would leave its reader with an empty screen.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const callers = readdirSync(SRC, { recursive: true }).filter(
  (file) => /\.tsx?$/.test(file) && /\bnotFound\(\)/.test(readFileSync(path.join(SRC, file), "utf8").replace(/^\s*(\*|\/\/).*$/gm, "")),
);

test("notFound() is called only from pages whose address has a parameter", () => {
  assert.ok(callers.length > 5, "the pages were found");
  for (const file of callers) assert.match(file, /^app\/.*\[.*\/page\.tsx$/, `${file}: see src/app/not-found.tsx`);
});
