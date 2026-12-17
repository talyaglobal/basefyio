// Unit tests of the build's input checks (security review 2026-12-15, F1).
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { bundledModules, errorLine, OUTSIDE_ERROR, redactPaths, refusedInputs, refusedSpecifier, routeBuiltinImports, sanitizeDenoJson, sanitizePackageJson, specifiers } from "./build.ts";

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

// ── Stage 14: new build inputs (shared code, deno.jsonc, deno.lock, static files) ──

import { isStaticFile, sanitizeDenoLock, stripJsonc } from "./build.ts";
import { isArchive, packArtefact, refusedAssetPath, unpackArtefact } from "./artefact.ts";
import { gzip, writeTar } from "./tar.ts";

Deno.test("shared code: an import may reach fn/ and _shared/, nothing else in the build directory", () => {
  const roots = ["fn", "_shared"];
  for (const s of ["../_shared/x.ts", "./lib/../../_shared/a/b.ts", "./x.ts"]) assertEquals(refusedSpecifier(s, "fn/index.ts", roots), null, s);
  assertEquals(refusedSpecifier("../fn/index.ts", "_shared/x.ts", roots), null);
  assertEquals(refusedSpecifier("./y.ts", "_shared/x.ts", roots), null);
  for (const s of ["../x.ts", "../out/_bf_entry.js", "../../x.ts", "../_shared", "../_sharedx/a.ts", "../../build-other/APIKEY", "../_bf_pre.ts"]) {
    assert(refusedSpecifier(s, "fn/index.ts", roots), s);
  }
  for (const s of ["../../x.ts", "../out/a.js", "../deno.json"]) assert(refusedSpecifier(s, "_shared/x.ts", roots), s);
  // The import map of a function's deno.json may point at the shared directory, never past it.
  const ok = sanitizeDenoJson(JSON.stringify({ imports: { "@shared/": "../_shared/", "@lib": "./lib/mod.ts" } }), { from: "fn/deno.json", roots });
  assertEquals(ok.imports, { "@shared/": "../_shared/", "@lib": "./lib/mod.ts" });
  for (const v of ["../", "../../", "../out/", "../../build-other/"]) {
    assertThrows(() => sanitizeDenoJson(JSON.stringify({ imports: { x: v } }), { from: "fn/deno.json", roots }), Error, undefined, v);
  }
  assertThrows(() => sanitizeDenoJson(JSON.stringify({ scopes: { "../../": { x: "npm:x" } } }), { from: "fn/deno.json", roots }));
});

Deno.test("N1 with shared code: the source map may list fn/, _shared/ and the npm cache only", () => {
  const dir = "/w/build-a", deno = "/cache/deno", out = "/w/build-a/out", roots = ["fn", "_shared"];
  assertEquals(refusedInputs(["../fn/index.ts", "../_shared/a.ts", "../fn/_bf_entry.ts", "../../../cache/deno/npm/registry.npmjs.org/zod/3/x.mjs"], out, dir, deno, roots), null);
  for (const bad of [["../deno.json"], ["../x.ts"], ["./_bf_entry.js"], ["../_sharedx/a.ts"], ["../../build-b/fn/index.ts"], ["/etc/passwd"]]) {
    assert(refusedInputs(bad, out, dir, deno, roots), JSON.stringify(bad));
  }
});

Deno.test("deno.jsonc: comments and trailing commas are read, strings are left alone, then the same rules apply", () => {
  const text = `// config\n{\n  /* map */ "imports": { "zod": "npm:zod@3", "u": "https://deno.land/x/a//b.ts", },\n  "compilerOptions": { "jsx": "react-jsx", },\n}\n`;
  assertEquals(JSON.parse(stripJsonc(text)).imports.u, "https://deno.land/x/a//b.ts");
  assertEquals(sanitizeDenoJson(text, { jsonc: true }).imports, { zod: "npm:zod@3", u: "https://deno.land/x/a//b.ts" });
  assertEquals(JSON.parse(stripJsonc(`{"a": "x, }", "b": "/* no */"}`)), { a: "x, }", b: "/* no */" });
  assertThrows(() => sanitizeDenoJson(`{ "imports": { "x": "file:///etc/passwd", }, }`, { jsonc: true }));
  assertThrows(() => sanitizeDenoJson(`{ "imports": { "x": "/etc/passwd" } // c\n}`, { jsonc: true }));
  assertThrows(() => sanitizeDenoJson(`not json`, { jsonc: true }), Error, "deno.jsonc");
});

const LOCK = {
  version: "5",
  specifiers: { "npm:zod@^3.22": "3.22.4", "jsr:@std/assert@1": "1.0.0" },
  jsr: { "@std/assert@1.0.0": { integrity: "0e4f", dependencies: ["jsr:@std/internal"] } },
  npm: { "zod@3.22.4": { integrity: "sha512-x" }, "@types/node@20.0.0": { integrity: "sha512-y", dependencies: ["undici-types"], tarball: "https://registry.npmjs.org/@types/node/-/node-20.0.0.tgz" } },
  remote: { "https://deno.land/x/a/mod.ts": "a".repeat(64) },
  workspace: { dependencies: ["jsr:@std/assert@1", "npm:zod@^3.22"], packageJson: { dependencies: ["npm:zod@^3.22"] } },
};

Deno.test("deno.lock keeps registry pins only", () => {
  assertEquals(sanitizeDenoLock(JSON.stringify(LOCK)), LOCK);
  const bad: Array<[string, unknown]> = [
    ["version", "3"],
    ["specifiers", { "file:///x": "1" }],
    ["specifiers", { "npm:x@1": "file:../x" }],
    ["specifiers", { "npm:x@1": "../../x" }],
    ["npm", { "x@1.0.0": { integrity: "sha512-x", tarball: "https://evil.example/x.tgz" } }],
    ["npm", { "x@1.0.0": { integrity: "sha512-x", tarball: "file:///etc/passwd" } }],
    ["npm", { "x@1.0.0": { integrity: "sha512-x", resolved: "/etc" } }],
    ["npm", { "x@1.0.0": { dependencies: ["y@link:/etc"] } }],
    ["jsr", { "@a/b@1": { integrity: "x", path: "/etc" } }],
    ["remote", { "https://evil.example/a.ts": "a".repeat(64) }],
    ["remote", { "file:///etc/passwd": "a".repeat(64) }],
    ["redirects", { "https://deno.land/x/a": "https://evil.example/a" }],
    ["workspace", { members: { "../other": {} } }],
    ["workspace", { links: ["/etc"] }],
    ["workspace", { dependencies: ["file:///etc/passwd"] }],
    ["patches", {}],
    ["links", ["/"]],
  ];
  for (const [k, v] of bad) assertThrows(() => sanitizeDenoLock(JSON.stringify({ ...LOCK, [k]: v })), Error, undefined, `${k}: ${JSON.stringify(v)}`);
  assertThrows(() => sanitizeDenoLock("not json"));
  assertThrows(() => sanitizeDenoLock("{}"));
});

Deno.test("static files: non-code, non-config, non-hidden files are shipped", () => {
  for (const p of ["data.json", "a/b.txt", "mod.wasm", "img/logo.png", "README.md"]) assert(isStaticFile(p), p);
  for (const p of ["index.ts", "lib/a.js", "deno.json", "deno.jsonc", "deno.lock", "package.json", ".env", "a/.secret", ".npmrc", "x/.npmrc", "_bf_x.json", "a/_bf_y.txt", "index.js"]) {
    assert(!isStaticFile(p), p);
  }
});

Deno.test("artefact: v1 is the bundle unchanged; v2 carries the bundle and static files and reads back", async () => {
  const bundle = new TextEncoder().encode("export default 1;");
  assertEquals(await packArtefact(bundle, []), bundle);
  const v1 = await unpackArtefact(bundle, 1024);
  assertEquals(v1.assets, []);
  const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const v2 = await packArtefact(bundle, [{ path: "data/a.json", data: new TextEncoder().encode("{}") }, { path: `${"d".repeat(120)}/${"f".repeat(90)}.wasm`, data: wasm }]);
  assert(isArchive(v2));
  const back = await unpackArtefact(v2, 1024 * 1024);
  assertEquals(back.bundle, bundle);
  assertEquals(back.assets.map((a) => a.path), ["data/a.json", `${"d".repeat(120)}/${"f".repeat(90)}.wasm`]);
  assertEquals(back.assets[1].data, wasm);
});

Deno.test("artefact: a pushed archive with a bad path, no bundle, two bundles or too many bytes is refused at load", async () => {
  const b = new TextEncoder().encode("x");
  const raw = (names: string[]) => {
    // writeTar refuses unsafe paths itself, so the hostile ones are written by hand.
    const enc = new TextEncoder();
    const parts: Uint8Array[] = [];
    for (const n of names) {
      const h = new Uint8Array(512);
      h.set(enc.encode(n), 0);
      h.set(enc.encode("0000644\0"), 100);
      h.set(enc.encode("00000000001\0"), 124);
      h.set(enc.encode("0"), 156);
      parts.push(h, new Uint8Array(512).fill(120, 0, 1));
    }
    parts.push(new Uint8Array(1024));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) (out.set(p, o), o += p.length);
    return out;
  };
  for (const names of [["index.js", "../x"], ["index.js", "/etc/x"], ["index.js", "a/../../x"], ["a.json"], ["index.js", "index.js"], ["index.js", ".env"], ["index.js", "_bf_entry.ts"], ["index.js", "a", "a/b"]]) {
    let threw = false;
    try {
      await unpackArtefact(await gzip(raw(names)), 1024 * 1024);
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(names));
  }
  let big = false;
  try {
    await unpackArtefact(await gzip(writeTar([{ path: "index.js", data: b }, { path: "a.bin", data: new Uint8Array(5000) }])), 1000);
  } catch {
    big = true;
  }
  assert(big);
  for (const p of ["../x", "a/../b", ".env", "index.js", "_bf_x", "a\\b", "/x"]) assert(refusedAssetPath(p), p);
});

Deno.test("bundle: every import of node:tls and node:http2 goes to the routed connect; other imports are left alone", () => {
  const code = [
    'import { connect as connect2 } from "node:tls";',
    'import * as T from "node:tls";',
    'import tlsD, { TLSSocket as TS } from "node:tls";',
    'import { connect as h2 } from "node:http2";',
    'import { createConnection } from "node:net";',
    'import "node:tls";',
    'var d = await import("node:tls");',
    'var tls = __require("node:tls");',
    'console.log("import { connect } from \'node:tls\'");',
  ].join("\n");
  const out = routeBuiltinImports(code).split("\n");
  for (const i of [0, 1, 2, 3, 6]) assert(/(from |import\()"data:text\/javascript,/.test(out[i]), out[i]);
  assert(out[0].startsWith("import { connect as connect2 } from ") && out[2].startsWith("import tlsD, { TLSSocket as TS } from "));
  assert(decodeURIComponent(out[0]).includes('export * from "node:tls"') && decodeURIComponent(out[3]).includes('export * from "node:http2"'));
  for (const i of [4, 5, 7, 8]) assertEquals(out[i], code.split("\n")[i]);
  // Once is enough: the forwarding modules hold no import a second pass would match.
  assertEquals(routeBuiltinImports(out.join("\n")), out.join("\n"));
});
