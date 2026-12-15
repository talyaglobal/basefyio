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

Deno.test({ name: "the Deno.serve contract shape works", ...opts, fn: async () => {
  const v = await deploy(s, P, "served", `Deno.serve((req) => new Response("served " + req.method));`);
  const r = await invoke(s, P, "served", v, { method: "PUT" });
  assertEquals(await r.text(), "served PUT");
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

Deno.test({ name: "teardown", ...opts, fn: async () => {
  await s.stop();
} });
