/**
 * Functions end to end on one machine: HTTP -> gateway (this module) -> router (apps/fn-router, real
 * process) -> runtime (apps/fn-runtime, real deno) and back; deploys build for real through the same path.
 * Prisma, storage and the key guard are in-memory doubles. Skipped when `deno` is not on PATH.
 */
import { spawn, spawnSync, ChildProcess } from 'child_process';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Readable } from 'stream';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { EdgeFunctionsService } from './edge-functions.service';
import { FunctionsGatewayService } from './functions-gateway.service';
import { RouterFunctionRuntime } from './router-function-runtime';
import { FunctionLimits, PLAN_FUNCTION_LIMITS } from './function-limits';
import { fakePrisma, gateDeps, tgzOf } from './edge-functions.fakespec';
import { encryptRequired, keyedDigest, resetFieldCryptoKeyCacheForTests } from '../../common/crypto/field-crypto';
import { rewriteSupabasePaths } from '../../common/middleware/supabase-paths.middleware';
import { FunctionEnvStampService } from './function-env-stamp.service';

const hasDeno = spawnSync('deno', ['--version']).status === 0;
// The router runs from its TypeScript sources (Node type stripping, Node 23.6 and later).
const nodeRunsTs = Number(process.versions.node.split('.')[0]) >= 24;
const d = hasDeno && nodeRunsTs ? describe : describe.skip;

const ROUTER_KEY = 'router-key-for-tests-0123456789';
const RUNTIME_TOKEN = 'runtime-token-for-tests-0123456789';
const ANON = 'anon-key-a';
const SERVICE = 'service-key-a';
const USER_TOKEN = 'user-token-a';

jest.setTimeout(180_000);

function freePort(): Promise<number> {
  return new Promise((r) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });
}

async function waitFor(url: string) {
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${url} did not come up`);
}

d('Functions gateway, end to end (real router and deno runtime)', () => {
  let runtime: ChildProcess;
  let router: ChildProcess | null;
  let routerPort = 0;
  let server: Server;
  let base = '';
  let work = '';
  const objects = new Map<string, Buffer>();
  let prisma: any;
  let flags: any;
  let config: any;
  let svc: EdgeFunctionsService;
  let limits: FunctionLimits = { ...PLAN_FUNCTION_LIMITS.pro };
  const stamp = new FunctionEnvStampService();
  /** Invocation rows the gateway wrote (a stand-in for the invocations store). */
  const recorded: any[] = [];

  const startRouter = async () => {
    router = spawn(process.execPath, [resolve(__dirname, '../../../../fn-router/src/main.ts')], {
      env: { PATH: process.env.PATH, PORT: String(routerPort), HOST: '127.0.0.1', FN_ROUTER_KEY: ROUTER_KEY, FN_RUNTIME_TOKEN: RUNTIME_TOKEN, FN_RUNTIME_URLS: `http://127.0.0.1:${runtimePort}` },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    await waitFor(`http://127.0.0.1:${routerPort}/healthz`);
  };
  let runtimePort = 0;

  beforeAll(async () => {
    process.env.DB_CRED_ENC_KEY = Buffer.alloc(32, 7).toString('base64');
    resetFieldCryptoKeyCacheForTests();
    runtimePort = await freePort();
    routerPort = await freePort();
    work = mkdtempSync(join(tmpdir(), 'bf-gw-e2e-'));
    runtime = spawn('deno', ['run', '-A', resolve(__dirname, '../../../../fn-runtime/supervisor.ts')], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        FN_RUNTIME_PORT: String(runtimePort),
        FN_RUNTIME_HOST: '127.0.0.1',
        FN_RUNTIME_TOKEN: RUNTIME_TOKEN,
        FN_WORK_DIR: work,
        FN_SOCK_DIR: `/tmp/bff-g${runtimePort}`,
        FN_BUILD_DENO_DIR: process.env.FN_TEST_BUILD_DENO_DIR ?? `${process.env.HOME}/.cache/bf-fn-test-deno`,
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    await waitFor(`http://127.0.0.1:${runtimePort}/healthz`);
    await startRouter();

    prisma = fakePrisma();
    Object.assign(prisma.project.rows[0], { anonKey: ANON, serviceKey: SERVICE, supabaseCompat: true });
    Object.assign(prisma.project.rows[1], { anonKey: 'anon-key-b', serviceKey: 'service-key-b', supabaseCompat: false });
    const deps = gateDeps();
    flags = deps.flags;
    const values: Record<string, unknown> = {
      'edgeFunctions.enabled': true,
      'edgeFunctions.gatewayMaxInflight': 50,
      publicApiUrl: 'https://api.example.test',
      'edgeFunctions.region': 'eu-central',
    };
    config = { get: jest.fn((k: string) => values[k]) };
    const gates = new EdgeFunctionsGatesService(config, flags, prisma, new EntitlementService(prisma));
    const storage = {
      ensurePlatformBucket: async () => undefined,
      putPlatformObjectStream: async (_b: string, key: string, stream: NodeJS.ReadableStream) => {
        const chunks: Buffer[] = [];
        for await (const c of stream as any) chunks.push(Buffer.from(c));
        objects.set(key, Buffer.concat(chunks));
      },
      getPlatformObject: async (_b: string, key: string) => {
        const buf = objects.get(key);
        if (!buf) throw new Error('no such object');
        return { stream: Readable.from(buf), stat: { size: buf.length } };
      },
      removePlatformObject: async (_b: string, key: string) => void objects.delete(key),
    };
    const rt = new RouterFunctionRuntime({ url: `http://127.0.0.1:${routerPort}`, key: ROUTER_KEY });
    svc = new EdgeFunctionsService(prisma, gates, storage as any, rt);
    const guard = {
      canActivate: async (ctx: any) => {
        const req = ctx.switchToHttp().getRequest();
        const key = req.headers.apikey;
        const auth = String(req.headers.authorization ?? '');
        if (key === ANON) {
          if (auth === `Bearer ${USER_TOKEN}`) req.apiKeyPayload = { projectId: 'proj-a', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub: 'u1' } };
          else if (auth && auth !== `Bearer ${ANON}`) throw new UnauthorizedException('Invalid or expired access token');
          else req.apiKeyPayload = { projectId: 'proj-a', role: 'anon', dbRole: 'anon' };
        } else if (key === SERVICE) req.apiKeyPayload = { projectId: 'proj-a', role: 'service', dbRole: 'service_role' };
        else if (key === 'anon-key-b') req.apiKeyPayload = { projectId: 'proj-b', role: 'anon', dbRole: 'anon' };
        else throw new UnauthorizedException('Invalid API key');
        return true;
      },
    };
    const gateway = new FunctionsGatewayService(prisma, config, gates, storage as any, { forProject: async () => limits } as any, guard as any, rt, undefined, { record: async (r: any) => void recorded.push(r) } as any, undefined, undefined, stamp);

    // A minimal Express stand-in: the path rewrite, then the gateway with Nest's NotFoundException mapping.
    server = createServer((req: any, res: any) => {
      res.status = (s: number) => {
        res.statusCode = s;
        return res;
      };
      rewriteSupabasePaths(req, res, () => undefined);
      const u = new URL(req.url, 'http://x');
      req.query = Object.fromEntries(u.searchParams);
      req.ip = '203.0.113.5';
      const m = /^\/api\/functions\/v1\/([^/?]+)(\/[^?]*)?/.exec(req.url);
      if (!m) {
        res.statusCode = 404;
        res.end('not a function path');
        return;
      }
      gateway.handle(req, res, decodeURIComponent(m[1]), m[2] ?? '').catch((err: unknown) => {
        res.statusCode = err instanceof NotFoundException ? 404 : 500;
        res.end(JSON.stringify({ statusCode: res.statusCode, message: (err as Error).message }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    const exited = (c: ChildProcess | null) => (c && c.exitCode === null && c.signalCode === null ? new Promise((r) => c.once('exit', r)) : Promise.resolve());
    const done = Promise.all([exited(runtime), exited(router)]);
    runtime?.kill('SIGTERM');
    router?.kill('SIGTERM');
    server?.closeAllConnections();
    await new Promise((r) => server?.close(r));
    await done;
    rmSync(work, { recursive: true, force: true });
  });

  const deploy = async (slug: string, code: string, authMode = 'key', project = 'proj-a', owner = 'owner-a') => {
    const out = await svc.deploy(project, slug, tgzOf([{ name: 'index.ts', body: code }]), { authMode }, owner);
    expect(out.version.status).toBe('READY');
    return out;
  };

  const ECHO = `export default { async fetch(req: Request, env: Record<string, string>) {
    const h: Record<string, string> = {}; req.headers.forEach((v, k) => { h[k] = v; });
    return Response.json({ url: req.url, method: req.method, body: await req.text(), headers: h,
      env: Object.fromEntries(Object.entries(env).filter(([k]) => !/PROXY|DENO|NODE|PATH|__CF/.test(k))) });
  } };`;

  it('deploys through the control plane (real build) and answers on /functions/v1/<name> with a project key', async () => {
    await deploy('echo', ECHO);
    const r = await fetch(`${base}/functions/v1/echo/sub/path?x=1&forceFunctionRegion=us&apikey=${ANON}`, {
      method: 'POST',
      headers: { apikey: ANON, 'content-type': 'application/json', cookie: 'sid=platform', 'x-bf-version-id': 'forged', 'x-forwarded-host': 'evil.test', 'x-region': 'any' },
      body: JSON.stringify({ hello: 'world' }),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-bf-relay-error')).toBeNull();
    const j = await r.json();
    expect(j.method).toBe('POST');
    expect(j.body).toBe('{"hello":"world"}');
    expect(new URL(j.url).pathname).toBe('/echo/sub/path');
    expect(new URL(j.url).search).toBe('?x=1');
    expect(j.headers.apikey).toBe(ANON);
    expect(j.headers.cookie).toBeUndefined();
    expect(j.headers['x-region']).toBeUndefined();
    expect(j.headers['x-bf-version-id']).toBeUndefined();
    expect(j.headers['x-bf-invocation-id']).toMatch(/^[0-9a-f-]{36}$/);
    // The environment holds the project's own variables and nothing of the API's.
    expect(j.env).toMatchObject({
      BASEFYIO_URL: 'https://api.example.test',
      BASEFYIO_ANON_KEY: ANON,
      BASEFYIO_SERVICE_ROLE_KEY: SERVICE,
      BASEFYIO_PROJECT_ID: 'proj-a',
      BASEFYIO_FUNCTION_NAME: 'echo',
      SUPABASE_URL: 'https://api.example.test',
    });
    expect(j.env.DB_CRED_ENC_KEY).toBeUndefined();
    expect(Object.keys(j.env).some((k) => /DATABASE|STRIPE|MINIO|KEYCLOAK/.test(k))).toBe(false);
  });

  it('the bare path and the /api/p/<project> path both reach the function', async () => {
    const bare = await fetch(`${base}/functions/v1/echo`, { headers: { apikey: ANON } });
    expect(bare.status).toBe(200);
    await bare.body?.cancel();
    const scoped = await fetch(`${base}/api/p/proj-a/functions/v1/echo`, { headers: { apikey: ANON } });
    expect(scoped.status).toBe(200);
    await scoped.body?.cancel();
    // The path names another project than the key's: refused.
    const mixed = await fetch(`${base}/api/p/proj-b/functions/v1/echo`, { headers: { apikey: ANON } });
    expect(mixed.status).toBe(403);
    await mixed.body?.cancel();
  });

  const relayOf = async (r: Response) => {
    expect(r.headers.get('x-bf-relay-error')).toBe('true');
    expect(r.headers.get('x-relay-error')).toBe('true');
    const j = await r.json();
    expect(r.headers.get('sb-error-code')).toBe(String(j.code).toUpperCase());
    return j.code as string;
  };

  it('auth modes: key needs a key, user needs a verified user (or the service key), public needs neither', async () => {
    expect(await relayOf(await fetch(`${base}/api/p/proj-a/functions/v1/echo`))).toBe('unauthorized');
    await deploy('who', `export default { fetch(req: Request) { return new Response(req.headers.get("authorization") ?? "none"); } };`, 'user');
    expect(await relayOf(await fetch(`${base}/functions/v1/who`, { headers: { apikey: ANON } }))).toBe('unauthorized');
    const asUser = await fetch(`${base}/functions/v1/who`, { headers: { apikey: ANON, authorization: `Bearer ${USER_TOKEN}` } });
    expect(asUser.status).toBe(200);
    expect(await asUser.text()).toBe(`Bearer ${USER_TOKEN}`);
    expect((await fetch(`${base}/functions/v1/who`, { headers: { apikey: SERVICE } })).status).toBe(200);
    expect(await relayOf(await fetch(`${base}/functions/v1/who`, { headers: { apikey: ANON, authorization: 'Bearer forged' } }))).toBe('unauthorized');

    await deploy('hook', `export default { fetch() { return new Response("public ok"); } };`, 'public');
    const pub = await fetch(`${base}/api/p/proj-a/functions/v1/hook`, { method: 'POST', body: 'payload' });
    expect(pub.status).toBe(200);
    expect(await pub.text()).toBe('public ok');
    // Without a project in the path or a key there is no project to call.
    expect(await relayOf(await fetch(`${base}/functions/v1/hook`))).toBe('unauthorized');
  });

  it('a dashboard session token and a platform token are refused and never forwarded', async () => {
    const masterJwt = ['e30', Buffer.from(JSON.stringify({ iss: 'https://auth.example.test/realms/master', sub: 'admin' })).toString('base64url'), 'sig'].join('.');
    expect(await relayOf(await fetch(`${base}/functions/v1/echo`, { headers: { apikey: SERVICE, authorization: `Bearer ${masterJwt}` } }))).toBe('unauthorized');
    expect(await relayOf(await fetch(`${base}/api/p/proj-a/functions/v1/hook`, { headers: { authorization: 'Bearer bf_pat_abc' } }))).toBe('unauthorized');
  });

  it('on the shared origin: no Set-Cookie, HTML served as text, a sandbox CSP; the function cannot drop nosniff', async () => {
    await deploy('page', `export default { fetch() { return new Response("<script>alert(1)</script>", { headers: { "content-type": "text/html", "set-cookie": "a=b", "x-content-type-options": "sniff-please" } }); } };`);
    const r = await fetch(`${base}/functions/v1/page`, { headers: { apikey: ANON } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(r.headers.get('set-cookie')).toBeNull();
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('F10: headers that act on the whole shared origin are dropped', async () => {
    await deploy('origin', `export default { fetch() { return new Response("x", { headers: { "clear-site-data": '"cookies", "storage"', refresh: "0;url=https://evil.test", link: "<https://evil.test/x.js>; rel=preload", "service-worker-allowed": "/", "x-ok": "1" } }); } };`);
    const r = await fetch(`${base}/functions/v1/origin`, { headers: { apikey: ANON } });
    expect(r.status).toBe(200);
    for (const h of ['clear-site-data', 'refresh', 'link', 'service-worker-allowed']) expect(r.headers.get(h)).toBeNull();
    expect(r.headers.get('x-ok')).toBe('1');
    await r.body?.cancel();
  });

  it('F7: one project cannot take more than its share of the gateway', async () => {
    limits = { ...PLAN_FUNCTION_LIMITS.pro, concurrency: 1 };
    await deploy('hold', `export default { async fetch() { await new Promise((r) => setTimeout(r, 1500)); return new Response("done"); } };`);
    const calls = [0, 1, 2].map(() => fetch(`${base}/functions/v1/hold`, { headers: { apikey: ANON } }));
    const res = await Promise.all(calls);
    const statuses = res.map((r) => r.status).sort();
    // Two in flight (twice the plan's concurrency); the third is refused at the gateway, not queued behind the others.
    expect(statuses).toContain(429);
    const refused = res.find((r) => r.status === 429)!;
    expect(refused.headers.get('x-bf-relay-error')).toBe('true');
    for (const r of res) await r.body?.cancel();
    limits = { ...PLAN_FUNCTION_LIMITS.pro };
  });

  it("an unknown function is a relay 404; a function's own 404 is not a relay error", async () => {
    expect(await relayOf(await fetch(`${base}/functions/v1/nope`, { headers: { apikey: ANON } }))).toBe('function_not_found');
    await deploy('own404', `export default { fetch() { return new Response("mine", { status: 404 }); } };`);
    const r = await fetch(`${base}/functions/v1/own404`, { headers: { apikey: ANON } });
    expect(r.status).toBe(404);
    expect(r.headers.get('x-bf-relay-error')).toBeNull();
    expect(await r.text()).toBe('mine');
  });

  it('another project cannot call this function through its own key', async () => {
    prisma.project.rows[1].modules = {};
    expect(await relayOf(await fetch(`${base}/functions/v1/echo`, { headers: { apikey: 'anon-key-b' } }))).toBe('functions_disabled');
    prisma.project.rows[1].modules = { edge_functions: true };
    expect(await relayOf(await fetch(`${base}/functions/v1/echo`, { headers: { apikey: 'anon-key-b' } }))).toBe('function_not_found');
  });

  it('a body over the cap is 413; a wall clock past the limit is 504', async () => {
    limits = { ...PLAN_FUNCTION_LIMITS.pro, maxBodyBytes: 1024, wallClockMs: 800 };
    expect(await relayOf(await fetch(`${base}/functions/v1/echo`, { method: 'POST', headers: { apikey: ANON }, body: 'x'.repeat(4096) }))).toBe('payload_too_large');
    await deploy('slow', `export default { async fetch() { await new Promise((r) => setTimeout(r, 30000)); return new Response("late"); } };`);
    expect(await relayOf(await fetch(`${base}/functions/v1/slow`, { headers: { apikey: ANON } }))).toBe('function_timeout');
    limits = { ...PLAN_FUNCTION_LIMITS.pro };
  });

  it('#613: a response over the cap is a readable 502 response_too_large, and the invocation is an error', async () => {
    limits = { ...PLAN_FUNCTION_LIMITS.pro, maxBodyBytes: 1024 };
    await deploy('big', `export default { fetch() { return new Response("a".repeat(4096)); } };`);
    const r = await fetch(`${base}/functions/v1/big`, { headers: { apikey: ANON } });
    expect(r.status).toBe(502);
    expect(await relayOf(r)).toBe('response_too_large');
    await new Promise((res) => setTimeout(res, 100));
    const row = recorded.filter((x) => x.slug === 'big').pop();
    expect(row).toMatchObject({ status: 'error', httpStatus: 502 });
    limits = { ...PLAN_FUNCTION_LIMITS.pro };
  });

  it('#613: a streamed response past the cap (no length known) is cut, and the invocation is an error, not ok 200', async () => {
    limits = { ...PLAN_FUNCTION_LIMITS.pro, maxBodyBytes: 1024 };
    await deploy('bigstream', `export default { fetch() { const chunk = new Uint8Array(512).fill(97); let n = 0;
      return new Response(new ReadableStream({ pull(c) { if (n++ < 40) c.enqueue(chunk); else c.close(); } })); } };`);
    let broke = false;
    try {
      const r = await fetch(`${base}/functions/v1/bigstream`, { headers: { apikey: ANON } });
      await r.arrayBuffer();
    } catch {
      broke = true;
    }
    expect(broke).toBe(true);
    await new Promise((res) => setTimeout(res, 200));
    const row = recorded.filter((x) => x.slug === 'bigstream').pop();
    expect(row).toMatchObject({ status: 'error', httpStatus: 502 });
    expect(String(row.error)).toContain('response_too_large');
    limits = { ...PLAN_FUNCTION_LIMITS.pro };
  });

  it('a secret set after the first call reaches the function (the environment digest reloads it); its value is never in a response header', async () => {
    await deploy('secret', `export default { fetch(_r: Request, env: Record<string, string>) { return new Response(env.API_TOKEN ?? "unset"); } };`);
    expect(await (await fetch(`${base}/functions/v1/secret`, { headers: { apikey: ANON } })).text()).toBe('unset');
    prisma.projectFunctionSecret.rows.push({ id: 's1', projectId: 'proj-a', name: 'API_TOKEN', valueEnc: encryptRequired('tok-123456'), digest: keyedDigest('proj-a:API_TOKEN', 'tok-123456') });
    // E3/E9: the secrets service bumps the environment stamp on every write; the very next call sees the change.
    await stamp.bump('proj-a');
    const r = await fetch(`${base}/functions/v1/secret`, { headers: { apikey: ANON } });
    expect(await r.text()).toBe('tok-123456');
    expect(JSON.stringify([...r.headers])).not.toContain('tok-123456');
    // Replaced and then removed: each visible on the next call.
    prisma.projectFunctionSecret.rows[0] = { ...prisma.projectFunctionSecret.rows[0], valueEnc: encryptRequired('tok-654321'), digest: keyedDigest('proj-a:API_TOKEN', 'tok-654321') };
    await stamp.bump('proj-a');
    expect(await (await fetch(`${base}/functions/v1/secret`, { headers: { apikey: ANON } })).text()).toBe('tok-654321');
    prisma.projectFunctionSecret.rows.length = 0;
    await stamp.bump('proj-a');
    expect(await (await fetch(`${base}/functions/v1/secret`, { headers: { apikey: ANON } })).text()).toBe('unset');
  });

  it('E3/E9: a change written through another replica (no stamp seen here, no Redis) is visible within one second', async () => {
    prisma.projectFunctionSecret.rows.push({ id: 's2', projectId: 'proj-a', name: 'API_TOKEN', valueEnc: encryptRequired('tok-other'), digest: keyedDigest('proj-a:API_TOKEN', 'tok-other') });
    await new Promise((r) => setTimeout(r, 1_100));
    expect(await (await fetch(`${base}/functions/v1/secret`, { headers: { apikey: ANON } })).text()).toBe('tok-other');
    prisma.projectFunctionSecret.rows.length = 0;
    await stamp.bump('proj-a');
  });

  it('H8: no x-forwarded-* reaches the function; the address the platform saw is x-bf-client-ip, which a caller cannot set', async () => {
    const r = await fetch(`${base}/functions/v1/echo`, { headers: { apikey: ANON, 'x-forwarded-for': '6.6.6.6', 'x-real-ip': '6.6.6.6', 'x-bf-client-ip': '6.6.6.6' } });
    const j = await r.json();
    expect(j.headers['x-forwarded-for']).toBeUndefined();
    expect(Object.keys(j.headers).filter((k) => k.startsWith('x-forwarded-'))).toEqual([]);
    expect(j.headers['x-bf-client-ip']).toBe('203.0.113.5');
  });

  it('M6b: a redirect to an app link the function listed passes; unlisted schemes, launchers and web schemes on the shared origin do not', async () => {
    await deploy('applink', `export default { fetch(req: Request) { const to = new URL(req.url).searchParams.get("to") ?? ""; return new Response(null, { status: 302, headers: { location: to } }); } };`);
    const loc = async (to: string) => {
      const r = await fetch(`${base}/functions/v1/applink?to=${encodeURIComponent(to)}`, { headers: { apikey: ANON }, redirect: 'manual' });
      expect(r.status).toBe(302);
      await r.body?.cancel();
      return r.headers.get('location');
    };
    // Nothing by default.
    expect(await loc('myapp://auth/callback?code=abc')).toBeNull();
    const row = prisma.edgeFunction.rows.find((x: any) => x.slug === 'applink');
    row.invokeOptions = { redirectSchemes: ['myapp', 'com.example.app'] };
    expect(await loc('myapp://auth/callback?code=abc')).toBe('myapp://auth/callback?code=abc');
    for (const launcher of ['x-safari-https://evil.test/x', 'googlechromes://evil.test/x', 'microsoft-edge:https://evil.test', 'otherapp://x']) expect(await loc(launcher)).toBeNull();
    expect(await loc('com.example.app:/oauth2redirect')).toBe('com.example.app:/oauth2redirect');
    expect(await loc('/functions/v1/echo')).toBe('/functions/v1/echo');
    for (const bad of ['https://evil.test/x', 'javascript:alert(1)', 'data:text/html,x', '//evil.test/x', 'file:///etc/passwd']) expect(await loc(bad)).toBeNull();
  });

  it('Stage 15 CORS: custom options answer the preflight from the list; mode "function" hands the preflight to the code', async () => {
    await deploy('corsy', `export default { fetch(req: Request) { return new Response(req.method === "OPTIONS" ? "own-preflight" : "ok", { status: req.method === "OPTIONS" ? 200 : 200, headers: { "access-control-allow-origin": "*", "x-mine": "1" } }); } };`, 'public');
    const row = prisma.edgeFunction.rows.find((x: any) => x.slug === 'corsy');
    row.invokeOptions = { cors: { mode: 'custom', origins: ['https://app.example.com'], maxAge: 600 } };
    const pre = (origin: string) =>
      fetch(`${base}/api/p/proj-a/functions/v1/corsy`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type, x-custom' } });
    const ok = await pre('https://app.example.com');
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
    expect(ok.headers.get('access-control-max-age')).toBe('600');
    expect(ok.headers.get('access-control-allow-headers')).toContain('apikey');
    const no = await pre('https://evil.test');
    expect(no.status).toBe(204);
    expect(no.headers.get('access-control-allow-origin')).toBeNull();
    // The actual call: the function's own CORS header is replaced by the list's verdict.
    const call = await fetch(`${base}/api/p/proj-a/functions/v1/corsy`, { headers: { origin: 'https://evil.test' } });
    expect(await call.text()).toBe('ok');
    expect(call.headers.get('access-control-allow-origin')).toBeNull();
    expect(call.headers.get('x-mine')).toBe('1');
    const good = await fetch(`${base}/api/p/proj-a/functions/v1/corsy`, { headers: { origin: 'https://app.example.com' } });
    expect(good.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
    await good.body?.cancel();

    row.invokeOptions = { cors: { mode: 'function' } };
    const own = await pre('https://anything.test');
    expect(own.status).toBe(200);
    expect(await own.text()).toBe('own-preflight');
    expect(own.headers.get('access-control-allow-origin')).toBe('*');
    // A preflight handed to the code carries no credential, cookie or body of the caller, and is marked as one.
    await deploy('corsecho', `export default { async fetch(req: Request) { const h: Record<string, string> = {}; req.headers.forEach((v, k) => (h[k] = v)); return Response.json({ method: req.method, headers: h, body: await req.text() }); } };`, 'public');
    prisma.edgeFunction.rows.find((x: any) => x.slug === 'corsecho').invokeOptions = { cors: { mode: 'function' } };
    const forged = await fetch(`${base}/api/p/proj-a/functions/v1/corsecho`, {
      method: 'OPTIONS',
      headers: { origin: 'https://anything.test', 'access-control-request-method': 'POST', apikey: 'forged-key', authorization: 'Bearer forged', cookie: 'session=1', 'content-type': 'text/plain' },
      body: 'smuggled',
    });
    expect(forged.status).toBe(200);
    const seen = await forged.json();
    expect(seen.method).toBe('OPTIONS');
    expect(seen.headers.apikey).toBeUndefined();
    expect(seen.headers.authorization).toBeUndefined();
    expect(seen.headers.cookie).toBeUndefined();
    expect(seen.headers['x-bf-preflight']).toBe('1');
    expect(seen.body).toBe('');
    // A function that needs a key never runs for a preflight: the platform answers it.
    prisma.edgeFunction.rows.find((x: any) => x.slug === 'corsecho').authMode = 'key';
    const keyed = await fetch(`${base}/api/p/proj-a/functions/v1/corsecho`, {
      method: 'OPTIONS',
      headers: { origin: 'https://anything.test', 'access-control-request-method': 'POST' },
    });
    expect(keyed.status).toBe(204);
    expect(await keyed.text()).toBe('');
    // Without options the platform answers the preflight and the code never runs.
    row.invokeOptions = null;
    const plain = await pre('https://anything.test');
    expect(plain.status).toBe(204);
    expect(await plain.text()).toBe('');
  });

  it('Stage 15 rate limit: a public function past its per-address limit is 429 with Retry-After, before the quota', async () => {
    await deploy('limited', `export default { fetch() { return new Response("ok"); } };`, 'public');
    const row = prisma.edgeFunction.rows.find((x: any) => x.slug === 'limited');
    row.invokeOptions = { rateLimit: { perMinute: 2 } };
    const call = () => fetch(`${base}/api/p/proj-a/functions/v1/limited`);
    // The count starts again with each clock minute: do not begin in the last seconds of one.
    const left = 60_000 - (Date.now() % 60_000);
    if (left < 4_000) await new Promise((r) => setTimeout(r, left + 50));
    for (let i = 0; i < 2; i++) {
      const r = await call();
      expect(r.status).toBe(200);
      await r.body?.cancel();
    }
    const over = await call();
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(await relayOf(over)).toBe('rate_limited');
    row.invokeOptions = null;
  });

  it('gates: server switch or kill flag off is the ordinary 404; the project switch off is a relay 403', async () => {
    flags.all.mockResolvedValueOnce({ edge_functions: false });
    const off = await fetch(`${base}/functions/v1/echo`, { headers: { apikey: ANON } });
    expect(off.status).toBe(404);
    expect(off.headers.get('x-bf-relay-error')).toBeNull();
    await off.body?.cancel();
    const modules = prisma.project.rows[0].modules;
    prisma.project.rows[0].modules = {};
    expect(await relayOf(await fetch(`${base}/functions/v1/echo`, { headers: { apikey: ANON } }))).toBe('functions_disabled');
    prisma.project.rows[0].modules = modules;
  });

  it('a root suspension refuses the next call (Stage 19, within 30 s); lifting it serves again', async () => {
    const modules = prisma.project.rows[0].modules;
    prisma.project.rows[0].modules = { ...modules, edge_functions_suspended: { at: new Date().toISOString(), by: 'root-1', reason: 'abuse' } };
    const r = await fetch(`${base}/functions/v1/echo`, { headers: { apikey: ANON } });
    expect(r.status).toBe(403);
    expect(await r.text()).toContain('suspended');
    prisma.project.rows[0].modules = modules;
    const back = await fetch(`${base}/functions/v1/echo`, { headers: { apikey: ANON } });
    expect(back.status).toBe(200);
    await back.body?.cancel();
  });

  it('with the router stopped the gateway answers 503 runtime_unavailable', async () => {
    router?.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 300));
    expect(await relayOf(await fetch(`${base}/functions/v1/echo`, { headers: { apikey: ANON } }))).toBe('runtime_unavailable');
    await startRouter();
    const back = await fetch(`${base}/functions/v1/echo`, { headers: { apikey: ANON } });
    expect(back.status).toBe(200);
    await back.body?.cancel();
  });
});
