// Unit tests of the build's input checks (security review 2026-12-15, F1).
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { bundledModules, refusedSpecifier, sanitizeDenoJson, sanitizePackageJson, specifiers } from "./build.ts";

Deno.test("specifiers are found in every import form", () => {
  const code = `import a from "./a.ts"; import "./b.ts"; export { c } from './c.ts'; const d = await import("./d.ts");
    const e = require("./e.js"); import.meta.resolve("./f.ts"); import { g,
      h } from "npm:x@1";`;
  assertEquals(specifiers(code).sort(), ["./a.ts", "./b.ts", "./c.ts", "./d.ts", "./e.js", "./f.ts", "npm:x@1"].sort());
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
  const code = "// ../../cache/npm/registry.npmjs.org/zod/3.23.8/lib/index.mjs\nvar a;\n// index.ts\nvar b;\n// /etc/secret.json\nvar c = {};\n// just a comment\n";
  assertEquals(bundledModules(code), ["../../cache/npm/registry.npmjs.org/zod/3.23.8/lib/index.mjs", "index.ts", "/etc/secret.json"]);
});
