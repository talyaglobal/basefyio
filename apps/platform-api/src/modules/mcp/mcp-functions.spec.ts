// The non-Functions services McpService takes are not used here; loading them would pull in live clients.
jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../projects/project-data.service', () => ({ ProjectDataService: class {} }));
jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('../storage/s3-keys.service', () => ({ S3KeysService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

/**
 * The Functions tools of the MCP server, against the real control-plane services, gates, secrets service and
 * invocation gateway over the in-memory Prisma fake of the Functions specs. Only the runtime, the key guard, storage
 * and the call-history queries are doubles. Calls go through the MCP protocol (input schemas included).
 */
import { UnauthorizedException } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EdgeFunctionsGatesService } from '../edge-functions/edge-functions-gates.service';
import { EdgeFunctionsService } from '../edge-functions/edge-functions.service';
import { FunctionSecretsService } from '../edge-functions/function-secrets.service';
import { FunctionsInsightsService } from '../edge-functions/functions-insights.service';
import { FunctionSchedulesService } from '../edge-functions/function-schedules.service';
import { FunctionTriggersService } from '../edge-functions/function-triggers.service';
import { FunctionsGatewayService } from '../edge-functions/functions-gateway.service';
import { PLAN_FUNCTION_LIMITS } from '../edge-functions/function-limits';
import { TRIGGER_CAPS } from '../edge-functions/function-triggers.constants';
import { validateFunctionArchiveSync } from '../edge-functions/function-archive';
import { fakePrisma, gateDeps } from '../edge-functions/edge-functions.fakespec';
import { resetFieldCryptoKeyCacheForTests } from '../../common/crypto/field-crypto';
import type { VerifiedToken } from '../api-tokens/api-tokens.service';
import { McpService } from './mcp.service';
import { MCP_TOOLS, McpToolDefinition, requiredScopes } from './mcp-tools';
import { FUNCTIONS_TOOLS, MCP_DEPLOY_MAX_BYTES } from './mcp-functions-tools';
import { MCP_INVOKE_MAX_RESPONSE_BYTES } from './mcp-functions-invoke';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const EVENT = '33333333-3333-4333-8333-333333333333';
// Made at run time, so that no scanner reads them as credentials.
const ANON = ['anon', 'k'.repeat(24)].join('-');
const SERVICE = ['service', 's'.repeat(24)].join('-');
const SECRET_VALUE = ['sv', Date.now().toString(36), 'x'.repeat(20)].join('-');

const READ = ['functions:read'];
const WRITE = ['functions:read', 'functions:write'];
const CODE = ['functions:read', 'functions:write', 'secrets:write'];

const HELLO = 'export default { fetch() { return new Response("hello"); } };\n';

function token(scopes: string[], userId = 'owner-a'): VerifiedToken {
  return { id: 'tok-fn', userId, teamId: null, scopes };
}

function world(opts: { closed?: Partial<Record<'server' | 'kill_switch', boolean>>; modules?: Record<string, unknown> } = {}) {
  process.env.DB_CRED_ENC_KEY = Buffer.alloc(32, 7).toString('base64');
  resetFieldCryptoKeyCacheForTests();
  const prisma = fakePrisma(opts.modules ? { modules: opts.modules } : {});
  Object.assign(prisma.project.rows[0], {
    id: PROJECT,
    anonKey: ANON,
    serviceKey: SERVICE,
    supabaseCompat: false,
    team: { members: [{ userId: 'owner-a' }] },
  });
  const { config, flags } = gateDeps(opts.closed);
  const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
  const objects = new Map<string, Buffer>();
  const storage = {
    ensurePlatformBucket: jest.fn(async () => undefined),
    putPlatformObjectStream: jest.fn(async (_b: string, key: string, stream: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      for await (const c of stream as any) chunks.push(Buffer.from(c));
      objects.set(key, Buffer.concat(chunks));
    }),
    removePlatformObject: jest.fn(async (_b: string, key: string) => void objects.delete(key)),
  };
  let answer: () => Response = () => new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
  const runtime = {
    kind: 'router',
    available: () => true,
    build: jest.fn(async () => ({ status: 'READY', log: 'bundled index.ts', bundle: Buffer.from('export default {}') })),
    load: jest.fn(async () => undefined),
    invoke: jest.fn(async () => answer()),
  };
  const guard = {
    canActivate: jest.fn(async (ctx: any) => {
      const req = ctx.switchToHttp().getRequest();
      if (req.headers.apikey === ANON) req.apiKeyPayload = { projectId: PROJECT, role: 'anon', dbRole: 'anon' };
      else if (req.headers.apikey === SERVICE) req.apiKeyPayload = { projectId: PROJECT, role: 'service', dbRole: 'service_role' };
      else throw new UnauthorizedException('Invalid API key');
      return true;
    }),
  };
  const limits = { forProject: async () => PLAN_FUNCTION_LIMITS.pro };
  const functions = new EdgeFunctionsService(prisma, gates, storage as any, runtime as any, undefined, limits as any);
  const secrets = new FunctionSecretsService(prisma, gates);
  const invocations = {
    list: jest.fn(async () => ({ items: [{ id: EVENT, status: 'error', httpStatus: 500, durationMs: 12, cpuMs: 3, trigger: 'http', startedAt: '2026-12-17T10:00:00.000Z', error: 'x'.repeat(5000) }], nextBefore: null })),
    get: jest.fn(async () => ({ id: EVENT, status: 'ok', httpStatus: 200, durationMs: 4, cpuMs: 1, trigger: 'http', startedAt: '2026-12-17T10:00:00.000Z', error: null, logs: [{ ts: 't', level: 'info', message: 'hi' }] })),
    logs: jest.fn(async () => ({ items: [{ id: '7', ts: 't', level: 'error', invocationId: null, message: 'y'.repeat(9000) }], dropped: 0, nextAfter: '7' })),
    metrics: jest.fn(async (_p: string, _s: string, range: string) => ({ range, bucketSeconds: 60, from: 'a', to: 'b', totals: { calls: 3 }, series: [] })),
  };
  const insights = new FunctionsInsightsService(prisma, gates, storage as any, invocations as any, {} as any, limits as any);
  const scheduleGateway = { invokeScheduled: jest.fn(async () => ({ status: 'ok', httpStatus: 200 })) };
  const schedules = new FunctionSchedulesService(prisma, gates, limits as any, scheduleGateway as any);
  const events = {
    enabled: () => true,
    caps: async () => TRIGGER_CAPS.paid,
    breakerOf: async () => null,
    invalidate: () => undefined,
    dropTriggerEvents: jest.fn(async () => undefined),
    list: jest.fn(async () => [{ id: EVENT, type: 'storage.object.created', status: 'dead', triggerId: null, attempts: 5, maxAttempts: 5, createdAt: 'c', updatedAt: 'u', nextAttemptAt: null, deliveredAt: null, lastHttpStatus: 500, lastError: 'boom', lastInvocationId: null, data: { big: 'z'.repeat(5000) } }]),
    get: jest.fn(async () => null),
    retry: jest.fn(async () => 1),
  };
  const triggers = new FunctionTriggersService(prisma, gates, events as any);
  const gateway = new FunctionsGatewayService(prisma, { get: () => undefined } as any, gates, storage as any, limits as any, guard as any, runtime as any);
  const svc = new McpService(
    prisma,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    functions,
    secrets,
    insights,
    schedules,
    triggers,
    gateway,
  );
  return {
    svc,
    prisma,
    objects,
    runtime,
    guard,
    invocations,
    events,
    scheduleGateway,
    answerWith: (fn: () => Response) => (answer = fn),
  };
}

async function connect(svc: McpService, t: VerifiedToken) {
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await svc.buildServer(t).connect(serverSide);
  const client = new Client({ name: 'spec', version: '1' });
  await client.connect(clientSide);
  return client;
}

/** A tool call through the protocol; `json` is the parsed answer of a successful call. */
async function call(svc: McpService, t: VerifiedToken, name: string, args: Record<string, unknown>) {
  const client = await connect(svc, t);
  let isError = true;
  let text = '';
  try {
    const r: any = await client.callTool({ name, arguments: args });
    isError = !!r.isError;
    text = r.content?.[0]?.text ?? '';
  } catch (e: any) {
    text = String(e?.message ?? e);
  }
  let json: any;
  if (!isError) json = JSON.parse(text);
  return { isError, text, json };
}

const deploy = (w: ReturnType<typeof world>, extra: Record<string, unknown> = {}, files: unknown = [{ path: 'index.ts', content: HELLO }]) =>
  call(w.svc, token(CODE), 'deploy_function', { projectId: PROJECT, slug: 'hello', files, ...extra });

const tool = (name: string) => MCP_TOOLS.find((t) => t.name === name) as McpToolDefinition;

describe('MCP Functions: scopes follow the routes', () => {
  it('every Functions tool needs the scopes of its route', () => {
    const expected: Record<string, string[]> = {
      list_functions: ['functions:read'],
      get_function: ['functions:read'],
      get_function_logs: ['functions:read'],
      get_function_metrics: ['functions:read'],
      list_function_invocations: ['functions:read'],
      list_function_schedules: ['functions:read'],
      list_function_triggers: ['functions:read'],
      list_function_events: ['functions:read'],
      list_function_secrets: ['functions:read', 'secrets:read'],
      deploy_function: ['functions:write', 'secrets:write'],
      activate_function_version: ['functions:write', 'secrets:write'],
      set_function_secrets: ['functions:write', 'secrets:write'],
      unset_function_secret: ['functions:write', 'secrets:write'],
      create_function_schedule: ['functions:write', 'secrets:write'],
      update_function_schedule: ['functions:write', 'secrets:write'],
      run_function_schedule: ['functions:write', 'secrets:write'],
      add_function_trigger: ['functions:write', 'secrets:write'],
      retry_function_events: ['functions:write', 'secrets:write'],
      delete_function: ['functions:write'],
      delete_function_schedule: ['functions:write'],
      remove_function_trigger: ['functions:write'],
      invoke_function: ['functions:write'],
    };
    expect(FUNCTIONS_TOOLS.map((t) => t.name).sort()).toEqual(Object.keys(expected).sort());
    for (const t of FUNCTIONS_TOOLS) expect([t.name, requiredScopes(t)]).toEqual([t.name, expected[t.name]]);
    for (const t of FUNCTIONS_TOOLS) expect(t.annotations.readOnlyHint).toBe(t.scope === 'functions:read');
    for (const n of ['delete_function', 'unset_function_secret', 'delete_function_schedule', 'remove_function_trigger']) {
      expect(tool(n).annotations.destructiveHint).toBe(true);
    }
  });

  it('a functions:read token sees the read tools only, secrets and code-running tools stay hidden', async () => {
    const w = world();
    const names = (await (await connect(w.svc, token(READ))).listTools()).tools.map((t) => t.name).filter((n) => n.includes('function'));
    expect(names.sort()).toEqual(
      ['get_function', 'get_function_logs', 'get_function_metrics', 'list_function_events', 'list_function_invocations', 'list_function_schedules', 'list_function_triggers', 'list_functions'].sort(),
    );
    const write = (await (await connect(w.svc, token(WRITE))).listTools()).tools.map((t) => t.name);
    expect(write).toEqual(expect.arrayContaining(['delete_function', 'invoke_function', 'delete_function_schedule', 'remove_function_trigger']));
    expect(write).not.toContain('deploy_function');
    expect(write).not.toContain('set_function_secrets');
    const code = (await (await connect(w.svc, token(CODE))).listTools()).tools.map((t) => t.name);
    expect(code).toEqual(expect.arrayContaining(['deploy_function', 'set_function_secrets', 'create_function_schedule', 'add_function_trigger', 'retry_function_events']));
  });

  it('refuses a code-running call without secrets:write, through the protocol and directly, before anything runs', async () => {
    const w = world();
    const viaProtocol = await call(w.svc, token(WRITE), 'deploy_function', { projectId: PROJECT, slug: 'hello', files: [{ path: 'index.ts', content: HELLO }] });
    expect(viaProtocol.isError).toBe(true);
    const direct = await w.svc.invoke(tool('deploy_function'), { projectId: PROJECT, slug: 'hello', files: [{ path: 'index.ts', content: HELLO }] }, token(WRITE));
    expect(direct.isError).toBe(true);
    expect((direct.content[0] as any).text).toMatch(/lacks the secrets:write scope that deploy_function needs/);
    expect(w.runtime.build).not.toHaveBeenCalled();
    expect(w.prisma.edgeFunction.rows).toHaveLength(0);
  });

  it("a team member without the credentials permission reads but cannot deploy", async () => {
    const w = world();
    expect((await call(w.svc, token(CODE, 'member-a'), 'list_functions', { projectId: PROJECT })).isError).toBe(false);
    const r = await call(w.svc, token(CODE, 'member-a'), 'deploy_function', { projectId: PROJECT, slug: 'hello', files: [{ path: 'index.ts', content: HELLO }] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/"Reset database password" permission/);
    expect(w.runtime.build).not.toHaveBeenCalled();
  });

  it("does not reach another team's project", async () => {
    const w = world();
    const r = await call(w.svc, token(CODE, 'owner-b'), 'list_functions', { projectId: PROJECT });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/cannot reach it/);
  });
});

describe('MCP Functions: the gates of the routes', () => {
  it('server switch off: every tool answers Not found and nothing runs', async () => {
    const w = world({ closed: { server: true } });
    for (const [name, args, scopes] of [
      ['list_functions', {}, READ],
      ['deploy_function', { slug: 'hello', files: [{ path: 'index.ts', content: HELLO }] }, CODE],
      ['invoke_function', { slug: 'hello' }, WRITE],
      ['get_function_logs', { slug: 'hello' }, READ],
    ] as const) {
      const r = await call(w.svc, token([...scopes]), name, { projectId: PROJECT, ...args });
      expect([name, r.isError, r.text]).toEqual([name, true, 'Not found']);
    }
    expect(w.runtime.build).not.toHaveBeenCalled();
    expect(w.runtime.invoke).not.toHaveBeenCalled();
  });

  it('project switch off: 403 for reads, deploys, secrets, schedules, triggers and calls', async () => {
    const w = world({ modules: { edge_functions: false } });
    const t = token([...CODE, 'secrets:read']);
    for (const [name, args] of [
      ['list_functions', {}],
      ['deploy_function', { slug: 'hello', files: [{ path: 'index.ts', content: HELLO }] }],
      ['invoke_function', { slug: 'hello' }],
      ['set_function_secrets', { secrets: { STRIPE_KEY: SECRET_VALUE } }],
      ['list_function_secrets', {}],
      ['create_function_schedule', { slug: 'hello', cron: '0 3 * * *' }],
      ['add_function_trigger', { slug: 'hello', source: 'auth' }],
    ] as const) {
      const r = await call(w.svc, t, name, { projectId: PROJECT, ...args });
      expect([name, r.isError, r.text]).toEqual([name, true, 'Functions are not enabled for this project.']);
    }
    expect(w.prisma.projectFunctionSecret.rows).toHaveLength(0);
    expect(w.runtime.invoke).not.toHaveBeenCalled();
  });
});

describe('MCP Functions: deploy from source files', () => {
  it('packs several files into the upload path, builds, activates and answers without object keys', async () => {
    const w = world();
    const r = await deploy(w, { authMode: 'public' }, [
      { path: 'index.ts', content: 'import { greet } from "./lib/greet.ts";\nexport default { fetch() { return new Response(greet()); } };\n' },
      { path: './lib/greet.ts', content: 'export const greet = () => "hi";\n' },
      { path: 'static/logo.bin', content: Buffer.from([0, 1, 2, 255]).toString('base64'), encoding: 'base64' },
    ]);
    expect(r.isError).toBe(false);
    expect(r.json.function).toMatchObject({ slug: 'hello', authMode: 'public', activeVersion: 1, enabled: true });
    expect(r.json.version).toMatchObject({ number: 1, status: 'READY', active: true, entrypoint: 'index.ts', fileCount: 3, buildLog: 'bundled index.ts' });
    const source = [...w.objects.entries()].find(([k]) => k.endsWith('.tar.gz'))![1];
    const stored = validateFunctionArchiveSync(source);
    expect(stored.files.map((f) => f.path)).toEqual(['index.ts', 'lib/greet.ts', 'static/logo.bin']);
    // No storage key, bucket or internal id leaks into the answer.
    expect(r.text).not.toMatch(/tar\.gz|bf-platform|\.js"|bundleKey|sourceKey/);
    expect(r.text).not.toContain(w.prisma.edgeFunction.rows[0].id);
  });

  it.each([
    ['../escape.ts', /outside its root/],
    ['/etc/passwd', /absolute path/],
    ['lib\\evil.ts', /invalid path/],
    ['C:/evil.ts', /absolute path/],
  ])('refuses the path %s before anything is stored or built', async (path, msg) => {
    const w = world();
    const r = await deploy(w, {}, [{ path: 'index.ts', content: HELLO }, { path, content: 'x' }]);
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(msg);
    expect(w.objects.size).toBe(0);
    expect(w.runtime.build).not.toHaveBeenCalled();
    expect(w.prisma.edgeFunction.rows).toHaveLength(0);
  });

  it('refuses a path given twice, a tree without an entrypoint and invalid base64', async () => {
    const w = world();
    expect((await deploy(w, {}, [{ path: 'index.ts', content: HELLO }, { path: './index.ts', content: HELLO }])).text).toMatch(/given twice/);
    expect((await deploy(w, {}, [{ path: 'main.ts', content: HELLO }])).text).toMatch(/entrypoint/);
    expect((await deploy(w, {}, [{ path: 'index.ts', content: '%%%', encoding: 'base64' }])).text).toMatch(/not valid base64/);
    expect(w.runtime.build).not.toHaveBeenCalled();
  });

  it('caps the size and the number of files', async () => {
    const w = world();
    const big = await deploy(w, {}, [{ path: 'index.ts', content: 'a'.repeat(MCP_DEPLOY_MAX_BYTES + 1) }]);
    expect(big.isError).toBe(true);
    expect(big.text).toMatch(/add up to more than/);
    const many = await deploy(w, {}, Array.from({ length: 201 }, (_, i) => ({ path: `f${i}.ts`, content: '' })));
    expect(many.isError).toBe(true);
    expect(w.runtime.build).not.toHaveBeenCalled();
  });

  it('refuses a bad slug and an empty file list at the input schema', async () => {
    const w = world();
    expect((await call(w.svc, token(CODE), 'deploy_function', { projectId: PROJECT, slug: '../x', files: [{ path: 'index.ts', content: HELLO }] })).isError).toBe(true);
    expect((await call(w.svc, token(CODE), 'deploy_function', { projectId: PROJECT, slug: 'ok', files: [] })).isError).toBe(true);
    expect(w.runtime.build).not.toHaveBeenCalled();
  });

  it('get_function, rollback with activate_function_version, then delete_function', async () => {
    const w = world();
    await deploy(w);
    await deploy(w);
    const got = await call(w.svc, token(READ), 'get_function', { projectId: PROJECT, slug: 'hello' });
    expect(got.json.function.activeVersion).toBe(2);
    expect(got.json.versions.map((v: any) => [v.number, v.active])).toEqual([[2, true], [1, false]]);
    const back = await call(w.svc, token(CODE), 'activate_function_version', { projectId: PROJECT, slug: 'hello', version: 1 });
    expect(back.json.activeVersion).toBe(1);
    expect((await call(w.svc, token(CODE), 'activate_function_version', { projectId: PROJECT, slug: 'hello', version: 0 })).isError).toBe(true);
    const listed = await call(w.svc, token(READ), 'list_functions', { projectId: PROJECT });
    expect(listed.json).toEqual([expect.objectContaining({ slug: 'hello', activeVersion: 1 })]);
    const gone = await call(w.svc, token(WRITE), 'delete_function', { projectId: PROJECT, slug: 'hello' });
    expect(gone.json).toEqual({ deleted: true, versionsRemoved: 2 });
    expect((await call(w.svc, token(READ), 'list_functions', { projectId: PROJECT })).json).toEqual([]);
    // The service's own audit rows say the change came with a token.
    const actions = w.prisma.auditLog.rows.filter((r: any) => r.resourceType === 'edge_function').map((r: any) => [r.action, r.actorRole]);
    expect(actions).toEqual(expect.arrayContaining([['functions.deploy', 'API_TOKEN'], ['functions.activate', 'API_TOKEN'], ['functions.delete', 'API_TOKEN']]));
  });

  it('the MCP audit row of a deploy holds no source', async () => {
    const w = world();
    await deploy(w, {}, [{ path: 'index.ts', content: `${HELLO}// marker-${SECRET_VALUE}` }]);
    await new Promise((r) => setImmediate(r));
    const mcpRows = w.prisma.auditLog.rows.filter((r: any) => r.action === 'mcp.deploy_function');
    expect(mcpRows).toHaveLength(1);
    expect(JSON.stringify(w.prisma.auditLog.rows)).not.toContain(SECRET_VALUE);
  });
});

describe('MCP Functions: invoke through the public path', () => {
  it('calls with the anon key, parses JSON and records nothing secret', async () => {
    const w = world();
    await deploy(w);
    const r = await call(w.svc, token(WRITE), 'invoke_function', { projectId: PROJECT, slug: 'hello', body: { name: 'Ada' }, query: { a: '1' }, path: '/items/2', headers: { 'x-trace': 't1' } });
    expect(r.isError).toBe(false);
    expect(r.json).toMatchObject({ status: 200, relayError: null, truncated: false, body: { ok: true } });
    expect(w.guard.canActivate).toHaveBeenCalledTimes(1);
    const sent = (w.runtime.invoke.mock.calls[0] as any[])[0];
    expect(sent).toMatchObject({ slug: 'hello', subpath: '/items/2', search: '?a=1', method: 'POST' });
    expect(sent.body.toString()).toBe('{"name":"Ada"}');
    expect(sent.headers['x-trace']).toBe('t1');
    expect(JSON.stringify(sent.headers)).not.toMatch(/bf_pat_/);
  });

  it('redacts the project keys from an answer and cuts a long one', async () => {
    const w = world();
    await deploy(w);
    w.answerWith(() => new Response(`env: ${SERVICE} ${ANON}`, { headers: { 'content-type': 'text/plain' } }));
    const r = await call(w.svc, token(WRITE), 'invoke_function', { projectId: PROJECT, slug: 'hello' });
    expect(r.text).not.toContain(SERVICE);
    expect(r.text).not.toContain(ANON);
    expect(r.json.body).toContain('[redacted project key]');

    w.answerWith(() => new Response('q'.repeat(MCP_INVOKE_MAX_RESPONSE_BYTES * 3), { headers: { 'content-type': 'text/plain' } }));
    const long = await call(w.svc, token(WRITE), 'invoke_function', { projectId: PROJECT, slug: 'hello' });
    expect(long.json).toMatchObject({ truncated: true, bodyBytes: MCP_INVOKE_MAX_RESPONSE_BYTES * 3 });
    expect(long.json.body).toHaveLength(MCP_INVOKE_MAX_RESPONSE_BYTES);
  });

  it('the function auth mode still applies: a user function refuses the anon key', async () => {
    const w = world();
    await deploy(w, { authMode: 'user' });
    const r = await call(w.svc, token(WRITE), 'invoke_function', { projectId: PROJECT, slug: 'hello' });
    expect(r.json).toMatchObject({ status: 401, relayError: 'unauthorized' });
    expect(w.runtime.invoke).not.toHaveBeenCalled();
  });

  it('the service key needs secrets:read and the credentials permission', async () => {
    const w = world();
    await deploy(w, { authMode: 'user' });
    const without = await call(w.svc, token(WRITE), 'invoke_function', { projectId: PROJECT, slug: 'hello', key: 'service' });
    expect(without.isError).toBe(true);
    expect(without.text).toMatch(/secrets:read/);
    const member = await call(w.svc, token([...WRITE, 'secrets:read'], 'member-a'), 'invoke_function', { projectId: PROJECT, slug: 'hello', key: 'service' });
    expect(member.text).toMatch(/"Reset database password" permission/);
    expect(w.runtime.invoke).not.toHaveBeenCalled();
    const ok = await call(w.svc, token([...WRITE, 'secrets:read']), 'invoke_function', { projectId: PROJECT, slug: 'hello', key: 'service' });
    expect(ok.json.status).toBe(200);
    expect(ok.text).not.toContain(SERVICE);
  });

  it('refuses credential and routing headers, a body over the cap, a GET body and traversal paths', async () => {
    const w = world();
    await deploy(w);
    const base = { projectId: PROJECT, slug: 'hello' };
    for (const h of ['Authorization', 'apikey', 'x-bf-project', 'X-Forwarded-For', 'cookie', 'host']) {
      const r = await call(w.svc, token(WRITE), 'invoke_function', { ...base, headers: { [h]: 'v' } });
      expect([h, r.isError]).toEqual([h, true]);
    }
    expect((await call(w.svc, token(WRITE), 'invoke_function', { ...base, body: 'b'.repeat(256 * 1024 + 1) })).text).toMatch(/at most/);
    expect((await call(w.svc, token(WRITE), 'invoke_function', { ...base, method: 'GET', body: { a: 1 } })).text).toMatch(/no body/);
    expect((await call(w.svc, token(WRITE), 'invoke_function', { ...base, path: '/../../x' })).isError).toBe(true);
    expect(w.runtime.invoke).not.toHaveBeenCalled();
  });

  it('an unknown function is not found before the gateway runs', async () => {
    const w = world();
    const r = await call(w.svc, token(WRITE), 'invoke_function', { projectId: PROJECT, slug: 'nope' });
    expect(r).toMatchObject({ isError: true, text: 'Function not found' });
    expect(w.guard.canActivate).not.toHaveBeenCalled();
  });
});

describe('MCP Functions: secrets are written, never read back', () => {
  it('set, list and unset: names and digests only, nowhere the value', async () => {
    const w = world();
    const set = await call(w.svc, token(CODE), 'set_function_secrets', { projectId: PROJECT, secrets: { STRIPE_KEY: SECRET_VALUE, OTHER: 'v2' } });
    expect(set.isError).toBe(false);
    expect(set.json.map((s: any) => s.name)).toEqual(['OTHER', 'STRIPE_KEY']);
    expect(Object.keys(set.json[0]).sort()).toEqual(['digest', 'name', 'updatedAt']);
    const list = await call(w.svc, token(['functions:read', 'secrets:read']), 'list_function_secrets', { projectId: PROJECT });
    expect(list.json.map((s: any) => s.name)).toEqual(['OTHER', 'STRIPE_KEY']);
    for (const text of [set.text, list.text]) expect(text).not.toContain(SECRET_VALUE);
    const unset = await call(w.svc, token(CODE), 'unset_function_secret', { projectId: PROJECT, name: 'OTHER' });
    expect(unset.json).toEqual({ deleted: true });
    await new Promise((r) => setImmediate(r));
    expect(JSON.stringify(w.prisma.auditLog.rows)).not.toContain(SECRET_VALUE);
    expect(w.prisma.auditLog.rows.map((r: any) => r.action)).toEqual(expect.arrayContaining(['function_secrets.set', 'function_secrets.unset', 'mcp.set_function_secrets']));
  });

  it('a refused name or an oversized value never echoes the value', async () => {
    const w = world();
    for (const secrets of [{ BASEFYIO_X: SECRET_VALUE }, { 'lower-case': SECRET_VALUE }, { BIG: SECRET_VALUE + 'v'.repeat(33 * 1024) }]) {
      const r = await call(w.svc, token(CODE), 'set_function_secrets', { projectId: PROJECT, secrets });
      expect(r.isError).toBe(true);
      expect(r.text).not.toContain(SECRET_VALUE);
    }
    expect(w.prisma.projectFunctionSecret.rows).toHaveLength(0);
  });

  it('listing needs secrets:read, writing needs functions:write and secrets:write', async () => {
    const w = world();
    expect((await call(w.svc, token(READ), 'list_function_secrets', { projectId: PROJECT })).isError).toBe(true);
    expect((await call(w.svc, token(['functions:write', 'secrets:read']), 'set_function_secrets', { projectId: PROJECT, secrets: { A: 'b' } })).isError).toBe(true);
    expect((await call(w.svc, token(['secrets:write']), 'set_function_secrets', { projectId: PROJECT, secrets: { A: 'b' } })).isError).toBe(true);
    expect(w.prisma.projectFunctionSecret.rows).toHaveLength(0);
  });
});

describe('MCP Functions: logs, metrics and calls', () => {
  it('logs: filters reach the query, long lines are cut, the limit is capped by the schema', async () => {
    const w = world();
    await deploy(w);
    const r = await call(w.svc, token(READ), 'get_function_logs', { projectId: PROJECT, slug: 'hello', level: ['error', 'warn'], search: 'boom', since: '2026-12-17T09:00:00Z', limit: 50 });
    expect(w.invocations.logs).toHaveBeenCalledWith(PROJECT, 'hello', { level: 'error,warn', q: 'boom', since: '2026-12-17T09:00:00Z', invocationId: undefined, limit: 50 });
    expect(r.json.items[0].message.length).toBeLessThan(2100);
    expect(r.json.items[0].message).toMatch(/cut: 9000 characters/);
    expect((await call(w.svc, token(READ), 'get_function_logs', { projectId: PROJECT, slug: 'hello', limit: 1000 })).isError).toBe(true);
    expect((await call(w.svc, token(READ), 'get_function_logs', { projectId: PROJECT, slug: 'hello', level: ['fatal'] })).isError).toBe(true);
  });

  it('metrics by range; an unknown range is refused', async () => {
    const w = world();
    await deploy(w);
    const r = await call(w.svc, token(READ), 'get_function_metrics', { projectId: PROJECT, slug: 'hello', range: '7d' });
    expect(r.json).toMatchObject({ range: '7d', totals: { calls: 3 } });
    expect((await call(w.svc, token(READ), 'get_function_metrics', { projectId: PROJECT, slug: 'hello', range: '1y' })).isError).toBe(true);
  });

  it('invocations: a page with clipped errors, or one call with its logs', async () => {
    const w = world();
    await deploy(w);
    const page = await call(w.svc, token(READ), 'list_function_invocations', { projectId: PROJECT, slug: 'hello', status: 'error' });
    expect(w.invocations.list).toHaveBeenCalledWith(PROJECT, 'hello', { status: 'error', before: undefined, limit: 25 });
    expect(page.json.items[0].error).toMatch(/cut: 5000 characters/);
    const one = await call(w.svc, token(READ), 'list_function_invocations', { projectId: PROJECT, slug: 'hello', invocationId: EVENT });
    expect(one.json).toMatchObject({ id: EVENT, logs: [{ message: 'hi' }], logsCut: false });
  });
});

describe('MCP Functions: schedules', () => {
  it('create, list, update, run now and delete, with the scopes of the routes', async () => {
    const w = world();
    await deploy(w);
    const created = await call(w.svc, token(CODE), 'create_function_schedule', { projectId: PROJECT, slug: 'hello', cron: '0 3 * * *', payload: { job: 'nightly' } });
    expect(created.json).toMatchObject({ cron: '0 3 * * *', timezone: 'UTC', enabled: true, payload: { job: 'nightly' } });
    const id = created.json.id;
    expect((await call(w.svc, token(WRITE), 'create_function_schedule', { projectId: PROJECT, slug: 'hello', cron: '0 4 * * *' })).isError).toBe(true);
    expect((await call(w.svc, token(CODE), 'create_function_schedule', { projectId: PROJECT, slug: 'hello', cron: 'not a cron' })).isError).toBe(true);
    const listed = await call(w.svc, token(READ), 'list_function_schedules', { projectId: PROJECT, slug: 'hello' });
    expect(listed.json.map((s: any) => s.id)).toEqual([id]);
    const updated = await call(w.svc, token(CODE), 'update_function_schedule', { projectId: PROJECT, slug: 'hello', scheduleId: id, enabled: false });
    expect(updated.json).toMatchObject({ enabled: false, cron: '0 3 * * *', payload: { job: 'nightly' } });
    const ran = await call(w.svc, token(CODE), 'run_function_schedule', { projectId: PROJECT, slug: 'hello', scheduleId: id });
    expect(ran.json).toEqual({ started: true, scheduleId: id });
    await new Promise((r) => setImmediate(r));
    expect(w.scheduleGateway.invokeScheduled).toHaveBeenCalledTimes(1);
    const gone = await call(w.svc, token(WRITE), 'delete_function_schedule', { projectId: PROJECT, slug: 'hello', scheduleId: id });
    expect(gone.json).toEqual({ deleted: true });
  });
});

describe('MCP Functions: triggers and events', () => {
  it('add, list and remove a trigger; list and retry events', async () => {
    const w = world();
    await deploy(w);
    const added = await call(w.svc, token(CODE), 'add_function_trigger', { projectId: PROJECT, slug: 'hello', source: 'storage', events: ['object.created'], bucket: 'uploads' });
    expect(added.json).toMatchObject({ source: 'storage', events: ['object.created'], bucket: 'uploads', state: 'active' });
    expect((await call(w.svc, token(WRITE), 'add_function_trigger', { projectId: PROJECT, slug: 'hello', source: 'auth' })).isError).toBe(true);
    expect((await call(w.svc, token(CODE), 'add_function_trigger', { projectId: PROJECT, slug: 'hello', source: 'email' })).isError).toBe(true);
    const listed = await call(w.svc, token(READ), 'list_function_triggers', { projectId: PROJECT, slug: 'hello' });
    expect(listed.json).toHaveLength(1);

    const evs = await call(w.svc, token(READ), 'list_function_events', { projectId: PROJECT, slug: 'hello', status: 'dead' });
    expect(evs.json[0]).toMatchObject({ id: EVENT, status: 'dead', data: { truncated: true } });
    expect(evs.text.length).toBeLessThan(3000);

    expect((await call(w.svc, token(CODE), 'retry_function_events', { projectId: PROJECT, slug: 'hello' })).text).toMatch(/either eventId or allDead/);
    expect((await call(w.svc, token(CODE), 'retry_function_events', { projectId: PROJECT, slug: 'hello', eventId: EVENT, allDead: true })).isError).toBe(true);
    const retried = await call(w.svc, token(CODE), 'retry_function_events', { projectId: PROJECT, slug: 'hello', allDead: true });
    expect(retried.json).toEqual({ retried: 1 });
    expect(w.events.retry).toHaveBeenCalledWith(PROJECT, expect.any(String), 'dead');

    const removed = await call(w.svc, token(WRITE), 'remove_function_trigger', { projectId: PROJECT, slug: 'hello', triggerId: added.json.id });
    expect(removed.json).toEqual({ deleted: true });
  });
});
