const auditCreate = jest.fn();
jest.mock('@prisma/client', () => ({
  Prisma: {},
  PrismaClient: class {
    auditLog = { create: auditCreate };
  },
}));

import { BadRequestException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { of, throwError, lastValueFrom } from 'rxjs';
import { AuditLogInterceptor, redactedQuery } from './audit-log.interceptor';

function context(request: Record<string, unknown>, statusCode = 200) {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({ statusCode }),
    }),
  } as any;
}

const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  auditCreate.mockReset();
  auditCreate.mockResolvedValue({ id: 'row-1', createdAt: new Date('2026-10-20T10:00:00.000Z') });
});

describe('AuditLogInterceptor → audit sink', () => {
  const user = { sub: 'user-1', roles: ['USER'] };

  it('forwards a successful request with the row id, method, path and status', async () => {
    const sink = { enqueue: jest.fn() };
    const interceptor = new AuditLogInterceptor(sink as any);
    const ctx = context({ method: 'GET', url: '/api/projects?x=1', user, traceId: 'tr-1' }, 200);

    await lastValueFrom(interceptor.intercept(ctx, { handle: () => of({ ok: true }) }));
    await flush();

    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(sink.enqueue).toHaveBeenCalledTimes(1);
    expect(sink.enqueue.mock.calls[0][0]).toMatchObject({
      id: 'row-1',
      time: '2026-10-20T10:00:00.000Z',
      source: 'http',
      traceId: 'tr-1',
      actorUserId: 'user-1',
      actorRole: 'USER',
      action: 'GET /api/projects',
      resourceType: 'projects',
      severity: 'LOW',
      success: true,
      method: 'GET',
      path: '/api/projects',
      statusCode: 200,
      product: 'basefyio',
    });
    expect(typeof sink.enqueue.mock.calls[0][0].latencyMs).toBe('number');
  });

  it('forwards a failed request and re-throws the error', async () => {
    const sink = { enqueue: jest.fn() };
    const interceptor = new AuditLogInterceptor(sink as any);
    // The response still holds its default 200 when the error reaches the
    // interceptor; the exception filter writes the real status after it.
    const ctx = context({ method: 'DELETE', url: '/api/teams/t1', user, traceId: 'tr-2' }, 200);

    await expect(
      lastValueFrom(interceptor.intercept(ctx, { handle: () => throwError(() => new ForbiddenException('nope')) })),
    ).rejects.toThrow('nope');
    await flush();

    expect(sink.enqueue.mock.calls[0][0]).toMatchObject({
      success: false,
      severity: 'HIGH',
      action: 'DELETE /api/teams/t1',
      statusCode: 403,
    });
  });

  it.each([
    ['a 400 validation error', new BadRequestException('bad'), 400],
    ['a 404', new NotFoundException('missing'), 404],
    ['an unexpected error', new Error('boom'), 500],
    ['a plain error carrying a status', Object.assign(new Error('x'), { status: 409 }), 409],
  ])('records the real status for %s, never the default success code', async (_label, error, expected) => {
    const sink = { enqueue: jest.fn() };
    const interceptor = new AuditLogInterceptor(sink as any);
    const ctx = context({ method: 'POST', url: '/api/projects', user, traceId: 'tr-x' }, 201);

    await expect(
      lastValueFrom(interceptor.intercept(ctx, { handle: () => throwError(() => error) })),
    ).rejects.toBeDefined();
    await flush();

    expect(sink.enqueue.mock.calls[0][0].statusCode).toBe(expected);
  });

  it('still forwards when the database write fails, without a row id', async () => {
    auditCreate.mockRejectedValue(new Error('db down'));
    const sink = { enqueue: jest.fn() };
    const interceptor = new AuditLogInterceptor(sink as any);
    const ctx = context({ method: 'GET', url: '/api/x', user, traceId: 'tr-3' });

    await lastValueFrom(interceptor.intercept(ctx, { handle: () => of(1) }));
    await flush();

    expect(sink.enqueue).toHaveBeenCalledTimes(1);
    expect(sink.enqueue.mock.calls[0][0].id).toBeUndefined();
  });

  it('a sink that throws never changes the response', async () => {
    const sink = {
      enqueue: jest.fn(() => {
        throw new Error('sink exploded');
      }),
    };
    const interceptor = new AuditLogInterceptor(sink as any);
    const ctx = context({ method: 'GET', url: '/api/x', user, traceId: 'tr-4' });

    await expect(lastValueFrom(interceptor.intercept(ctx, { handle: () => of('payload') }))).resolves.toBe(
      'payload',
    );
    await flush();
    expect(sink.enqueue).toHaveBeenCalled();
  });

  it('records key-authed callers with the project as actor', async () => {
    const sink = { enqueue: jest.fn() };
    const interceptor = new AuditLogInterceptor(sink as any);
    const ctx = context({
      method: 'POST',
      url: '/api/rest/v1/todos',
      apiKeyPayload: { projectId: 'p1', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub: 'end-user' } },
      traceId: 'tr-5',
    });

    await lastValueFrom(interceptor.intercept(ctx, { handle: () => of(1) }));
    await flush();

    expect(sink.enqueue.mock.calls[0][0]).toMatchObject({
      actorUserId: 'project:p1/user:end-user',
      actorRole: 'ANON_KEY_USER',
    });
  });

  it('writes and forwards nothing for OPTIONS or anonymous requests', async () => {
    const sink = { enqueue: jest.fn() };
    const interceptor = new AuditLogInterceptor(sink as any);

    await lastValueFrom(
      interceptor.intercept(context({ method: 'OPTIONS', url: '/api/x', user, traceId: 't' }), { handle: () => of(1) }),
    );
    await lastValueFrom(
      interceptor.intercept(context({ method: 'GET', url: '/api/health', traceId: 't' }), { handle: () => of(1) }),
    );
    await flush();

    expect(auditCreate).not.toHaveBeenCalled();
    expect(sink.enqueue).not.toHaveBeenCalled();
  });

  it('works with no sink at all (the interceptor is constructed without one in tests)', async () => {
    const interceptor = new AuditLogInterceptor();
    await expect(
      lastValueFrom(interceptor.intercept(context({ method: 'GET', url: '/api/x', user, traceId: 't' }), { handle: () => of(1) })),
    ).resolves.toBe(1);
    await flush();
    expect(auditCreate).toHaveBeenCalledTimes(1);
  });
});

describe('AuditLogInterceptor → stdout logging', () => {
  const user = { sub: 'user-1', roles: ['USER'] };
  const saved = { all: process.env.AUDIT_LOG_STDOUT, slow: process.env.AUDIT_LOG_SLOW_MS };
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  let nowSpy: jest.SpyInstance;

  beforeEach(() => {
    delete process.env.AUDIT_LOG_STDOUT;
    delete process.env.AUDIT_LOG_SLOW_MS;
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    nowSpy?.mockRestore();
    logSpy.mockRestore();
    warnSpy.mockRestore();
    for (const [k, v] of [
      ['AUDIT_LOG_STDOUT', saved.all],
      ['AUDIT_LOG_SLOW_MS', saved.slow],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function run(durationMs: number, url = '/api/rest/v1/todos?email=a@b.c&token=secret') {
    const interceptor = new AuditLogInterceptor();
    const ctx = context({ method: 'GET', url, user, traceId: 't' });
    let t = 1_000_000;
    nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => t);
    const result = interceptor.intercept(ctx, {
      handle: () => {
        t += durationMs;
        return of(1);
      },
    });
    await lastValueFrom(result);
    await flush();
  }

  const lines = () => [...logSpy.mock.calls, ...warnSpy.mock.calls].map((c) => String(c[0]));

  it('writes no stdout line for a fast request by default', async () => {
    await run(20);
    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('writes exactly one warn line at the threshold, with the path and no query string', async () => {
    await run(1000);
    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toBe(
      'slow request: GET /api/rest/v1/todos — user=user-1 — 1000ms',
    );
    expect(lines().join('\n')).not.toMatch(/secret|\?/);
  });

  it('honours AUDIT_LOG_SLOW_MS', async () => {
    process.env.AUDIT_LOG_SLOW_MS = '50';
    await run(60);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it.each(['abc', '-5', ''])('falls back to 1000 ms for AUDIT_LOG_SLOW_MS=%j', async (value) => {
    process.env.AUDIT_LOG_SLOW_MS = value;
    await run(999);
    expect(warnSpy).not.toHaveBeenCalled();
    await run(1000);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('AUDIT_LOG_STDOUT=all writes one log line per request, without the query string', async () => {
    process.env.AUDIT_LOG_STDOUT = 'all';
    await run(20);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0][0]).toBe('GET /api/rest/v1/todos — user=user-1 — 20ms');
  });

  it('in all mode a slow request writes only the slow warning', async () => {
    process.env.AUDIT_LOG_STDOUT = 'all';
    await run(1500);
    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('any other AUDIT_LOG_STDOUT value keeps the default', async () => {
    process.env.AUDIT_LOG_STDOUT = 'yes';
    await run(20);
    expect(logSpy).not.toHaveBeenCalled();
  });
});

describe('AuditLogInterceptor → alerts and plain GET policy (#188)', () => {
  const user = { sub: 'user-1', roles: ['USER'] };
  const PID = '3f2c6d3e-1b1a-4c5e-9d2b-0a1b2c3d4e5f';
  const call = async (interceptor: AuditLogInterceptor, request: Record<string, unknown>, fail?: Error) => {
    const obs = fail ? throwError(() => fail) : of({});
    await lastValueFrom(interceptor.intercept(context({ user, traceId: 't', ...request }), { handle: () => obs })).catch(() => undefined);
    await flush();
  };

  it('raises a critical console alert for a permanent project deletion, and none for an ordinary write', async () => {
    const alerts = { raise: jest.fn().mockResolvedValue(undefined) };
    const interceptor = new AuditLogInterceptor(undefined, alerts as any);
    await call(interceptor, { method: 'PATCH', url: `/api/projects/${PID}` });
    expect(alerts.raise).not.toHaveBeenCalled();
    await call(interceptor, { method: 'DELETE', url: `/api/projects/${PID}/permanent` });
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'audit.project.deleted.permanent', severity: 'critical' }));
  });

  it('a refused permanent deletion is a warning alert', async () => {
    const alerts = { raise: jest.fn().mockResolvedValue(undefined) };
    const interceptor = new AuditLogInterceptor(undefined, alerts as any);
    await call(interceptor, { method: 'DELETE', url: `/api/projects/${PID}/permanent` }, new ForbiddenException());
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'audit.project.deleted.permanent.failed', severity: 'warning' }));
  });

  it('records a document purge, named by the query string, as data.document.purged', async () => {
    const interceptor = new AuditLogInterceptor();
    await call(interceptor, { method: 'DELETE', url: `/api/v1/projects/${PID}/data/orders/d1?purge=true` });
    expect(auditCreate.mock.calls[0][0].data.metadataJson.event).toBe('data.document.purged');
  });

  it('bounds successful plain GETs per actor but never failed reads or writes', async () => {
    process.env.AUDIT_GET_LOG_PER_MINUTE = '2';
    try {
      const interceptor = new AuditLogInterceptor();
      for (let i = 0; i < 5; i++) await call(interceptor, { method: 'GET', url: '/api/projects' });
      expect(auditCreate).toHaveBeenCalledTimes(2);
      await call(interceptor, { method: 'GET', url: '/api/projects' }, new NotFoundException());
      await call(interceptor, { method: 'POST', url: '/api/projects' });
      expect(auditCreate).toHaveBeenCalledTimes(4);
    } finally {
      delete process.env.AUDIT_GET_LOG_PER_MINUTE;
    }
  });
});

describe('console polling reads are not recorded; everything else still is', () => {
  const user = { sub: 'user-1', roles: ['ROOT'] };
  const PID = '3f2c6d3e-1b1a-4c5e-9d2b-0a1b2c3d4e5f';
  const call = async (request: Record<string, unknown>, fail?: Error) => {
    const interceptor = new AuditLogInterceptor();
    const obs = fail ? throwError(() => fail) : of({});
    await lastValueFrom(interceptor.intercept(context({ user, traceId: 't', ...request }), { handle: () => obs })).catch(() => undefined);
    await flush();
  };

  it.each([
    '/api/auth/profile',
    '/api/admin/console/alerts',
    '/api/admin/careers/summary',
    '/api/notifications?limit=50',
    '/api/admin/capacity/overview',
  ])('writes nothing for a successful GET %s', async (url) => {
    await call({ method: 'GET', url });
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it.each([
    '/api/auth/profile',
    '/api/admin/console/alerts',
    '/api/admin/careers/summary',
    '/api/notifications?limit=50',
    '/api/admin/capacity/overview',
  ])('still records a failed GET %s', async (url) => {
    await call({ method: 'GET', url }, new ForbiddenException());
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(auditCreate.mock.calls[0][0].data).toMatchObject({ success: false });
  });

  it.each([
    ['GET', '/api/observability/audit-logs'],
    ['GET', '/api/account/api-tokens'],
    ['GET', '/api/admin/console/auth-users'],
    ['GET', `/api/projects/${PID}/api-keys`],
    ['GET', '/api/admin/careers/applications'],
    ['PUT', '/api/auth/profile'],
    ['POST', '/api/notifications/read-all'],
    ['DELETE', '/api/notifications'],
    ['POST', '/api/admin/console/alerts/acknowledge-all'],
    ['PATCH', `/api/projects/${PID}`],
  ])('still records %s %s', async (method, url) => {
    await call({ method, url });
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(auditCreate.mock.calls[0][0].data).toMatchObject({ action: `${method} ${url.split('?')[0]}`, success: true });
  });
});

describe('credentials in the query string never reach the audit log (#15)', () => {
  const user = { sub: 'user-1', roles: ['USER'] };

  it('redacts access_token, token, apikey and friends, keeping other parameters', () => {
    expect(redactedQuery('/api/realtime/stream?channels=team%3A1&access_token=eyJ.a.b')).toBe(
      'channels=team%3A1&access_token=[redacted]',
    );
    expect(redactedQuery('/x?token=abc&apikey=k&API_KEY=k2&refresh_token=r&ticket=t&purge=true')).toBe(
      'token=[redacted]&apikey=[redacted]&API_KEY=[redacted]&refresh_token=[redacted]&ticket=[redacted]&purge=true',
    );
    expect(redactedQuery('/x?access%5Ftoken=s')).toBe('access%5Ftoken=[redacted]');
  });

  it('returns undefined without a query and leaves a query with no secret unchanged', () => {
    expect(redactedQuery('/api/projects')).toBeUndefined();
    expect(redactedQuery('/api/projects?page=2&q=a+b')).toBe('page=2&q=a+b');
  });

  it('hands only the redacted query on, for successful and failed requests, and stores no secret', async () => {
    const interceptor = new AuditLogInterceptor();
    const persist = jest.spyOn(interceptor as any, 'persistAudit');
    const url = '/api/projects/p1/export/jobs/j1/events?token=secret-jwt';
    await lastValueFrom(interceptor.intercept(context({ user, method: 'POST', url }), { handle: () => of({}) }));
    await flush();
    await lastValueFrom(
      interceptor.intercept(context({ user, method: 'POST', url }), { handle: () => throwError(() => new BadRequestException()) }),
    ).catch(() => undefined);
    await flush();
    expect(persist).toHaveBeenCalledTimes(2);
    for (const [input] of persist.mock.calls as any[]) {
      expect(input.metadataJson.query).toBe('token=[redacted]');
    }
    expect(auditCreate).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(auditCreate.mock.calls)).not.toContain('secret-jwt');
  });
});
