// Helpers for the runtime's real-execution tests: a ustar writer, a supervisor process and a client.

export function ustar(files: Record<string, string | Uint8Array>): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = typeof text === "string" ? enc.encode(text) : text;
    const h = new Uint8Array(512);
    const put = (s: string, off: number) => h.set(enc.encode(s), off);
    put(name, 0);
    put("0000644\0", 100);
    put("0000000\0", 108);
    put("0000000\0", 116);
    put(body.length.toString(8).padStart(11, "0") + "\0", 124);
    put("00000000000\0", 136);
    put("        ", 148);
    put("0", 156);
    put("ustar\0", 257);
    put("00", 263);
    let sum = 0;
    for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    parts.push(h, body, new Uint8Array((512 - (body.length % 512)) % 512));
  }
  parts.push(new Uint8Array(1024));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export async function gzip(b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}

export async function freePort(): Promise<number> {
  const l = Deno.listen({ port: 0, hostname: "127.0.0.1" });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

export interface Supervisor {
  url: string;
  port: number;
  token: string;
  /** Where builds make their directories (FN_BUILD_WORK_DIR). */
  buildWork: string;
  proc: Deno.ChildProcess;
  stop(): Promise<void>;
  call(path: string, init?: RequestInit): Promise<Response>;
}

export async function startSupervisor(extraEnv: Record<string, string> = {}): Promise<Supervisor> {
  const port = await freePort();
  const token = "test-runtime-token-0123456789";
  const work = await Deno.makeTempDir({ prefix: "bf-fn-test-" });
  const env: Record<string, string> = {
    FN_RUNTIME_PORT: String(port),
    FN_RUNTIME_HOST: "127.0.0.1",
    FN_RUNTIME_TOKEN: token,
    FN_WORK_DIR: work,
    FN_SOCK_DIR: `/tmp/bff-t${port}`,
    FN_BUILD_DENO_DIR: Deno.env.get("FN_TEST_BUILD_DENO_DIR") ?? `${Deno.env.get("HOME")}/.cache/bf-fn-test-deno`,
    FN_BUILD_WORK_DIR: `${work}-build`,
    FN_SCRATCH_MB: "2",
    FN_IDLE_CPU_MS: "400",
    FN_DEBUG_SINK: "1",
    PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
    HOME: Deno.env.get("HOME") ?? "/tmp",
    ...extraEnv,
  };
  const proc = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", new URL("./supervisor.ts", import.meta.url).pathname],
    env,
    clearEnv: true,
    stdout: "null",
    stderr: "inherit",
  }).spawn();
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    try {
      const r = await fetch(`${url}/healthz`);
      await r.body?.cancel();
      if (r.ok) break;
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    buildWork: `${work}-build`,
    url,
    port,
    token,
    proc,
    async stop() {
      try {
        proc.kill("SIGTERM");
      } catch { /* gone */ }
      await proc.status;
      await Deno.remove(work, { recursive: true }).catch(() => {});
      await Deno.remove(`${work}-build`, { recursive: true }).catch(() => {});
    },
    call(path, init = {}) {
      const headers = new Headers(init.headers);
      if (!headers.has("x-bf-runtime-token")) headers.set("x-bf-runtime-token", token);
      return fetch(`${url}${path}`, { ...init, headers });
    },
  };
}

export async function sha256Hex(b: Uint8Array<ArrayBuffer>): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", b));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Build a one-file function through the supervisor and load it. */
export async function deploy(
  s: Supervisor,
  project: string,
  slug: string,
  code: string | Record<string, string | Uint8Array>,
  opts: { env?: Record<string, string>; limits?: Record<string, number>; version?: string; envDigest?: string } = {},
): Promise<{ versionId: string; envDigest: string; buildLog: string }> {
  const source = await gzip(ustar(typeof code === "string" ? { "index.ts": code } : code));
  const b = await s.call("/v1/build", { method: "POST", body: source, headers: { "x-bf-entrypoint": "index.ts" } });
  const built = await b.json();
  if (built.status !== "READY") throw new Error(`build failed: ${built.log}`);
  const bin = atob(built.bundle);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const versionId = opts.version ?? `v${crypto.randomUUID().slice(0, 8)}`;
  const envDigest = opts.envDigest ?? "env1";
  const r = await s.call(`/v1/fn/${project}/${slug}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ versionId, envDigest, bundle: built.bundle, bundleSha256: await sha256Hex(bytes), env: opts.env ?? {}, limits: opts.limits ?? {} }),
  });
  const loaded = await r.text();
  if (!r.ok) throw new Error(`load failed: ${r.status} ${loaded}`);
  return { versionId, envDigest, buildLog: built.log };
}

export function invoke(s: Supervisor, project: string, slug: string, v: { versionId: string; envDigest: string }, init: RequestInit & { sub?: string; id?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set("x-bf-version-id", v.versionId);
  headers.set("x-bf-env-digest", v.envDigest);
  if (init.id) headers.set("x-bf-invocation-id", init.id);
  return s.call(`/v1/invoke/${project}/${slug}${init.sub ?? ""}`, { ...init, headers });
}
