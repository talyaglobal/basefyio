import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { gunzipSync, gzipSync } from 'zlib';
import {
  PackError,
  SHARED_ARCHIVE_PREFIX,
  checkCronArg,
  findFunctionsRoot,
  findSharedDir,
  listFunctionDirs,
  outsideImports,
  packFunctionDir,
  parsePayloadArg,
  parseShimLine,
  planDownload,
  routeLocal,
  serveDenoArgs,
  servedEnv,
  tarFiles,
  untarGz,
} from '../lib/functions';
import { SHIM_ENTRY, SHIM_NET, SHIM_PRE } from '../lib/fn-shim';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-devloop-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function write(rel: string, text: string) {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

function names(archive: Buffer): string[] {
  return untarGz(archive).map((f) => f.path);
}

describe('the embedded shim', () => {
  it('is the runtime shim, byte for byte', () => {
    expect(SHIM_PRE).toBe(fs.readFileSync(path.join(repo, 'apps/fn-runtime/shim/_bf_pre.ts'), 'utf8'));
    expect(SHIM_ENTRY).toBe(fs.readFileSync(path.join(repo, 'apps/fn-runtime/shim/_bf_entry.ts'), 'utf8'));
    expect(SHIM_NET).toBe(fs.readFileSync(path.join(repo, 'apps/fn-runtime/shim/_bf_net.ts'), 'utf8'));
    expect(SHIM_ENTRY).toContain('"./__BF_ENTRYPOINT__"');
  });
});

describe('_shared packing', () => {
  it('packs ../_shared under _bf_shared/, leaves .env files out, and does not warn for ../_shared imports', async () => {
    write('functions/a/index.ts', 'import { x } from "../_shared/x.ts"; export default { fetch: () => new Response(x) };');
    write('functions/_shared/x.ts', 'export const x = 1;');
    write('functions/_shared/lib/y.ts', 'export const y = 2;');
    write('functions/_shared/.env', 'SECRET=1');
    const dir = path.join(tmp, 'functions/a');
    const shared = await findSharedDir(dir);
    expect(shared).toBe(path.join(tmp, 'functions/_shared'));
    const packed = await packFunctionDir(dir, { sharedDir: shared });
    expect(names(packed.archive).sort()).toEqual(['_bf_shared/lib/y.ts', '_bf_shared/x.ts', 'index.ts']);
    expect(packed.skipped).toEqual(['_shared/.env']);
    expect(packed.warnings).toEqual([]);
  });

  it('warns for ../ imports that are not ../_shared, and for ../_shared without the directory', async () => {
    write('functions/a/index.ts', 'import { x } from "../other/x.ts"; import { y } from "../_shared/y.ts"; export default {};');
    const packed = await packFunctionDir(path.join(tmp, 'functions/a'), { sharedDir: null });
    expect(packed.warnings.join('\n')).toContain('"../other/x.ts"');
    expect(packed.warnings.join('\n')).toContain('no _shared directory');
    expect(outsideImports('import a from "../_shared/a.ts"; const b = await import("../b.ts");')).toEqual(['../b.ts']);
  });

  it('refuses a function file named _bf_*, and a symbolic link as _shared', async () => {
    write('functions/a/index.ts', 'export default {};');
    write('functions/a/_bf_shared/x.ts', 'export const x = 1;');
    await expect(packFunctionDir(path.join(tmp, 'functions/a'))).rejects.toThrow(PackError);
    write('elsewhere/x.ts', '');
    fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(tmp, 'functions/_shared'));
    await expect(findSharedDir(path.join(tmp, 'functions/a'))).rejects.toThrow(/symbolic link/);
  });

  it('counts shared files in the limits', async () => {
    write('functions/a/index.ts', 'export default {};');
    for (let i = 0; i < 1000; i++) write(`functions/_shared/f${i}.ts`, '');
    await expect(packFunctionDir(path.join(tmp, 'functions/a'), { sharedDir: path.join(tmp, 'functions/_shared') })).rejects.toThrow(/limit of 1000/);
  });
});

describe('deploy all', () => {
  it('lists every function directory, never _shared, dot or underscore directories', async () => {
    write('basefyio/functions/a/index.ts', '');
    write('basefyio/functions/b-2/index.js', '');
    write('basefyio/functions/_shared/index.ts', '');
    write('basefyio/functions/.cache/index.ts', '');
    write('basefyio/functions/empty/readme.md', '');
    write('basefyio/functions/Bad/index.ts', '');
    const root = await findFunctionsRoot(tmp);
    expect(root).toBe(path.join(tmp, 'basefyio/functions'));
    const listed = await listFunctionDirs(root!);
    expect(listed.functions.map((f) => f.name)).toEqual(['a', 'b-2']);
    expect(listed.skipped.map((s) => s.name).sort()).toEqual(['Bad', 'empty']);
  });

  it('falls back to supabase/functions, and takes --dir first', async () => {
    write('supabase/functions/a/index.ts', '');
    expect(await findFunctionsRoot(tmp)).toBe(path.join(tmp, 'supabase/functions'));
    write('x/a/index.ts', '');
    expect(await findFunctionsRoot(tmp, 'x')).toBe(path.join(tmp, 'x'));
    expect(await findFunctionsRoot(tmp, 'nope')).toBeNull();
  });
});

describe('download', () => {
  const tgz = (files: Array<{ path: string; data: string }>) => gzipSync(tarFiles(files.map((f) => ({ path: f.path, data: Buffer.from(f.data) }))));

  it('writes the function and its shared files, keeps identical files, and reports conflicts', async () => {
    const files = untarGz(tgz([{ path: 'index.ts', data: 'new' }, { path: 'lib/a.ts', data: 'a' }, { path: '_bf_shared/x.ts', data: 'x' }]));
    write('functions/f/lib/a.ts', 'a');
    write('functions/f/index.ts', 'old');
    const plan = await planDownload(files, path.join(tmp, 'functions/f'));
    expect(plan.writes.map((w) => path.relative(tmp, w.target)).sort()).toEqual(['functions/_shared/x.ts', 'functions/f/index.ts']);
    expect(plan.conflicts.map((c) => path.relative(tmp, c))).toEqual(['functions/f/index.ts']);
    expect(plan.same.map((c) => path.relative(tmp, c))).toEqual(['functions/f/lib/a.ts']);
    expect(plan.writes.find((w) => w.target.endsWith('/x.ts'))?.shared).toBe(true);
  });

  it('refuses unsafe paths and links in a downloaded archive', () => {
    const raw = (name: string, type = '0') => {
      const h = Buffer.alloc(512);
      h.write(name, 0);
      h.write('0000644\0', 100);
      h.write('00000000000\0', 124);
      h.write(type, 156);
      return gzipSync(Buffer.concat([h, Buffer.alloc(1024)]));
    };
    for (const bad of ['../x', '/etc/passwd', 'a/../../x', 'a\\b', 'C:/x']) expect(() => untarGz(raw(bad)), bad).toThrow(PackError);
    expect(() => untarGz(raw('link', '2'))).toThrow(/type 2/);
    expect(() => untarGz(Buffer.from('not gzip'))).toThrow(PackError);
    expect(untarGz(raw('ok.ts')).map((f) => f.path)).toEqual(['ok.ts']);
  });

  it('reads back what the CLI packs, long paths included', () => {
    const long = `${'d'.repeat(120)}/${'f'.repeat(80)}.ts`;
    const back = untarGz(tgz([{ path: long, data: 'x' }]));
    expect(back[0].path).toBe(long);
    expect(gunzipSync(tgz([]))).toBeTruthy();
  });
});

describe('schedules', () => {
  it('checks the cron shape and parses the payload as JSON', () => {
    expect(checkCronArg(' */5  *  * * * ')).toBe('*/5 * * * *');
    expect(() => checkCronArg('* * *')).toThrow(PackError);
    expect(parsePayloadArg('{"a":1}')).toEqual({ a: 1 });
    expect(parsePayloadArg(undefined)).toBeUndefined();
    expect(() => parsePayloadArg('{a}')).toThrow(PackError);
  });
});

describe('serve helpers', () => {
  it('builds the environment as the platform does: reserved names cannot be overridden by .env', () => {
    const { env, skipped } = servedEnv({
      name: 'hello',
      projectEnv: { BASEFYIO_API_URL: 'https://api.example.test/api/', BASEFYIO_ANON_KEY: 'anon', BASEFYIO_SERVICE_KEY: 'svc', BASEFYIO_PROJECT_ID: 'p1' },
      fileEnv: { STRIPE_KEY: 'sk', BASEFYIO_URL: 'https://evil', SUPABASE_URL: 'x', 'bad-name': '1' },
      supabaseCompat: true,
    });
    expect(env).toMatchObject({
      STRIPE_KEY: 'sk',
      BASEFYIO_URL: 'https://api.example.test',
      BASEFYIO_ANON_KEY: 'anon',
      BASEFYIO_SERVICE_ROLE_KEY: 'svc',
      BASEFYIO_PROJECT_ID: 'p1',
      BASEFYIO_FUNCTION_NAME: 'hello',
      BASEFYIO_REGION: 'local',
      SUPABASE_URL: 'https://api.example.test',
    });
    expect(skipped.map((s) => s.name).sort()).toEqual(['BASEFYIO_URL', 'SUPABASE_URL', 'bad-name']);
    expect(servedEnv({ name: 'h', projectEnv: {}, fileEnv: {} }).env.SUPABASE_URL).toBeUndefined();
  });

  it('routes /functions/v1/<name>/<rest> and the /api form', () => {
    expect(routeLocal('/functions/v1/hello')).toEqual({ name: 'hello', rest: '' });
    expect(routeLocal('/api/functions/v1/hello/a/b')).toEqual({ name: 'hello', rest: '/a/b' });
    expect(routeLocal('/functions/v2/hello')).toBeNull();
    expect(routeLocal('/functions/v1/%E0%A4%A')).toBeNull();
  });

  it('runs deno with the platform permissions, the config and the lockfile frozen', () => {
    const args = serveDenoArgs({ entry: '/w/f0/_bf_entry.ts', functionDir: '/p/fn', sharedDir: '/p/_shared', workDir: '/w', scratchDir: '/w/f0/scratch', config: '/p/fn/deno.jsonc', lock: '/p/fn/deno.lock' });
    expect(args).toEqual([
      'run', '--no-prompt', '--config=/p/fn/deno.jsonc', '--lock=/p/fn/deno.lock', '--frozen', '--allow-env', '--allow-net',
      '--allow-read=/p/fn,/p/_shared,/w,/w/f0/scratch', '--allow-write=/w/f0/scratch,/w', '/w/f0/_bf_entry.ts',
    ]);
    const bare = serveDenoArgs({ entry: 'e', functionDir: 'f', sharedDir: null, workDir: 'w', scratchDir: 's', config: null, lock: null, memoryMb: 128, inspect: '' });
    expect(bare).toContain('--no-config');
    expect(bare).toContain('--no-lock');
    expect(bare).toContain('--v8-flags=--max-old-space-size=128');
    expect(bare).toContain('--inspect');
    expect(bare.some((a) => a.startsWith('--allow-run') || a.startsWith('--allow-ffi') || a === '-A')).toBe(false);
  });

  it('reads the shim console lines', () => {
    expect(parseShimLine('\x1e{"i":"x","l":"warn","m":"hi"}')).toEqual({ level: 'warn', message: 'hi', invocationId: 'x' });
    expect(parseShimLine('plain')).toBeNull();
    expect(parseShimLine('\x1enot json')).toBeNull();
  });
});

// ── end to end: the built CLI serves a function with a real deno ──────────

const denoOk = spawnSync('deno', ['--version']).status === 0 && process.platform !== 'win32';

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

describe.skipIf(!denoOk)('functions serve (real deno)', () => {
  let proc: ChildProcess | null = null;
  let out = '';
  const cli = path.resolve(here, '../../dist/index.js');
  beforeAll(() => {
    const r = spawnSync('npx', ['tsup'], { cwd: path.resolve(here, '../..'), encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`build failed: ${r.stderr}`);
  }, 120_000);
  afterAll(() => {
    proc?.kill('SIGINT');
  });

  it('serves a function with its shared code, static file and .env, and reloads on change', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-serve-e2e-'));
    const w = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    w('basefyio/functions/hello/index.ts', `import { greet } from "../_shared/greet.ts";
export default { async fetch(req: Request, env: Record<string, string>) {
  const u = new URL(req.url);
  console.log("called", u.pathname);
  const data = JSON.parse(await Deno.readTextFile(new URL("./data.json", import.meta.url)));
  let wrote = "no";
  try { await Deno.writeTextFile(new URL("./x.txt", import.meta.url), "x"); wrote = "yes"; } catch { /* read-only */ }
  return Response.json({ v: 1, greet: greet("a"), path: u.pathname, q: u.search, data, secret: env.MY_SECRET, name: env.BASEFYIO_FUNCTION_NAME, wrote, body: await req.text() });
} };`);
    w('basefyio/functions/hello/data.json', '{"ok":true}');
    w('basefyio/functions/_shared/greet.ts', 'export const greet = (n: string) => "hi " + n;');
    w('basefyio/functions/.env', 'MY_SECRET=local-secret\nBASEFYIO_FUNCTION_NAME=evil');
    const port = await freePort();
    proc = spawn(process.execPath, [cli, 'functions', 'serve', '--port', String(port)], { cwd: root, env: { ...process.env, NO_COLOR: '1' } });
    proc.stdout!.on('data', (d) => (out += d));
    proc.stderr!.on('data', (d) => (out += d));
    const url = `http://127.0.0.1:${port}/functions/v1/hello/a/b?x=1`;
    const until = async (check: () => Promise<boolean>, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await check().catch(() => false)) return true;
        await new Promise((r) => setTimeout(r, 200));
      }
      return false;
    };
    expect(await until(async () => (await fetch(url, { method: 'POST', body: 'ping' })).ok, 30_000), out).toBe(true);
    const r = await fetch(url, { method: 'POST', body: 'ping' });
    expect(r.headers.get('x-bf-invocation-id')).toMatch(/^[0-9a-f-]{36}$/);
    const j = await r.json();
    expect(j).toEqual({ v: 1, greet: 'hi a', path: '/hello/a/b', q: '?x=1', data: { ok: true }, secret: 'local-secret', name: 'hello', wrote: 'no', body: 'ping' });
    expect(out).toContain('called /hello/a/b');
    expect(out).toContain('skipped BASEFYIO_FUNCTION_NAME');
    // Reload on change, of the function and of the shared code.
    w('basefyio/functions/hello/index.ts', fs.readFileSync(path.join(root, 'basefyio/functions/hello/index.ts'), 'utf8').replace('v: 1', 'v: 2'));
    expect(await until(async () => ((await (await fetch(url)).json()) as { v: number }).v === 2, 20_000), out).toBe(true);
    w('basefyio/functions/_shared/greet.ts', 'export const greet = (n: string) => "hello " + n;');
    expect(await until(async () => ((await (await fetch(url)).json()) as { greet: string }).greet === 'hello a', 20_000), out).toBe(true);
    // Unknown function and preflight.
    const missing = await fetch(`http://127.0.0.1:${port}/functions/v1/nope`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-bf-relay-error')).toBe('true');
    const pre = await fetch(url, { method: 'OPTIONS', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-custom' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-headers')).toBe('x-custom');
    // Another web page never reaches local functions (they hold real keys).
    const foreign = await fetch(url, { method: 'OPTIONS', headers: { origin: 'http://app.test', 'access-control-request-method': 'POST' } });
    expect(foreign.status).toBe(403);
    const foreignPost = await fetch(url, { method: 'POST', headers: { origin: 'https://evil.example' }, body: '{}' });
    expect(foreignPost.status).toBe(403);
    proc.kill('SIGINT');
    await new Promise((r) => proc!.once('exit', r));
    proc = null;
    fs.rmSync(root, { recursive: true, force: true });
  }, 90_000);
});

describe('CI: an API token from the environment', () => {
  const saved = { t: process.env.BASEFYIO_ACCESS_TOKEN, u: process.env.BASEFYIO_API_URL };
  afterEach(() => {
    if (saved.t === undefined) delete process.env.BASEFYIO_ACCESS_TOKEN;
    else process.env.BASEFYIO_ACCESS_TOKEN = saved.t;
    if (saved.u === undefined) delete process.env.BASEFYIO_API_URL;
    else process.env.BASEFYIO_API_URL = saved.u;
  });

  it('is used instead of the saved session, and only then is BASEFYIO_API_URL read', async () => {
    const config = await import('../lib/config');
    delete process.env.BASEFYIO_ACCESS_TOKEN;
    process.env.BASEFYIO_API_URL = 'https://elsewhere.test';
    expect(config.envAccessToken()).toBeUndefined();
    expect(config.getApiUrl()).not.toBe('https://elsewhere.test');
    process.env.BASEFYIO_ACCESS_TOKEN = '  bf_pat_abc  ';
    process.env.BASEFYIO_API_URL = 'https://ci.example.test/api/';
    expect(config.envAccessToken()).toBe('bf_pat_abc');
    expect(config.getAccessToken()).toBe('bf_pat_abc');
    expect(config.isLoggedIn()).toBe(true);
    expect(config.getApiUrl()).toBe('https://ci.example.test');
  });
});
