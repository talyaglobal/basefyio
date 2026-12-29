// Services the tools call are doubles; loading the real modules would pull in
// the Keycloak admin client and live connections this test does not need.
jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../projects/project-data.service', () => ({ ProjectDataService: class {} }));
jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('../storage/s3-keys.service', () => ({ S3KeysService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

import { UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { McpController } from './mcp.controller';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ApiTokensService, VerifiedToken } from '../api-tokens/api-tokens.service';
import { SqlService } from '../sql/sql.service';
import { McpService } from './mcp.service';
import { assertToolCatalogue, MCP_TOOLS, McpToolDefinition } from './mcp-tools';
import { DocsSearch, rank } from './mcp-docs-search';
import { applyScript, destructiveOperations, migrationSections, rollbackScript } from './mcp-migration-tools';
import { findForbiddenSqlPattern } from '../sql/sql-guard';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const ROLE = '22222222-2222-4222-8222-222222222222';

function token(over: Partial<VerifiedToken> = {}): VerifiedToken {
  return { id: 'tok1', userId: 'u1', teamId: null, scopes: [], ...over };
}

/** Project PROJECT lives in team-a; `members` lists [teamId, userId] pairs. */
function harness(members: [string, string][] = [['team-a', 'u1']], tokenRow: any = null) {
  const pg = {
    query: jest.fn().mockResolvedValue({ rows: [{ n: 1 }], fields: [{ name: 'n', dataTypeID: 23 }], rowCount: 1 }),
    release: jest.fn(),
    on: jest.fn(),
    removeListener: jest.fn(),
  };
  const prisma: any = {
    project: {
      findFirst: jest.fn(async ({ where }: any) =>
        where.id === PROJECT
          ? { id: PROJECT, teamId: 'team-a', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'pw', dbName: 'db' }
          : null,
      ),
    },
    teamMember: {
      findUnique: jest.fn(async ({ where: { teamId_userId: k } }: any) =>
        members.some(([t, u]) => t === k.teamId && u === k.userId) ? { id: 'm' } : null,
      ),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
    platformApiToken: { findUnique: jest.fn().mockResolvedValue(tokenRow), update: jest.fn().mockResolvedValue({}) },
    user: { findUnique: jest.fn().mockResolvedValue({ disabledAt: null, email: 'u1@example.com' }) },
  };
  const activity = {
    append: jest.fn().mockResolvedValue(undefined),
    listForProject: jest.fn().mockResolvedValue({
      items: [{ id: 'a1', kind: 'table.created', title: 'Created orders', detail: 'x'.repeat(900), metadata: { secret: 1 }, createdAt: new Date('2026-12-01T10:00:00Z'), userId: 'u1', actorName: 'Ada' }],
      total: 1, page: 1, limit: 50, totalPages: 1,
    }),
  };
  const sql = new SqlService(prisma, {} as any, activity as any, { enqueueJob: jest.fn() } as any, {} as any);
  (sql as any).getPool = () => ({ connect: async () => pg });
  const data = { listTables: jest.fn().mockResolvedValue([{ name: 'orders' }]) };
  const teams = {
    findAllForUser: jest.fn().mockResolvedValue([
      { id: 'team-a', name: 'A', slug: 'a', role: 'OWNER', projectCount: 1 },
      { id: 'team-b', name: 'B', slug: 'b', role: 'MEMBER', projectCount: 0 },
    ]),
  };
  const projects = {
    findAll: jest.fn().mockResolvedValue([{ id: PROJECT, name: 'p' }]),
    listExtraRoles: jest.fn().mockResolvedValue([{ id: ROLE, roleName: 'cockpit3_app', password: null }]),
    createExtraRole: jest.fn().mockResolvedValue({ id: ROLE, roleName: 'cockpit3_app', password: 'ROLE-PW-once' }),
    rotateExtraRolePassword: jest.fn().mockResolvedValue({ password: 'ROLE-PW-rotated' }),
    dropExtraRole: jest.fn().mockResolvedValue({ message: 'Extra role removed', warnings: [] }),
  };
  const storage = {
    createBucket: jest.fn().mockResolvedValue({ id: 'bf-p-docs', name: 'docs', public: false }),
    deleteBucket: jest.fn().mockResolvedValue({ message: 'Bucket "docs" deleted' }),
  };
  const s3Keys = {
    info: jest.fn().mockResolvedValue({ enabled: true, endpoint: 'https://storage.example.com', buckets: [] }),
    list: jest.fn().mockResolvedValue([{ id: 'k1', accessKeyId: 'BFS3AAAAAAAAAAAAAAAA', secretLast4: 'wxyz' }]),
    create: jest.fn().mockResolvedValue({ id: 'k1', accessKeyId: 'BFS3AAAAAAAAAAAAAAAA', secretAccessKey: 'S3CRET-only-once' }),
    revoke: jest.fn().mockResolvedValue({ revoked: true }),
  };
  const svc = new McpService(
    prisma,
    new ApiTokensService(prisma),
    {} as any,
    teams as any,
    projects as any,
    data as any,
    sql,
    storage as any,
    {} as any,
    activity as any,
    s3Keys as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { svc, prisma, pg, data, projects, storage, s3Keys, activity };
}

async function connect(svc: McpService, t: VerifiedToken) {
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await svc.buildServer(t).connect(serverSide);
  const client = new Client({ name: 'spec', version: '1' });
  await client.connect(clientSide);
  return client;
}

/** A tool call's text, whether the SDK answers with an error result or a protocol error. */
async function call(client: Client, name: string, args: Record<string, unknown>) {
  try {
    const r: any = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: r.content?.[0]?.text ?? '' };
  } catch (e: any) {
    return { isError: true, text: String(e?.message ?? e) };
  }
}

const tool = (name: string) => MCP_TOOLS.find((t) => t.name === name) as McpToolDefinition;

describe('MCP: scopes decide what a token sees and calls', () => {
  it('lists only the tools its scopes allow', async () => {
    const { svc } = harness();
    const client = await connect(svc, token({ scopes: ['projects:read'] }));
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['get_project', 'list_projects', 'search_docs']);
  });

  it('cannot call a tool outside its scopes, through the protocol or directly', async () => {
    const { svc, pg } = harness();
    const t = token({ scopes: ['projects:read'] });
    const client = await connect(svc, t);
    const viaProtocol = await call(client, 'run_sql', { projectId: PROJECT, query: 'SELECT 1' });
    expect(viaProtocol.isError).toBe(true);
    const direct = await svc.invoke(tool('run_sql'), { projectId: PROJECT, query: 'SELECT 1' }, t);
    expect(direct.isError).toBe(true);
    expect((direct.content[0] as any).text).toMatch(/lacks the sql:run scope/);
    expect(pg.query).not.toHaveBeenCalled();
  });

  it('refuses a token that unlocks no tool at all', async () => {
    const { svc } = harness([], { id: 't', userId: 'u1', teamId: null, scopes: ['billing:read'], status: 'active', expiresAt: null, lastUsedAt: new Date() });
    await expect(svc.authenticate('Bearer bf_pat_x')).rejects.toThrow(/no scope that unlocks an MCP tool/);
  });
});

describe('MCP: tenancy is checked on every call', () => {
  it("denies a token whose owner is not on the project's team", async () => {
    const { svc, data } = harness([['team-a', 'someone-else']]);
    const r = await svc.invoke(tool('list_tables'), { projectId: PROJECT }, token({ scopes: ['schema:read'] }));
    expect(r.isError).toBe(true);
    expect((r.content[0] as any).text).toMatch(/cannot reach it/);
    expect(data.listTables).not.toHaveBeenCalled();
  });

  it('lets a member through, with the owner id handed to the service', async () => {
    const { svc, data } = harness();
    const r = await svc.invoke(tool('list_tables'), { projectId: PROJECT }, token({ scopes: ['schema:read'] }));
    expect(r.isError).toBeFalsy();
    expect(data.listTables).toHaveBeenCalledWith(PROJECT, 'u1');
  });

  it("keeps a team-restricted token out of another team's project, even when its owner is a member there", async () => {
    const { svc, data, projects } = harness([['team-a', 'u1'], ['team-b', 'u1']]);
    const t = token({ teamId: 'team-b', scopes: ['schema:read', 'projects:read', 'team:read'] });

    const tables = await svc.invoke(tool('list_tables'), { projectId: PROJECT }, t);
    expect(tables.isError).toBe(true);
    expect(data.listTables).not.toHaveBeenCalled();

    const list = await svc.invoke(tool('list_projects'), { teamId: 'team-a' }, t);
    expect(list.isError).toBe(true);
    expect((list.content[0] as any).text).toMatch(/restricted to another team/);
    expect(projects.findAll).not.toHaveBeenCalled();

    const teams = await svc.invoke(tool('list_teams'), {}, t);
    expect(JSON.parse((teams.content[0] as any).text).map((x: any) => x.id)).toEqual(['team-b']);

    // Without a teamId argument it lists only the token's own team.
    await svc.invoke(tool('list_projects'), {}, t);
    expect(projects.findAll).toHaveBeenCalledTimes(1);
    expect(projects.findAll).toHaveBeenCalledWith('team-b', 'u1');
  });

  it('writes an audit row per call with the token, tool, project and outcome, and no arguments', async () => {
    const { svc, prisma } = harness([]);
    await svc.invoke(tool('query_sql'), { projectId: PROJECT, query: "SELECT 'secret-value'" }, token({ scopes: ['sql:read'] }));
    await new Promise((r) => setImmediate(r));
    const row = prisma.auditLog.create.mock.calls[0][0].data;
    expect(row).toMatchObject({ actorUserId: 'u1', action: 'mcp.query_sql', resourceId: PROJECT, success: false });
    expect(row.metadataJson).toMatchObject({ tokenId: 'tok1', tool: 'query_sql', outcome: 'denied' });
    expect(JSON.stringify(row)).not.toContain('secret-value');
  });
});

describe('MCP: the token is verified on every request', () => {
  const row = (over: any = {}) => ({
    id: 't1', userId: 'u1', teamId: null, scopes: ['projects:read'], status: 'active', expiresAt: null, lastUsedAt: new Date(), ...over,
  });

  it('accepts an active token', async () => {
    const { svc } = harness([], row());
    await expect(svc.authenticate('Bearer bf_pat_live')).resolves.toMatchObject({ id: 't1', userId: 'u1' });
  });

  it('refuses an active token whose owner was deactivated', async () => {
    const { svc, prisma } = harness([], row());
    (prisma as any).user.findUnique.mockResolvedValue({ disabledAt: new Date() });
    await expect(svc.authenticate('Bearer bf_pat_live')).rejects.toThrow(/Invalid, revoked or expired/);
  });

  it('leaves an audit row for a refused request, without the token, once per minute', async () => {
    const { svc, prisma } = harness([], row({ status: 'revoked' }));
    const err = await svc.authenticate('Bearer bf_pat_revoked-SECRET').catch((e) => e);
    svc.recordRejection(err, 'Bearer bf_pat_revoked-SECRET');
    svc.recordRejection(err, 'Bearer bf_pat_revoked-SECRET');
    const calls = (prisma as any).auditLog.create.mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][0].data).toMatchObject({ action: 'mcp.rejected', success: false, metadataJson: { reason: 'unauthorized', status: 401 } });
    expect(JSON.stringify(calls)).not.toContain('SECRET');
  });

  it('a failing audit write never changes the answer', () => {
    const { svc, prisma } = harness([], row());
    (prisma as any).auditLog.create.mockRejectedValue(new Error('db down'));
    expect(() => svc.recordRejection(new UnauthorizedException('x'), undefined)).not.toThrow();
  });

  it('denies a revoked token', async () => {
    const { svc } = harness([], row({ status: 'revoked' }));
    await expect(svc.authenticate('Bearer bf_pat_revoked')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('denies an expired token', async () => {
    const { svc } = harness([], row({ expiresAt: new Date(Date.now() - 1000) }));
    await expect(svc.authenticate('Bearer bf_pat_old')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('denies anything that is not a platform token, a dashboard session included', async () => {
    const { svc } = harness([], row());
    await expect(svc.authenticate('Bearer eyJhbGciOiJSUzI1NiJ9.x.y')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(svc.authenticate(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('MCP: a read-only SQL token cannot write', () => {
  const ro = token({ scopes: ['sql:read'] });

  it('sees query_sql and not run_sql', async () => {
    const { svc } = harness();
    const names = (await (await connect(svc, ro)).listTools()).tools.map((t) => t.name);
    expect(names.sort()).toEqual(['list_migrations', 'query_sql']);
  });

  it.each([
    'DELETE FROM orders',
    'SELECT 1; DELETE FROM orders',
    'UPDATE orders SET paid = true',
    'DROP TABLE orders',
    'COMMIT; DELETE FROM orders',
    'SET TRANSACTION READ WRITE',
  ])('refuses %s before it reaches the database', async (query) => {
    const { svc, pg } = harness();
    const client = await connect(svc, ro);
    const r = await call(client, 'query_sql', { projectId: PROJECT, query });
    expect(r.isError).toBe(true);
    expect(pg.query).not.toHaveBeenCalled();
  });

  it('runs a read in a READ ONLY transaction, one statement on the extended protocol, then rolls back', async () => {
    const { svc, pg } = harness();
    const client = await connect(svc, ro);
    // A data-modifying CTE starts with WITH; Postgres refuses its write in the read-only transaction.
    const r = await call(client, 'query_sql', {
      projectId: PROJECT,
      query: 'WITH gone AS (DELETE FROM orders RETURNING *) SELECT * FROM gone',
    });
    expect(r.isError).toBe(false);
    const sent = pg.query.mock.calls.map((c: any[]) => c[0]);
    expect(sent[0]).toBe('BEGIN READ ONLY');
    expect(sent[1]).toMatchObject({ queryMode: 'extended' });
    expect(sent[sent.length - 1]).toBe('ROLLBACK');
    expect(sent).not.toContain('COMMIT');
  });
});

describe('MCP: POST /mcp over HTTP', () => {
  const row = { id: 't1', userId: 'u1', teamId: null, scopes: ['schema:read'], status: 'active', expiresAt: null, lastUsedAt: new Date() };
  const accept = 'application/json, text/event-stream';

  async function app(tokenRow: any) {
    const { svc } = harness(undefined, tokenRow);
    (svc as any).rateLimit = jest.fn().mockResolvedValue(undefined);
    const mod = await Test.createTestingModule({
      controllers: [McpController],
      providers: [{ provide: McpService, useValue: svc }],
    }).compile();
    const nest = mod.createNestApplication();
    await nest.init();
    return nest;
  }

  it('answers tools/list with the scoped tools, statelessly', async () => {
    const nest = await app(row);
    const res = await request(nest.getHttpServer())
      .post('/mcp')
      .set('Authorization', 'Bearer bf_pat_live')
      .set('Accept', accept)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(res.status).toBe(200);
    expect(res.headers['mcp-session-id']).toBeUndefined();
    expect(res.body.result.tools.map((t: any) => t.name).sort()).toEqual(['describe_table', 'list_tables']);
    await nest.close();
  });

  it('answers a revoked token with 401 and a Bearer challenge', async () => {
    const nest = await app({ ...row, status: 'revoked' });
    const res = await request(nest.getHttpServer())
      .post('/mcp')
      .set('Authorization', 'Bearer bf_pat_revoked')
      .set('Accept', accept)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer/);
    await nest.close();
  });

  it('refuses a JSON-RPC batch, which would dodge the per-request rate limit', async () => {
    const nest = await app(row);
    const msg = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    const res = await request(nest.getHttpServer())
      .post('/mcp')
      .set('Authorization', 'Bearer bf_pat_live')
      .set('Accept', accept)
      .send([msg, { ...msg, id: 2 }]);
    expect(res.status).toBe(400);
    await nest.close();
  });

  it('refuses GET with 405', async () => {
    const nest = await app(row);
    const res = await request(nest.getHttpServer()).get('/mcp').set('Authorization', 'Bearer bf_pat_live');
    expect(res.status).toBe(405);
    await nest.close();
  });
});

describe('MCP: buckets and S3 access keys (feedback #225)', () => {
  it('a storage token manages buckets but never sees the S3 key tools', async () => {
    const { svc } = harness();
    const names = (await (await connect(svc, token({ scopes: ['storage:read', 'storage:write'] }))).listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['create_bucket', 'delete_bucket', 'list_buckets', 'list_objects']);
  });

  it('create_bucket and delete_bucket go through StorageService as the token owner', async () => {
    const { svc, storage, activity } = harness();
    const t = token({ scopes: ['storage:write'] });
    expect((await svc.invoke(tool('create_bucket'), { projectId: PROJECT, name: 'docs' }, t)).isError).toBeFalsy();
    expect(storage.createBucket).toHaveBeenCalledWith(PROJECT, 'u1', 'docs', false);
    expect((await svc.invoke(tool('delete_bucket'), { projectId: PROJECT, bucket: 'docs' }, t)).isError).toBeFalsy();
    expect(storage.deleteBucket).toHaveBeenCalledWith(PROJECT, 'u1', 'docs', { force: false });
    expect(activity.append).toHaveBeenCalledTimes(2);
  });

  it('marks the write tools as writes', () => {
    for (const n of ['create_bucket', 'delete_bucket', 'create_s3_key', 'revoke_s3_key']) {
      expect(tool(n).annotations.readOnlyHint).toBe(false);
    }
    expect(tool('delete_bucket').annotations.destructiveHint).toBe(true);
    expect(tool('revoke_s3_key').annotations.destructiveHint).toBe(true);
    expect(tool('list_s3_keys').annotations.readOnlyHint).toBe(true);
  });

  it('creating and revoking keys needs secrets:write; listing needs secrets:read', () => {
    expect(tool('create_s3_key').scope).toBe('secrets:write');
    expect(tool('revoke_s3_key').scope).toBe('secrets:write');
    expect(tool('list_s3_keys').scope).toBe('secrets:read');
  });

  it("returns the secret in create_s3_key's answer only, and keeps it out of the audit row", async () => {
    const { svc, s3Keys, prisma } = harness();
    const r = await svc.invoke(tool('create_s3_key'), { projectId: PROJECT, name: 'writer' }, token({ scopes: ['secrets:write'] }));
    expect((r.content[0] as any).text).toContain('S3CRET-only-once');
    expect(s3Keys.create).toHaveBeenCalledWith(PROJECT, 'u1', 'writer', 'mcp');
    await new Promise((res) => setImmediate(res));
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain('S3CRET-only-once');

    const listed = await svc.invoke(tool('list_s3_keys'), { projectId: PROJECT }, token({ scopes: ['secrets:read'] }));
    expect((listed.content[0] as any).text).not.toContain('S3CRET');
  });

  it('database role tools call the extra-role service with the same scopes as the routes', async () => {
    expect(['list_db_roles', 'create_db_role', 'reset_db_role_password', 'drop_db_role'].map((n) => tool(n).scope)).toEqual([
      'secrets:read', 'secrets:write', 'secrets:write', 'secrets:write',
    ]);
    expect(tool('list_db_roles').annotations.readOnlyHint).toBe(true);
    expect(tool('drop_db_role').annotations.destructiveHint).toBe(true);
    const { svc, projects, prisma } = harness();
    const w = token({ scopes: ['secrets:write'] });
    const created = await svc.invoke(tool('create_db_role'), { projectId: PROJECT, label: 'App', name: 'app', memberOf: ['cockpit3_owner'] }, w);
    expect((created.content[0] as any).text).toContain('ROLE-PW-once');
    expect(projects.createExtraRole).toHaveBeenCalledWith(PROJECT, 'u1', 'App', ['cockpit3_owner'], undefined, undefined, 'app');
    await svc.invoke(tool('reset_db_role_password'), { projectId: PROJECT, roleId: ROLE }, w);
    expect(projects.rotateExtraRolePassword).toHaveBeenCalledWith(PROJECT, 'u1', ROLE);
    await svc.invoke(tool('drop_db_role'), { projectId: PROJECT, roleId: ROLE }, w);
    expect(projects.dropExtraRole).toHaveBeenCalledWith(PROJECT, 'u1', ROLE);
    const listed = await svc.invoke(tool('list_db_roles'), { projectId: PROJECT }, token({ scopes: ['secrets:read'] }));
    expect((listed.content[0] as any).text).toContain('cockpit3_app');
    expect((await svc.invoke(tool('list_db_roles'), { projectId: PROJECT }, w)).isError).toBe(true);
    await new Promise((res) => setImmediate(res));
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toMatch(/ROLE-PW/);
  });

  it("does not reach another team's project", async () => {
    const { svc, s3Keys } = harness([['team-a', 'someone-else']]);
    const r = await svc.invoke(tool('create_s3_key'), { projectId: PROJECT, name: 'x' }, token({ scopes: ['secrets:write'] }));
    expect(r.isError).toBe(true);
    expect(s3Keys.create).not.toHaveBeenCalled();
  });
});

describe('MCP: the catalogue refuses a tool that could skip a check', () => {
  const base = tool('list_tables');

  it('accepts the shipped catalogue, every tool with a known scope', () => {
    expect(() => assertToolCatalogue(MCP_TOOLS)).not.toThrow();
    expect(MCP_TOOLS.every((t) => !!t.scope)).toBe(true);
  });

  it('refuses a tool with no scope', () => {
    expect(() => assertToolCatalogue([{ ...base, name: 'x', scope: undefined as any }])).toThrow(/declares no known scope/);
    expect(() => assertToolCatalogue([{ ...base, name: 'x', scope: '' }])).toThrow(/declares no known scope/);
  });

  it('refuses a tool with an unknown scope', () => {
    expect(() => assertToolCatalogue([{ ...base, name: 'x', scope: 'sql:everything' }])).toThrow(/declares no known scope/);
  });

  it('refuses a project reference the tenancy check would not read', () => {
    expect(() => assertToolCatalogue([{ ...base, name: 'x', input: { project: base.input.projectId } }])).toThrow(/bypass/);
    expect(() =>
      assertToolCatalogue([{ ...base, name: 'x', input: { projectId: base.input.projectId.optional() } }]),
    ).toThrow(/must be required/);
  });
});

describe('MCP: get_project_logs (feedback #221)', () => {
  it('needs logs:read, is read-only, and is hidden from tokens without the scope', async () => {
    expect(tool('get_project_logs').scope).toBe('logs:read');
    expect(tool('get_project_logs').annotations.readOnlyHint).toBe(true);
    const { svc } = harness();
    const names = (await (await connect(svc, token({ scopes: ['logs:read'] }))).listTools()).tools.map((t) => t.name);
    expect(names).toEqual(['get_project_logs']);
    const none = (await (await connect(svc, token({ scopes: ['data:read'] }))).listTools()).tools.map((t) => t.name);
    expect(none).not.toContain('get_project_logs');
  });

  it('passes filters to listForProject as the token owner, caps the limit and answers compactly', async () => {
    const { svc, activity } = harness();
    const t = token({ scopes: ['logs:read'] });
    const r = await svc.invoke(tool('get_project_logs'), { projectId: PROJECT, q: 'orders', kind: 'table.', from: '2026-12-01', to: '2026-12-02', limit: 200 }, t);
    expect(r.isError).toBeFalsy();
    const [pid, uid, opts] = activity.listForProject.mock.calls[0];
    expect([pid, uid]).toEqual([PROJECT, 'u1']);
    expect(opts).toMatchObject({ q: 'orders', kind: 'table.', limit: 200 });
    expect(opts.from.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(opts.to.toISOString()).toBe('2026-12-02T23:59:59.999Z');
    const body = JSON.parse((r as any).content[0].text);
    expect(body.items[0]).toEqual({ id: 'a1', kind: 'table.created', title: 'Created orders', detail: `${'x'.repeat(500)}…`, actor: 'Ada', at: '2026-12-01T10:00:00.000Z' });
  });

  it('refuses a limit above 200 and a bad date', async () => {
    const { svc, activity } = harness();
    const c = await connect(svc, token({ scopes: ['logs:read'] }));
    expect((await call(c, 'get_project_logs', { projectId: PROJECT, limit: 500 })).isError).toBe(true);
    const badDate = await call(c, 'get_project_logs', { projectId: PROJECT, from: 'not-a-date' });
    expect(badDate).toEqual({ isError: true, text: 'Invalid date for from: not-a-date' });
    expect(activity.listForProject).not.toHaveBeenCalled();
  });

  it("does not reach another team's project", async () => {
    const { svc, activity } = harness([['team-a', 'someone-else']]);
    const r = await svc.invoke(tool('get_project_logs'), { projectId: PROJECT }, token({ scopes: ['logs:read'] }));
    expect(r.isError).toBe(true);
    expect(activity.listForProject).not.toHaveBeenCalled();
  });
});

describe('MCP: migration tools (feedback #221)', () => {
  const NAME = '20261222093000_add_orders.sql';
  const run = token({ scopes: ['sql:run'] });
  const sent = (pg: any): string[] => pg.query.mock.calls.map(([q]: any[]) => (typeof q === 'string' ? q : q.text));

  it('a read-only token lists migrations but neither sees nor can call the tools that change the schema', async () => {
    const { svc, pg } = harness();
    const ro = token({ scopes: ['sql:read', 'schema:read', 'schema:write'] });
    const names = (await (await connect(svc, ro)).listTools()).tools.map((t) => t.name);
    expect(names).toContain('list_migrations');
    for (const n of ['apply_migration', 'rollback_migration']) {
      expect(names).not.toContain(n);
      const r = await svc.invoke(tool(n), { projectId: PROJECT, name: NAME, sql: 'CREATE TABLE a (id int)', confirm: true }, ro);
      expect((r.content[0] as any).text).toMatch(/lacks the sql:run scope/);
      expect(tool(n).annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    }
    expect(pg.query).not.toHaveBeenCalled();
  });

  it('list_migrations reads in a read-only transaction and answers an empty list before the first migration', async () => {
    const { svc, pg } = harness();
    pg.query.mockResolvedValue({ rows: [[false]], fields: [{ name: 'present', dataTypeID: 16 }], rowCount: 1 });
    const r = await svc.invoke(tool('list_migrations'), { projectId: PROJECT }, token({ scopes: ['sql:read'] }));
    expect(JSON.parse((r.content[0] as any).text)).toEqual({ migrations: [], page: 1 });
    expect(sent(pg)[0]).toBe('BEGIN READ ONLY');
    expect(sent(pg).some((q) => q.includes('ORDER BY applied_at'))).toBe(false);
  });

  it('apply_migration sends the record and the SQL as one script and logs it', async () => {
    const { svc, pg, activity } = harness();
    const r = await svc.invoke(tool('apply_migration'), { projectId: PROJECT, name: NAME, sql: 'CREATE TABLE orders (id int);' }, run);
    expect(r.isError).toBeFalsy();
    expect(JSON.parse((r.content[0] as any).text)).toMatchObject({ applied: NAME });
    const scripts = sent(pg).filter((q) => q.includes('_bf_migrations'));
    expect(scripts).toEqual([applyScript(NAME, 'CREATE TABLE orders (id int);')]);
    expect(activity.append).toHaveBeenCalledWith(PROJECT, expect.objectContaining({ title: `Migration applied: ${NAME}` }));
  });

  it('refuses a destructive migration, and every rollback, without confirm', async () => {
    const { svc, pg } = harness();
    const drop = { projectId: PROJECT, name: NAME, sql: 'DROP TABLE orders' };
    for (const n of ['apply_migration', 'rollback_migration']) {
      const refused = await svc.invoke(tool(n), drop, run);
      expect(refused.isError).toBe(true);
      expect((refused.content[0] as any).text).toMatch(/Nothing was run.*DROP TABLE.*confirm: true/);
    }
    expect(pg.query).not.toHaveBeenCalled();
    expect((await svc.invoke(tool('apply_migration'), { ...drop, confirm: true }, run)).isError).toBeFalsy();
    expect((await svc.invoke(tool('rollback_migration'), { ...drop, confirm: true }, run)).isError).toBeFalsy();
  });

  it('refuses transaction control, a wrong section and a name that is not a plain file name', async () => {
    const { svc, pg } = harness();
    const c = await connect(svc, run);
    const apply = (over: object) => call(c, 'apply_migration', { projectId: PROJECT, name: NAME, sql: 'SELECT 1', ...over });
    expect((await apply({ sql: 'CREATE TABLE a (id int); COMMIT; DROP TABLE b', confirm: true })).text).toMatch(/Remove COMMIT/);
    expect((await apply({ sql: '-- down\nDROP TABLE a', confirm: true })).text).toMatch(/no "-- up" section/);
    expect((await apply({ sql: '-- only a comment' })).text).toMatch(/no SQL to run/);
    for (const name of ["a'); DROP TABLE x; --.sql", '../a.sql', 'a', 'a$bf$.sql']) expect((await apply({ name })).isError).toBe(true);
    const back = await call(c, 'rollback_migration', { projectId: PROJECT, name: NAME, sql: '-- up\nCREATE TABLE a (id int)', confirm: true });
    expect(back.text).toMatch(/no "-- down" section/);
    expect(pg.query).not.toHaveBeenCalled();
  });

  it("does not reach another team's project", async () => {
    const { svc, pg } = harness([['team-a', 'someone-else']]);
    for (const n of ['apply_migration', 'rollback_migration']) {
      expect((await svc.invoke(tool(n), { projectId: PROJECT, name: NAME, sql: 'SELECT 1', confirm: true }, run)).isError).toBe(true);
    }
    expect(pg.query).not.toHaveBeenCalled();
  });

  it('reads CLI migration files by section', () => {
    const file = '-- Migration: x\n\n-- up\nCREATE TABLE a (id int);\n\n-- down\nDROP TABLE a;\n';
    expect(migrationSections(file)).toEqual({ up: 'CREATE TABLE a (id int);', down: 'DROP TABLE a;' });
    expect(migrationSections('SELECT 1 -- up to here')).toEqual({ up: 'SELECT 1 -- up to here', down: null });
  });

  it('names what removes data and leaves additive SQL alone', () => {
    expect(destructiveOperations("CREATE TABLE a (id int REFERENCES b ON DELETE CASCADE); ALTER TABLE a ALTER COLUMN id DROP NOT NULL; UPDATE a SET n = 'DROP TABLE b' WHERE id = 1")).toEqual([]);
    expect(destructiveOperations('ALTER TABLE a DROP COLUMN b; TRUNCATE a; DELETE FROM a; UPDATE a SET b = 1; DO $$ BEGIN END $$')).toEqual([
      'ALTER TABLE ... DROP', 'TRUNCATE', 'DELETE without WHERE', 'UPDATE without WHERE', 'DO block (its contents are not checked)',
    ]);
  });

  it('writes scripts the SQL guard accepts from the owner', () => {
    expect(findForbiddenSqlPattern(applyScript('20261222_copy_grant.sql', 'SELECT 1'), 'owner')).toBeNull();
    expect(findForbiddenSqlPattern(rollbackScript('20261222_copy_grant.sql', 'SELECT 1'), 'owner')).toBeNull();
  });
});

describe('MCP: search_docs (feedback #221)', () => {
  const records = [
    { href: '/docs', page: 'Documentation', title: 'Documentation', text: 'Start here.' },
    { href: '/docs/storage', anchor: 'signed-urls', page: 'Storage', title: 'Signed URLs', text: 'Create a signed link.' },
    { href: '/docs/auth', page: 'Authentication', title: 'Authentication', text: 'Sign in with a signed token.' },
  ];
  const answer = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 502, text: async () => JSON.stringify(body) });

  it('answers with links on the docs host and never sends the query out', async () => {
    const fetcher = jest.fn().mockResolvedValue(answer({ records }));
    const { svc } = harness();
    (svc as any).deps.docs = new DocsSearch('https://docs.basefyio.com/', fetcher as any);
    const c = await connect(svc, token({ scopes: ['projects:read'] }));
    const out = JSON.parse((await call(c, 'search_docs', { query: 'how do signed urls work' })).text).results;
    expect(out[0]).toEqual({
      page: 'Storage', title: 'Signed URLs', text: 'Create a signed link.',
      url: 'https://docs.basefyio.com/storage#signed-urls', markdownUrl: 'https://docs.basefyio.com/storage.md',
    });
    await call(c, 'search_docs', { query: 'documentation' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe('https://docs.basefyio.com/api/docs-search');
  });

  it('keeps /docs in the links of a site that has no docs host', async () => {
    const docs = new DocsSearch('https://example.com', jest.fn().mockResolvedValue(answer({ records })) as any);
    expect((await docs.search('documentation', 1))[0]).toMatchObject({ url: 'https://example.com/docs', markdownUrl: 'https://example.com/docs/index.md' });
  });

  it('says so when the index is unreachable, and serves the older copy when only a refresh fails', async () => {
    const down = new DocsSearch('https://docs.example.com', jest.fn().mockRejectedValue(new Error('offline')) as any);
    await expect(down.search('auth', 3)).rejects.toThrow(/not reachable right now/);
    const fetcher = jest.fn().mockResolvedValueOnce(answer({ records })).mockResolvedValue(answer({}, false));
    const docs = new DocsSearch('https://docs.example.com', fetcher as any);
    await docs.search('auth', 3);
    (docs as any).refreshAt = 0;
    expect(await docs.search('authentication', 3)).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('ranks a section holding more of the words first', () => {
    expect(rank(records, 'signed token').map((r) => r.href)).toEqual(['/docs/auth', '/docs/storage']);
  });
});
