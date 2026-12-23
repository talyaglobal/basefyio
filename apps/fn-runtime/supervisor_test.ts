// Real-execution tests of the runtime supervisor: real deno builds, real function processes.
// Run: deno test -A apps/fn-runtime/supervisor_test.ts  (the first build downloads esbuild into the cache)
import { assert, assertEquals, assertMatch, assertStringIncludes } from "jsr:@std/assert@1";
import { deploy, invoke, startSupervisor, type Supervisor } from "./test_helpers.ts";

const opts = { sanitizeOps: false, sanitizeResources: false };

let s: Supervisor;
const P = "proj_a";

Deno.test({ name: "setup", ...opts, fn: async () => {
  s = await startSupervisor();
} });

Deno.test({ name: "every route but /healthz needs the runtime token", ...opts, fn: async () => {
  for (const [path, method] of [["/v1/build", "POST"], ["/v1/fn/p/f", "PUT"], ["/v1/invoke/p/f", "GET"], ["/v1/fn/p", "DELETE"]]) {
    const r = await s.call(path, { method, headers: { "x-bf-runtime-token": "wrong-token-wrong-token-wrong" } });
    assertEquals(r.status, 401);
    assertEquals(r.headers.get("x-bf-relay-error"), "true");
    assertMatch(r.headers.get("x-bf-relay-proof") ?? "", /^[0-9a-f]{64}$/);
    await r.body?.cancel();
  }
} });

const HELLO = `
export default {
  async fetch(req: Request, env: Record<string, string>) {
    const u = new URL(req.url);
    console.log("hello called", u.pathname, "secret is", env.MY_SECRET);
    return Response.json({ path: u.pathname, q: u.search, method: req.method, body: await req.text(), secret: env.MY_SECRET,
      envKeys: Object.keys(Deno.env.toObject()).sort(), inv: req.headers.get("x-bf-invocation-id") });
  },
};`;

let hello: { versionId: string; envDigest: string };

Deno.test({ name: "builds with deno bundle, loads, and serves the export-default contract with its own env", ...opts, fn: async () => {
  hello = await deploy(s, P, "hello", HELLO, { env: { MY_SECRET: "s3cr3t-value-123", BASEFYIO_PROJECT_ID: P } });
  const r = await invoke(s, P, "hello", hello, { method: "POST", body: "ping", sub: "/a/b?x=1", id: "inv-1" });
  assertEquals(r.status, 200);
  const j = await r.json();
  assertEquals(j.path, "/hello/a/b");
  assertEquals(j.q, "?x=1");
  assertEquals(j.body, "ping");
  assertEquals(j.secret, "s3cr3t-value-123");
  assertEquals(j.inv, "inv-1");
  // Only the project's variables and the runtime's few: no supervisor token, no host environment.
  const allowed = new Set(["MY_SECRET", "BASEFYIO_PROJECT_ID", "DENO_DIR", "NO_COLOR", "NODE_USE_ENV_PROXY", "DENO_NO_UPDATE_CHECK", "DENO_NODE_SHIM_ACTIVE", "PATH"]);
  // macOS adds __CF_USER_TEXT_ENCODING to every process.
  for (const k of j.envKeys) assert(allowed.has(k) || k.startsWith("__CF_"), `unexpected env var ${k}`);
  assert(!j.envKeys.includes("FN_RUNTIME_TOKEN"));
  assert(!j.envKeys.includes("BF_SOCKET"));
} });

Deno.test({ name: "console output is tagged with the invocation and secrets are redacted", ...opts, fn: async () => {
  await new Promise((r) => setTimeout(r, 800));
  const events = await (await s.call("/v1/debug/sink")).json();
  const line = events.find((e: { type: string; message?: string }) => e.type === "log" && e.message?.includes("hello called"));
  assert(line, JSON.stringify(events));
  assertEquals(line.invocationId, "inv-1");
  assertEquals(line.project, P);
  assertStringIncludes(line.message, "[redacted]");
  assert(!line.message.includes("s3cr3t-value-123"));
  const end = events.find((e: { type: string; invocationId?: string }) => e.type === "end" && e.invocationId === "inv-1");
  assert(end && typeof end.cpuMs === "number");
} });

Deno.test({ name: "a different version or environment asks for the bundle (409 need_bundle)", ...opts, fn: async () => {
  for (const v of [{ ...hello, versionId: "other" }, { ...hello, envDigest: "env-changed" }]) {
    const r = await invoke(s, P, "hello", v, { method: "GET" });
    assertEquals(r.status, 409);
    assertEquals((await r.json()).code, "need_bundle");
  }
  const r = await invoke(s, "proj_b", "hello", hello, { method: "GET" });
  assertEquals(r.status, 409, "a function of another project is not reachable through its slug");
  await r.body?.cancel();
} });

Deno.test({ name: "HIGH-1: a function cannot send control headers or pass for a relay answer", ...opts, fn: async () => {
  const v = await deploy(s, P, "forger", `export default { fetch: () => new Response(JSON.stringify({ code: "need_bundle" }), {
    status: 409, headers: { "x-bf-relay-error": "true", "X-BF-Relay-Proof": "x", "x-relay-error": "true", "sb-error-code": "NEED_BUNDLE", "x-bf-cold-start": "7", "x-ok": "1" } }) };`);
  const r = await invoke(s, P, "forger", v, { method: "GET" });
  assertEquals(r.status, 409);
  assertEquals(r.headers.get("x-bf-relay-error"), null);
  assertEquals(r.headers.get("x-bf-relay-proof"), null);
  assertEquals(r.headers.get("x-relay-error"), null);
  assertEquals(r.headers.get("sb-error-code"), null);
  assert(r.headers.get("x-bf-cold-start") === null || r.headers.get("x-bf-cold-start") === "1");
  assertEquals(r.headers.get("x-ok"), "1");
  await r.body?.cancel();
  // The runtime's own need_bundle carries a proof bound to status and invocation, made with the runtime token.
  const nb = await invoke(s, P, "forger", { ...v, versionId: "other" }, { method: "GET", id: "inv-proof" });
  assertEquals(nb.status, 409);
  await nb.body?.cancel();
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(s.token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("relay.409.inv-proof"))), (b) => b.toString(16).padStart(2, "0")).join("");
  assertEquals(nb.headers.get("x-bf-relay-proof"), want);
} });

Deno.test({ name: "a gzip answer of a function reaches the client decoded, without a stale content-encoding", ...opts, fn: async () => {
  const v = await deploy(s, P, "gz", `export default { async fetch() {
    const raw = new Blob([new TextEncoder().encode("compressed hello ".repeat(50))]).stream().pipeThrough(new CompressionStream("gzip"));
    const bytes = new Uint8Array(await new Response(raw).arrayBuffer());
    return new Response(bytes, { headers: { "content-encoding": "gzip", "content-length": String(bytes.length), "content-type": "text/plain" } });
  } };`);
  const r = await invoke(s, P, "gz", v, { method: "GET" });
  assertEquals(r.status, 200);
  assertEquals(r.headers.get("content-encoding"), null);
  const text = await r.text();
  assertEquals(text, "compressed hello ".repeat(50));
} });

Deno.test({ name: "the Deno.serve contract shape works", ...opts, fn: async () => {
  const v = await deploy(s, P, "served", `Deno.serve((req) => new Response("served " + req.method));`);
  const r = await invoke(s, P, "served", v, { method: "PUT" });
  assertEquals(await r.text(), "served PUT");
} });

// Feedback #579: a client as the caller (anon key + the caller's token, so row-level security applies) and an explicit
// service client; the helper's fetch never carries the caller's token to another host.
const KEYS = { BASEFYIO_URL: "https://api.example.test", BASEFYIO_PROJECT_ID: P, BASEFYIO_ANON_KEY: "anon-k", BASEFYIO_SERVICE_ROLE_KEY: "service-k" };
Deno.test({ name: "ctx.asUser(req) forwards the caller's token with the anon key; asService() is the service key; the helper fetch stays on the project's API", ...opts, fn: async () => {
  const v = await deploy(s, P, "as-user", `
export default {
  async fetch(req: Request, _env: Record<string, string>, ctx: any) {
    const u = ctx.asUser(req), svc = ctx.asService();
    let refused = "";
    try { await u.fetch("https://evil.example.test/steal"); } catch (e) { refused = String(e); }
    return Response.json({ u: { url: u.url, projectId: u.projectId, apiKey: u.apiKey, accessToken: u.accessToken, headers: u.headers },
      svc: { apiKey: svc.apiKey, accessToken: svc.accessToken, headers: svc.headers }, refused, same: typeof globalThis.basefyio?.asUser });
  },
};`, { env: KEYS });
  const call = async (auth?: string) => {
    const r = await invoke(s, P, "as-user", v, { method: "GET", headers: auth ? { authorization: auth } : {} });
    assertEquals(r.status, 200);
    return await r.json();
  };
  const signed = await call("Bearer user.jwt.token");
  assertEquals(signed.u.url, KEYS.BASEFYIO_URL);
  assertEquals(signed.u.projectId, P);
  assertEquals(signed.u.apiKey, KEYS.BASEFYIO_ANON_KEY);
  assertEquals(signed.u.accessToken, "user.jwt.token");
  assertEquals(signed.u.headers, { apikey: KEYS.BASEFYIO_ANON_KEY, Authorization: "Bearer user.jwt.token" });
  assertEquals(signed.svc.headers, { apikey: KEYS.BASEFYIO_SERVICE_ROLE_KEY, Authorization: `Bearer ${KEYS.BASEFYIO_SERVICE_ROLE_KEY}` });
  assertEquals(signed.svc.accessToken, null);
  assertStringIncludes(signed.refused, "reaches only the project's API");
  assertEquals(signed.same, "function");
  // No token, or the anon key as the token: anon, never the service key.
  for (const auth of [undefined, `Bearer ${KEYS.BASEFYIO_ANON_KEY}`, "Basic abc"]) {
    const anon = await call(auth);
    assertEquals(anon.u.accessToken, null);
    assertEquals(anon.u.headers, { apikey: KEYS.BASEFYIO_ANON_KEY, Authorization: `Bearer ${KEYS.BASEFYIO_ANON_KEY}` });
  }
} });

Deno.test({ name: "basefyio.asUser(req) works in the Deno.serve form; a function's own basefyio global is kept", ...opts, fn: async () => {
  const v = await deploy(s, P, "as-user-serve", `Deno.serve((req) => Response.json((globalThis as any).basefyio.asUser(req).headers));`, { env: KEYS });
  const r = await invoke(s, P, "as-user-serve", v, { method: "GET", headers: { authorization: "Bearer t1" } });
  assertEquals(await r.json(), { apikey: KEYS.BASEFYIO_ANON_KEY, Authorization: "Bearer t1" });
  const own = await deploy(s, P, "own-global", `(globalThis as any).basefyio = { mine: true };
export default { fetch() { return Response.json((globalThis as any).basefyio); } };`, { env: KEYS });
  const o = await invoke(s, P, "own-global", own, { method: "GET" });
  assertEquals(await o.json(), { mine: true });
} });

const SIBLING = `export default { fetch() { return new Response("alive"); } };`;
let sibling: { versionId: string; envDigest: string };

async function siblingAlive() {
  const r = await invoke(s, P, "sibling", sibling, { method: "GET" });
  assertEquals(r.status, 200);
  assertEquals(await r.text(), "alive");
}

Deno.test({ name: "a sleeper is cut at its wall clock (504) and a sibling keeps answering", ...opts, fn: async () => {
  sibling = await deploy(s, P, "sibling", SIBLING, { limits: { concurrency: 10 } });
  const v = await deploy(s, P, "sleeper", `export default { async fetch() { await new Promise((r) => setTimeout(r, 60000)); return new Response("late"); } };`, {
    limits: { wallClockMs: 700, concurrency: 10 },
  });
  const t0 = Date.now();
  const r = await invoke(s, P, "sleeper", v, { method: "GET" });
  assertEquals(r.status, 504);
  assertEquals((await r.json()).code, "function_timeout");
  assert(Date.now() - t0 < 3000);
  await siblingAlive();
} });

Deno.test({ name: "a stream past the wall clock is cut, not ended normally", ...opts, fn: async () => {
  const v = await deploy(s, P, "streamer", `export default { fetch() {
    let n = 0;
    const body = new ReadableStream({ async pull(c) { await new Promise((r) => setTimeout(r, 100)); c.enqueue(new TextEncoder().encode("t" + n++ + " ")); } });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  } };`, { limits: { wallClockMs: 800, concurrency: 10 } });
  const r = await invoke(s, P, "streamer", v, { method: "GET" });
  assertEquals(r.status, 200);
  const reader = r.body!.getReader();
  let text = "";
  let failed = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  } catch {
    failed = true;
  }
  assert(text.startsWith("t0 "), text);
  assert(failed, "a cut stream must end with an error");
} });

Deno.test({ name: "a CPU spinner is stopped (502 function_crashed) and a sibling keeps answering", ...opts, fn: async () => {
  const v = await deploy(s, P, "spinner", `export default { fetch() { const end = Date.now() + 30000; while (Date.now() < end) {} return new Response("done"); } };`, {
    limits: { cpuMs: 400, wallClockMs: 20000, concurrency: 10 },
  });
  const r = await invoke(s, P, "spinner", v, { method: "GET" });
  assertEquals(r.status, 502);
  const j = await r.json();
  assertEquals(j.code, "function_crashed");
  assertStringIncludes(j.message, "CPU");
  await siblingAlive();
} });

Deno.test({ name: "a memory hog is stopped (502) and a sibling keeps answering", ...opts, fn: async () => {
  const v = await deploy(s, P, "hog", `export default { fetch() { const keep: unknown[] = []; for (;;) keep.push(new Array(100000).fill({ x: Math.random() })); } };`, {
    limits: { memoryMb: 64, cpuMs: 20000, wallClockMs: 20000, concurrency: 10 },
  });
  const r = await invoke(s, P, "hog", v, { method: "GET" });
  assertEquals(r.status, 502);
  assertEquals((await r.json()).code, "function_crashed");
  await siblingAlive();
  // The next call starts the function again.
  const again = await invoke(s, P, "hog", v, { method: "GET" });
  assertEquals(again.status, 502);
  await again.body?.cancel();
} });

Deno.test({ name: "#614: a timeout, a CPU stop and a memory stop each write an error log line tagged with the call", ...opts, fn: async () => {
  const sleeper = await deploy(s, P, "sleeper2", `export default { async fetch() { await new Promise((r) => setTimeout(r, 60000)); return new Response("late"); } };`, {
    limits: { wallClockMs: 600, concurrency: 10 },
  });
  const spinner = await deploy(s, P, "spinner2", `export default { fetch() { const end = Date.now() + 30000; while (Date.now() < end) {} return new Response("done"); } };`, {
    limits: { cpuMs: 400, wallClockMs: 20000, concurrency: 10 },
  });
  const hog = await deploy(s, P, "hog2", `export default { fetch() { const keep: unknown[] = []; for (;;) keep.push(new Array(100000).fill({ x: Math.random() })); } };`, {
    limits: { memoryMb: 64, cpuMs: 20000, wallClockMs: 20000, concurrency: 10 },
  });
  for (const [slug, v, id] of [["sleeper2", sleeper, "inv-614-timeout"], ["spinner2", spinner, "inv-614-cpu"], ["hog2", hog, "inv-614-mem"]] as const) {
    const r = await invoke(s, P, slug, v, { method: "GET", id });
    await r.body?.cancel();
  }
  await new Promise((r) => setTimeout(r, 800));
  const events = await (await s.call("/v1/debug/sink")).json() as Array<{ type: string; invocationId?: string; level?: string; message?: string }>;
  const logOf = (id: string) => events.find((e) => e.type === "log" && e.invocationId === id && e.level === "error");
  assertStringIncludes(logOf("inv-614-timeout")?.message ?? "", "wall-clock limit");
  assertStringIncludes(logOf("inv-614-cpu")?.message ?? "", "CPU time limit");
  assert(logOf("inv-614-mem"), "a memory stop writes a log line: " + JSON.stringify(events.filter((e) => e.invocationId === "inv-614-mem")));
} });

Deno.test({ name: "no subprocess, no FFI, no file access outside its directory, no supervisor port", ...opts, fn: async () => {
  const v = await deploy(s, P, "escape", `
  async function attempt(f: () => unknown) { try { await f(); return "ALLOWED"; } catch (e) { return String((e as Error).name ?? e); } }
  export default { async fetch() {
    const out: Record<string, string> = {};
    out.run = await attempt(() => new Deno.Command("/usr/bin/id").output());
    out.runSh = await attempt(() => new Deno.Command("/bin/sh", { args: ["-c", "id"] }).output());
    out.ffi = await attempt(() => Deno.dlopen("/usr/lib/libc.dylib", {}));
    out.readEtc = await attempt(() => Deno.readTextFile("/etc/passwd"));
    out.writeTmp = await attempt(() => Deno.writeTextFile("/tmp/bf-escape-test", "x"));
    out.supervisor = await attempt(() => fetch("http://127.0.0.1:${s.port}/healthz"));
    out.supervisorLocalhost = await attempt(() => fetch("http://localhost:${s.port}/healthz"));
    out.metadata = await attempt(() => fetch("http://169.254.169.254/latest/meta-data/", { signal: AbortSignal.timeout(2000) }));
    out.tcp = await attempt(() => Deno.connect({ hostname: "127.0.0.1", port: ${s.port} }));
    return Response.json(out);
  } };`);
  const r = await invoke(s, P, "escape", v, { method: "GET" });
  const j = await r.json();
  for (const [k, val] of Object.entries(j)) assert(val !== "ALLOWED", `${k} was allowed`);
  for (const k of ["run", "runSh", "ffi", "readEtc", "writeTmp", "supervisor", "supervisorLocalhost", "metadata", "tcp"]) assertMatch(String(j[k]), /NotCapable|PermissionDenied/, `${k}: ${j[k]}`);
} });

Deno.test({ name: "the project's concurrency cap answers 429", ...opts, fn: async () => {
  const v = await deploy(s, "proj_c", "slow", `export default { async fetch() { await new Promise((r) => setTimeout(r, 1500)); return new Response("ok"); } };`, {
    limits: { concurrency: 1, wallClockMs: 5000 },
  });
  const first = invoke(s, "proj_c", "slow", v, { method: "GET" });
  await new Promise((r) => setTimeout(r, 300));
  const second = await invoke(s, "proj_c", "slow", v, { method: "GET" });
  assertEquals(second.status, 429);
  assertEquals((await second.json()).code, "rate_limited");
  assertEquals((await first).status, 200);
  await (await first).body?.cancel();
} });

Deno.test({ name: "a build failure is FAILED with a log, not a crash", ...opts, fn: async () => {
  const { gzip, ustar } = await import("./test_helpers.ts");
  const r = await s.call("/v1/build", { method: "POST", body: await gzip(ustar({ "index.ts": `import x from "./missing.ts"; export default x;` })) });
  const j = await r.json();
  assertEquals(j.status, "FAILED");
  assert(!j.bundle);
  assert(j.log.length > 0);
  assert(!j.log.includes("/bf-fn-test-"), "the build log hides the build directory");
} });

// ── security review 2026-12-15 (F1, F2, F4, F6, F8) ──────────────────────────

async function buildRaw(files: Record<string, string>) {
  const { gzip, ustar } = await import("./test_helpers.ts");
  const r = await s.call("/v1/build", { method: "POST", body: await gzip(ustar(files)), headers: { "x-bf-entrypoint": "index.ts" } });
  return await r.json() as { status: string; log: string; bundle?: string };
}

Deno.test({ name: "MEDIUM-1: a bundle above the cap is refused by the build, never sent back", ...opts, fn: async () => {
  const { buildFunction } = await import("./build.ts");
  const { gzip, ustar } = await import("./test_helpers.ts");
  const work = await Deno.makeTempDir({ prefix: "bf-cap-" });
  try {
    const big = `export const data = "${"x".repeat(50_000)}"; export default { fetch: () => new Response(data) };`;
    const input = { source: await gzip(ustar({ "index.ts": big })), entrypoint: "index.ts", denoDir: Deno.env.get("FN_TEST_BUILD_DENO_DIR") ?? `${Deno.env.get("HOME")}/.cache/bf-fn-test-deno`, workRoot: work, timeoutMs: 60_000 };
    const capped = await buildFunction({ ...input, maxBundleBytes: 10_000 });
    assertEquals(capped.status, "FAILED");
    assert(!capped.bundle);
    assertStringIncludes(capped.log, "the limit is 10000");
    const ok = await buildFunction(input);
    assertEquals(ok.status, "READY", ok.log);
  } finally {
    await Deno.remove(work, { recursive: true }).catch(() => {});
  }
} });

Deno.test({ name: "F1: a build cannot read files outside its own directory, and the log never shows them", ...opts, fn: async () => {
  // A file the build must never see, next to the build root (stands for another project's code or /proc/<pid>/environ).
  const secretDir = await Deno.makeTempDir({ prefix: "bf-f1-" });
  const marker = "F1-SECRET-" + crypto.randomUUID();
  await Deno.writeTextFile(`${secretDir}/secret.json`, JSON.stringify({ marker }));
  await Deno.writeTextFile(`${secretDir}/secret.js`, `module.exports = ${JSON.stringify(marker)};`);
  const attempts: Record<string, string>[] = [
    { "index.ts": `import x from "${secretDir}/secret.json" with { type: "json" }; export default { fetch() { return Response.json(x); } };` },
    { "index.ts": `import x from "file://${secretDir}/secret.json" with { type: "json" }; export default { fetch() { return Response.json(x); } };` },
    { "index.ts": `const x = require("${secretDir}/secret.js"); export default { fetch() { return new Response(x); } };` },
    { "index.ts": `import x from "../../../../../../../..${secretDir}/secret.json" with { type: "json" }; export default { fetch() { return Response.json(x); } };` },
    { "index.ts": `import x from "/etc/passwd" with { type: "text" }; export default { fetch() { return new Response(x); } };` },
    { "index.ts": `import x from "secret"; export default { fetch() { return Response.json(x); } };`, "deno.json": JSON.stringify({ imports: { secret: `file://${secretDir}/secret.json` } }) },
    { "index.ts": `import x from "secret"; export default { fetch() { return Response.json(x); } };`, "package.json": JSON.stringify({ dependencies: { secret: `file:${secretDir}` } }) },
    { "index.ts": `import x from "./link.json" with { type: "json" }; export default { fetch() { return Response.json(x); } };`, "deno.json": JSON.stringify({ links: [secretDir], unstable: ["raw-imports"] }) },
  ];
  for (const files of attempts) {
    const out = await buildRaw(files);
    assertEquals(out.status, "FAILED", `built: ${JSON.stringify(files)}`);
    assert(!out.log.includes(marker), `log leaks the file: ${out.log}`);
    assert(!out.log.includes("root:"), `log leaks /etc/passwd: ${out.log}`);
  }
  // A file the user ships is fine, and an unknown deno.json key is dropped rather than obeyed.
  const ok = await buildRaw({
    "index.ts": `import cfg from "./cfg.json" with { type: "json" }; export default { fetch() { return Response.json(cfg); } };`,
    "cfg.json": JSON.stringify({ ok: true }),
    "deno.json": JSON.stringify({ unstable: ["raw-imports"], lock: "/etc/passwd", nodeModulesDir: "manual", minimumDependencyAge: "P0D" }),
  });
  assertEquals(ok.status, "READY", ok.log);
  await Deno.remove(secretDir, { recursive: true });
} });

Deno.test({ name: "N1: no build embeds or names a file outside its directory, however the import is spelled", ...opts, fn: async () => {
  // Another build's directory next to ours, with an extensionless file that parses as JS, and a file outside everything.
  await Deno.mkdir(s.buildWork, { recursive: true });
  const other = `${await Deno.realPath(s.buildWork)}/build-other`;
  await Deno.mkdir(other, { recursive: true });
  const marker = "N1-SECRET-" + crypto.randomUUID();
  await Deno.writeTextFile(`${other}/APIKEY`, `export default ${JSON.stringify(marker)};`);
  await Deno.writeTextFile(`${other}/note.txt`, marker);
  const outside = await Deno.makeTempDir({ prefix: "bf-n1-" });
  await Deno.writeTextFile(`${outside}/token`, `export default ${JSON.stringify(marker)};`);
  const up = "../".repeat(12);
  const attempts = [
    `import t from"./../build-other/APIKEY"; export default { fetch() { return new Response(t); } };`,
    `const t = await import/**/("./../build-other/APIKEY"); export default { fetch() { return new Response(t.default); } };`,
    `import t from "./\\u002e\\u002e/build-other/APIKEY"; export default { fetch() { return new Response(t); } };`,
    `import t from "./../build-other/note.txt" with { type: "text" }; export default { fetch() { return new Response(t); } };`,
    `import t from ".${"/" + up.slice(0, -1)}${outside}/token"; export default { fetch() { return new Response(t); } };`,
    `const n = "APIKEY"; const t = await import(\`./../build-other/\${n}\`); export default { fetch() { return new Response(t.default); } };`,
    `const n = "x"; const t = await import(\`./../\${n}/APIKEY\`); export default { fetch() { return new Response(t.default); } };`,
  ];
  for (const code of attempts) {
    const out = await buildRaw({ "index.ts": code });
    assertEquals(out.status, "FAILED", `built: ${code}\n${out.log}`);
    // Names the user did not write never come back (a listing of other builds), nor any absolute path.
    for (const leak of [marker, "build-other", "APIKEY", "note.txt", outside, s.buildWork, other]) {
      if (code.includes(leak)) continue;
      assert(!out.log.includes(leak), `log leaks ${leak}: ${out.log}`);
    }
  }
  // A glob over the function's own files is refused too (it lists directories at build time).
  const glob = await buildRaw({ "index.ts": `const n = "a"; const m = await import(\`./lib/\${n}.ts\`); export default { fetch() { return new Response(m.x); } };`, "lib/a.ts": `export const x = "a";` });
  assertEquals(glob.status, "FAILED");
  assertMatch(glob.log, /glob imports/);
  await Deno.remove(other, { recursive: true });
  await Deno.remove(outside, { recursive: true });
} });

Deno.test({ name: "F2: loader and runtime control variables are refused at load", ...opts, fn: async () => {
  const { sha256Hex } = await import("./test_helpers.ts");
  const built = await buildRaw({ "index.ts": `export default { fetch() { return new Response("x"); } };` });
  const bin = atob(built.bundle!);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  for (const name of ["LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "GCONV_PATH", "DENO_DIR", "NODE_OPTIONS", "MALLOC_ARENA_MAX", "SSL_CERT_FILE", "HOME", "PATH", "NO_PROXY", "BF_SOCKET", "TMPDIR"]) {
    const r = await s.call(`/v1/fn/${P}/envtest`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ versionId: "v1", envDigest: "e", bundle: built.bundle, bundleSha256: await sha256Hex(bytes), env: { [name]: "/tmp/x.so" }, limits: {} }),
    });
    assertEquals(r.status, 400, name);
    await r.body?.cancel();
  }
} });

Deno.test({ name: "F2: a function cannot write next to its code; it writes to its scratch directory only", ...opts, fn: async () => {
  const v = await deploy(s, P, "writer", `
  async function attempt(f: () => unknown) { try { await f(); return "ALLOWED"; } catch (e) { return String((e as Error).name ?? e); } }
  export default { async fetch() {
    const code = new URL(import.meta.url).pathname;
    const codeDir = code.slice(0, code.lastIndexOf("/"));
    return Response.json({
      overwrite: await attempt(() => Deno.writeTextFile(code, "x")),
      sibling: await attempt(() => Deno.writeTextFile(codeDir + "/evil.so", "x")),
      scratch: await attempt(() => Deno.writeTextFile("note.txt", "x")),
    });
  } };`);
  const j = await (await invoke(s, P, "writer", v, { method: "GET" })).json();
  assertMatch(j.overwrite, /NotCapable|PermissionDenied/);
  assertMatch(j.sibling, /NotCapable|PermissionDenied/);
  assertEquals(j.scratch, "ALLOWED");
} });

Deno.test({ name: "F8: the IPv6 any address and the IPv6 metadata address are denied to functions", ...opts, fn: async () => {
  const v = await deploy(s, P, "v6", `
  async function attempt(f: () => unknown) { try { await f(); return "ALLOWED"; } catch (e) { return String((e as Error).name ?? e); } }
  export default { async fetch() {
    return Response.json({
      any: await attempt(() => Deno.connect({ hostname: "::", port: ${s.port} })),
      metadata: await attempt(() => Deno.connect({ hostname: "fd00:ec2::254", port: 80 })),
      mapped: await attempt(() => Deno.connect({ hostname: "::ffff:169.254.169.254", port: 80 })),
    });
  } };`);
  const j = await (await invoke(s, P, "v6", v, { method: "GET" })).json();
  for (const k of ["any", "metadata", "mapped"]) assertMatch(String(j[k]), /NotCapable|PermissionDenied/, `${k}: ${j[k]}`);
} });

Deno.test({ name: "F4: CPU burnt after the answer stops the process", ...opts, fn: async () => {
  const v = await deploy(s, P, "burner", `
  let started = false;
  export default { fetch() {
    if (!started) { started = true; setInterval(() => { const end = Date.now() + 40; while (Date.now() < end) {} }, 45); }
    return new Response("ok");
  } };`);
  const first = await invoke(s, P, "burner", v, { method: "GET" });
  await first.body?.cancel();
  await new Promise((r) => setTimeout(r, 3500));
  const second = await invoke(s, P, "burner", v, { method: "GET" });
  assertEquals(second.headers.get("x-bf-cold-start"), "1", "the burning process was stopped and started again");
  await second.body?.cancel();
} });

Deno.test({ name: "F6: a function that fills its scratch space past the cap is stopped and its files removed", ...opts, fn: async () => {
  const v = await deploy(s, P, "filler", `
  export default { async fetch() {
    let had = "no";
    try { await Deno.stat("big.bin"); had = "yes"; } catch { /* none */ }
    await Deno.writeFile("big.bin", new Uint8Array(3 * 1024 * 1024));
    return new Response(had);
  } };`);
  const first = await invoke(s, P, "filler", v, { method: "GET" });
  // The active-scratch check may already stop it during this first call (502); either way no file may survive.
  if (first.status === 502) await first.body?.cancel();
  else assertEquals(await first.text(), "no");
  // Stopped within the idle check pace (5 s); a slow CI runner gets a few more seconds before this fails.
  await new Promise((r) => setTimeout(r, 6500));
  let again = await invoke(s, P, "filler", v, { method: "GET" });
  for (let i = 0; i < 6 && again.headers.get("x-bf-cold-start") !== "1"; i++) {
    await again.body?.cancel();
    await new Promise((r) => setTimeout(r, 1500));
    again = await invoke(s, P, "filler", v, { method: "GET" });
  }
  assertEquals(again.headers.get("x-bf-cold-start"), "1");
  assertEquals(await again.text(), "no", "the files were removed");
} });

Deno.test({ name: "F4: idle CPU is metered across calls, not reset by each call", ...opts, fn: async () => {
  // Each answer leaves ~120 ms of CPU behind: under the 400 ms test budget per idle stretch, far over it in total.
  const v = await deploy(s, P, "drip", `
  export default { fetch() {
    setTimeout(() => { const end = Date.now() + 120; while (Date.now() < end) {} }, 0);
    return new Response("ok");
  } };`);
  let cold = 0;
  for (let i = 0; i < 10; i++) {
    const r = await invoke(s, P, "drip", v, { method: "GET" });
    if (i > 0 && r.headers.get("x-bf-cold-start") === "1") cold++;
    await r.body?.cancel();
    await new Promise((res) => setTimeout(res, 350));
  }
  assert(cold >= 1, "the process was stopped once its idle CPU over the window passed the budget");
  // L3: the idle CPU is reported for metering, and every call has a fresh CPU reading at its end.
  await new Promise((r) => setTimeout(r, 300));
  const events = await (await s.call("/v1/debug/sink")).json() as Array<{ type: string; slug?: string; cpuMs?: number }>;
  const idle = events.filter((e) => e.type === "idle" && e.slug === "drip").reduce((t, e) => t + (e.cpuMs ?? 0), 0);
  assert(idle >= 250, `idle CPU reported: ${idle} ms`);
  const ends = events.filter((e) => e.type === "end" && e.slug === "drip");
  assert(ends.length >= 9, `end events: ${ends.length}`);
} });

Deno.test({ name: "F6: an active function's scratch is measured within seconds, not at the idle pace", ...opts, fn: async () => {
  const v = await deploy(s, P, "filler2", `
  export default { async fetch() {
    let had = "no";
    try { await Deno.stat("big.bin"); had = "yes"; } catch { /* none */ }
    await Deno.writeFile("big.bin", new Uint8Array(3 * 1024 * 1024));
    return new Response(had);
  } };`);
  assertEquals(await (await invoke(s, P, "filler2", v, { method: "GET" })).text(), "no");
  // Asked again until it was stopped, always under the 5 s of an idle function's check: one fixed wait was too short on a loaded CI runner.
  const written = Date.now();
  let cold: string | null = null;
  let had = "";
  while (cold !== "1" && Date.now() - written < 4500) {
    await new Promise((r) => setTimeout(r, 500));
    const again = await invoke(s, P, "filler2", v, { method: "GET" });
    cold = again.headers.get("x-bf-cold-start");
    had = await again.text();
  }
  assertEquals(cold, "1");
  assertEquals(had, "no", "the files were removed");
} });

Deno.test({ name: "H8: the caller's address arrives as x-bf-client-ip only when it is an address", ...opts, fn: async () => {
  const v = await deploy(s, P, "ip", `export default { fetch(req: Request) { return new Response(req.headers.get("x-bf-client-ip") ?? "none"); } };`);
  assertEquals(await (await invoke(s, P, "ip", v, { method: "GET", headers: { "x-bf-client-ip": "203.0.113.9" } })).text(), "203.0.113.9");
  assertEquals(await (await invoke(s, P, "ip", v, { method: "GET", headers: { "x-bf-client-ip": "2001:db8::1" } })).text(), "2001:db8::1");
  assertEquals(await (await invoke(s, P, "ip", v, { method: "GET", headers: { "x-bf-client-ip": "x<script>" } })).text(), "none");
} });

Deno.test({ name: "Security review: x-bf-preflight reaches the function on an OPTIONS call only", ...opts, fn: async () => {
  const v = await deploy(s, P, "pf", `export default { fetch(req: Request) { return new Response(req.headers.get("x-bf-preflight") ?? "none"); } };`);
  assertEquals(await (await invoke(s, P, "pf", v, { method: "OPTIONS", headers: { "x-bf-preflight": "1" } })).text(), "1");
  assertEquals(await (await invoke(s, P, "pf", v, { method: "POST", headers: { "x-bf-preflight": "1" } })).text(), "none");
  assertEquals(await (await invoke(s, P, "pf", v, { method: "OPTIONS", headers: { "x-bf-preflight": "yes" } })).text(), "none");
} });

Deno.test({ name: "Stage 16: an event delivery passes its trigger and event headers; other x-bf-* and other triggers do not", ...opts, fn: async () => {
  const v = await deploy(s, P, "evt", `export default { fetch(req: Request) {
    const h: Record<string, string | null> = {};
    for (const k of ["x-bf-trigger", "x-bf-event-id", "x-bf-event-type", "x-bf-event-attempt", "x-bf-event-project", "x-bf-event-table", "x-bf-event-signature", "x-bf-other"]) h[k] = req.headers.get(k);
    return Response.json(h);
  } };`);
  const ev = { "x-bf-trigger": "event", "x-bf-event-id": "e-1", "x-bf-event-type": "db.insert", "x-bf-event-attempt": "2", "x-bf-event-project": P, "x-bf-event-table": "public.orders", "x-bf-event-signature": "t=1,v1=ab", "x-bf-other": "no" };
  const j = await (await invoke(s, P, "evt", v, { method: "POST", headers: ev })).json();
  assertEquals(j["x-bf-trigger"], "event");
  assertEquals(j["x-bf-event-type"], "db.insert");
  assertEquals(j["x-bf-event-table"], "public.orders");
  assertEquals(j["x-bf-event-signature"], "t=1,v1=ab");
  assertEquals(j["x-bf-other"], null);
  // An unknown trigger value passes neither the trigger nor the event headers.
  const k = await (await invoke(s, P, "evt", v, { method: "POST", headers: { ...ev, "x-bf-trigger": "forged" } })).json();
  assertEquals(k["x-bf-trigger"], null);
  assertEquals(k["x-bf-event-id"], null);
  // A cron run carries no event headers.
  const c = await (await invoke(s, P, "evt", v, { method: "POST", headers: { ...ev, "x-bf-trigger": "cron" } })).json();
  assertEquals(c["x-bf-trigger"], "cron");
  assertEquals(c["x-bf-event-id"], null);
} });

Deno.test({ name: "Stage 15: EdgeRuntime.waitUntil work runs after the response, in the same process", ...opts, fn: async () => {
  const v = await deploy(s, P, "after", `
  let done = "not yet";
  export default { fetch(req: Request, _env: unknown, ctx: { waitUntil(p: Promise<unknown>): void }) {
    if (new URL(req.url).searchParams.has("read")) return new Response(done);
    const same = typeof EdgeRuntime === "object" && typeof EdgeRuntime.waitUntil === "function";
    EdgeRuntime.waitUntil(new Promise((r) => setTimeout(r, 300)).then(() => { done = "done"; }));
    return new Response(same ? "sent" : "no EdgeRuntime");
  } };`);
  assertEquals(await (await invoke(s, P, "after", v, { method: "GET" })).text(), "sent");
  await new Promise((r) => setTimeout(r, 600));
  const r = await invoke(s, P, "after", v, { method: "GET", sub: "?read=1" });
  assertEquals(r.headers.get("x-bf-cold-start"), null, "same process");
  assertEquals(await r.text(), "done");
} });

Deno.test({ name: "Stage 15: work after the response past its budget gets the shutdown signal, then the process is stopped", ...opts, fn: async () => {
  const v = await deploy(s, P, "lingers", `
  addEventListener("beforeunload", (e) => console.log("shutdown signal", (e as CustomEvent).detail?.reason));
  let once = false;
  export default { fetch() {
    if (!once) { once = true; EdgeRuntime.waitUntil(new Promise(() => {})); }
    return new Response("ok");
  } };`, { limits: { wallClockMs: 800 } });
  await (await invoke(s, P, "lingers", v, { method: "GET" })).body?.cancel();
  // Budget 0.8 s after the response; the watchdog then sends the shutdown signal (no call in between).
  await new Promise((r) => setTimeout(r, 1800));
  // A call while it stops waits for the old process (the shim gives pending work 4.5 s) and starts a fresh one.
  const again = await invoke(s, P, "lingers", v, { method: "GET" });
  assertEquals(again.headers.get("x-bf-cold-start"), "1", "stopped after its budget");
  assertEquals(await again.text(), "ok");
  await new Promise((r) => setTimeout(r, 300));
  const events = await (await s.call("/v1/debug/sink")).json() as Array<{ type: string; message?: string }>;
  assert(events.some((e) => e.type === "log" && e.message?.includes("shutdown signal shutdown")), "the function saw beforeunload");
} });

Deno.test({ name: "Stage 13: a new version does not cut a call in flight on the old one", ...opts, fn: async () => {
  const v1 = await deploy(s, P, "swap", `export default { async fetch() { await new Promise((r) => setTimeout(r, 1500)); return new Response("old"); } };`);
  const inflight = invoke(s, P, "swap", v1, { method: "GET" });
  await new Promise((r) => setTimeout(r, 300));
  const v2 = await deploy(s, P, "swap", `export default { fetch() { return new Response("new"); } };`);
  assertEquals(await (await invoke(s, P, "swap", v2, { method: "GET" })).text(), "new");
  const old = await inflight;
  assertEquals(old.status, 200);
  assertEquals(await old.text(), "old");
} });

Deno.test({ name: "M2: fetch to the project's own API goes to the egress proxy's platform route, with the proxy credential", ...opts, fn: async () => {
  const { createServer } = await import("node:http");
  const seen: Array<{ url: string; host: string; auth: string }> = [];
  const proxy = createServer((req, res) => {
    seen.push({ url: String(req.url), host: String(req.headers.host), auth: String(req.headers["proxy-authorization"] ?? "") });
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"via":"platform-route"}');
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", () => r()));
  const port = (proxy.address() as { port: number }).port;
  try {
    const proxyUrl = `http://${P}:tok-${"x".repeat(12)}@127.0.0.1:${port}`;
    const v = await deploy(s, P, "selfcall", `export default { async fetch(_req: Request, env: Record<string, string>) {
      const r = await fetch(env.BASEFYIO_URL + "/rest/v1/items?select=id", { headers: { apikey: "k" } });
      return new Response(JSON.stringify({ status: r.status, body: await r.json(), url: env.BASEFYIO_URL }));
    } };`, { env: { BASEFYIO_URL: "https://api.example.test", HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, http_proxy: proxyUrl, https_proxy: proxyUrl } });
    const j = await (await invoke(s, P, "selfcall", v, { method: "GET" })).json();
    assertEquals(j, { status: 200, body: { via: "platform-route" }, url: "https://api.example.test" });
    assertEquals(seen.length, 1);
    assertEquals(seen[0].url, "http://basefyio-platform.internal/rest/v1/items?select=id");
    assertEquals(seen[0].host, "basefyio-platform.internal");
    assertMatch(seen[0].auth, /^Basic /);
    // #579: ctx.asUser(req).fetch takes the same route, with the anon key and the caller's token.
    const seenAuth: Array<{ apikey: string; authorization: string }> = [];
    proxy.removeAllListeners("request");
    proxy.on("request", (req, res) => {
      seenAuth.push({ apikey: String(req.headers.apikey ?? ""), authorization: String(req.headers.authorization ?? "") });
      seen.push({ url: String(req.url), host: String(req.headers.host), auth: String(req.headers["proxy-authorization"] ?? "") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    });
    const u = await deploy(s, P, "selfcall-user", `export default { async fetch(req: Request, _env: Record<string, string>, ctx: any) {
      const r = await ctx.asUser(req).fetch("/rest/v1/items?select=id", { headers: { apikey: "ignored", authorization: "Bearer ignored" } });
      return new Response(String(r.status));
    } };`, { env: { BASEFYIO_URL: "https://api.example.test", BASEFYIO_ANON_KEY: "anon-k", BASEFYIO_SERVICE_ROLE_KEY: "svc-k", HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, http_proxy: proxyUrl, https_proxy: proxyUrl } });
    assertEquals(await (await invoke(s, P, "selfcall-user", u, { method: "GET", headers: { authorization: "Bearer caller-jwt" } })).text(), "200");
    assertEquals(seen.at(-1)?.url, "http://basefyio-platform.internal/rest/v1/items?select=id");
    assertEquals(seenAuth, [{ apikey: "anon-k", authorization: "Bearer caller-jwt" }]);
  } finally {
    await new Promise((r) => proxy.close(r));
  }
} });

Deno.test({ name: "a frozen deno.lock that does not match the imports fails the build with the lockfile message", ...opts, fn: async () => {
  const lock = JSON.stringify({ version: "5", specifiers: { "npm:ms@2.1.3": "2.1.3" }, npm: { "ms@2.1.3": { integrity: "sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXvcLsvoVaHJq/s5xXI6/XXP6tz7R9xAOtHnSO/tXtF3WRTlA==" } } });
  const src = (v: string) => `import ms from "npm:ms@${v}"; export default { fetch: () => new Response(String(ms("1s"))) };`;
  const good = await buildRaw({ "index.ts": src("2.1.3"), "deno.lock": lock });
  const bad = await buildRaw({ "index.ts": src("2.1.2"), "deno.lock": lock });
  if (good.status !== "READY") return; // the registry is not reachable from this machine: nothing to compare against
  assertEquals(bad.status, "FAILED");
  assert(bad.log.includes("deno.lock does not match the function's imports"), bad.log);
} });

Deno.test({ name: "#560: the first call after an idle stop starts a fresh process and answers 200, not 502 idle", ...opts, fn: async () => {
  // A supervisor of its own with a short idle timeout. The function takes a while to start (top-level await), so a
  // cold start spans several idle checks: the process being started must not be taken for an idle one.
  const quick = await startSupervisor({ FN_IDLE_MS: "1000" });
  try {
    const v = await deploy(quick, P, "slowstart", `
    await new Promise((r) => setTimeout(r, 900));
    export default { fetch: () => new Response("ok") };`);
    const warm = await invoke(quick, P, "slowstart", v, { method: "GET" });
    assertEquals(await warm.text(), "ok");
    // Past the idle timeout the process is stopped; the next call is a cold start.
    await new Promise((r) => setTimeout(r, 2500));
    for (let i = 0; i < 2; i++) {
      const r = await invoke(quick, P, "slowstart", v, { method: "GET" });
      const body = await r.text();
      assertEquals(r.status, 200, `call ${i + 1} after the idle stop: ${body}`);
      assertEquals(body, "ok");
      if (i === 0) assertEquals(r.headers.get("x-bf-cold-start"), "1");
      await new Promise((r) => setTimeout(r, 2500));
    }
  } finally {
    await quick.stop();
  }
} });

Deno.test({ name: "teardown", ...opts, fn: async () => {
  await s.stop();
} });
