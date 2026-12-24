import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { EntitlementService } from '../entitlement/entitlement.service';
import { emitAuthUserEvent, emitStorageObjectEvent } from '../../common/events/function-event-hooks';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { EdgeFunctionsService } from './edge-functions.service';
import { NullFunctionRuntime } from './function-runtime';
import { fakePrisma, gateDeps } from './edge-functions.fakespec';
import { PLAN_FUNCTION_LIMITS } from './function-limits';
import { backoffMs, ClaimedEvent, eventEnvelope, eventView, EVENT_PAYLOAD_MAX_BYTES, FunctionEventsService, outboxEvents } from './function-events.service';
import { FunctionTriggersService, parseEvents } from './function-triggers.service';
import { attachTriggerSql, CLAIM_OUTBOX_SQL, detachTriggerSql, OUTBOX_ROW_KEY_MAX_BYTES, quoteIdent, quoteLiteral } from './function-triggers.sql';
import {
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  BREAKER_FAILURES,
  dbTriggerName,
  DELIVERY_MAX_INFLIGHT,
  MAX_TRIGGERS_PER_FUNCTION,
  OUTBOX_MAX_ROWS,
  TRIGGER_CACHE_MS,
  TRIGGER_CAPS,
} from './function-triggers.constants';
import { asyncCredentials, asyncHeaders, credentialHeaders, eventSignature, FunctionsGatewayService, RelayError, wantsAsync } from './functions-gateway.service';

const T1 = '11111111-2222-3333-4444-555555555555';

// ── Pure helpers ─────────────────────────────────────────────────────────────

describe('Stage 16 SQL of the project-database outbox', () => {
  it('quotes identifiers and literals; a table name cannot break out of its quotes', () => {
    expect(quoteIdent('we"ird')).toBe('"we""ird"');
    expect(quoteLiteral("o'k")).toBe("'o''k'");
    expect(() => quoteLiteral('a\0b')).toThrow();
    const [drop, create] = attachTriggerSql({ triggerId: T1, schema: 'public', table: 'x"; DROP TABLE y; --', events: ['insert'], keyColumns: ["id'); DROP TABLE z; --"] });
    expect(drop).toBe(`DROP TRIGGER IF EXISTS "${dbTriggerName(T1)}" ON "public"."x""; DROP TABLE y; --"`);
    expect(create).toContain(`ON "public"."x""; DROP TABLE y; --" FOR EACH ROW`);
    expect(create).toContain(`bf_hooks.capture('${T1}', 'id''); DROP TABLE z; --')`);
  });

  it('attaches AFTER ... FOR EACH ROW for the chosen operations only, idempotently (drop then create)', () => {
    const sql = attachTriggerSql({ triggerId: T1, schema: 's', table: 't', events: ['insert', 'delete'], keyColumns: ['a', 'b'] });
    expect(sql[0]).toMatch(/^DROP TRIGGER IF EXISTS/);
    expect(sql[1]).toBe(`CREATE TRIGGER "bf_hook_11111111222233334444555555555555" AFTER INSERT OR DELETE ON "s"."t" FOR EACH ROW EXECUTE FUNCTION bf_hooks.capture('${T1}', 'a', 'b')`);
    expect(() => attachTriggerSql({ triggerId: T1, schema: 's', table: 't', events: ['object.created'], keyColumns: ['id'] })).toThrow();
    expect(detachTriggerSql({ triggerId: T1, schema: 's', table: 't' })).toBe('DROP TRIGGER IF EXISTS "bf_hook_11111111222233334444555555555555" ON "s"."t"');
    expect(dbTriggerName(T1).length).toBeLessThanOrEqual(63);
  });

  it('events per source: defaults to all, refuses unknown and empty lists, keeps a stable order', () => {
    expect(parseEvents('database', undefined)).toEqual(['insert', 'update', 'delete']);
    expect(parseEvents('database', ['DELETE', 'insert', 'insert'])).toEqual(['insert', 'delete']);
    expect(parseEvents('auth', ['user.signed_in'])).toEqual(['user.signed_in']);
    for (const [src, bad] of [['database', []], ['database', ['truncate']], ['storage', ['insert']], ['auth', 'user.created']] as const) {
      expect(() => parseEvents(src as any, bad)).toThrow(BadRequestException);
    }
  });

  it('backoff doubles from 10 s, capped at 1 h, with +-20% jitter', () => {
    expect(backoffMs(1, 0.5)).toBe(BACKOFF_BASE_MS);
    expect(backoffMs(2, 0.5)).toBe(2 * BACKOFF_BASE_MS);
    expect(backoffMs(4, 0.5)).toBe(8 * BACKOFF_BASE_MS);
    expect(backoffMs(30, 0.5)).toBe(BACKOFF_MAX_MS);
    expect(backoffMs(1, 0)).toBe(0.8 * BACKOFF_BASE_MS);
    expect(backoffMs(1, 1)).toBe(1.2 * BACKOFF_BASE_MS);
  });

  it('the envelope names type, project, trigger, attempt and the row key, never more', () => {
    const body = JSON.parse(
      eventEnvelope({ id: 'e1', eventType: 'db.insert', projectId: 'proj-a', triggerId: T1, createdAt: new Date('2030-01-01T00:00:00Z'), payload: { data: { schema: 'public', table: 'orders', op: 'insert', key: { id: 7 } }, occurredAt: '2030-01-01T00:00:01.000Z' } }, 2).toString(),
    );
    expect(body).toEqual({ id: 'e1', type: 'db.insert', project: 'proj-a', trigger: T1, attempt: 2, createdAt: '2030-01-01T00:00:01.000Z', data: { schema: 'public', table: 'orders', op: 'insert', key: { id: 7 } } });
  });

  it('the event view of an asynchronous call shows method and path, never headers, body or credentials', () => {
    const v = eventView({ id: 'a', eventType: 'invoke.async', status: 'pending', attempts: 0, maxAttempts: 5, createdAt: new Date(), updatedAt: new Date(), nextAttemptAt: new Date(), payload: { request: { method: 'POST', subpath: '/x', search: '?q=1', headers: { 'x-secret': 's' }, body: 'Ym9keQ==', auth: { apikey: 'anon', bearer: 'user', tokenEnc: 'enc' } } } });
    expect(v.data).toEqual({ method: 'POST', path: '/x?q=1' });
    expect(JSON.stringify(v)).not.toMatch(/x-secret|Ym9keQ|tokenEnc|enc"/);
  });
});

describe('Stage 16 gateway helpers', () => {
  it('Prefer: respond-async is recognised among other preferences only', () => {
    expect(wantsAsync({ headers: { prefer: 'respond-async' } })).toBe(true);
    expect(wantsAsync({ headers: { prefer: 'return=minimal, Respond-Async' } })).toBe(true);
    expect(wantsAsync({ headers: { prefer: 'respond-async-not' } })).toBe(false);
    expect(wantsAsync({ headers: {} })).toBe(false);
  });

  it('stores the role of the key and whether the bearer was the key or a user token, never the key itself', () => {
    expect(asyncCredentials({ headers: { apikey: 'anon-k', authorization: 'Bearer anon-k' } }, { projectId: 'p', role: 'anon', dbRole: 'anon' } as any)).toEqual({ apikey: 'anon', bearer: 'anon' });
    expect(asyncCredentials({ headers: { apikey: 'anon-k', authorization: 'Bearer user.jwt.x' } }, { projectId: 'p', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub: 'u' } } as any)).toEqual({ apikey: 'anon', bearer: 'user' });
    expect(asyncCredentials({ headers: { apikey: 'svc' } }, { projectId: 'p', role: 'service', dbRole: 'service_role' } as any)).toEqual({ apikey: 'service', bearer: null });
    expect(asyncCredentials({ headers: {} }, null)).toEqual({ apikey: null, bearer: null });
  });

  it('stores only the allow-listed headers of an asynchronous call: never credentials, cookies, control, forwarding or custom headers', () => {
    const h = asyncHeaders({
      ip: '203.0.113.7',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'accept-language': 'en',
        traceparent: '00-abc-def-01',
        tracestate: 'v=1',
        'x-request-id': 'r-1',
        'user-agent': 'app/1',
        'x-app': '1',
        'x-api-key': 'customer-secret',
        'x-signature': 'sig',
        authorization: 'Bearer t',
        apikey: 'k',
        cookie: 'c=1',
        'x-bf-trigger': 'cron',
        'x-forwarded-for': '6.6.6.6',
        prefer: 'respond-async',
        host: 'h',
      },
    });
    expect(h).toEqual({
      'content-type': 'application/json',
      accept: 'application/json',
      'accept-language': 'en',
      traceparent: '00-abc-def-01',
      tracestate: 'v=1',
      'x-request-id': 'r-1',
      'user-agent': 'app/1',
      'x-bf-client-ip': '203.0.113.7',
    });
    expect(JSON.stringify(h)).not.toMatch(/customer-secret|sig|x-app/);
    const big = asyncHeaders({ headers: { 'user-agent': 'u'.repeat(20 * 1024), 'content-type': 'text/plain' } });
    expect(big['user-agent']).toBeUndefined();
  });

  it('events run with the service key; an asynchronous call with the current key of its caller role', () => {
    const project = { anonKey: 'anon-now', serviceKey: 'svc-now' };
    expect(credentialHeaders('event', undefined, project)).toEqual({ apikey: 'svc-now', authorization: 'Bearer svc-now' });
    expect(credentialHeaders('async', { apikey: 'anon', bearer: 'anon' }, project)).toEqual({ apikey: 'anon-now', authorization: 'Bearer anon-now' });
    expect(credentialHeaders('async', { apikey: null, bearer: null }, project)).toEqual({});
    expect(credentialHeaders('async', { apikey: 'anon', bearer: 'user', tokenEnc: 'not-decryptable' }, project)).toEqual({ apikey: 'anon-now' });
  });

  it('the signature is HMAC-SHA256 of "<t>.<body>" keyed with the service key', () => {
    const body = Buffer.from('{"a":1}');
    expect(eventSignature('k', 1700000000, body)).toBe(createHmac('sha256', 'k').update('1700000000.{"a":1}').digest('hex'));
  });
});

// ── FunctionTriggersService ──────────────────────────────────────────────────

function runnerFake(opts: { pk?: string[]; kind?: string; missing?: boolean; failInstall?: any; failRemove?: any } = {}) {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (/relkind/.test(sql)) return { rows: opts.missing ? [] : [{ kind: opts.kind ?? 'r', pk: opts.pk ?? ['id'] }] };
      if (/CREATE TRIGGER/.test(sql) && opts.failInstall) throw opts.failInstall;
      if (/DROP TRIGGER/.test(sql) && opts.failRemove) throw opts.failRemove;
      if (/to_regclass/.test(sql)) return { rows: [{ ok: true }] };
      return { rows: [] };
    }),
  };
  const runner = { runAsOwner: jest.fn(async (_p: string, fn: (c: any) => Promise<any>) => fn(client)) };
  return { runner, queries, client };
}

function setup(o: { triggersOn?: boolean; runner?: ReturnType<typeof runnerFake>; planName?: string } = {}) {
  const prisma = fakePrisma({ planName: o.planName });
  prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hook', deletedAt: null, enabled: true, activeVersionId: 'v1', authMode: 'key' });
  prisma.edgeFunction.rows.push({ id: 'fn-b', projectId: 'proj-b', slug: 'hook', deletedAt: null, enabled: true, activeVersionId: 'v1', authMode: 'key' });
  Object.assign(prisma.project.rows[0], { keycloakRealm: 'realm-a' });
  Object.assign(prisma.project.rows[1], { keycloakRealm: 'realm-b' });
  const { config: gc, flags } = gateDeps();
  const config = { get: jest.fn((k: string) => (k === 'edgeFunctions.triggersEnabled' ? o.triggersOn !== false : gc.get(k))) };
  const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
  const limits = { planForProject: async () => ({ limits: PLAN_FUNCTION_LIMITS.pro, freeTier: (o.planName ?? 'pro') === 'free', planName: o.planName ?? 'pro' }) };
  const gateway = { setAsyncSink: jest.fn(), invokeEvent: jest.fn() };
  const r = o.runner ?? runnerFake();
  const events = new FunctionEventsService(prisma, config as any, gates, limits as any, gateway as any, r.runner as any);
  const triggers = new FunctionTriggersService(prisma, gates, events, r.runner as any);
  return { prisma, events, triggers, runner: r, gateway, config, gates };
}

describe('FunctionTriggersService: control plane', () => {
  it('everything answers 404 while EDGE_FUNCTION_TRIGGERS_ENABLED is off', async () => {
    const { triggers } = setup({ triggersOn: false });
    await expect(triggers.list('proj-a', 'hook', 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
    await expect(triggers.create('proj-a', 'hook', { source: 'auth' }, 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a member without the credentials permission may read but not create; another team sees nothing', async () => {
    const { triggers } = setup();
    await expect(triggers.list('proj-a', 'hook', 'member-a')).resolves.toEqual([]);
    await expect(triggers.create('proj-a', 'hook', { source: 'auth' }, 'member-a')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(triggers.list('proj-a', 'hook', 'owner-b')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('database: checks the table, installs the outbox and the trigger in one transaction, stores the key columns', async () => {
    const r = runnerFake({ pk: ['tenant', 'id'] });
    const { triggers, prisma } = setup({ runner: r });
    const v = await triggers.create('proj-a', 'hook', { source: 'database', table: 'orders', events: ['insert'] }, 'owner-a');
    expect(v).toMatchObject({ source: 'database', schema: 'public', table: 'orders', events: ['insert'], keyColumns: ['tenant', 'id'], state: 'active', enabled: true, maxAttempts: 5 });
    const sql = r.queries.map((q) => q.sql);
    expect(sql).toContain('BEGIN');
    expect(sql.some((s) => /pg_advisory_xact_lock/.test(s))).toBe(true);
    expect(sql.some((s) => /lock_timeout = '3s'/.test(s))).toBe(true);
    expect(sql.some((s) => /CREATE SCHEMA IF NOT EXISTS bf_hooks/.test(s))).toBe(true);
    expect(sql.some((s) => /SECURITY DEFINER SET search_path = pg_catalog, pg_temp/.test(s))).toBe(true);
    expect(sql.some((s) => s.includes(`AFTER INSERT ON "public"."orders"`) && s.includes(`capture('${v.id}', 'tenant', 'id')`))).toBe(true);
    expect(sql[sql.length - 1]).toBe('COMMIT');
    expect(prisma.auditLog.rows.some((a: any) => a.action === 'functions.trigger_create')).toBe(true);
  });

  it.each([
    ['no primary key', { pk: [] }, 'PRIMARY_KEY_REQUIRED'],
    ['a view', { kind: 'v' }, 'NOT_A_TABLE'],
    ['a missing table', { missing: true }, 'TABLE_NOT_FOUND'],
  ])('database: refuses %s with its code and stores nothing', async (_w, opts, code) => {
    const { triggers, prisma } = setup({ runner: runnerFake(opts as any) });
    await expect(triggers.create('proj-a', 'hook', { source: 'database', table: 'v' }, 'owner-a')).rejects.toMatchObject({ response: { code } });
    expect(prisma.edgeFunctionTrigger.rows).toHaveLength(0);
  });

  it('database: a busy table (lock timeout) is a 409 and leaves no row; an unreachable database a 503', async () => {
    const busy = setup({ runner: runnerFake({ failInstall: Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }) }) });
    await expect(busy.triggers.create('proj-a', 'hook', { source: 'database', table: 'orders' }, 'owner-a')).rejects.toBeInstanceOf(ConflictException);
    expect(busy.prisma.edgeFunctionTrigger.rows).toHaveLength(0);
    const down = setup({ runner: runnerFake({ failInstall: new Error('connect ECONNREFUSED 10.0.0.1:5432') }) });
    await expect(down.triggers.create('proj-a', 'hook', { source: 'database', table: 'orders' }, 'owner-a')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(down.prisma.edgeFunctionTrigger.rows).toHaveLength(0);
  });

  it('database: refuses platform and system schemas and bad names', async () => {
    const { triggers } = setup();
    for (const schema of ['auth', 'storage', 'bf_hooks', 'pg_catalog', 'information_schema']) {
      await expect(triggers.create('proj-a', 'hook', { source: 'database', schema, table: 'users' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'RESERVED_SCHEMA' } });
    }
    await expect(triggers.create('proj-a', 'hook', { source: 'database', table: '' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_TABLE' } });
    await expect(triggers.create('proj-a', 'hook', { source: 'database', table: 'x'.repeat(64) }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_TABLE' } });
  });

  it('caps: one trigger per source and table per function, MAX_TRIGGERS_PER_FUNCTION, and the plan count per project', async () => {
    const { triggers, prisma } = setup({ planName: 'free' });
    await triggers.create('proj-a', 'hook', { source: 'auth' }, 'owner-a');
    await expect(triggers.create('proj-a', 'hook', { source: 'auth' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'TRIGGER_EXISTS' } });
    for (let i = 1; i < TRIGGER_CAPS.free.triggersPerProject; i++) await triggers.create('proj-a', 'hook', { source: 'storage', bucket: `b${i}` }, 'owner-a');
    await expect(triggers.create('proj-a', 'hook', { source: 'storage', bucket: 'one-more' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'TOO_MANY_TRIGGERS' } });
    prisma.edgeFunctionTrigger.rows.length = 0;
    for (let i = 0; i < MAX_TRIGGERS_PER_FUNCTION; i++) prisma.edgeFunctionTrigger.rows.push({ id: `t${i}`, projectId: 'proj-a', functionId: 'fn-a', source: 'storage', bucket: `x${i}` });
    await expect(triggers.create('proj-a', 'hook', { source: 'auth' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'TOO_MANY_TRIGGERS' } });
  });

  it('storage: bucket name checked; maxAttempts 1 to 10', async () => {
    const { triggers } = setup();
    await expect(triggers.create('proj-a', 'hook', { source: 'storage', bucket: '../x' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_BUCKET' } });
    await expect(triggers.create('proj-a', 'hook', { source: 'storage', maxAttempts: 11 }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_MAX_ATTEMPTS' } });
    await expect(triggers.create('proj-a', 'hook', { source: 'storage', maxAttempts: 0 }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_MAX_ATTEMPTS' } });
    await expect(triggers.create('proj-a', 'hook', { source: 'nope' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_SOURCE' } });
    await expect(triggers.create('proj-a', 'hook', { source: 'storage', bucket: 'avatars', maxAttempts: 3 }, 'owner-a')).resolves.toMatchObject({ bucket: 'avatars', maxAttempts: 3, state: 'active' });
  });

  it('switching a database trigger off pauses it in the database without DDL; changing events re-attaches it', async () => {
    const r = runnerFake();
    const { triggers } = setup({ runner: r });
    const v = await triggers.create('proj-a', 'hook', { source: 'database', table: 'orders' }, 'owner-a');
    r.queries.length = 0;
    await expect(triggers.update('proj-a', 'hook', v.id, { enabled: false }, 'owner-a')).resolves.toMatchObject({ enabled: false, state: 'paused' });
    expect(r.queries.map((q) => q.sql).join('\n')).not.toMatch(/TRIGGER/);
    expect(r.queries.some((q) => /INSERT INTO bf_hooks.paused/.test(q.sql) && (q.params as any)[0][0] === v.id)).toBe(true);
    r.queries.length = 0;
    await expect(triggers.update('proj-a', 'hook', v.id, { enabled: true, events: ['delete'] }, 'owner-a')).resolves.toMatchObject({ enabled: true, state: 'active', events: ['delete'] });
    expect(r.queries.some((q) => /AFTER DELETE ON/.test(q.sql))).toBe(true);
    expect(r.queries.some((q) => /DELETE FROM bf_hooks.paused/.test(q.sql))).toBe(true);
  });

  it('removing a database trigger drops it and its waiting rows; an unreachable database keeps the trigger (503)', async () => {
    const r = runnerFake();
    const { triggers, prisma } = setup({ runner: r });
    const v = await triggers.create('proj-a', 'hook', { source: 'database', table: 'orders' }, 'owner-a');
    prisma.edgeFunctionEvent.rows.push({ id: 'e1', projectId: 'proj-a', functionId: 'fn-a', triggerId: v.id, status: 'pending' });
    r.client.query.mockImplementationOnce(async () => {
      throw new Error('connect ETIMEDOUT');
    });
    await expect(triggers.remove('proj-a', 'hook', v.id, 'owner-a')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.edgeFunctionTrigger.rows).toHaveLength(1);
    r.queries.length = 0;
    await expect(triggers.remove('proj-a', 'hook', v.id, 'owner-a')).resolves.toEqual({ deleted: true });
    const sql = r.queries.map((q) => q.sql).join('\n');
    expect(sql).toMatch(/DROP TRIGGER IF EXISTS "bf_hook_/);
    expect(sql).toMatch(/DELETE FROM bf_hooks.outbox WHERE trigger_id/);
    expect(sql).toMatch(/DROP SCHEMA bf_hooks/);
    expect(prisma.edgeFunctionTrigger.rows).toHaveLength(0);
    expect(prisma.edgeFunctionEvent.rows).toHaveLength(0);
  });

  it('#597: deleting a function drops its table triggers (bf_hooks.capture) at once, not at the next reconcile', async () => {
    const r = runnerFake();
    const { triggers, prisma, gates } = setup({ runner: r });
    await triggers.create('proj-a', 'hook', { source: 'database', table: 'orders' }, 'owner-a');
    await triggers.create('proj-a', 'hook', { source: 'auth' }, 'owner-a');
    expect(prisma.edgeFunctionTrigger.rows).toHaveLength(2);
    r.queries.length = 0;
    const svc = new EdgeFunctionsService(prisma, gates, { removePlatformObject: async () => undefined } as any, new NullFunctionRuntime(), undefined, undefined, triggers);
    await expect(svc.remove('proj-a', 'hook', 'owner-a')).resolves.toMatchObject({ deleted: true });
    const sql = r.queries.map((q) => q.sql).join('\n');
    expect(sql).toMatch(/DROP TRIGGER IF EXISTS "bf_hook_/);
    expect(prisma.edgeFunctionTrigger.rows).toHaveLength(0);
  });

  it('#597: a table trigger that cannot be dropped yet never blocks the delete; the reconcile finishes it', async () => {
    const r = runnerFake();
    const { triggers, prisma, gates } = setup({ runner: r });
    await triggers.create('proj-a', 'hook', { source: 'database', table: 'orders' }, 'owner-a');
    r.client.query.mockImplementationOnce(async () => {
      throw new Error('connect ETIMEDOUT');
    });
    const svc = new EdgeFunctionsService(prisma, gates, { removePlatformObject: async () => undefined } as any, new NullFunctionRuntime(), undefined, undefined, triggers);
    await expect(svc.remove('proj-a', 'hook', 'owner-a')).resolves.toMatchObject({ deleted: true });
    expect(prisma.edgeFunctionTrigger.rows).toHaveLength(1);
    expect(await triggers.reconcile()).toBe(1);
    expect(prisma.edgeFunctionTrigger.rows).toHaveLength(0);
  });

  it('a trigger of another project or function is not found', async () => {
    const { triggers, prisma } = setup();
    prisma.edgeFunctionTrigger.rows.push({ id: T1, projectId: 'proj-b', functionId: 'fn-b', source: 'auth', events: ['user.created'] });
    await expect(triggers.update('proj-a', 'hook', T1, { enabled: false }, 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
    await expect(triggers.remove('proj-a', 'hook', T1, 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('FunctionTriggersService: storage and auth sources', () => {
  it('auth events reach only the triggers of the realm\'s project and only the events they chose', async () => {
    const { triggers, prisma } = setup();
    triggers.onModuleInit();
    try {
      await triggers.create('proj-a', 'hook', { source: 'auth', events: ['user.created'] }, 'owner-a');
      await triggers.create('proj-b', 'hook', { source: 'auth' }, 'owner-b');
      expect(await triggers.onAuth({ realm: 'realm-a', userId: 'u1', event: 'user.created' })).toBe(1);
      expect(await triggers.onAuth({ realm: 'realm-a', userId: 'u1', event: 'user.signed_in' })).toBe(0);
      expect(await triggers.onAuth({ realm: 'realm-x', userId: 'u1', event: 'user.created' })).toBe(0);
      const ev = prisma.edgeFunctionEvent.rows;
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({ projectId: 'proj-a', functionId: 'fn-a', eventType: 'auth.user.created', payload: { data: { userId: 'u1' } } });
      // Through the process-wide hook, as KeycloakAdminService emits it.
      emitAuthUserEvent({ realm: 'realm-b', userId: 'u2', event: 'user.deleted' });
      await new Promise((r) => setTimeout(r, 20));
      expect(ev.filter((e: any) => e.projectId === 'proj-b')).toHaveLength(1);
    } finally {
      triggers.onModuleDestroy();
    }
  });

  it('storage events honour the bucket filter and carry name, size and type', async () => {
    const { triggers, prisma } = setup();
    triggers.onModuleInit();
    try {
      await triggers.create('proj-a', 'hook', { source: 'storage', bucket: 'avatars', events: ['object.created'] }, 'owner-a');
      expect(await triggers.onStorage({ projectId: 'proj-a', bucket: 'docs', name: 'a.txt', event: 'object.created' })).toBe(0);
      expect(await triggers.onStorage({ projectId: 'proj-b', bucket: 'avatars', name: 'a.png', event: 'object.created' })).toBe(0);
      emitStorageObjectEvent({ projectId: 'proj-a', bucket: 'avatars', name: 'me.png', event: 'object.created', size: 12, contentType: 'image/png' });
      await new Promise((r) => setTimeout(r, 20));
      expect(prisma.edgeFunctionEvent.rows).toHaveLength(1);
      expect(prisma.edgeFunctionEvent.rows[0]).toMatchObject({ eventType: 'storage.object.created', payload: { data: { bucket: 'avatars', name: 'me.png', size: 12, contentType: 'image/png' } } });
    } finally {
      triggers.onModuleDestroy();
    }
  });

  it('nothing is queued while the triggers switch is off', async () => {
    const { triggers, prisma, config } = setup();
    await triggers.create('proj-a', 'hook', { source: 'auth' }, 'owner-a');
    config.get.mockImplementation((k: string) => (k === 'edgeFunctions.enabled' ? true : k === 'edgeFunctions.triggersEnabled' ? false : undefined));
    expect(await triggers.onAuth({ realm: 'realm-a', userId: 'u1', event: 'user.created' })).toBe(0);
    expect(prisma.edgeFunctionEvent.rows).toHaveLength(0);
  });

  it('reconcile removes triggers of deleted functions and of deleted projects', async () => {
    const { triggers, prisma } = setup();
    await triggers.create('proj-a', 'hook', { source: 'auth' }, 'owner-a');
    await triggers.create('proj-b', 'hook', { source: 'auth' }, 'owner-b');
    prisma.edgeFunction.rows[0].deletedAt = new Date();
    prisma.project.rows[1].status = 'DELETED';
    expect(await triggers.reconcile()).toBe(2);
    expect(prisma.edgeFunctionTrigger.rows).toHaveLength(0);
  });
});

// ── FunctionEventsService ────────────────────────────────────────────────────

function claimed(o: Partial<ClaimedEvent> = {}): ClaimedEvent {
  return { id: 'e1', projectId: 'proj-a', functionId: 'fn-a', triggerId: T1, eventType: 'db.insert', payload: { data: { schema: 'public', table: 'orders', op: 'insert', key: { id: 1 } } }, attempts: 1, maxAttempts: 5, createdAt: new Date(), ...o };
}

describe('FunctionEventsService: results, retries, dead letters', () => {
  function withUpdates() {
    const s = setup();
    const updates: any[] = [];
    s.prisma.edgeFunctionEvent.updateMany = jest.fn(async (a: any) => {
      updates.push(a);
      return { count: 1 };
    });
    return { ...s, updates };
  }

  it('delivered: final, lease cleared, written only while this process holds the lease', async () => {
    const { events, updates } = withUpdates();
    await events.settle(claimed(), { outcome: 'delivered', httpStatus: 200, invocationId: 'inv-1' });
    expect(updates[0].where).toMatchObject({ id: 'e1', status: 'running' });
    expect(updates[0].where.leaseOwner).toEqual(expect.any(String));
    expect(updates[0].data).toMatchObject({ status: 'delivered', leaseUntil: null, leaseOwner: null, lastHttpStatus: 200, lastInvocationId: 'inv-1', lastError: null });
  });

  it('retry: back to pending with backoff while attempts remain, dead after the last one', async () => {
    const { events, updates } = withUpdates();
    const t0 = Date.now();
    await events.settle(claimed({ attempts: 2 }), { outcome: 'retry', httpStatus: 500, error: 'The function answered HTTP 500' });
    expect(updates[0].data.status).toBe('pending');
    const wait = updates[0].data.nextAttemptAt.getTime() - t0;
    expect(wait).toBeGreaterThanOrEqual(0.8 * 2 * BACKOFF_BASE_MS - 50);
    expect(wait).toBeLessThanOrEqual(1.2 * 2 * BACKOFF_BASE_MS + 50);
    await events.settle(claimed({ attempts: 5 }), { outcome: 'retry', httpStatus: 503 });
    expect(updates[1].data.status).toBe('dead');
  });

  it('fail: dead at once (the function refused the event); busy: pending again without using an attempt', async () => {
    const { events, updates } = withUpdates();
    await events.settle(claimed(), { outcome: 'fail', httpStatus: 400, error: 'The function answered HTTP 400' });
    expect(updates[0].data.status).toBe('dead');
    await events.settle(claimed(), { outcome: 'busy', httpStatus: 429 });
    expect(updates[1].data).toMatchObject({ status: 'pending', attempts: { decrement: 1 } });
  });

  it('a finished asynchronous call drops its stored user token', async () => {
    const { events, updates } = withUpdates();
    const ev = claimed({ eventType: 'invoke.async', payload: { request: { method: 'POST', auth: { apikey: 'anon', bearer: 'user', tokenEnc: 'secret-enc' } } } });
    await events.settle(ev, { outcome: 'delivered', httpStatus: 200 });
    expect(updates[0].data.payload.request.auth).toEqual({ apikey: 'anon', bearer: 'user', tokenEnc: null });
  });

  it('circuit breaker: BREAKER_FAILURES failed attempts in a row pause the function; a success closes it', async () => {
    const { events } = setup();
    for (let i = 0; i < BREAKER_FAILURES - 1; i++) events.recordBreaker('fn-a', { outcome: 'retry', httpStatus: 500 });
    expect(await events.breakerOf('fn-a')).toBeNull();
    events.recordBreaker('fn-a', { outcome: 'retry', httpStatus: 500 });
    expect(await events.breakerOf('fn-a')).toMatchObject({ failures: expect.any(Number) });
    events.recordBreaker('fn-a', { outcome: 'busy', httpStatus: 429 });
    expect(await events.breakerOf('fn-a')).not.toBeNull();
    events.recordBreaker('fn-a', { outcome: 'delivered', httpStatus: 200 });
    expect(await events.breakerOf('fn-a')).toBeNull();
  });

  it('an open breaker sends claimed events back to wait without using an attempt', async () => {
    const { events, gateway } = setup();
    for (let i = 0; i < BREAKER_FAILURES; i++) events.recordBreaker('fn-a', { outcome: 'retry', httpStatus: 500 });
    jest.spyOn(events, 'claim').mockResolvedValue([claimed()]);
    const settle = jest.spyOn(events, 'settle').mockResolvedValue(undefined);
    expect(await events.deliverDue()).toBe(0);
    expect(gateway.invokeEvent).not.toHaveBeenCalled();
    expect(settle.mock.calls[0][1].outcome).toBe('busy');
    expect((settle.mock.calls[0][2] as Date).getTime()).toBeGreaterThan(Date.now());
  });

  it('bounded concurrency: never more than DELIVERY_MAX_INFLIGHT on a process; saturated projects are left out of the claim', async () => {
    const { events, gateway } = setup();
    const release: Array<() => void> = [];
    gateway.invokeEvent.mockImplementation(() => new Promise((r) => release.push(() => r({ outcome: 'delivered', httpStatus: 200 }))));
    jest.spyOn(events, 'settle').mockResolvedValue(undefined);
    const claim = jest.spyOn(events, 'claim').mockImplementation(async (limit: number) =>
      Array.from({ length: limit }, (_, i) => claimed({ id: `e${i}-${Math.random()}`, projectId: i < 2 ? 'proj-a' : `p${i}` })),
    );
    expect(await events.deliverDue()).toBe(DELIVERY_MAX_INFLIGHT);
    expect(events.inflightCount()).toBe(DELIVERY_MAX_INFLIGHT);
    expect(await events.deliverDue()).toBe(0);
    expect(claim).toHaveBeenCalledTimes(1);
    release.splice(-3).forEach((f) => f());
    await new Promise((r) => setTimeout(r, 10));
    await events.deliverDue();
    const [limit, excluded] = claim.mock.calls[1] as any[];
    expect(limit).toBe(3);
    expect(excluded).toContain('proj-a');
    release.splice(0).forEach((f) => f());
  });

  it('a slow delivery does not hold the tick: deliverDue returns while the call is still running', async () => {
    const { events, gateway } = setup();
    gateway.invokeEvent.mockImplementation(() => new Promise(() => undefined));
    jest.spyOn(events, 'claim').mockResolvedValue([claimed()]);
    const t0 = Date.now();
    expect(await events.deliverDue()).toBe(1);
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('deliver: a database event is POSTed as the envelope with its table header; an asynchronous call replays the request', async () => {
    const { events, gateway } = setup();
    jest.spyOn(events, 'settle').mockResolvedValue(undefined);
    gateway.invokeEvent.mockResolvedValue({ outcome: 'delivered', httpStatus: 200 });
    await events.deliver(claimed({ attempts: 3 }));
    const a = gateway.invokeEvent.mock.calls[0][0];
    expect(a).toMatchObject({ trigger: 'event', method: 'POST', eventType: 'db.insert', attempt: 3, headers: { 'content-type': 'application/json', 'x-bf-event-table': 'public.orders' } });
    expect(JSON.parse(a.body.toString())).toMatchObject({ type: 'db.insert', attempt: 3, data: { key: { id: 1 } } });
    await events.deliver(claimed({ eventType: 'invoke.async', payload: { request: { method: 'PUT', subpath: '/a', search: '?b=1', headers: { 'x-app': '1' }, body: Buffer.from('hi').toString('base64'), auth: { apikey: 'anon', bearer: null } } } }));
    const b = gateway.invokeEvent.mock.calls[1][0];
    expect(b).toMatchObject({ trigger: 'async', method: 'PUT', subpath: '/a', search: '?b=1', headers: { 'x-app': '1' }, auth: { apikey: 'anon', bearer: null } });
    expect(b.body.toString()).toBe('hi');
  });

  it('caps: past the per-minute or waiting cap an event is dropped and an asynchronous call refused with 429', async () => {
    // The cap counts per clock minute: hold the clock, or a run that crosses a minute starts at zero again.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 1, 12, 0, 30));
    const { events, prisma } = setup({ planName: 'free' });
    for (let i = 0; i < TRIGGER_CAPS.free.eventsPerMinute; i++) expect((await events.admitEvents('proj-a', 1)).ok).toBe(true);
    expect((await events.admitEvents('proj-a', 1)).ok).toBe(false);
    await expect(events.enqueueAsync({ projectId: 'proj-a', functionId: 'fn-a', request: {} as any })).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    expect(await events.enqueueTriggerEvent({ id: T1, projectId: 'proj-a', functionId: 'fn-a', maxAttempts: 5 }, 'auth.user.created', {})).toBeNull();
    expect(prisma.edgeFunctionEvent.rows).toHaveLength(0);
    // Another project is not affected.
    expect(await events.enqueueTriggerEvent({ id: T1, projectId: 'proj-b', functionId: 'fn-b', maxAttempts: 5 }, 'auth.user.created', {})).toEqual(expect.any(String));
    clock.mockRestore();
  });

  it('run again: a dead event goes back to pending from attempt 0; a running one is refused (409)', async () => {
    const { triggers, prisma } = setup();
    prisma.edgeFunctionEvent.rows.push({ id: T1, projectId: 'proj-a', functionId: 'fn-a', status: 'dead', attempts: 5, lastError: 'x', createdAt: new Date() });
    await expect(triggers.retry('proj-a', 'hook', T1, 'owner-a')).resolves.toEqual({ retried: 1 });
    expect(prisma.edgeFunctionEvent.rows[0]).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
    prisma.edgeFunctionEvent.rows[0].status = 'running';
    await expect(triggers.retry('proj-a', 'hook', T1, 'owner-a')).rejects.toBeInstanceOf(ConflictException);
    await expect(triggers.retry('proj-a', 'hook', '00000000-0000-0000-0000-000000000000', 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
    // Another project's event cannot be run again through this project.
    prisma.edgeFunctionEvent.rows.push({ id: '22222222-2222-2222-2222-222222222222', projectId: 'proj-b', functionId: 'fn-b', status: 'dead', createdAt: new Date() });
    await expect(triggers.retry('proj-a', 'hook', '22222222-2222-2222-2222-222222222222', 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('the dead-letter list is status=dead of the function only', async () => {
    const { triggers, prisma } = setup();
    prisma.edgeFunctionEvent.rows.push(
      { id: 'a', projectId: 'proj-a', functionId: 'fn-a', eventType: 'db.insert', status: 'dead', attempts: 5, maxAttempts: 5, createdAt: new Date(), updatedAt: new Date(), payload: {} },
      { id: 'b', projectId: 'proj-a', functionId: 'fn-a', eventType: 'db.insert', status: 'delivered', attempts: 1, maxAttempts: 5, createdAt: new Date(), updatedAt: new Date(), payload: {} },
      { id: 'c', projectId: 'proj-b', functionId: 'fn-b', eventType: 'db.insert', status: 'dead', attempts: 5, maxAttempts: 5, createdAt: new Date(), updatedAt: new Date(), payload: {} },
    );
    const dead = await triggers.listEvents('proj-a', 'hook', { status: 'dead' }, 'owner-a');
    expect(dead.map((e) => e.id)).toEqual(['a']);
    expect((await triggers.listEvents('proj-a', 'hook', {}, 'owner-a')).map((e) => e.id).sort()).toEqual(['a', 'b']);
  });

  it('async status: only asynchronous calls of the asking project, with a readable state', async () => {
    const { events, prisma } = setup();
    prisma.edgeFunctionEvent.rows.push({ id: T1, projectId: 'proj-a', functionId: 'fn-a', eventType: 'invoke.async', status: 'pending', attempts: 1, maxAttempts: 5, createdAt: new Date(), updatedAt: new Date(), nextAttemptAt: new Date(), payload: {} });
    expect(await events.asyncStatus('proj-b', T1)).toBeNull();
    expect(await events.asyncStatus('proj-a', T1)).toMatchObject({ id: T1, status: 'retrying', attempts: 1, authMode: 'key' });
  });
});

describe('FunctionEventsService: the outbox pump', () => {
  function pumpSetup(rows: any[], o: { fail?: any } = {}) {
    const r = runnerFake();
    const s = setup({ runner: r });
    const trig = { id: T1, projectId: 'proj-a', functionId: 'fn-a', schemaName: 'public', tableName: 'orders', events: ['insert', 'update'], enabled: true, state: 'active', stateReason: null, maxAttempts: 4, keyColumns: ['id'] };
    s.prisma.edgeFunctionTrigger.rows.push({ ...trig, source: 'database' });
    s.prisma.edgeFunctionEvent.createMany = jest.fn(async (a: any) => ({ count: a.data.length }));
    r.client.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      r.queries.push({ sql, params });
      if (/FOR UPDATE SKIP LOCKED/.test(sql)) {
        if (o.fail) throw o.fail;
        return { rows };
      }
      if (/to_regclass/.test(sql)) return { rows: [{ ok: true }] };
      if (/count\(\*\)/.test(sql)) return { rows: [{ n: 0 }] };
      return { rows: [] };
    });
    return { ...s, r, trig };
  }
  const row = (o: any = {}) => ({ id: `0000000${Math.floor(Math.random() * 9)}-1111-2222-3333-444444444444`, trigger_id: T1, op: 'insert', schema_name: 'public', table_name: 'orders', row_key: { id: 1 }, created_at: new Date('2030-01-01T00:00:00Z'), ...o });

  it('claims and deletes the batch in one statement, copies matching rows with the outbox id as the dedupe key, then commits', async () => {
    const rows = [row({ id: 'a1' }), row({ id: 'a2', op: 'delete' }), row({ id: 'a3', trigger_id: 'unknown' }), row({ id: 'a4', table_name: 'other' })];
    const { events, prisma, r, trig } = pumpSetup(rows);
    expect(await events.pumpProject('proj-a', [trig as any])).toBe(1);
    const data = prisma.edgeFunctionEvent.createMany.mock.calls[0][0];
    expect(data.skipDuplicates).toBe(true);
    expect(data.data).toHaveLength(1);
    expect(data.data[0]).toMatchObject({ projectId: 'proj-a', functionId: 'fn-a', triggerId: T1, eventType: 'db.insert', dedupeKey: 'db:a1', maxAttempts: 4, payload: { data: { schema: 'public', table: 'orders', op: 'insert', key: { id: 1 } } } });
    const sql = r.queries.map((q) => q.sql);
    expect(sql[0]).toBe('BEGIN');
    const claim = r.queries.find((q) => /FOR UPDATE SKIP LOCKED/.test(q.sql))!;
    expect(claim.sql).toMatch(/DELETE FROM bf_hooks\.outbox/);
    expect(claim.params).toEqual([200, OUTBOX_ROW_KEY_MAX_BYTES]);
    expect(sql.indexOf('COMMIT')).toBeGreaterThan(sql.indexOf(claim.sql));
  });

  it('a failed copy rolls the project transaction back (the claim\'s delete with it), so the rows stay for the next poll', async () => {
    const { events, prisma, r, trig } = pumpSetup([row({ id: 'a1' })]);
    prisma.edgeFunctionEvent.createMany = jest.fn(async () => {
      throw new Error('platform db down');
    });
    expect(await events.pumpProject('proj-a', [trig as any])).toBe(0);
    const sql = r.queries.map((q) => q.sql);
    expect(sql).toContain('ROLLBACK');
    expect(sql).not.toContain('COMMIT');
  });

  it('every column of the claim is bounded in SQL: identifiers cut, an oversized key never selected, a bad time nulled', () => {
    for (const bound of ['left(o.id::text, 36)', 'left(o.trigger_id::text, 64)', 'left(o.op::text, 8)', 'left(o.schema_name::text, 64)', 'left(o.table_name::text, 64)']) expect(CLAIM_OUTBOX_SQL).toContain(bound);
    expect(CLAIM_OUTBOX_SQL).toMatch(/CASE WHEN octet_length\(o\.row_key::text\) <= \$2 THEN o\.row_key END AS row_key/);
    expect(CLAIM_OUTBOX_SQL).toMatch(/isfinite\(o\.created_at\)/);
    // No unbounded column is returned.
    expect(CLAIM_OUTBOX_SQL).not.toMatch(/RETURNING[\s\S]*\bo\.row_key\s*,/);
    expect(OUTBOX_ROW_KEY_MAX_BYTES).toBe(8192);
  });

  it('oversized, malformed and poisoned rows are dropped (and counted) without holding back the good rows', () => {
    const trig = { id: T1, functionId: 'fn-a', enabled: true, schemaName: 'public', tableName: 'orders', events: ['insert'], maxAttempts: 3 };
    const rows = [
      row({ id: 'good-1' }),
      row({ id: 'big', row_key: null, oversize: true }),
      row({ id: 'nul', row_key: { id: 'a\u0000b' } }),
      row({ id: 'lone', row_key: { id: '\ud800' } }),
      row({ id: 'fat', row_key: { id: 'x'.repeat(EVENT_PAYLOAD_MAX_BYTES) } }),
      row({ id: 'bad id!' }),
      row({ id: 'when', created_at: null }),
      row({ id: 'odd', created_at: '200000-01-01T00:00:00.000Z' }),
      row({ id: 'gone', trigger_id: 'removed' }),
      row({ id: 'good-2', row_key: null }),
    ];
    let n = 0;
    const out = outboxEvents('proj-a', rows, [trig], () => `ev-${++n}`, Date.parse('2031-01-01T00:00:00Z'));
    expect(out.events.map((e) => e.dedupeKey)).toEqual(['db:good-1', 'db:when', 'db:odd', 'db:good-2']);
    expect(out.dropped).toBe(5);
    // A time that is missing or not a real date becomes the pump's own time; a missing key an empty one.
    expect(out.events[1].payload.occurredAt).toBe('2031-01-01T00:00:00.000Z');
    expect(out.events[2].payload.occurredAt).toBe('2031-01-01T00:00:00.000Z');
    expect(out.events[3].payload.data.key).toEqual({});
    for (const e of out.events) expect(Buffer.byteLength(JSON.stringify(e.payload))).toBeLessThanOrEqual(EVENT_PAYLOAD_MAX_BYTES);
  });

  it('a batch that is only poisoned rows is still removed from the outbox (committed), so the queue moves on', async () => {
    const { events, prisma, r, trig } = pumpSetup([row({ id: 'p1', oversize: true, row_key: null }), row({ id: 'p2', row_key: { k: 'a\u0000' } })]);
    expect(await events.pumpProject('proj-a', [trig as any])).toBe(0);
    expect(prisma.edgeFunctionEvent.createMany).not.toHaveBeenCalled();
    expect(r.queries.map((q) => q.sql)).toContain('COMMIT');
  });

  it('an outbox that disappeared is installed again', async () => {
    const { events, r, trig, prisma } = pumpSetup([], { fail: Object.assign(new Error('relation "bf_hooks.outbox" does not exist'), { code: '42P01' }) });
    await events.pumpProject('proj-a', [trig as any]);
    expect(r.queries.some((q) => /CREATE TABLE IF NOT EXISTS bf_hooks.outbox/.test(q.sql))).toBe(true);
    expect(prisma.edgeFunctionTrigger.rows[0]).toMatchObject({ state: 'active' });
  });

  it('backlog cap: a full outbox pauses the project\'s database triggers in its database and on the platform', async () => {
    const { events, r, trig, prisma } = pumpSetup([]);
    r.client.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      r.queries.push({ sql, params });
      if (/FOR UPDATE SKIP LOCKED/.test(sql)) return { rows: Array.from({ length: 200 }, (_, i) => row({ id: `r${i}` })) };
      if (/count\(\*\)/.test(sql)) return { rows: [{ n: OUTBOX_MAX_ROWS + 1 }] };
      if (/to_regclass/.test(sql)) return { rows: [{ ok: true }] };
      return { rows: [] };
    });
    await events.pumpProject('proj-a', [trig as any]);
    expect(r.queries.some((q) => /INSERT INTO bf_hooks.paused/.test(q.sql))).toBe(true);
    expect(prisma.edgeFunctionTrigger.rows[0]).toMatchObject({ state: 'paused', stateReason: 'backlog' });
  });

  it('rate cap: once the minute\'s events are used, nothing is read from the outbox until the next minute', async () => {
    const { events, r, trig } = pumpSetup([row()]);
    await events.admitEvents('proj-a', TRIGGER_CAPS.paid.eventsPerMinute);
    expect(await events.pumpProject('proj-a', [trig as any])).toBe(0);
    expect(r.queries.some((q) => /FOR UPDATE SKIP LOCKED/.test(q.sql))).toBe(false);
  });

  it('the tick delivers events the pump just created in the same tick (fresh cutoff, not the tick start)', async () => {
    const { events } = setup();
    jest.spyOn(events as any, 'enabled').mockReturnValue(true);
    (events as any).gates = { platformOpen: async () => false };
    jest.spyOn(events, 'pump').mockResolvedValue(3);
    const deliver = jest.spyOn(events, 'deliverDue').mockResolvedValue(0);
    const tickStart = Date.now() - 500;
    await events.tick(tickStart);
    expect((deliver.mock.calls[0][0] as Date).getTime()).toBeGreaterThan(tickStart + 400);
    deliver.mockClear();
    jest.spyOn(events, 'pump').mockResolvedValue(0);
    await events.tick(tickStart);
    expect((deliver.mock.calls[0][0] as Date).getTime()).toBe(tickStart);
  });

  it('a trigger created through another replica is seen within TRIGGER_CACHE_MS (the pump list is not kept for 10 s)', async () => {
    const { events, prisma } = setup();
    expect((await events.dbTriggers(1_000)).size).toBe(0);
    prisma.edgeFunctionTrigger.rows.push({ id: T1, projectId: 'proj-a', functionId: 'fn-a', schemaName: 'public', tableName: 't', events: ['insert'], enabled: true, state: 'active', stateReason: null, maxAttempts: 4, keyColumns: ['id'], source: 'database' });
    expect((await events.dbTriggers(1_000 + TRIGGER_CACHE_MS - 1)).size).toBe(0); // still the cached list
    expect((await events.dbTriggers(1_000 + TRIGGER_CACHE_MS)).size).toBe(1);
    expect(TRIGGER_CACHE_MS).toBeLessThanOrEqual(2_000);
  });

  it('the tick does nothing while the triggers switch is off', async () => {
    const { events, config } = setup();
    config.get.mockImplementation((k: string) => (k === 'edgeFunctions.enabled' ? true : undefined));
    const pump = jest.spyOn(events, 'pump');
    await events.tick();
    expect(pump).not.toHaveBeenCalled();
  });
});

// ── Gateway: invokeEvent and Prefer: respond-async ───────────────────────────

describe('FunctionsGatewayService: event deliveries and asynchronous calls', () => {
  function gw(o: { response?: () => Response; fn?: Record<string, unknown>; status?: string; config?: Record<string, unknown>; modules?: unknown } = {}) {
    const prisma = fakePrisma();
    Object.assign(prisma.project.rows[0], { anonKey: 'anon-a', serviceKey: 'service-a', supabaseCompat: false, status: o.status ?? 'ACTIVE', team: { members: [] }, ...(o.modules !== undefined ? { modules: { ...(prisma.project.rows[0].modules ?? {}), ...(o.modules as object) } } : {}) });
    prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hook', deletedAt: null, enabled: true, activeVersionId: 'v1', authMode: 'key', ...o.fn });
    prisma.project.findUnique = jest.fn(async () => ({ ...prisma.project.rows[0] }));
    const { config, flags } = gateDeps();
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const runtime = { kind: 'router', available: () => true, build: jest.fn(), load: jest.fn(), invoke: jest.fn(async () => (o.response ? o.response() : new Response('ok'))) };
    const svc = new FunctionsGatewayService(prisma, { get: (k: string) => o.config?.[k] } as any, gates, {} as any, { forProject: async () => PLAN_FUNCTION_LIMITS.pro } as any, {} as any, runtime as any);
    return { svc, runtime, prisma };
  }
  const ev = (o: any = {}) => ({ projectId: 'proj-a', functionId: 'fn-a', eventId: 'e1', eventType: 'db.insert', attempt: 1, trigger: 'event' as const, method: 'POST', subpath: '', search: '', headers: { 'content-type': 'application/json', 'x-bf-event-table': 'public.orders' }, body: Buffer.from('{"a":1}'), ...o });

  it('calls with the service key, the trigger and event headers and a verifiable signature', async () => {
    const { svc, runtime } = gw();
    await expect(svc.invokeEvent(ev())).resolves.toMatchObject({ outcome: 'delivered', httpStatus: 200 });
    const call = (runtime.invoke.mock.calls[0] as any[])[0];
    expect(call.headers).toMatchObject({ apikey: 'service-a', authorization: 'Bearer service-a', 'x-bf-trigger': 'event', 'x-bf-event-id': 'e1', 'x-bf-event-type': 'db.insert', 'x-bf-event-attempt': '1', 'x-bf-event-project': 'proj-a' });
    // x-bf-event-table is set by the queue for database events (it is one of the event headers the runtime passes).
    const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(call.headers['x-bf-event-signature'])!;
    expect(m).toBeTruthy();
    expect(m[2]).toBe(createHmac('sha256', 'service-a').update(`${m[1]}.{"a":1}`).digest('hex'));
  });

  it.each([
    [500, 'retry'],
    [503, 'retry'],
    [429, 'retry'],
    [408, 'retry'],
    [404, 'fail'],
    [400, 'fail'],
    [202, 'delivered'],
    [302, 'delivered'],
  ])('a function answer of %s is %s', async (status, outcome) => {
    const { svc } = gw({ response: () => new Response(null, { status }) });
    expect((await svc.invokeEvent(ev())).outcome).toBe(outcome);
  });

  it('a runtime timeout or crash is retried; a missing function, an inactive project and a closed switch fail without a call', async () => {
    const t = gw({ response: () => new Response(JSON.stringify({ code: 'function_timeout' }), { status: 504, headers: { 'x-bf-relay-error': 'true' } }) });
    expect((await t.svc.invokeEvent(ev())).outcome).toBe('retry');
    for (const o of [{ fn: { enabled: false } }, { fn: { activeVersionId: null } }, { status: 'PAUSED' }]) {
      const { svc, runtime } = gw(o);
      expect((await svc.invokeEvent(ev())).outcome).toBe('fail');
      expect(runtime.invoke).not.toHaveBeenCalled();
    }
    const other = gw();
    expect((await other.svc.invokeEvent(ev({ projectId: 'proj-b' }))).outcome).toBe('fail');
    expect(other.runtime.invoke).not.toHaveBeenCalled();
  });

  it('x-bf-event-table reaches the function on a database event; on an asynchronous call (caller headers) it is dropped', async () => {
    const { svc, runtime } = gw();
    await svc.invokeEvent(ev());
    expect((runtime.invoke.mock.calls[0] as any[])[0].headers['x-bf-event-table']).toBe('public.orders');
    await svc.invokeEvent(ev({ trigger: 'async', eventType: 'invoke.async', headers: { 'x-bf-event-table': 'forged.table', 'x-bf-event-id': 'forged' }, auth: { apikey: 'anon', bearer: null } }));
    const h = (runtime.invoke.mock.calls[1] as any[])[0].headers;
    expect(h['x-bf-event-table']).toBeUndefined();
    expect(h['x-bf-event-id']).toBe('e1');
    // A value with a control character is not passed even on an event.
    await svc.invokeEvent(ev({ headers: { 'x-bf-event-table': 'a\r\nb' } }));
    expect((runtime.invoke.mock.calls[2] as any[])[0].headers['x-bf-event-table']).toBeUndefined();
  });

  it('event, asynchronous and scheduled runs use the same egress grants and environment digest as HTTP calls (no reload ping-pong)', async () => {
    const modules = { edge_functions_egress: ['api.example.com', 'db.example.com:5432'] };
    const { svc, runtime, prisma } = gw({ config: { 'edgeFunctions.tcpEgress': true }, modules });
    const expected = svc.runEnv('v1', { ...prisma.project.rows[0] } as any, [], PLAN_FUNCTION_LIMITS.pro);
    expect(expected.allow).toEqual(['api.example.com', 'db.example.com:5432']);
    expect(runtime.invoke).not.toHaveBeenCalled();
    await svc.invokeEvent(ev());
    await svc.invokeEvent(ev({ trigger: 'async', eventType: 'invoke.async', headers: {}, auth: { apikey: 'anon', bearer: null } }));
    await svc.invokeScheduled('proj-a', 'fn-a', null);
    const digests = runtime.invoke.mock.calls.map((c: any[]) => c[0].headers['x-bf-env-digest']);
    expect(digests).toEqual([expected.envDigest, expected.envDigest, expected.envDigest]);
    // Without the server's TCP switch the grant is left out on every path alike.
    const off = gw({ modules });
    expect(off.svc.runEnv('v1', { ...off.prisma.project.rows[0] } as any, [], PLAN_FUNCTION_LIMITS.pro).allow).toEqual(['api.example.com']);
  });

  it('an event cannot pass control headers of its own or another credential', async () => {
    const { svc, runtime } = gw();
    await svc.invokeEvent(ev({ trigger: 'async', headers: { 'x-bf-trigger': 'cron', 'x-bf-version-id': 'forged', apikey: 'x', authorization: 'Bearer x', 'x-bf-client-ip': '203.0.113.9' }, auth: { apikey: 'anon', bearer: null } }));
    const h = (runtime.invoke.mock.calls[0] as any[])[0].headers;
    expect(h['x-bf-trigger']).toBe('async');
    expect(h['x-bf-version-id']).toBe('v1');
    expect(h.apikey).toBe('anon-a');
    expect(h.authorization).toBeUndefined();
    expect(h['x-bf-client-ip']).toBe('203.0.113.9');
  });

  it('no free slot for the project is "busy" (no attempt used)', async () => {
    const { svc, runtime } = gw();
    jest.spyOn(svc as any, 'enter').mockRejectedValue(new RelayError(429, 'rate_limited', 'busy'));
    expect((await svc.invokeEvent(ev())).outcome).toBe('busy');
    expect(runtime.invoke).not.toHaveBeenCalled();
  });

  function res() {
    const r: any = { headers: {} as Record<string, string>, statusCode: 0, body: '' };
    r.status = (s: number) => ((r.statusCode = s), r);
    r.setHeader = (k: string, v: string) => (r.headers[k.toLowerCase()] = v);
    r.removeHeader = () => undefined;
    r.getHeader = (k: string) => r.headers[k.toLowerCase()];
    r.end = (b?: string) => ((r.body = b ?? ''), r);
    r.on = () => r;
    return r;
  }

  it('Prefer: respond-async: 202 with the id and the status path; nothing runs and nothing is counted yet', async () => {
    const { svc, runtime } = gw();
    (svc as any).apiKeyGuard = { canActivate: async (ctx: any) => ((ctx.switchToHttp().getRequest().apiKeyPayload = { projectId: 'proj-a', role: 'anon', dbRole: 'anon' }), true) };
    const sink = { asyncEnabled: () => true, enqueueAsync: jest.fn(async () => ({ id: T1 })), asyncStatus: jest.fn() };
    svc.setAsyncSink(sink);
    const r = res();
    const req: any = { method: 'POST', url: '/api/functions/v1/hook/sub?x=1&apikey=k', originalUrl: '/functions/v1/hook/sub?x=1', headers: { apikey: 'anon-a', prefer: 'respond-async', 'content-type': 'text/plain' }, body: Buffer.from('payload'), query: {} };
    await svc.handle(req, r, 'hook', '/sub');
    expect(r.statusCode).toBe(202);
    expect(JSON.parse(r.body)).toEqual({ id: T1, status: 'queued', statusUrl: `/functions/v1/_invocations/${T1}` });
    expect(r.headers['preference-applied']).toBe('respond-async');
    expect(r.headers.location).toBe(`/functions/v1/_invocations/${T1}`);
    expect(runtime.invoke).not.toHaveBeenCalled();
    const stored = (sink.enqueueAsync.mock.calls[0] as any[])[0];
    expect(stored).toMatchObject({ projectId: 'proj-a', functionId: 'fn-a', request: { method: 'POST', subpath: '/sub', search: '?x=1', headers: { 'content-type': 'text/plain' }, body: Buffer.from('payload').toString('base64'), auth: { apikey: 'anon', bearer: null } } });
    expect(JSON.stringify(stored)).not.toContain('anon-a');
  });

  it('Prefer: respond-async is ignored (the call runs now) while the queue is off; a body past 256 KB is refused', async () => {
    const { svc, runtime } = gw();
    (svc as any).apiKeyGuard = { canActivate: async (ctx: any) => ((ctx.switchToHttp().getRequest().apiKeyPayload = { projectId: 'proj-a', role: 'anon', dbRole: 'anon' }), true) };
    jest.spyOn(svc as any, 'relay').mockImplementation(async (_req: any, r: any) => r.status(200).end('now'));
    svc.setAsyncSink({ asyncEnabled: () => false, enqueueAsync: jest.fn(), asyncStatus: jest.fn() } as any);
    const r = res();
    await svc.handle({ method: 'POST', url: '/api/functions/v1/hook', headers: { apikey: 'anon-a', prefer: 'respond-async' }, body: Buffer.from('x'), query: {} }, r, 'hook', '');
    expect(r.statusCode).toBe(200);
    const sink = { asyncEnabled: () => true, enqueueAsync: jest.fn(), asyncStatus: jest.fn() };
    svc.setAsyncSink(sink as any);
    const big = res();
    await svc.handle({ method: 'POST', url: '/api/functions/v1/hook', headers: { apikey: 'anon-a', prefer: 'respond-async' }, body: Buffer.alloc(256 * 1024 + 1), query: {} }, big, 'hook', '');
    expect(big.statusCode).toBe(413);
    expect(sink.enqueueAsync).not.toHaveBeenCalled();
    expect(runtime.invoke).not.toHaveBeenCalled();
  });

  it('status route: the key\'s project only; a public function\'s call also by the project in the URL', async () => {
    const { svc } = gw();
    const view = { id: T1, status: 'succeeded', attempts: 1, maxAttempts: 5, lastHttpStatus: 200, lastError: null, createdAt: 'x', updatedAt: 'x', nextAttemptAt: null, deliveredAt: 'x', authMode: 'key' };
    const sink = { asyncEnabled: () => true, enqueueAsync: jest.fn(), asyncStatus: jest.fn(async (p: string) => (p === 'proj-a' ? view : null)) };
    svc.setAsyncSink(sink as any);
    (svc as any).apiKeyGuard = { canActivate: async (ctx: any) => ((ctx.switchToHttp().getRequest().apiKeyPayload = { projectId: 'proj-a', role: 'anon', dbRole: 'anon' }), true) };
    const ok = res();
    await svc.asyncStatus({ method: 'GET', headers: { apikey: 'anon-a' }, query: {} }, ok, T1);
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ id: T1, status: 'succeeded' });
    expect(JSON.parse(ok.body).authMode).toBeUndefined();
    const noKey = res();
    await svc.asyncStatus({ method: 'GET', headers: { 'x-bf-project': 'proj-a' }, query: {} }, noKey, T1);
    expect(noKey.statusCode).toBe(401);
    const other = res();
    await svc.asyncStatus({ method: 'GET', headers: { 'x-bf-project': 'proj-b' }, query: {} }, other, T1);
    expect(other.statusCode).toBe(404);
    const bad = res();
    await svc.asyncStatus({ method: 'GET', headers: { apikey: 'anon-a' }, query: {} }, bad, 'not-an-id');
    expect(bad.statusCode).toBe(404);
  });
});
