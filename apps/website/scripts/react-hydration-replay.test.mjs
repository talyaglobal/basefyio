import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { patch } = require("./react-hydration-replay.cjs");

// Next.js serves the experimental build instead once an experimental React feature is switched on.
const builds = ["react-dom", "react-dom-experimental"].flatMap((build) => ["production", "development"].map((mode) => [build, mode]));
for (const [build, mode] of builds) {
  test(`the ${build} of the installed Next.js still needs and takes the hydration fixes (${mode})`, () => {
    const file = new URL(`../node_modules/next/dist/compiled/${build}/cjs/react-dom-client.${mode}.js`, import.meta.url);
    const patched = patch(readFileSync(file, "utf8"));
    assert.match(patched, /resetHooksOnUnwind\((\w+)\);\s*if \(\1 === hydrationParentFiber\)/);
    assert.match(patched, /workInProgress\.flags &= 66060290;/);
    assert.throws(() => patch(patched), /expected one place in react-dom-client/);
  });
}
