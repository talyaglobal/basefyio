// Unit tests of the build's input checks (security review 2026-12-15, F1).
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { bundledModules, errorLine, OUTSIDE_ERROR, redactPaths, refusedInputs, refusedSpecifier, sanitizeDenoJson, sanitizePackageJson, specifiers } from "./build.ts";

Deno.test("specifiers are found in every import form", () => {
  const code = `import a from "./a.ts"; import "./b.ts"; export { c } from './c.ts'; const d = await import("./d.ts");
    const e = require("./e.js"); import.meta.resolve("./f.ts"); import { g,
      h } from "npm:x@1";`;
  assertEquals(specifiers(code).sort(), ["./a.ts", "./b.ts", "./c.ts", "./d.ts", "./e.js", "./f.ts", "npm:x@1"].sort());
  // Without whitespace, or with a comment in between (N1).
  assertEquals(specifiers(`import{x}from"../x";const y=await import/**/("../y");export*from'../z'`).sort(), ["../x", "../y", "../z"]);
});

Deno.test("refused specifiers: file URLs, absolute paths, escapes, other schemes", () => {
  for (const s of ["file:///etc/passwd", "FILE:/x", "/etc/passwd", "\\\\host\\share", "C:/x", "../x.ts", "./a/../../x.ts", "data:text/javascript,1", "http://x"]) {
    assert(refusedSpecifier(s, "index.ts"), s);
  }
  for (const s of ["./x.ts", "./lib/../x.ts", "npm:zod@3", "jsr:@std/assert@1", "node:fs", "https://deno.land/x/y.ts", "zod"]) {
    assertEquals(refusedSpecifier(s, "index.ts"), null, s);
  }
  assertEquals(refusedSpecifier("../x.ts", "lib/a.ts"), null);
});

Deno.test("deno.json keeps the import map and JSX options only, with at least one day of dependency age", () => {
  const out = sanitizeDenoJson(JSON.stringify({
    imports: { zod: "npm:zod@3" }, unstable: ["raw-imports"], lock: "/etc/x", links: ["/"], nodeModulesDir: "manual", vendor: true,
    compilerOptions: { jsx: "react-jsx", jsxImportSource: "npm:react", allowJs: true }, minimumDependencyAge: "P0D",
  }));
  assertEquals(out, { imports: { zod: "npm:zod@3" }, compilerOptions: { jsx: "react-jsx", jsxImportSource: "npm:react" }, minimumDependencyAge: "P1D" });
  assertThrows(() => sanitizeDenoJson(JSON.stringify({ imports: { x: "file:///proc/1/environ" } })));
  assertThrows(() => sanitizeDenoJson(JSON.stringify({ imports: { x: "/etc/passwd" } })));
  assertThrows(() => sanitizeDenoJson(JSON.stringify({ scopes: { "/": { x: "../../x" } } })));
  assertThrows(() => sanitizeDenoJson("// jsonc\n{}"));
  assertEquals(sanitizeDenoJson(null), { minimumDependencyAge: "P1D" });
});

Deno.test("package.json keeps registry dependencies only", () => {
  assertEquals(sanitizePackageJson(JSON.stringify({ name: "x", scripts: { postinstall: "x" }, dependencies: { zod: "^3.0.0" }, workspaces: ["/"] })), { private: true, dependencies: { zod: "^3.0.0" } });
  for (const v of ["file:/etc", "link:../x", "git+https://x", "github:a/b", "https://x/y.tgz", "../x", "/x", "portal:x", "workspace:*"]) {
    assertThrows(() => sanitizePackageJson(JSON.stringify({ dependencies: { a: v } })), Error, undefined, v);
  }
});

Deno.test("the bundle's module list is read from its path comments", () => {
  const code = "// ../../cache/npm/registry.npmjs.org/zod/3.23.8/lib/index.mjs\nvar a;\n// index.ts\nvar b;\n// /etc/secret.json\nvar c = {};\n// ../build-other/APIKEY\n// deno:https://jsr.io/@std/x/1/mod.ts\n";
  assertEquals(bundledModules(code), ["../../cache/npm/registry.npmjs.org/zod/3.23.8/lib/index.mjs", "index.ts", "/etc/secret.json", "../build-other/APIKEY"]);
});

Deno.test("N1: the source map's inputs must be in the build directory or the npm cache", () => {
  const dir = "/w/build-a", deno = "/cache/deno", out = "/w/build-a/out";
  assertEquals(refusedInputs(["../index.ts", "../lib/a.ts", "../../../cache/deno/npm/registry.npmjs.org/zod/3/x.mjs", "https://jsr.io/@std/x/1/a.ts"], out, dir, deno), null);
  for (const bad of [["../../build-b/APIKEY"], ["../../../etc/passwd"], ["/proc/1/environ"], ["../../../cache/deno/gen/file/w/build-b/index.ts.js"], ["file:///etc/x"], ["data:x"], ["./_bf_entry.js"], [], null]) {
    assert(refusedInputs(bad, out, dir, deno), JSON.stringify(bad));
  }
});

Deno.test("N1: paths outside the build directory never reach the log", () => {
  const t = redactPaths('No loader is configured for "" files: ../build-other/.env at /w/build-a/index.ts and /etc/passwd, file:///x/y', "/w/build-a", "/w/build-a");
  assert(!t.includes("build-other") && !t.includes("/etc/passwd") && !t.includes("file:///x"), t);
  assert(t.includes("./index.ts"), t);
});

Deno.test("L4: any bundler error outside the build directory gives one generic message", () => {
  const dir = "/w/build-a", made = "/w/build-a";
  const outside = [
    'Module not found "file:///w/build-b/secret.ts".\n    at file:///w/build-a/index.ts:1:8',
    "Unexpected token\n    at file:///cache/deno/npm/registry.npmjs.org/x/1/index.js:3:1",
    "Unexpected token\n    at file:///w/build-b/index.ts:3:1",
    "Unexpected token\n    at file:///w/build-a/out/bundle.js:3:1",
    'Requires read access to "/etc/passwd"',
    "Some error without a location naming /etc/hosts",
    "Some error without a location at all",
  ];
  for (const t of outside) assertEquals(errorLine(t, dir, made), OUTSIDE_ERROR, t);
  const own = errorLine("Expected ';', got 'x'\n    at file:///w/build-a/lib/a.ts:3:5", dir, made);
  assert(own !== OUTSIDE_ERROR && own.includes("Expected") && !own.includes("/w/build-a"), own);
  // A specifier the user wrote may be named.
  const spec = errorLine('Module not found "npm:nope@1".\n    at file:///w/build-a/index.ts:1:8', dir, made);
  assert(spec.includes("npm:nope@1"), spec);
});
