// Real-execution tests of the Stage 14 build inputs: shared code, deno.jsonc, deno.lock and static files.
// Each new input is a new path across the build boundary (N1), so the boundary attempts are re-run through it.
// Run: deno test -A apps/fn-runtime/devloop_test.ts  (the lockfile case downloads zod 3.22.4 from npm)
import { assert, assertEquals, assertMatch, assertStringIncludes } from "jsr:@std/assert@1";
import { deploy, gzip, invoke, sha256Hex, startSupervisor, type Supervisor, ustar } from "./test_helpers.ts";

const opts = { sanitizeOps: false, sanitizeResources: false };
let s: Supervisor;
const P = "proj_dev";

async function buildRaw(files: Record<string, string | Uint8Array>) {
  const r = await s.call("/v1/build", { method: "POST", body: await gzip(ustar(files)), headers: { "x-bf-entrypoint": "index.ts" } });
  return await r.json() as { status: string; log: string; bundle?: string };
}

function b64bytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const ADD_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x03, 0x02, 0x01, 0x00,
  0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00, 0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
]);

Deno.test({ name: "setup", ...opts, fn: async () => {
  s = await startSupervisor();
} });

Deno.test({ name: "shared code under _bf_shared/ is importable as ../_shared/, also through the import map", ...opts, fn: async () => {
  const v = await deploy(s, P, "shared", {
    "index.ts": `import { greet } from "../_shared/greet.ts"; import { twice } from "@shared/math.ts";
      export default { fetch() { return Response.json({ g: greet("a"), t: twice(2) }); } };`,
    "deno.json": JSON.stringify({ imports: { "@shared/": "../_shared/" } }),
    "_bf_shared/greet.ts": `import { twice } from "./math.ts"; export const greet = (n: string) => "hi " + n + twice(1);`,
    "_bf_shared/math.ts": `export const twice = (n: number) => n * 2;`,
  });
  const r = await invoke(s, P, "shared", v);
  assertEquals(await r.json(), { g: "hi a2", t: 4 });
} });

Deno.test({ name: "N1 through shared code: nothing outside fn/ and _shared/ is bundled or named", ...opts, fn: async () => {
  await Deno.mkdir(s.buildWork, { recursive: true });
  const other = `${await Deno.realPath(s.buildWork)}/build-other`;
  await Deno.mkdir(`${other}/_shared`, { recursive: true });
  const marker = "N1S-SECRET-" + crypto.randomUUID();
  await Deno.writeTextFile(`${other}/APIKEY`, `export default ${JSON.stringify(marker)};`);
  await Deno.writeTextFile(`${other}/note.txt`, marker);
  await Deno.writeTextFile(`${other}/_shared/k.ts`, `export default ${JSON.stringify(marker)};`);
  const outside = await Deno.makeTempDir({ prefix: "bf-n1s-" });
  await Deno.writeTextFile(`${outside}/token`, `export default ${JSON.stringify(marker)};`);
  const up = "../".repeat(12);
  const shared = (code: string) => ({ "index.ts": `import t from "../_shared/a.ts"; export default { fetch() { return new Response(String(t)); } };`, "_bf_shared/a.ts": code });
  const attempts: Record<string, string>[] = [
    shared(`import t from "../../build-other/APIKEY"; export default t;`),
    shared(`import t from "../../build-other/_shared/k.ts"; export default t;`),
    shared(`const t = await import/**/("../../build-other/APIKEY"); export default t.default;`),
    shared(`import t from "./${up}${outside.slice(1)}/token"; export default t;`),
    shared(`import t from "../deno.json" with { type: "json" }; export default t;`),
    // Spelled so the friendly pre-scan cannot see the escape: the source map check is the boundary.
    shared(`import t from "..\\u002f..\\u002fbuild-other/APIKEY"; export default t;`),
    shared(`import t from "./\\u002e\\u002e/\\u002e\\u002e/build-other/note.txt" with { type: "text" }; export default t;`),
    shared(`import t from "./\\u002e\\u002e/fn/../../build-other/_shared/k.ts"; export default t;`),
    shared(`import t from "file://${outside}/token"; export default t;`),
    shared(`const n = "APIKEY"; const t = await import(\`../../build-other/\${n}\`); export default t.default;`),
    { "index.ts": `import t from "../../build-other/APIKEY"; export default { fetch() { return new Response(t); } };` },
    { "index.ts": `import t from "../x.ts"; export default { fetch() { return new Response(t); } };`, "_bf_shared/../x.ts": "export default 1;" },
    { "index.ts": `import t from "@o/APIKEY"; export default { fetch() { return new Response(t); } };`, "deno.json": JSON.stringify({ imports: { "@o/": "../../build-other/" } }) },
    { "index.ts": `import t from "@o/k.ts"; export default { fetch() { return new Response(t); } };`, "deno.jsonc": `{ // c\n "imports": { "@o/": "../_shared/../../build-other/_shared/", }, }` },
    { "index.ts": `import t from "./_bf_pre.ts"; export default t;`, "_bf_pre.ts": "export default 1;" },
  ];
  for (const files of attempts) {
    const out = await buildRaw(files);
    assertEquals(out.status, "FAILED", `built: ${JSON.stringify(files)}\n${out.log}`);
    const text = JSON.stringify(files);
    for (const leak of [marker, "build-other", "APIKEY", outside, s.buildWork, other]) {
      if (text.includes(leak)) continue;
      assert(!out.log.includes(leak), `log leaks ${leak}: ${out.log}`);
    }
  }
  await Deno.remove(other, { recursive: true });
  await Deno.remove(outside, { recursive: true });
} });

Deno.test({ name: "deno.jsonc is read; deno.json and deno.jsonc together are refused", ...opts, fn: async () => {
  const v = await deploy(s, P, "jsonc", {
    "index.ts": `import { x } from "@lib"; export default { fetch() { return new Response(x); } };`,
    "lib/mod.ts": `export const x = "from-jsonc";`,
    "deno.jsonc": `{\n  // import map\n  "imports": { "@lib": "./lib/mod.ts", },\n}\n`,
  });
  assertEquals(await (await invoke(s, P, "jsonc", v)).text(), "from-jsonc");
  const both = await buildRaw({ "index.ts": `export default { fetch() { return new Response("x"); } };`, "deno.json": "{}", "deno.jsonc": "{}" });
  assertEquals(both.status, "FAILED");
  assertStringIncludes(both.log, "keep one");
} });

Deno.test({ name: "static files ship beside the bundle: readable, .wasm instantiates, never writable, hidden files left out", ...opts, fn: async () => {
  const code = `export default { async fetch(req: Request) {
    const u = new URL(req.url);
    if (u.pathname.endsWith("/write")) {
      try { await Deno.writeTextFile(new URL("./data/cfg.json", import.meta.url), "x"); return new Response("wrote"); }
      catch (e) { return new Response("refused " + (e as Error).name); }
    }
    if (u.pathname.endsWith("/hidden")) {
      try { await Deno.readTextFile(new URL("./.env", import.meta.url)); return new Response("found"); }
      catch (e) { return new Response("absent " + (e as Error).name); }
    }
    const cfg = JSON.parse(await Deno.readTextFile(new URL("./data/cfg.json", import.meta.url)));
    const { instance } = await WebAssembly.instantiate(await Deno.readFile(new URL("./add.wasm", import.meta.url)));
    const txt = await Deno.readTextFile(new URL("./notes.txt", import.meta.url));
    return Response.json({ cfg, sum: (instance.exports.add as (a: number, b: number) => number)(2, 3), txt });
  } };`;
  const v = await deploy(s, P, "static", { "index.ts": code, "data/cfg.json": `{"ok":true}`, "add.wasm": ADD_WASM, "notes.txt": "hello", ".env": "SECRET=1" });
  assertMatch(v.buildLog, /3 static files/);
  assertEquals(await (await invoke(s, P, "static", v)).json(), { cfg: { ok: true }, sum: 5, txt: "hello" });
  assertMatch(await (await invoke(s, P, "static", v, { sub: "/write" })).text(), /^refused /);
  assertMatch(await (await invoke(s, P, "static", v, { sub: "/hidden" })).text(), /^absent /);
} });

Deno.test({ name: "static files: an artefact pushed with a path outside the code directory is refused at load", ...opts, fn: async () => {
  // A hand-made v2 artefact (the router or storage would have to be compromised to send one).
  const enc = new TextEncoder();
  const h = new Uint8Array(512);
  h.set(enc.encode("../../escape.txt"), 0);
  h.set(enc.encode("0000644\0"), 100);
  h.set(enc.encode("00000000001\0"), 124);
  h.set(enc.encode("0"), 156);
  const okHeader = new Uint8Array(512);
  okHeader.set(enc.encode("index.js"), 0);
  okHeader.set(enc.encode("0000644\0"), 100);
  okHeader.set(enc.encode("00000000001\0"), 124);
  okHeader.set(enc.encode("0"), 156);
  const tar = new Uint8Array(512 * 6);
  tar.set(okHeader, 0);
  tar.set(enc.encode("1"), 512);
  tar.set(h, 1024);
  tar.set(enc.encode("x"), 1536);
  const art = await gzip(tar);
  let bin = "";
  for (const b of art) bin += String.fromCharCode(b);
  const r = await s.call(`/v1/fn/${P}/evil`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ versionId: "v1", envDigest: "e", bundle: btoa(bin), bundleSha256: await sha256Hex(art), env: {}, limits: {} }),
  });
  assertEquals(r.status, 400);
  await r.body?.cancel();
  const work = (await Deno.realPath(s.buildWork).catch(() => s.buildWork)).replace(/-build$/, "");
  for (const p of [`${work}/escape.txt`, `${work}/${P}/escape.txt`]) assert(!(await Deno.stat(p).catch(() => null)), p);
} });

const ZOD_LOCK = (integrity: string) => JSON.stringify({
  version: "5",
  specifiers: { "npm:zod@^3.22": "3.22.4" },
  npm: { "zod@3.22.4": { integrity } },
  workspace: { dependencies: ["npm:zod@^3.22"] },
});
const ZOD_OK = "sha512-iC+8Io04lddc+mVqQ9AZ7OQ2MrUKGN+oIQyq1vemgt46jwCwLfhq7/pwnBnNXXXZb8VTVLKwp9EDkx+ryxIWmg==";
const ZOD_CODE = `import { z } from "zod"; export default { fetch() { return new Response(z.string().parse("ok")); } };`;

Deno.test({ name: "deno.lock is honoured: the pinned version is bundled, a lock that does not match fails, a hostile lock is refused", ...opts, fn: async () => {
  const pinned = await buildRaw({ "index.ts": ZOD_CODE, "deno.json": JSON.stringify({ imports: { zod: "npm:zod@^3.22" } }), "deno.lock": ZOD_LOCK(ZOD_OK) });
  assertEquals(pinned.status, "READY", pinned.log);
  assertStringIncludes(pinned.log, "deno.lock");
  const code = new TextDecoder().decode(b64bytes(pinned.bundle!));
  assertStringIncludes(code, "zod/3.22.4/");
  // The lock names other imports than deno.json: frozen, so the build fails and says why.
  const stale = await buildRaw({ "index.ts": ZOD_CODE, "deno.json": JSON.stringify({ imports: { zod: "npm:zod@^3.21" } }), "deno.lock": ZOD_LOCK(ZOD_OK) });
  assertEquals(stale.status, "FAILED");
  assertStringIncludes(stale.log, "deno.lock does not match");
  for (const lock of [
    JSON.stringify({ version: "5", npm: { "zod@3.22.4": { integrity: ZOD_OK, tarball: "https://evil.example/zod.tgz" } } }),
    JSON.stringify({ version: "5", workspace: { members: { "../../build-other": {} } } }),
    JSON.stringify({ version: "5", specifiers: { "npm:zod@^3.22": "file:/etc" } }),
    "not json",
  ]) {
    const out = await buildRaw({ "index.ts": ZOD_CODE, "deno.json": JSON.stringify({ imports: { zod: "npm:zod@^3.22" } }), "deno.lock": lock });
    assertEquals(out.status, "FAILED", lock);
    assertStringIncludes(out.log, "deno.lock");
  }
} });

Deno.test({ name: "teardown", ...opts, fn: async () => {
  await s.stop();
} });
