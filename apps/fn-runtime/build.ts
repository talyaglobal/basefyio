// The build step: source archive -> one ESM bundle, per the Stage 0 results.
//
// Customer code is untrusted here, and so are the packages it pulls in. The bundle runs in its own `deno run`
// process (bundler.ts, `Deno.bundle`) whose read and write permissions cover only this build's directory and the
// build cache and whose network covers only the package registries (through the build proxy when one is set). On
// top of that, because the bundler's own loader for JSON and CommonJS files does not go through Deno's
// permission checks:
//   - every import specifier in the sources is checked before anything runs: no `file:` URLs, no absolute paths,
//     no relative path that leaves the build directory;
//   - deno.json and package.json are reduced to the keys a function needs (import map, JSX options, npm
//     dependencies), with no local paths; .npmrc, deno.jsonc and lock settings that point elsewhere are dropped;
//   - the bundler's source map lists every input the bundle holds, whatever its extension (Deno.bundle reads
//     extensionless and .txt files without a permission check): every local input must be in the build directory
//     or the npm cache, anything else fails the build; the `// path` comments of the bundle are checked as well;
//   - glob imports (`import(\`./x/${name}\`)`) are refused: they list directories;
//   - the build log is our own summary: the bundler's raw output is never echoed, an error that points outside the
//     build directory is reported without its text, and no path outside the build directory is ever printed.
// The specifier pre-scan below is a first, friendly filter only; the source map check is the boundary.
// Stage 7 additionally runs each build in its own pod with an empty filesystem.
import { gunzip, readTar } from "./tar.ts";

const PRE = await Deno.readTextFile(new URL("./shim/_bf_pre.ts", import.meta.url));
const ENTRY = await Deno.readTextFile(new URL("./shim/_bf_entry.ts", import.meta.url));
const BUNDLER = new URL("./bundler.ts", import.meta.url).pathname;

export interface BuildInput {
  source: Uint8Array<ArrayBuffer>;
  entrypoint: string;
  proxyUrl?: string;
  denoDir: string;
  workRoot: string;
  timeoutMs: number;
  maxLogBytes?: number;
  /** Hosts the bundler may download from (directly, or through the proxy). */
  registryHosts?: string[];
  /** Largest bundle returned (MEDIUM-1); the API refuses anything larger anyway. Default MAX_BUNDLE_BYTES. */
  maxBundleBytes?: number;
}

/** The API's bundle limit (edge-functions.constants.ts MAX_BUNDLE_BYTES): a larger bundle is never sent back. */
export const MAX_BUNDLE_BYTES = 20 * 1024 * 1024;

export interface BuildOutput {
  status: "READY" | "FAILED";
  log: string;
  bundle?: Uint8Array;
}

const ENTRYPOINTS = new Set(["index.ts", "index.js", "index.mjs", "index.tsx", "index.jsx"]);
export const DEFAULT_REGISTRY_HOSTS = ["registry.npmjs.org", "jsr.io", "deno.land", "esm.sh"];
const SOURCE_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const REMOTE = /^(npm:|jsr:|node:|https:\/\/)/;

function fail(log: string): BuildOutput {
  return { status: "FAILED", log };
}

/** Every specifier of import, export-from, dynamic import, require and import.meta.resolve in one source text. */
export function specifiers(code: string): string[] {
  const out: string[] = [];
  code = code.replace(/\/\*[\s\S]*?\*\//g, " ");
  const res = [
    /\b(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])([^'"\n]*)\1/g,
    /\bimport\s*(['"])([^'"\n]*)\1/g,
    /\bimport\s*\(\s*(['"`])([^'"`\n]*)\1/g,
    /\brequire\s*\(\s*(['"`])([^'"`\n]*)\1/g,
    /\bimport\.meta\.resolve\s*\(\s*(['"`])([^'"`\n]*)\1/g,
  ];
  for (const re of res) for (const m of code.matchAll(re)) out.push(m[2]);
  return out;
}

/** Why a specifier is refused, or null. `from` is the importing file's path inside the build directory. */
export function refusedSpecifier(spec: string, from: string): string | null {
  const s = spec.trim();
  if (/^file:/i.test(s)) return "file: URLs are not allowed";
  if (s.startsWith("/") || s.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(s)) return "absolute paths are not allowed";
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !REMOTE.test(s)) return "only npm:, jsr:, node: and https: imports are allowed";
  if (s.startsWith(".")) {
    const parts = from.split("/").slice(0, -1);
    for (const seg of s.split("/")) {
      if (seg === "..") {
        if (parts.length === 0) return "a relative import may not leave the function's files";
        parts.pop();
      } else if (seg !== "." && seg !== "") parts.push(seg);
    }
  }
  return null;
}

/** Import map values must be registry or relative-in-dir specifiers. */
function checkImportMap(map: unknown, where: string): string | null {
  if (map === undefined) return null;
  if (!map || typeof map !== "object" || Array.isArray(map)) return `${where} must be an object`;
  for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
    if (typeof v !== "string") return `${where}[${JSON.stringify(k)}] must be a string`;
    const why = refusedSpecifier(v, "deno.json");
    if (why) return `${where}[${JSON.stringify(k)}]: ${why}`;
  }
  return null;
}

const JSX_KEYS = ["jsx", "jsxImportSource", "jsxFactory", "jsxFragmentFactory", "jsxPrecompileSkipElements"];

/** The user's deno.json, reduced to what a function needs. Throws a message on a refused value. */
export function sanitizeDenoJson(raw: string | null): Record<string, unknown> {
  let user: Record<string, unknown> = {};
  if (raw !== null) {
    try {
      const v = JSON.parse(raw);
      if (v && typeof v === "object" && !Array.isArray(v)) user = v;
      else throw new Error();
    } catch {
      throw new Error("deno.json is not a JSON object (deno.jsonc is not supported).");
    }
  }
  const out: Record<string, unknown> = {};
  const im = checkImportMap(user.imports, "imports");
  if (im) throw new Error(`deno.json: ${im}.`);
  if (user.imports) out.imports = user.imports;
  if (user.scopes !== undefined) {
    if (!user.scopes || typeof user.scopes !== "object") throw new Error("deno.json: scopes must be an object.");
    for (const [scope, map] of Object.entries(user.scopes as Record<string, unknown>)) {
      const why = checkImportMap(map, `scopes[${JSON.stringify(scope)}]`) ?? refusedSpecifier(scope, "deno.json");
      if (why) throw new Error(`deno.json: ${why}.`);
    }
    out.scopes = user.scopes;
  }
  const co = user.compilerOptions as Record<string, unknown> | undefined;
  if (co && typeof co === "object") {
    const kept: Record<string, unknown> = {};
    for (const k of JSX_KEYS) if (typeof co[k] === "string") kept[k] = co[k];
    if (typeof kept.jsxImportSource === "string" && refusedSpecifier(kept.jsxImportSource as string, "deno.json")) {
      throw new Error("deno.json: compilerOptions.jsxImportSource must be a registry package.");
    }
    if (Object.keys(kept).length) out.compilerOptions = kept;
  }
  // At least one day; a user may ask for longer.
  const age = typeof user.minimumDependencyAge === "string" && /^P([1-9]\d{0,2})D$/.test(user.minimumDependencyAge) ? user.minimumDependencyAge : "P1D";
  out.minimumDependencyAge = age;
  return out;
}

/** package.json reduced to npm dependencies from the registry. */
export function sanitizePackageJson(raw: string): Record<string, unknown> {
  let user: Record<string, unknown>;
  try {
    user = JSON.parse(raw);
    if (!user || typeof user !== "object" || Array.isArray(user)) throw new Error();
  } catch {
    throw new Error("package.json is not a JSON object.");
  }
  const out: Record<string, unknown> = { private: true };
  if (user.type === "module" || user.type === "commonjs") out.type = user.type;
  for (const field of ["dependencies", "devDependencies"]) {
    const deps = user[field];
    if (deps === undefined) continue;
    if (!deps || typeof deps !== "object" || Array.isArray(deps)) throw new Error(`package.json: ${field} must be an object.`);
    for (const [name, v] of Object.entries(deps as Record<string, unknown>)) {
      if (typeof v !== "string" || /^(file:|link:|portal:|workspace:|git|github:|https?:|\.|\/|~)/i.test(v.trim()) || /[\\/]/.test(v.replace(/^npm:@?[^@]+@?/, ""))) {
        throw new Error(`package.json: ${field}[${JSON.stringify(name)}] must be a registry version range.`);
      }
    }
    out[field] = deps;
  }
  return out;
}

/** The module paths a non-minified bundle names in its `// path` comments (any extension, or none). */
export function bundledModules(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/^\/\/ (\S[^\n]*)$/gm)) if (!/^(deno:)?https:\/\//.test(m[1])) out.push(m[1]);
  return out;
}

/**
 * Why the bundle's inputs are refused, or null. `sources` come from the source map (relative to `outDir`);
 * a local input must be in the build directory or in the npm cache of the build cache. Remote modules are
 * https URLs (the bundler's network is limited to the registries).
 */
export function refusedInputs(sources: unknown, outDir: string, dir: string, denoDir: string): string | null {
  if (!Array.isArray(sources) || sources.length === 0) return "the bundler did not list its inputs";
  for (const src of sources) {
    if (typeof src !== "string") return "the bundler listed an input it could not name";
    if (/^https:\/\//.test(src)) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return "an input with an unsupported scheme";
    const abs = normalize(src.startsWith("/") ? src : `${outDir}/${src}`);
    if (within(abs, dir) && !within(abs, `${dir}/out`)) continue;
    if (within(abs, `${denoDir}/npm`)) continue;
    return "a file from outside the function's own files and the package cache";
  }
  return null;
}

/** Any path in a message that is not inside the build directory becomes <path>. */
export function redactPaths(text: string, dir: string, made: string): string {
  let t = text.split(dir).join(".").split(made).join(".");
  t = t.replace(/file:\/\/\S+/g, "<path>");
  t = t.replace(/(^|[\s"'`(=,:])(\/[^\s"'`)]+)/g, "$1<path>");
  t = t.replace(/(?:\.{1,2}\/)*\.\.\/[^\s"'`)]*/g, "<path>");
  return t;
}

function within(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith("/") ? root : root + "/");
}

function normalize(path: string): string {
  const parts: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  return "/" + parts.join("/");
}

/** The single message for any bundler error that is not about the user's own files (L4). */
export const OUTSIDE_ERROR = "An import or dependency outside the function's own files could not be bundled.";

/**
 * One bundler error, shown to the deploying user only if it is about the user's own files. Any error that
 * names a place outside the build directory (or no place we can check) gives one generic message, so the
 * text cannot tell other projects' files, the cache or the host apart (L4).
 */
export function errorLine(text: string, dir: string, made: string): string {
  const own = (url: string): boolean => {
    let p = "";
    try {
      p = decodeURIComponent(new URL(url).pathname);
    } catch { /* odd location */ }
    return !!p && (within(p, dir) || within(p, made)) && !within(p, `${dir}/out`);
  };
  if (/Requires (read|write|net|env|run|ffi|sys|import) access/.test(text)) return OUTSIDE_ERROR;
  const at = /at (file:\/\/\S+?)(?::\d+:\d+)?$/m.exec(text);
  if (!at || !own(at[1])) return OUTSIDE_ERROR;
  // Every other place the error names must also be the user's own.
  const places = text.match(/(?:file|https?|npm|jsr|node):[^\s"'`)]+|(?<![\w./])\/[A-Za-z0-9_.-][^\s"'`)]*/g) ?? [];
  for (const place of places) {
    if (/^(npm|jsr|node|https?):/.test(place)) continue; // a specifier the user wrote is theirs to see
    const url = place.startsWith("file:") ? place.replace(/(?::\d+){1,2}$/, "") : "file://" + place.replace(/(?::\d+){1,2}$/, "");
    if (!own(url)) return OUTSIDE_ERROR;
  }
  const local = redactPaths(text, dir, made);
  return local.length > 2000 ? local.slice(0, 2000) + " ..." : local;
}

async function run(args: string[], cwd: string, env: Record<string, string>, deadline: number): Promise<{ ok: boolean; stdout: string; timedOut: boolean }> {
  const ms = Math.max(1, deadline - Date.now());
  const child = new Deno.Command(Deno.execPath(), { args, cwd, env, clearEnv: true, stdin: "null", stdout: "piped", stderr: "null" }).spawn();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch { /* gone */ }
  }, ms);
  const res = await child.output();
  clearTimeout(timer);
  return { ok: res.success, stdout: new TextDecoder().decode(res.stdout), timedOut };
}

export async function buildFunction(input: BuildInput): Promise<BuildOutput> {
  const maxLog = input.maxLogBytes ?? 64 * 1024;
  if (!ENTRYPOINTS.has(input.entrypoint)) return fail(`Unsupported entrypoint ${JSON.stringify(input.entrypoint)}.`);
  const made = await Deno.makeTempDir({ dir: input.workRoot, prefix: "build-" });
  const dir = await Deno.realPath(made);
  const denoDir = await Deno.realPath(input.denoDir).catch(() => input.denoDir);
  const cap = (t: string) => (t.length > maxLog ? t.slice(0, maxLog) + "\n[build log truncated]" : t);
  try {
    let files;
    try {
      files = readTar(await gunzip(input.source, 64 * 1024 * 1024));
    } catch (err) {
      return fail(`The stored source could not be read: ${(err as Error).message}`);
    }
    let denoJson: string | null = null;
    let packageJson: string | null = null;
    const problems: string[] = [];
    for (const f of files) {
      if (f.path.startsWith("_bf_") || f.path === "out" || f.path.startsWith("out/")) return fail(`The name ${JSON.stringify(f.path)} is reserved for the build.`);
      // deno.jsonc, .npmrc, lock and workspace files could point the resolver elsewhere: not used.
      if (f.path === "deno.jsonc" || f.path.endsWith(".npmrc") || f.path === "deno.lock") continue;
      if (f.path === "deno.json") {
        denoJson = new TextDecoder().decode(f.data);
        continue;
      }
      if (f.path === "package.json") {
        packageJson = new TextDecoder().decode(f.data);
        continue;
      }
      if (SOURCE_EXT.test(f.path)) {
        const code = new TextDecoder().decode(f.data);
        for (const spec of specifiers(code)) {
          const why = refusedSpecifier(spec, f.path);
          if (why) problems.push(`${f.path}: import ${JSON.stringify(spec.slice(0, 200))}: ${why}.`);
        }
        if (/['"`]file:\/\//i.test(code)) problems.push(`${f.path}: file: URLs are not allowed.`);
      }
      const target = `${dir}/${f.path}`;
      await Deno.mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
      await Deno.writeFile(target, f.data);
    }
    if (problems.length) return fail(cap(problems.slice(0, 50).join("\n")));
    try {
      await Deno.writeTextFile(`${dir}/deno.json`, JSON.stringify(sanitizeDenoJson(denoJson)));
      if (packageJson !== null) await Deno.writeTextFile(`${dir}/package.json`, JSON.stringify(sanitizePackageJson(packageJson)));
    } catch (err) {
      return fail((err as Error).message);
    }
    await Deno.writeTextFile(`${dir}/_bf_pre.ts`, PRE);
    await Deno.writeTextFile(`${dir}/_bf_entry.ts`, ENTRY.replaceAll("__BF_ENTRYPOINT__", input.entrypoint));

    const hosts = [...(input.registryHosts ?? DEFAULT_REGISTRY_HOSTS)];
    const env: Record<string, string> = { DENO_DIR: denoDir, DENO_NO_UPDATE_CHECK: "1", NO_COLOR: "1", HOME: dir };
    if (input.proxyUrl) {
      for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) env[k] = input.proxyUrl;
      try {
        const u = new URL(input.proxyUrl);
        hosts.push(u.port ? `${u.hostname}:${u.port}` : u.hostname);
      } catch { /* invalid: no proxy host */ }
    }
    const deadline = Date.now() + input.timeoutMs;
    const res = await run(
      [
        "run",
        "--unstable-bundle",
        "--no-prompt",
        "--no-lock",
        `--config=${dir}/deno.json`,
        `--allow-read=${dir},${denoDir}`,
        `--allow-write=${dir},${denoDir}`,
        `--allow-net=${hosts.join(",")}`,
        BUNDLER,
        `${dir}/_bf_entry.ts`,
        `${dir}/out`,
      ],
      dir,
      env,
      deadline,
    );
    if (res.timedOut) return fail("The build took too long and was stopped.");
    let result: { ok: boolean; errors: string[] } | null = null;
    try {
      result = JSON.parse(res.stdout.trim().split("\n").pop() ?? "");
    } catch { /* no result */ }
    if (!result) return fail("The bundler stopped without a result.");
    if (!result.ok) return fail(cap(["The bundle step failed:", ...result.errors.map((e) => errorLine(e, dir, made))].join("\n")));
    const maxBundle = input.maxBundleBytes ?? MAX_BUNDLE_BYTES;
    const size = (await Deno.stat(`${dir}/out/_bf_entry.js`)).size;
    if (size > maxBundle) return fail(`The built bundle is ${size} bytes; the limit is ${maxBundle}. Import fewer or smaller packages.`);
    const bytes = await Deno.readFile(`${dir}/out/_bf_entry.js`);
    const code = new TextDecoder().decode(bytes);
    const refused = () => fail("The bundle would include a file from outside the function's own files and the package cache; the build was refused.");
    // Every input of the bundle, from the bundler's own list: the build directory or the npm cache only.
    let map: { sources?: unknown } = {};
    try {
      map = JSON.parse(await Deno.readTextFile(`${dir}/out/_bf_entry.js.map`));
    } catch {
      return fail("The bundler did not list its inputs; the build was refused.");
    }
    if (refusedInputs(map.sources, `${dir}/out`, dir, denoDir)) return refused();
    for (const m of bundledModules(code)) {
      const abs = normalize(m.startsWith("/") ? m : `${dir}/${m}`);
      if (!within(abs, dir) && !within(abs, `${denoDir}/npm`)) return refused();
    }
    // A glob import lists directories at build time; not supported.
    if (/^var __glob = /m.test(code)) return fail("Imports built from a template (glob imports) are not supported; import each file by its name.");
    return { status: "READY", log: `Bundle: ${bytes.length} bytes.`, bundle: bytes };
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
