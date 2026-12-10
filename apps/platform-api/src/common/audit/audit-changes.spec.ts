const directCreate = jest.fn();
jest.mock('@prisma/client', () => ({
  Prisma: {},
  PrismaClient: class {
    auditLog = { create: directCreate };
  },
}));

import { lastValueFrom, of, throwError } from 'rxjs';
import { diffForAudit, redactForAudit, REDACTED } from './audit-redact';
import { matchSnapshotRule, loadSnapshot } from './audit-snapshots';
import { AuditLogInterceptor } from '../interceptors/audit-log.interceptor';
import { toAuditEvent } from './audit-event';

const P = '11111111-1111-4111-8111-111111111111';
const T = '22222222-2222-4222-8222-222222222222';
const U = '33333333-3333-4333-8333-333333333333';

describe('redactForAudit (#188)', () => {
  it('redacts secret-looking keys at any depth and keeps the rest', () => {
    const out = redactForAudit({
      name: 'shop',
      password: 'hunter2',
      smtpPass: 'x',
      nested: { googleClientSecret: 's', apiKey: 'k', serviceKey: 'k2', authorization: 'Bearer x', mode: 'owner-only' },
      empty: { refreshToken: '' },
    }) as any;
    expect(out.name).toBe('shop');
    expect(out.password).toBe(REDACTED);
    expect(out.smtpPass).toBe(REDACTED);
    expect(out.nested).toEqual({
      googleClientSecret: REDACTED,
      apiKey: REDACTED,
      serviceKey: REDACTED,
      authorization: REDACTED,
      mode: 'owner-only',
    });
    // An empty secret says nothing; it stays empty.
    expect(out.empty.refreshToken).toBe('');
  });

  it('redacts credential-looking values whatever their key', () => {
    const out = redactForAudit({
      note: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc',
      url: 'postgres://app:s3cret@db:5432/x',
      stripe: 'sk_live_abcdefghijklmnop',
      plain: 'https://example.com/a',
    }) as any;
    expect(out.note).toBe(REDACTED);
    expect(out.url).toBe(REDACTED);
    expect(out.stripe).toBe(REDACTED);
    expect(out.plain).toBe('https://example.com/a');
  });

  it('bounds strings, arrays, depth and total size', () => {
    const out = redactForAudit({ s: 'a'.repeat(1000), arr: Array.from({ length: 30 }, (_, i) => i), d: { a: { b: { c: { d: 1 } } } } }) as any;
    expect(out.s.length).toBeLessThan(300);
    expect(out.s).toContain('[1000 chars]');
    expect(out.arr).toHaveLength(21);
    expect(out.d.a.b.c).toBe('[nested]');

    const big: Record<string, string> = {};
    for (let i = 0; i < 100; i++) big[`field${i}`] = 'x'.repeat(200);
    const capped = redactForAudit(big) as any;
    expect(capped.truncated).toBe(true);
    expect(capped.bytes).toBeGreaterThan(4096);
    expect(capped.keys).toHaveLength(50);
  });

  it('returns null for nothing to record and converts bigint and dates', () => {
    expect(redactForAudit(undefined)).toBeNull();
    expect(redactForAudit({})).toBeNull();
    expect(redactForAudit({ n: BigInt(5), at: new Date('2026-12-10T00:00:00Z') })).toEqual({ n: '5', at: '2026-12-10T00:00:00.000Z' });
  });
});

describe('diffForAudit (#188)', () => {
  it('lists only the fields that changed', () => {
    expect(diffForAudit({ name: 'a', description: 'x', updatedAt: 1 }, { name: 'b', description: 'x', updatedAt: 2 })).toEqual({
      name: { from: 'a', to: 'b' },
    });
  });

  it('reports a changed secret without its value', () => {
    expect(diffForAudit({ smtpPass: 'old', allowSignup: true }, { smtpPass: 'new', allowSignup: true })).toEqual({
      smtpPass: { from: REDACTED, to: REDACTED },
    });
    expect(diffForAudit({ smtpPass: null }, { smtpPass: 'set' })).toEqual({ smtpPass: { from: null, to: REDACTED } });
  });

  it('handles creation, deletion and no change', () => {
    expect(diffForAudit(null, { role: 'ADMIN' })).toEqual({ role: { from: null, to: 'ADMIN' } });
    expect(diffForAudit({ role: 'ADMIN' }, null)).toEqual({ role: { from: 'ADMIN', to: null } });
    expect(diffForAudit({ a: [1, 2] }, { a: [1, 2] })).toBeNull();
    expect(diffForAudit(null, null)).toBeNull();
  });
});

describe('matchSnapshotRule (#188)', () => {
  it.each([
    ['PATCH', `/api/projects/${P}`, 'project'],
    ['PATCH', `/api/account/api-tokens/${T}`, 'api_token'],
    ['POST', `/api/account/api-tokens/${T}/roll`, 'api_token'],
    ['DELETE', `/api/account/api-tokens/${T}`, 'api_token'],
    ['DELETE', `/api/projects/${P}/api-keys/secret/${T}`, 'project_secret_key'],
    ['PATCH', `/api/teams/${T}/members/${U}/role`, 'team_member'],
    ['DELETE', `/api/teams/${T}/members/${U}`, 'team_member'],
    ['PATCH', `/api/teams/${T}/security`, 'team_security'],
    ['PUT', `/api/projects/${P}/storage/buckets/avatars/policy`, 'storage_bucket_policy'],
    ['DELETE', `/api/projects/${P}/storage/buckets/avatars/policy?pathPrefix=a/`, 'storage_bucket_policy'],
    ['PATCH', `/api/projects/${P}/storage/buckets/avatars`, 'storage_bucket_limits'],
    ['PUT', `/api/projects/${P}/auth/config`, 'auth_config'],
  ])('%s %s -> %s', (method, path, entity) => {
    expect(matchSnapshotRule(method, path)?.rule.entity).toBe(entity);
  });

  it.each([
    ['GET', `/api/projects/${P}`],
    ['POST', `/api/projects/${P}/sql`],
    ['PATCH', `/api/projects/not-a-uuid`],
    ['DELETE', `/api/projects/${P}`],
    ['POST', `/api/account/api-tokens`],
    ['POST', `/api/projects/${P}/storage/buckets/avatars/objects`],
  ])('%s %s has no rule', (method, path) => {
    expect(matchSnapshotRule(method, path)).toBeNull();
  });

  it('never throws and gives up on a slow read', async () => {
    const m = matchSnapshotRule('PATCH', `/api/teams/${T}/security`)!;
    const failing = { team: { findUnique: () => Promise.reject(new Error('down')) } } as any;
    await expect(loadSnapshot(failing, m)).resolves.toBeUndefined();
    const slow = { team: { findUnique: () => new Promise((r) => setTimeout(() => r({ requireMfa: true }), 200)) } } as any;
    await expect(loadSnapshot(slow, m, 20)).resolves.toBeUndefined();
    const missing = { team: { findUnique: () => Promise.resolve(null) } } as any;
    await expect(loadSnapshot(missing, m)).resolves.toBeNull();
  });
});

function context(request: Record<string, unknown>, statusCode = 200) {
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ statusCode }) }),
  } as any;
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('AuditLogInterceptor changes (#188)', () => {
  const user = { sub: 'user-1', roles: ['USER'] };
  const prevEnv = process.env.AUDIT_CHANGES;

  beforeEach(() => {
    directCreate.mockReset();
    directCreate.mockResolvedValue({ id: 'row-1', createdAt: new Date() });
    delete process.env.AUDIT_CHANGES;
  });
  afterAll(() => {
    if (prevEnv === undefined) delete process.env.AUDIT_CHANGES;
    else process.env.AUDIT_CHANGES = prevEnv;
  });

  function projectDb() {
    let state = { name: 'old', description: 'd', folderId: null, status: 'ACTIVE', storageAuthz: 'presets', supabaseCompat: false, tags: [] };
    const findUnique = jest.fn(async () => state);
    return {
      db: { project: { findUnique } },
      findUnique,
      setState: (s: Partial<typeof state>) => (state = { ...state, ...s }),
    };
  }

  it('records before, after, the diff and the redacted body for a project settings change', async () => {
    const { db, findUnique, setState } = projectDb();
    const sink = { enqueue: jest.fn() };
    const interceptor = new AuditLogInterceptor(sink as any, undefined, undefined, db as any);
    const body = { name: 'new', password: 'nope' };
    await lastValueFrom(
      interceptor.intercept(context({ method: 'PATCH', url: `/api/projects/${P}`, user, body, headers: {} }), {
        handle: () => {
          // The handler runs after the before-state was read.
          expect(findUnique).toHaveBeenCalledTimes(1);
          setState({ name: 'new' });
          return of({ ok: true });
        },
      }),
    );
    await settle();
    expect(findUnique).toHaveBeenCalledTimes(2);
    const data = directCreate.mock.calls[0][0].data;
    expect(data.beforeJson.entity).toBe('project');
    expect(data.beforeJson.state.name).toBe('old');
    expect(data.beforeJson.note).toBeUndefined();
    expect(data.afterJson.state.name).toBe('new');
    expect(data.afterJson.changes).toEqual({ name: { from: 'old', to: 'new' } });
    expect(data.afterJson.requestBody).toEqual({ name: 'new', password: REDACTED });
    expect(data.metadataJson.changes).toEqual({ name: { from: 'old', to: 'new' } });
    expect(sink.enqueue.mock.calls[0][0].changes).toEqual({ name: { from: 'old', to: 'new' } });
    expect(sink.enqueue.mock.calls[0][0].entity).toBe('project');
  });

  it('records no state on a failed request', async () => {
    const { db } = projectDb();
    const interceptor = new AuditLogInterceptor(undefined, undefined, undefined, db as any);
    await expect(
      lastValueFrom(
        interceptor.intercept(context({ method: 'PATCH', url: `/api/projects/${P}`, user, body: { name: 'x' }, headers: {} }), {
          handle: () => throwError(() => Object.assign(new Error('forbidden'), { status: 403 })),
        }),
      ),
    ).rejects.toThrow('forbidden');
    await settle();
    const data = directCreate.mock.calls[0][0].data;
    expect(data.beforeJson.note).toContain('no domain entity diff');
    expect(data.afterJson.changes).toBeUndefined();
    expect(data.afterJson.state).toBeUndefined();
    // A plain PATCH failure is not a recognised event: the body stays out.
    expect(data.afterJson.requestBody).toBeUndefined();
  });

  it('keeps old behaviour for routes without a rule: no body for plain writes', async () => {
    const db = { project: { findUnique: jest.fn() } };
    const interceptor = new AuditLogInterceptor(undefined, undefined, undefined, db as any);
    await lastValueFrom(
      interceptor.intercept(context({ method: 'POST', url: `/api/projects/${P}/sql`, user, body: { query: 'select * from customers' }, headers: {} }), {
        handle: () => of({}),
      }),
    );
    await settle();
    expect(db.project.findUnique).not.toHaveBeenCalled();
    const data = directCreate.mock.calls[0][0].data;
    expect(data.afterJson.requestBody).toBeUndefined();
    expect(data.beforeJson.note).toContain('no domain entity diff');
  });

  it('keeps the redacted body for a recognised sensitive event', async () => {
    const interceptor = new AuditLogInterceptor();
    await lastValueFrom(
      interceptor.intercept(context({ method: 'PUT', url: `/api/projects/${P}/extensions`, user, body: { name: 'vector', enabled: true }, headers: {} }), {
        handle: () => of({}),
      }),
    );
    await settle();
    expect(directCreate.mock.calls[0][0].data.afterJson.requestBody).toEqual({ name: 'vector', enabled: true });
  });

  it('AUDIT_CHANGES=off reads nothing', async () => {
    process.env.AUDIT_CHANGES = 'off';
    const { db, findUnique } = projectDb();
    const interceptor = new AuditLogInterceptor(undefined, undefined, undefined, db as any);
    await lastValueFrom(
      interceptor.intercept(context({ method: 'PATCH', url: `/api/projects/${P}`, user, body: { name: 'n' }, headers: {} }), {
        handle: () => of({}),
      }),
    );
    await settle();
    expect(findUnique).not.toHaveBeenCalled();
    expect(directCreate.mock.calls[0][0].data.afterJson.changes).toBeUndefined();
  });

  it('old forwarded events stay the same shape without changes', () => {
    const e = toAuditEvent({ source: 'http', traceId: 't', actorUserId: 'a', actorRole: 'USER', action: 'GET /x', resourceType: 'x', severity: 'LOW', success: true });
    expect('changes' in e).toBe(false);
    expect('entity' in e).toBe(false);
  });
});
