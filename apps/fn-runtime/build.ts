// The build step: source archive -> one ESM bundle, per the Stage 0 results.
//
// Customer code is untrusted here, and so are the packages it pulls in. The bundle runs in its own `deno run`
// process (bundler.ts, `Deno.bundle`) whose read and write permissions cover only this build's directory and the
// build cache and whose network covers only the package registries (through the build proxy when one is set). On
// top of that, because the bundler's own loader for JSON and CommonJS files does not go through Deno's
// permission checks:
//   - every import specifier in the sources is checked before anything runs: no `file:` URLs, no absolute paths,
//     no relative path that leaves the build directory;
//   - deno.json (or deno.jsonc) and package.json are reduced to the keys a function needs (import map, JSX options,
//     npm dependencies), with no local paths; .npmrc and config keys that point elsewhere are dropped;
//   - deno.lock is reduced to registry entries (no local paths, no tarball outside the registries, no workspace
//     members) and used frozen: the build installs exactly what it pins, or fails;
//   - code shared between functions arrives as `_bf_shared/<path>` in the archive and is placed in `_shared/` beside
//     the function's own directory (`fn/`), so `../_shared/x.ts` resolves inside the build directory; an import
//     may reach `fn/` and `_shared/`, nothing else;
//   - the bundler's source map lists every input the bundle holds, whatever its extension (Deno.bundle reads
//     extensionless and .txt files without a permission check): every local input must be in the build directory
//     or the npm cache, anything else fails the build; the `// path` comments of the bundle are checked as well;
//   - glob imports (`import(\`./x/${name}\`)`) are refused: they list directories;
//   - the build log is our own summary: the bundler's raw output is never echoed, an error that points outside the
//     build directory is reported without its text, and no path outside the build directory is ever printed.
// The specifier pre-scan below is a first, friendly filter only; the source map check is the boundary.
// Stage 7 additionally runs each build in its own pod with an empty filesystem.
import { gunzip, readTar, type TarFile } from "./tar.ts";
import { packArtefact, refusedAssetPath } from "./artefact.ts";

const PRE = await Deno.readTextFile(new URL("./shim/_bf_pre.ts", import.meta.url));
const NET = await Deno.readTextFile(new URL("./shim/_bf_net.ts", import.meta.url));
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
  /** The artefact (artefact.ts): the bundle alone, or the bundle and the static files in one archive. */
  bundle?: Uint8Array;
}

/** Archive prefix of the code shared between functions (`basefyio/functions/_shared`), packed by the CLI. */
export const SHARED_PREFIX = "_bf_shared/";
/** Where the function's files and the shared files sit inside the build directory. */
const FN = "fn";
const SHARED = "_shared";
const CONFIG_FILES = new Set(["deno.json", "deno.jsonc", "package.json", "deno.lock"]);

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

/**
 * Why a specifier is refused, or null. `from` is the importing file's path inside the build directory. With `roots`,
 * a relative specifier must also land in one of those top-level directories (the function's own and the shared one).
 */
export function refusedSpecifier(spec: string, from: string, roots?: string[]): string | null {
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
    if (roots && (parts.length < 2 || !roots.includes(parts[0]))) {
      return "a relative import may only reach the function's own files and ../_shared/";
    }
  }
  return null;
}

/** Import map values must be registry or relative-in-dir specifiers. */
function checkImportMap(map: unknown, where: string, from = "deno.json", roots?: string[]): string | null {
  if (map === undefined) return null;
  if (!map || typeof map !== "object" || Array.isArray(map)) return `${where} must be an object`;
  for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
    if (typeof v !== "string") return `${where}[${JSON.stringify(k)}] must be a string`;
    // A directory mapping ("@shared/": "../_shared/") is checked as a path inside that directory.
    const why = refusedSpecifier(v.endsWith("/") ? v + "x" : v, from, roots);
    if (why) return `${where}[${JSON.stringify(k)}]: ${why}`;
  }
  return null;
}

const JSX_KEYS = ["jsx", "jsxImportSource", "jsxFactory", "jsxFragmentFactory", "jsxPrecompileSkipElements"];

/**
 * JSON with comments (deno.jsonc): line and block comments and trailing commas removed, strings left intact.
 * The result is parsed with JSON.parse, so anything else that is not JSON still fails.
 */
export function stripJsonc(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
      out += " ";
    } else {
      out += c;
      i++;
    }
  }
  // Trailing commas before } or ] (outside strings: strings were copied whole, so re-scan with a string-aware pass).
  let res = "";
  for (let k = 0; k < out.length; k++) {
    const c = out[k];
    if (c === '"') {
      let j = k + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === "\\" ? 2 : 1;
      res += out.slice(k, j + 1);
      k = j;
      continue;
    }
    if (c === ",") {
      let j = k + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    res += c;
  }
  return res;
}

/**
 * The user's deno.json (or deno.jsonc, `jsonc` true), reduced to what a function needs. Throws a message on a refused
 * value. `from` and `roots` place the file for its relative import-map values (default: a lone function directory).
 */
export function sanitizeDenoJson(raw: string | null, opts: { jsonc?: boolean; from?: string; roots?: string[] } = {}): Record<string, unknown> {
  const name = opts.jsonc ? "deno.jsonc" : "deno.json";
  let user: Record<string, unknown> = {};
  if (raw !== null) {
    try {
      const v = JSON.parse(opts.jsonc ? stripJsonc(raw) : raw);
      if (v && typeof v === "object" && !Array.isArray(v)) user = v;
      else throw new Error();
    } catch {
      throw new Error(opts.jsonc ? "deno.jsonc is not a JSON object (comments and trailing commas are allowed)." : "deno.json is not a JSON object (with comments, name it deno.jsonc).");
    }
  }
  const from = opts.from ?? "deno.json";
  const out: Record<string, unknown> = {};
  const im = checkImportMap(user.imports, "imports", from, opts.roots);
  if (im) throw new Error(`${name}: ${im}.`);
  if (user.imports) out.imports = user.imports;
  if (user.scopes !== undefined) {
    if (!user.scopes || typeof user.scopes !== "object") throw new Error(`${name}: scopes must be an object.`);
    for (const [scope, map] of Object.entries(user.scopes as Record<string, unknown>)) {
      const why = checkImportMap(map, `scopes[${JSON.stringify(scope)}]`, from, opts.roots) ??
        refusedSpecifier(scope.endsWith("/") ? scope + "x" : scope, from, opts.roots);
      if (why) throw new Error(`${name}: ${why}.`);
    }
    out.scopes = user.scopes;
  }
  const co = user.compilerOptions as Record<string, unknown> | undefined;
  if (co && typeof co === "object") {
    const kept: Record<string, unknown> = {};
    for (const k of JSX_KEYS) if (typeof co[k] === "string") kept[k] = co[k];
    if (typeof kept.jsxImportSource === "string" && refusedSpecifier(kept.jsxImportSource as string, "deno.json")) {
      throw new Error(`${name}: compilerOptions.jsxImportSource must be a registry package.`);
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

const REGISTRY_SPEC = /^(npm|jsr):/;
const LOCK_CHARS = /^[A-Za-z0-9@._+~^<>=|/: -]{1,300}$/;
/** A name, version or dependency inside the lock: registry characters, no `..`, and no scheme but npm: / jsr:. */
const lockValue = (s: string) => LOCK_CHARS.test(s) && !s.includes("..") && !s.startsWith("/") && [...s.matchAll(/([A-Za-z][A-Za-z0-9+.-]*):/g)].every((m) => m[1] === "npm" || m[1] === "jsr");
const NPM_ENTRY_KEYS = new Set(["integrity", "dependencies", "optionalDependencies", "optionalPeers", "os", "cpu", "bin", "scripts", "deprecated", "tarball"]);

function stringList(v: unknown, where: string, ok: (s: string) => boolean): string[] {
  if (!Array.isArray(v) || v.some((s) => typeof s !== "string" || !ok(s))) throw new Error(`deno.lock: ${where} is not a list of registry specifiers.`);
  return v as string[];
}

function record(v: unknown, where: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`deno.lock: ${where} must be an object.`);
  return v as Record<string, unknown>;
}

/**
 * The user's deno.lock, reduced to registry pins and checked so it cannot point the resolver at a local path or a
 * host outside the registries. Throws a message on a refused value. The build then runs with it frozen.
 */
export function sanitizeDenoLock(raw: string, registryHosts: string[] = DEFAULT_REGISTRY_HOSTS): Record<string, unknown> {
  let lock: Record<string, unknown>;
  try {
    lock = record(JSON.parse(raw), "the file");
  } catch {
    throw new Error("deno.lock is not a JSON object.");
  }
  const out: Record<string, unknown> = {};
  const httpsOnRegistry = (u: string) => {
    try {
      const url = new URL(u);
      return url.protocol === "https:" && !url.username && !url.password && registryHosts.includes(url.host);
    } catch {
      return false;
    }
  };
  const depSpec = (s: string) => (REGISTRY_SPEC.test(s) || httpsOnRegistry(s)) && !/\.\.|\\/.test(s);
  for (const [key, value] of Object.entries(lock)) {
    switch (key) {
      case "version":
        if (value !== "4" && value !== "5") throw new Error("deno.lock: only lockfile versions 4 and 5 are supported; update it with a current deno.");
        out.version = value;
        break;
      case "specifiers": {
        const map = record(value, "specifiers");
        for (const [k, v] of Object.entries(map)) {
          if (!REGISTRY_SPEC.test(k) || typeof v !== "string" || !lockValue(v)) {
            throw new Error(`deno.lock: specifiers[${JSON.stringify(k.slice(0, 100))}] is not a registry pin.`);
          }
        }
        out.specifiers = map;
        break;
      }
      case "jsr": {
        const map = record(value, "jsr");
        for (const [k, v] of Object.entries(map)) {
          const e = record(v, `jsr[${JSON.stringify(k.slice(0, 100))}]`);
          if (!lockValue(k) || typeof e.integrity !== "string" || Object.keys(e).some((x) => x !== "integrity" && x !== "dependencies")) {
            throw new Error(`deno.lock: jsr[${JSON.stringify(k.slice(0, 100))}] is not a registry entry.`);
          }
          if (e.dependencies !== undefined) stringList(e.dependencies, `jsr[${JSON.stringify(k.slice(0, 100))}].dependencies`, depSpec);
        }
        out.jsr = map;
        break;
      }
      case "npm": {
        const map = record(value, "npm");
        for (const [k, v] of Object.entries(map)) {
          const where = `npm[${JSON.stringify(k.slice(0, 100))}]`;
          const e = record(v, where);
          if (!lockValue(k) || Object.keys(e).some((x) => !NPM_ENTRY_KEYS.has(x))) throw new Error(`deno.lock: ${where} is not a registry entry.`);
          if (e.tarball !== undefined && (typeof e.tarball !== "string" || !httpsOnRegistry(e.tarball))) {
            throw new Error(`deno.lock: ${where} downloads from outside the package registries.`);
          }
          for (const f of ["dependencies", "optionalDependencies", "optionalPeers"]) {
            if (e[f] !== undefined) stringList(e[f], `${where}.${f}`, lockValue);
          }
        }
        out.npm = map;
        break;
      }
      case "remote": {
        const map = record(value, "remote");
        for (const [k, v] of Object.entries(map)) {
          if (!httpsOnRegistry(k) || typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v)) throw new Error("deno.lock: a remote entry is not a registry URL with its hash.");
        }
        out.remote = map;
        break;
      }
      case "redirects": {
        const map = record(value, "redirects");
        for (const [k, v] of Object.entries(map)) {
          if (!depSpec(k) || typeof v !== "string" || !depSpec(v)) throw new Error("deno.lock: a redirect leaves the package registries.");
        }
        out.redirects = map;
        break;
      }
      case "workspace": {
        const ws = record(value, "workspace");
        const kept: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(ws)) {
          if (k === "dependencies") kept.dependencies = stringList(v, "workspace.dependencies", depSpec);
          else if (k === "packageJson") {
            const pj = record(v, "workspace.packageJson");
            if (Object.keys(pj).some((x) => x !== "dependencies")) throw new Error("deno.lock: workspace.packageJson may only list dependencies.");
            kept.packageJson = { dependencies: stringList(pj.dependencies ?? [], "workspace.packageJson.dependencies", depSpec) };
          } else throw new Error(`deno.lock: workspace.${k.slice(0, 40)} is not supported (workspaces, links and patches are local paths).`);
        }
        out.workspace = kept;
        break;
      }
      default:
        throw new Error(`deno.lock: the key ${JSON.stringify(key.slice(0, 40))} is not supported.`);
    }
  }
  if (out.version === undefined) throw new Error("deno.lock: the version is missing.");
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
export function refusedInputs(sources: unknown, outDir: string, dir: string, denoDir: string, roots?: string[]): string | null {
  if (!Array.isArray(sources) || sources.length === 0) return "the bundler did not list its inputs";
  for (const src of sources) {
    if (typeof src !== "string") return "the bundler listed an input it could not name";
    if (/^https:\/\//.test(src)) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return "an input with an unsupported scheme";
    const abs = normalize(src.startsWith("/") ? src : `${outDir}/${src}`);
    if (roots ? roots.some((r) => within(abs, `${dir}/${r}`)) : within(abs, dir) && !within(abs, `${dir}/out`)) continue;
    if (within(abs, `${denoDir}/npm`)) continue;
    return "a file from outside the function's own files and the package cache";
  }
  return null;
}

/** Any path in a message that is not inside the build directory becomes <path>. */
export function redactPaths(text: string, dir: string, made: string): string {
  let t = text;
  // The function's own files read as they do in its directory, the shared ones as _shared/<path>.
  for (const root of [dir, made]) t = t.split(`${root}/${FN}/`).join("./").split(`${root}/${SHARED}/`).join(`${SHARED}/`);
  t = t.split(dir).join(".").split(made).join(".");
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

/**
 * A module that re-exports a node builtin with `connect` taken from its default export at call time. The egress shim
 * (_bf_net.ts) patches `connect` on that default export; a named or namespace import binds the builtin's own export
 * when the module links, so `import { connect } from "node:tls"` and `import * as tls from "node:tls"` would miss the
 * patch and open a TLS socket that cannot wait for the proxy's tunnel (the shim refuses such a socket).
 */
function forwardingModule(name: string): string {
  const src = `import m from "node:${name}";export * from "node:${name}";export default m;` +
    `export function connect(...a){return m.connect.apply(this,a)}`;
  return `data:text/javascript,${encodeURIComponent(src)}`;
}
const FORWARDED: Record<string, string> = { tls: forwardingModule("tls"), http2: forwardingModule("http2") };
const STATIC_BUILTIN_IMPORT = /^((?:import|export)\s[^;'"`]*?\bfrom\s*)"(?:node:)?(tls|http2)"/gm;
const DYNAMIC_BUILTIN_IMPORT = /\bimport\(\s*"(?:node:)?(tls|http2)"\s*\)/g;

/**
 * The bundle with every import of node:tls and node:http2 pointed at its forwarding module (above), so their
 * `connect` reaches the egress proxy however it is imported. The bundler keeps node builtins as external imports at
 * statement level, in one form (`import ... from "node:tls"`, `import("node:tls")`), from the function's code and
 * from every package alike; CommonJS `require("tls")` already gets the patched default export and node:net is patched
 * on its socket prototype, so neither needs this. Not a security boundary: the proxy and the sandbox are; a socket
 * that still misses the patch (a computed `import()`) is refused by the shim with a message.
 */
export function routeBuiltinImports(code: string): string {
  return code
    .replace(STATIC_BUILTIN_IMPORT, (_m, head: string, name: string) => `${head}${JSON.stringify(FORWARDED[name])}`)
    .replace(DYNAMIC_BUILTIN_IMPORT, (_m, name: string) => `import(${JSON.stringify(FORWARDED[name])})`);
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

async function run(args: string[], cwd: string, env: Record<string, string>, deadline: number): Promise<{ ok: boolean; stdout: string; timedOut: boolean; lockOutOfDate: boolean }> {
  const ms = Math.max(1, deadline - Date.now());
  // stderr is read for one fact only (a frozen lockfile that does not match); its text is never shown.
  const child = new Deno.Command(Deno.execPath(), { args, cwd, env, clearEnv: true, stdin: "null", stdout: "piped", stderr: "piped" }).spawn();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch { /* gone */ }
  }, ms);
  const res = await child.output();
  clearTimeout(timer);
  const lockOutOfDate = /lockfile is out of date|Integrity check failed/i.test(new TextDecoder().decode(res.stderr.subarray(0, 256 * 1024)));
  return { ok: res.success, stdout: new TextDecoder().decode(res.stdout), timedOut, lockOutOfDate };
}

/** A non-code file of the function that is shipped beside the bundle (read-only), or false. */
export function isStaticFile(path: string): boolean {
  if (SOURCE_EXT.test(path) || CONFIG_FILES.has(path) || path.endsWith(".npmrc")) return false;
  return refusedAssetPath(path) === null;
}

const LOCK_MESSAGE = "deno.lock does not match the function's imports. The build installs exactly what the lockfile pins; update it locally (deno install --entrypoint index.ts) and deploy again, or remove deno.lock.";

export async function buildFunction(input: BuildInput): Promise<BuildOutput> {
  const maxLog = input.maxLogBytes ?? 64 * 1024;
  if (!ENTRYPOINTS.has(input.entrypoint)) return fail(`Unsupported entrypoint ${JSON.stringify(input.entrypoint)}.`);
  const made = await Deno.makeTempDir({ dir: input.workRoot, prefix: "build-" });
  const dir = await Deno.realPath(made);
  const fnDir = `${dir}/${FN}`;
  const denoDir = await Deno.realPath(input.denoDir).catch(() => input.denoDir);
  const cap = (t: string) => (t.length > maxLog ? t.slice(0, maxLog) + "\n[build log truncated]" : t);
  const roots = [FN, SHARED];
  const hosts = [...(input.registryHosts ?? DEFAULT_REGISTRY_HOSTS)];
  try {
    let files;
    try {
      files = readTar(await gunzip(input.source, 64 * 1024 * 1024));
    } catch (err) {
      return fail(`The stored source could not be read: ${(err as Error).message}`);
    }
    let denoJson: string | null = null;
    let denoJsonc: string | null = null;
    let packageJson: string | null = null;
    let denoLock: string | null = null;
    const assets: TarFile[] = [];
    const problems: string[] = [];
    await Deno.mkdir(fnDir);
    for (const f of files) {
      const shared = f.path.startsWith(SHARED_PREFIX);
      const rel = shared ? f.path.slice(SHARED_PREFIX.length) : f.path;
      // The build's own names; `_bf_shared/` is the one prefix the CLI writes on purpose.
      if (!rel || (!shared && (f.path.startsWith("_bf_") || f.path === "out" || f.path.startsWith("out/")))) {
        return fail(`The name ${JSON.stringify(f.path)} is reserved for the build.`);
      }
      // .npmrc and workspace files could point the resolver elsewhere: not used. Shared code brings no config.
      if (f.path.endsWith(".npmrc")) continue;
      if (!shared) {
        if (f.path === "deno.json") {
          denoJson = new TextDecoder().decode(f.data);
          continue;
        }
        if (f.path === "deno.jsonc") {
          denoJsonc = new TextDecoder().decode(f.data);
          continue;
        }
        if (f.path === "package.json") {
          packageJson = new TextDecoder().decode(f.data);
          continue;
        }
        if (f.path === "deno.lock") {
          denoLock = new TextDecoder().decode(f.data);
          continue;
        }
      }
      const at = `${shared ? SHARED : FN}/${rel}`;
      if (SOURCE_EXT.test(rel)) {
        const code = new TextDecoder().decode(f.data);
        for (const spec of specifiers(code)) {
          const why = refusedSpecifier(spec, at, roots);
          if (why) problems.push(`${shared ? `${SHARED}/${rel}` : rel}: import ${JSON.stringify(spec.slice(0, 200))}: ${why}.`);
        }
        if (/['"`]file:\/\//i.test(code)) problems.push(`${shared ? `${SHARED}/${rel}` : rel}: file: URLs are not allowed.`);
      } else if (!shared && isStaticFile(rel)) {
        assets.push({ path: rel, data: f.data });
      }
      const target = `${dir}/${at}`;
      await Deno.mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
      await Deno.writeFile(target, f.data);
    }
    if (problems.length) return fail(cap(problems.slice(0, 50).join("\n")));
    if (denoJson !== null && denoJsonc !== null) return fail("The function has both deno.json and deno.jsonc; keep one.");
    try {
      const config = sanitizeDenoJson(denoJsonc ?? denoJson, { jsonc: denoJsonc !== null, from: `${FN}/deno.json`, roots });
      await Deno.writeTextFile(`${fnDir}/deno.json`, JSON.stringify(config));
      if (packageJson !== null) await Deno.writeTextFile(`${fnDir}/package.json`, JSON.stringify(sanitizePackageJson(packageJson)));
      if (denoLock !== null) await Deno.writeTextFile(`${fnDir}/deno.lock`, JSON.stringify(sanitizeDenoLock(denoLock, hosts)));
    } catch (err) {
      return fail((err as Error).message);
    }
    const assetBytes = assets.reduce((n, a) => n + a.data.length, 0);
    const maxBundle = input.maxBundleBytes ?? MAX_BUNDLE_BYTES;
    if (assetBytes > maxBundle) return fail(`The static files add up to ${assetBytes} bytes; the limit with the bundle is ${maxBundle}.`);
    await Deno.writeTextFile(`${fnDir}/_bf_pre.ts`, PRE);
    await Deno.writeTextFile(`${fnDir}/_bf_net.ts`, NET);
    await Deno.writeTextFile(`${fnDir}/_bf_entry.ts`, ENTRY.replaceAll("__BF_ENTRYPOINT__", input.entrypoint));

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
        ...(denoLock !== null ? [`--lock=${fnDir}/deno.lock`, "--frozen"] : ["--no-lock"]),
        `--config=${fnDir}/deno.json`,
        `--allow-read=${dir},${denoDir}`,
        `--allow-write=${dir},${denoDir}`,
        `--allow-net=${hosts.join(",")}`,
        BUNDLER,
        `${fnDir}/_bf_entry.ts`,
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
    if (!result) return fail(denoLock !== null && res.lockOutOfDate ? LOCK_MESSAGE : "The bundler stopped without a result.");
    if (!result.ok) {
      const lines = ["The bundle step failed:", ...result.errors.map((e) => errorLine(e, dir, made))];
      if (denoLock !== null && (res.lockOutOfDate || result.errors.some((e) => /Prepare module load error/i.test(e)))) lines.push(LOCK_MESSAGE);
      return fail(cap(lines.join("\n")));
    }
    const code = new TextDecoder().decode(await Deno.readFile(`${dir}/out/_bf_entry.js`));
    // The checks below read the bundler's own output; the routed text only adds forwarding modules (data: URLs).
    const bytes = new TextEncoder().encode(routeBuiltinImports(code));
    if (bytes.length + assetBytes > maxBundle) {
      return fail(`The built bundle is ${bytes.length} bytes${assetBytes ? ` plus ${assetBytes} bytes of static files` : ""}; the limit is ${maxBundle}. Import fewer or smaller packages.`);
    }
    const refused = () => fail("The bundle would include a file from outside the function's own files and the package cache; the build was refused.");
    // Every input of the bundle, from the bundler's own list: the function's files, the shared files or the npm cache.
    let map: { sources?: unknown } = {};
    try {
      map = JSON.parse(await Deno.readTextFile(`${dir}/out/_bf_entry.js.map`));
    } catch {
      return fail("The bundler did not list its inputs; the build was refused.");
    }
    // A glob import lists directories at build time; not supported.
    if (/^var __glob = /m.test(code)) return fail("Imports built from a template (glob imports) are not supported; import each file by its name.");
    // (A glob is refused either way; it is named first so the message says why.)
    if (refusedInputs(map.sources, `${dir}/out`, dir, denoDir, roots)) return refused();
    for (const m of bundledModules(code)) {
      const abs = normalize(m.startsWith("/") ? m : `${dir}/${m}`);
      if (!roots.some((r) => within(abs, `${dir}/${r}`)) && !within(abs, `${denoDir}/npm`)) return refused();
    }
    let artefact: Uint8Array;
    try {
      artefact = await packArtefact(bytes, assets);
    } catch (err) {
      return fail((err as Error).message);
    }
    if (artefact.length > maxBundle) return fail(`The built bundle with its static files is ${artefact.length} bytes packed; the limit is ${maxBundle}.`);
    const files_ = assets.length ? ` and ${assets.length} static file${assets.length === 1 ? "" : "s"} (${assetBytes} bytes)` : "";
    return { status: "READY", log: `Bundle: ${bytes.length} bytes${files_}.${denoLock !== null ? " Dependencies installed from deno.lock." : ""}`, bundle: artefact };
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
