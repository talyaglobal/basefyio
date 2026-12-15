// The build step: source archive -> one ESM bundle (`deno bundle --platform deno`), per the Stage 0 results.
// Runs `deno install` first (dependency resolution with clear errors and the minimum dependency age), then
// `deno bundle`. Dependencies come only through the build proxy (registry allow-list), with one fixed DENO_DIR
// so that builds are reproducible. No lifecycle scripts run (Deno does not run them without --allow-scripts).
import { gunzip, readTar } from "./tar.ts";

const PRE = await Deno.readTextFile(new URL("./shim/_bf_pre.ts", import.meta.url));
const ENTRY = await Deno.readTextFile(new URL("./shim/_bf_entry.ts", import.meta.url));

export interface BuildInput {
  source: Uint8Array<ArrayBuffer>;
  entrypoint: string;
  proxyUrl?: string;
  denoDir: string;
  workRoot: string;
  timeoutMs: number;
  maxLogBytes?: number;
}

export interface BuildOutput {
  status: "READY" | "FAILED";
  log: string;
  bundle?: Uint8Array;
}

const ENTRYPOINTS = new Set(["index.ts", "index.js", "index.mjs", "index.tsx", "index.jsx"]);

async function run(cmd: string[], cwd: string, env: Record<string, string>, deadline: number): Promise<{ ok: boolean; out: string }> {
  const ms = Math.max(1, deadline - Date.now());
  const child = new Deno.Command(Deno.execPath(), { args: cmd, cwd, env, clearEnv: true, stdin: "null", stdout: "piped", stderr: "piped" }).spawn();
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch { /* gone */ }
  }, ms);
  const res = await child.output();
  clearTimeout(timer);
  const out = new TextDecoder().decode(res.stdout) + new TextDecoder().decode(res.stderr);
  if (Date.now() >= deadline) return { ok: false, out: out + "\nThe build took too long and was stopped." };
  return { ok: res.success, out };
}

export async function buildFunction(input: BuildInput): Promise<BuildOutput> {
  const maxLog = input.maxLogBytes ?? 64 * 1024;
  if (!ENTRYPOINTS.has(input.entrypoint)) return { status: "FAILED", log: `Unsupported entrypoint ${JSON.stringify(input.entrypoint)}.` };
  const made = await Deno.makeTempDir({ dir: input.workRoot, prefix: "build-" });
  const dir = await Deno.realPath(made);
  const clean = (s: string) => {
    const t = s.split(dir).join(".").split(made).join(".").split(input.denoDir).join("<cache>");
    return t.length > maxLog ? t.slice(0, maxLog) + "\n[build log truncated]" : t;
  };
  try {
    let files;
    try {
      files = readTar(await gunzip(input.source, 64 * 1024 * 1024));
    } catch (err) {
      return { status: "FAILED", log: `The stored source could not be read: ${(err as Error).message}` };
    }
    for (const f of files) {
      if (f.path.startsWith("_bf_") || f.path === "out" || f.path.startsWith("out/")) {
        return { status: "FAILED", log: `The name ${JSON.stringify(f.path)} is reserved for the build.` };
      }
      const target = `${dir}/${f.path}`;
      await Deno.mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
      await Deno.writeFile(target, f.data);
    }
    await Deno.writeTextFile(`${dir}/_bf_pre.ts`, PRE);
    await Deno.writeTextFile(`${dir}/_bf_entry.ts`, ENTRY.replaceAll("__BF_ENTRYPOINT__", input.entrypoint));
    // An explicit minimum dependency age, so a change of Deno's default cannot change builds silently.
    // A user deno.json keeps its own settings; a pinned deno.lock bypasses the age check (Stage 0).
    let config: Record<string, unknown> = {};
    try {
      config = JSON.parse(await Deno.readTextFile(`${dir}/deno.json`));
    } catch { /* none or unreadable: ours */ }
    if (config.minimumDependencyAge === undefined) config.minimumDependencyAge = "P1D";
    await Deno.writeTextFile(`${dir}/deno.json`, JSON.stringify(config));

    const env: Record<string, string> = { DENO_DIR: input.denoDir, DENO_NO_UPDATE_CHECK: "1", NO_COLOR: "1", HOME: dir, PATH: "/usr/bin:/bin" };
    if (input.proxyUrl) {
      for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) env[k] = input.proxyUrl;
    }
    const deadline = Date.now() + input.timeoutMs;
    let log = "";
    const install = await run(["install", "--entrypoint", "_bf_entry.ts"], dir, env, deadline);
    log += install.out;
    if (!install.ok) return { status: "FAILED", log: clean(log + "\nDependency resolution failed.") };
    const bundle = await run(["bundle", "--platform", "deno", "-o", "out/index.js", "_bf_entry.ts"], dir, env, deadline);
    log += bundle.out;
    if (!bundle.ok) return { status: "FAILED", log: clean(log + "\nThe bundle step failed.") };
    const bytes = await Deno.readFile(`${dir}/out/index.js`);
    return { status: "READY", log: clean(log + `\nBundle: ${bytes.length} bytes.`), bundle: bytes };
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
