import chalk from 'chalk';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import { pathToFileURL } from 'url';
import { parse as parseDotenv } from 'dotenv';
import { getLocalEnv, getProjectConfig } from '../lib/config.js';
import { SHIM_ENTRY, SHIM_NET, SHIM_PRE } from '../lib/fn-shim.js';
import {
  ENTRYPOINTS,
  PackError,
  findFunctionsRoot,
  findSharedDir,
  listFunctionDirs,
  parseShimLine,
  resolveFunctionDir,
  routeLocal,
  serveDenoArgs,
  servedEnv,
  validateFunctionName,
} from '../lib/functions.js';
import { error, info, success, warning } from '../lib/ui.js';

/** The engine version the platform runs (apps/fn-runtime/Dockerfile). */
export const RUNTIME_DENO_VERSION = '2.9.9';
export const DEFAULT_SERVE_PORT = 54400;

export interface ServeOptions {
  port?: string;
  envFile?: string;
  dir?: string;
  watch?: boolean; // commander: --no-watch sets false
  inspect?: string | boolean;
  deno?: string;
  timeout?: string;
  memory?: string;
}

interface Served {
  name: string;
  dir: string;
  sharedDir: string | null;
  work: string;
  socket: string;
  entry: string;
  proc: ChildProcess | null;
  ready: Promise<boolean> | null;
  generation: number;
}

function relay(res: http.ServerResponse, status: number, code: string, message: string) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'content-type': 'application/json', 'x-bf-relay-error': 'true', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify({ code, message }));
}

/** Parse `deno --version`; null when deno cannot be run. */
export function denoVersion(bin: string): string | null {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  if (r.status !== 0 || typeof r.stdout !== 'string') return null;
  return /deno (\d+\.\d+\.\d+)/.exec(r.stdout)?.[1] ?? null;
}

function readEnvFile(file: string): Record<string, string> {
  try {
    return parseDotenv(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** Host header of a request to the local server (blocks DNS rebinding). */
export function isLocalHost(host: string | undefined): boolean {
  return typeof host === 'string' && LOCAL_HOST.test(host);
}

/** True when the request does not come from another web page (no Origin, or a local one, and not cross-site). */
export function isLocalRequest(origin: string | undefined, fetchSite: string | string[] | undefined): boolean {
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') {
    // same-site from another local port is still local; the Origin check below decides.
    if (fetchSite === 'cross-site') return false;
  }
  if (!origin) return true;
  try {
    return LOCAL_HOST.test(new URL(origin).host);
  } catch {
    return false;
  }
}

export async function functionsServe(nameArg: string | undefined, options: ServeOptions) {
  if (process.platform === 'win32') {
    error('functions serve runs on macOS and Linux (on Windows, use WSL).');
    process.exit(1);
  }
  const deno = options.deno || process.env.BASEFYIO_DENO || 'deno';
  const version = denoVersion(deno);
  if (!version) {
    error(`Deno was not found (${deno}). Install Deno 2 (https://deno.com), or pass --deno <path>.`);
    process.exit(1);
  }
  if (!version.startsWith('2.')) {
    error(`Deno ${version} is too old; functions run on Deno ${RUNTIME_DENO_VERSION}.`);
    process.exit(1);
  }
  if (version !== RUNTIME_DENO_VERSION) warning(`Local Deno is ${version}; the platform runs ${RUNTIME_DENO_VERSION}. Behaviour can differ slightly.`);
  const port = options.port ? Number(options.port) : DEFAULT_SERVE_PORT;
  const timeoutMs = options.timeout ? Number(options.timeout) * 1000 : 150_000;
  const memoryMb = options.memory ? Number(options.memory) : undefined;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return bail('--port must be a port number.');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return bail('--timeout must be a number of seconds.');
  if (memoryMb !== undefined && (!Number.isInteger(memoryMb) || memoryMb < 32)) return bail('--memory must be at least 32 (MB).');

  // Which functions.
  let targets: Array<{ name: string; dir: string }>;
  let root: string | null;
  try {
    if (nameArg) {
      const t = await resolveFunctionDir({ cwd: process.cwd(), name: nameArg, dir: options.dir });
      const problem = validateFunctionName(t.name);
      if (problem) throw new PackError(problem);
      if (!ENTRYPOINTS.some((e) => fs.existsSync(path.join(t.dir, e)))) throw new PackError(`${t.dir} has no ${ENTRYPOINTS[0]}.`);
      targets = [t];
      root = path.dirname(t.dir);
    } else {
      root = await findFunctionsRoot(process.cwd(), options.dir);
      if (!root) throw new PackError('No functions directory (basefyio/functions or supabase/functions). Give a function name or --dir.');
      const listed = await listFunctionDirs(root);
      for (const s of listed.skipped) warning(`Skipped ${s.name}: ${s.reason}`);
      targets = listed.functions;
      if (!targets.length) throw new PackError(`No functions in ${root}.`);
    }
  } catch (err) {
    return bail((err as Error).message);
  }

  // Environment: the linked project's keys, then the function's .env files (reserved names are refused, as on the server).
  const [projectEnv, projectConfig] = await Promise.all([getLocalEnv(), getProjectConfig()]);
  const envFiles = options.envFile ? [path.resolve(options.envFile)] : [path.join(root!, '.env')];
  if (options.envFile && !fs.existsSync(envFiles[0])) return bail(`Cannot read ${options.envFile}`);
  const supabaseCompat = path.basename(path.dirname(root!)) === 'supabase';

  // Short paths: a unix socket path is limited to about 104 bytes.
  const work = fs.realpathSync(fs.mkdtempSync('/tmp/bfs-'));
  const served: Served[] = [];
  for (const [i, t] of targets.entries()) {
    const fnWork = path.join(work, `f${i}`);
    fs.mkdirSync(path.join(fnWork, 'scratch'), { recursive: true, mode: 0o700 });
    const entrypoint = ENTRYPOINTS.find((e) => fs.existsSync(path.join(t.dir, e)))!;
    fs.writeFileSync(path.join(fnWork, '_bf_pre.ts'), SHIM_PRE);
    fs.writeFileSync(path.join(fnWork, '_bf_net.ts'), SHIM_NET);
    fs.writeFileSync(
      path.join(fnWork, '_bf_entry.ts'),
      SHIM_ENTRY.replaceAll('"./__BF_ENTRYPOINT__"', JSON.stringify(pathToFileURL(path.join(fs.realpathSync(t.dir), entrypoint)).href)),
    );
    let sharedDir: string | null = null;
    try {
      sharedDir = await findSharedDir(t.dir);
    } catch (err) {
      return bail((err as Error).message);
    }
    served.push({
      name: t.name,
      dir: fs.realpathSync(t.dir),
      sharedDir: sharedDir ? fs.realpathSync(sharedDir) : null,
      work: fnWork,
      socket: path.join(work, `f${i}.sock`),
      entry: path.join(fnWork, '_bf_entry.ts'),
      proc: null,
      ready: null,
      generation: 0,
    });
  }

  const prefix = (name: string) => (served.length > 1 ? chalk.gray(`[${name}] `) : '');
  const configOf = (dir: string) => ['deno.json', 'deno.jsonc'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f)) ?? null;

  function start(fn: Served): Promise<boolean> {
    const gen = ++fn.generation;
    try {
      fs.rmSync(fn.socket, { force: true });
    } catch { /* gone */ }
    const fileEnv: Record<string, string> = {};
    for (const f of envFiles) Object.assign(fileEnv, readEnvFile(f));
    if (!options.envFile) Object.assign(fileEnv, readEnvFile(path.join(fn.dir, '.env')));
    const { env, skipped } = servedEnv({ name: fn.name, projectEnv, fileEnv, projectId: projectConfig?.projectId, supabaseCompat });
    for (const s of skipped) warning(`${prefix(fn.name)}.env: skipped ${s.name}: ${s.reason}`);
    const lock = fs.existsSync(path.join(fn.dir, 'deno.lock')) ? path.join(fn.dir, 'deno.lock') : null;
    const args = serveDenoArgs({
      entry: fn.entry,
      functionDir: fn.dir,
      sharedDir: fn.sharedDir,
      workDir: path.dirname(fn.socket),
      scratchDir: path.join(fn.work, 'scratch'),
      config: configOf(fn.dir),
      lock,
      memoryMb,
      inspect: options.inspect === undefined || options.inspect === false ? undefined : options.inspect === true ? '' : String(options.inspect),
    });
    const proc = spawn(deno, args, {
      cwd: path.join(fn.work, 'scratch'),
      env: {
        ...env,
        BF_SOCKET: fn.socket,
        NO_COLOR: '1',
        DENO_NO_UPDATE_CHECK: '1',
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        ...(process.env.DENO_DIR ? { DENO_DIR: process.env.DENO_DIR } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    fn.proc = proc;
    let exited = false;
    const lines = (stream: NodeJS.ReadableStream, onLine: (l: string) => void) => {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) !== -1) {
          onLine(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      });
    };
    lines(proc.stdout!, (l) => {
      const tagged = parseShimLine(l);
      if (!tagged) return console.log(prefix(fn.name) + l);
      const color = tagged.level === 'error' ? chalk.red : tagged.level === 'warn' ? chalk.yellow : (t: string) => t;
      console.log(prefix(fn.name) + color(tagged.message));
    });
    lines(proc.stderr!, (l) => console.error(prefix(fn.name) + chalk.red(l)));
    proc.on('exit', (code, signal) => {
      exited = true;
      if (fn.generation === gen) {
        fn.proc = null;
        if (signal !== 'SIGTERM') console.error(prefix(fn.name) + chalk.red(`The function process stopped (${signal ?? `code ${code}`}). It starts again on the next change or call.`));
      }
    });
    fn.ready = (async () => {
      const deadline = Date.now() + 30_000; // the first start may download packages
      while (Date.now() < deadline) {
        if (exited || fn.generation !== gen) return false;
        const ok = await new Promise<boolean>((resolve) => {
          const c = net.connect(fn.socket);
          c.once('connect', () => (c.end(), resolve(true)));
          c.once('error', () => resolve(false));
        });
        if (ok) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    })();
    return fn.ready;
  }

  function stop(fn: Served) {
    fn.generation++;
    if (fn.proc) {
      try {
        fn.proc.kill('SIGTERM');
      } catch { /* gone */ }
    }
    fn.proc = null;
    fn.ready = null;
  }

  const byName = new Map(served.map((f) => [f.name, f]));
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // A web page the developer has open must not reach local functions (they hold real keys): only local hosts, and
    // never a cross-site request (browsers send Origin / Sec-Fetch-Site; curl and the SDK do not).
    if (!isLocalHost(req.headers.host) || !isLocalRequest(req.headers.origin, req.headers['sec-fetch-site'])) {
      return relay(res, 403, 'forbidden_origin', 'Local functions only answer requests from this machine, not from other web pages.');
    }
    const route = routeLocal(url.pathname);
    if (!route) return relay(res, 404, 'not_found', 'Call /functions/v1/<name>.');
    const fn = byName.get(route.name);
    if (!fn) return relay(res, 404, 'function_not_found', `No function "${route.name}" is served here.`);
    if (req.method === 'OPTIONS' && req.headers['access-control-request-method']) {
      res.writeHead(204, {
        'access-control-allow-origin': String(req.headers.origin ?? 'http://localhost'),
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'access-control-allow-headers': String(req.headers['access-control-request-headers'] ?? '*'),
        'access-control-max-age': '600',
      });
      return res.end();
    }
    if (!fn.proc || !fn.ready) start(fn);
    if (!(await fn.ready)) return relay(res, 502, 'function_crashed', 'The function failed to start; see the output above.');
    const id = randomUUID();
    const headers = { ...req.headers, 'x-bf-invocation-id': id };
    delete headers.host;
    const upstream = http.request(
      { socketPath: fn.socket, method: req.method, path: `/${fn.name}${route.rest}${url.search}`, headers },
      (up) => {
        const out = { ...up.headers, 'x-bf-invocation-id': id } as http.OutgoingHttpHeaders;
        if (!out['access-control-allow-origin'] && req.headers.origin) out['access-control-allow-origin'] = String(req.headers.origin);
        res.writeHead(up.statusCode ?? 502, out);
        up.pipe(res);
      },
    );
    const timer = setTimeout(() => {
      upstream.destroy();
      if (!res.headersSent) relay(res, 504, 'function_timeout', `The call ran past ${timeoutMs / 1000} s.`);
      else res.destroy();
    }, timeoutMs);
    res.on('close', () => clearTimeout(timer));
    upstream.on('error', () => relay(res, 502, 'function_crashed', 'The function did not answer; see the output above.'));
    req.pipe(upstream);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  }).catch((err: NodeJS.ErrnoException) => bail(err.code === 'EADDRINUSE' ? `Port ${port} is in use; pick another with --port.` : err.message));

  const results = await Promise.all(served.map((f) => start(f)));
  for (const [i, f] of served.entries()) {
    const url = `http://127.0.0.1:${port}/functions/v1/${f.name}`;
    if (results[i]) success(`${chalk.cyan(f.name)}  ${url}`);
    else warning(`${f.name} did not start yet; fix the error above (${url}).`);
  }
  info('Calls are not checked for keys locally; the deployed function checks them by its access mode.');

  // Reload on change: the function's files, the shared directory and the .env files.
  const watchers: fs.FSWatcher[] = [];
  if (options.watch !== false) {
    const timers = new Map<Served, NodeJS.Timeout>();
    const restart = (fns: Served[], why: string) => {
      for (const fn of fns) {
        clearTimeout(timers.get(fn));
        timers.set(
          fn,
          setTimeout(() => {
            stop(fn);
            void start(fn).then((ok) => ok && console.log(prefix(fn.name) + chalk.gray(`reloaded (${why})`)));
          }, 150),
        );
      }
    };
    const watch = (target: string, fns: Served[], recursive: boolean) => {
      try {
        watchers.push(
          fs.watch(target, { recursive }, (_event, file) => {
            const f = String(file ?? '');
            if (/(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(f) || f.endsWith('~')) return;
            restart(fns, f ? path.basename(f) : 'change');
          }),
        );
      } catch {
        warning(`Cannot watch ${target}; restart serve after changes there.`);
      }
    };
    for (const fn of served) watch(fn.dir, [fn], true);
    const sharedDirs = new Set(served.map((f) => f.sharedDir).filter((d): d is string => !!d));
    for (const d of sharedDirs) watch(d, served.filter((f) => f.sharedDir === d), true);
    for (const f of envFiles) if (fs.existsSync(f)) watch(f, served, false);
    info('Watching for changes (--no-watch to turn off). Ctrl+C stops.');
  }

  const shutdown = () => {
    for (const w of watchers) w.close();
    for (const fn of served) stop(fn);
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  // Serve until stopped: the CLI exits when a command's action returns.
  await new Promise<never>(() => {});
}

function bail(message: string): never {
  error(message);
  process.exit(1);
}
