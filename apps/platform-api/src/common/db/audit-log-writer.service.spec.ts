const directCreate = jest.fn();
jest.mock('@prisma/client', () => ({
  Prisma: {},
  PrismaClient: class {
    auditLog = { create: directCreate };
  },
}));

import { lastValueFrom, of } from 'rxjs';
import { AuditLogInterceptor } from '../interceptors/audit-log.interceptor';
import { AuditLogWriterService } from './audit-log-writer.service';
import { readDbLoadConfig } from './db-load.config';

function context(request: Record<string, unknown>, statusCode = 200) {
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ statusCode }) }),
  } as any;
}

const tick = () => new Promise((r) => setImmediate(r));

function prismaMock() {
  return {
    auditLog: {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({ id: 'x' }),
    },
  };
}

beforeEach(() => {
  directCreate.mockReset();
  directCreate.mockResolvedValue({ id: 'row-1', createdAt: new Date('2026-12-07T10:00:00.000Z') });
});

describe('AuditLogWriterService', () => {
  it('is on by default and writes the interceptor rows with one createMany', async () => {
    const prisma = prismaMock();
    const writer = new AuditLogWriterService(prisma as any, readDbLoadConfig({}));
    expect(writer.enabled).toBe(true);
    const sink = { enqueue: jest.fn() };
    const interceptor = new AuditLogInterceptor(sink as any, undefined, writer);
    const user = { sub: 'user-1', roles: ['USER'] };

    for (const url of ['/api/projects', '/api/teams']) {
      await lastValueFrom(
        interceptor.intercept(context({ method: 'POST', url, user, traceId: 'tr', ip: '1.2.3.4', headers: { 'user-agent': 'ua' } }, 201), {
          handle: () => of({ ok: true }),
        }),
      );
    }
    await tick();
    expect(directCreate).not.toHaveBeenCalled();
    expect(prisma.auditLog.createMany).not.toHaveBeenCalled();

    await writer.flush();
    expect(prisma.auditLog.createMany).toHaveBeenCalledTimes(1);
    const rows = prisma.auditLog.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    // The same fields the direct insert writes, plus the id and time the defaults would set.
    expect(rows[0]).toMatchObject({
      traceId: 'tr',
      actorUserId: 'user-1',
      actorRole: 'USER',
      action: 'POST /api/projects',
      resourceType: 'projects',
      success: true,
      beforeJson: { audit: 'basefyio.http', snapshot: 'before' },
      afterJson: { audit: 'basefyio.http', snapshot: 'after', method: 'POST', path: '/api/projects', statusCode: 201, ipAddress: '1.2.3.4', userAgent: 'ua' },
      metadataJson: { method: 'POST', url: '/api/projects', statusCode: 201, ipAddress: '1.2.3.4', userAgent: 'ua' },
    });
    expect(rows[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[0].createdAt).toBeInstanceOf(Date);

    // The forwarded copy names the row that will be written.
    expect(sink.enqueue).toHaveBeenCalledTimes(2);
    expect(sink.enqueue.mock.calls[0][0].id).toBe(rows[0].id);
    await writer.onModuleDestroy();
  });

  it('AUDIT_LOG_BATCH=off: the interceptor inserts each row directly, as before', async () => {
    const prisma = prismaMock();
    const writer = new AuditLogWriterService(prisma as any, readDbLoadConfig({ AUDIT_LOG_BATCH: 'off' }));
    expect(writer.enabled).toBe(false);
    const interceptor = new AuditLogInterceptor(undefined, undefined, writer);
    await lastValueFrom(
      interceptor.intercept(context({ method: 'POST', url: '/api/projects', user: { sub: 'u', roles: [] }, traceId: 't' }), {
        handle: () => of(1),
      }),
    );
    await tick();
    expect(directCreate).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.createMany).not.toHaveBeenCalled();
    expect(writer.stats()).toBeNull();
  });

  it('drains the buffer on shutdown', async () => {
    const prisma = prismaMock();
    const writer = new AuditLogWriterService(prisma as any, readDbLoadConfig({ AUDIT_LOG_BATCH_FLUSH_MS: '60000' }));
    writer.add({ id: 'a', createdAt: new Date(), traceId: 't', actorUserId: 'u', actorRole: 'USER', action: 'GET /', resourceType: 'x', severity: 'LOW' });
    expect(prisma.auditLog.createMany).not.toHaveBeenCalled();
    await writer.onModuleDestroy();
    expect(prisma.auditLog.createMany).toHaveBeenCalledTimes(1);
    expect(writer.stats()).toMatchObject({ written: 1, buffered: 0 });
  });
});

describe('readDbLoadConfig', () => {
  it('has safe defaults and clamps the cache TTLs to the status bound', () => {
    const d = readDbLoadConfig({});
    expect(d.auditBatch).toEqual({ enabled: true, maxRows: 200, flushMs: 1000, maxBuffered: 10000 });
    expect(d.apiKeyCache).toMatchObject({ enabled: true, ttlMs: 5000, negativeTtlMs: 2000, maxEntries: 10000, broadcast: true });
    const c = readDbLoadConfig({ API_KEY_CACHE_TTL_MS: '60000', API_KEY_CACHE_NEGATIVE_TTL_MS: 'x', API_KEY_CACHE: 'off' });
    expect(c.apiKeyCache).toMatchObject({ enabled: false, ttlMs: 5000, negativeTtlMs: 2000 });
  });
});
