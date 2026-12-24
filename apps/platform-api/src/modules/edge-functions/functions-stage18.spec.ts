/**
 * Stage 16 (cron parts) and Stage 18: schedule time zone, retries and run now; log filters and the live-tail cursor;
 * per-function metrics; alerts (error rate, failed schedules, quota) by mail and signed webhook.
 * The SQL itself runs against Postgres in functions-stage18.pg.spec.ts.
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHmac, randomBytes } from 'crypto';
import { resetFieldCryptoKeyCacheForTests, decryptRequired } from '../../common/crypto/field-crypto';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { fakePrisma, gateDeps } from './edge-functions.fakespec';
import { PLAN_FUNCTION_LIMITS } from './function-limits';
import {
  FunctionSchedulesService,
  MAX_SCHEDULE_RETRIES,
  isRetryable,
  nextRun,
  parseRetries,
  parseTimezone,
  retryDelayMs,
  shortestIntervalMinutes,
} from './function-schedules.service';
import { FunctionInvocationsService, escapeLike, parseLogFilters, parseMetricsRange, METRICS_RANGES } from './function-invocations.service';
import {
  DEFAULT_ALERT_SETTINGS,
  FunctionAlertsService,
  checkWebhookUrl,
  errorRateDecision,
  parseAlertEmails,
  signAlert,
  TESTS_PER_USER_HOUR,
} from './function-alerts.service';
import { FunctionsInsightsService } from './functions-insights.service';
import { FunctionAlertsController } from './function-alerts.controller';
import { FunctionSchedulesController } from './function-schedules.controller';
import { FunctionsInsightsController } from './functions-insights.controller';

jest.mock('../flows/flow-url-guard', () => ({
  resolveSafeUrl: jest.fn(async (url: string) => {
    if (new URL(url).hostname.endsWith('.internal-test')) throw new Error('url host is not allowed');
    return { address: '203.0.113.10', family: 4 };
  }),
  pinnedLookup: jest.fn(() => () => undefined),
}));
jest.mock('axios', () => ({ __esModule: true, default: { request: jest.fn(async () => ({ status: 204, data: '' })) } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const axiosRequest = (require('axios').default.request as jest.Mock);

// Reading cron expressions in a time zone takes seconds when all suites run at once.
jest.setTimeout(30_000);

const flush = () => new Promise((r) => setImmediate(r));

// ── schedules ───────────────────────────────────────────────────────────────

describe('schedule time zone and retry helpers', () => {
  it('reads a cron expression in its time zone, daylight saving included', () => {
    expect(nextRun('0 3 * * *', new Date('2026-12-15T00:00:00Z'), 'Europe/Istanbul').toISOString()).toBe('2026-12-16T00:00:00.000Z');
    // New York: 03:00 local is 08:00Z in winter, 07:00Z in summer.
    expect(nextRun('0 3 * * *', new Date('2026-01-10T00:00:00Z'), 'America/New_York').toISOString()).toBe('2026-01-10T08:00:00.000Z');
    expect(nextRun('0 3 * * *', new Date('2026-07-10T00:00:00Z'), 'America/New_York').toISOString()).toBe('2026-07-10T07:00:00.000Z');
    // UTC stays exactly what it was.
    expect(nextRun('0 3 * * *', new Date('2026-12-15T02:59:30Z'), 'UTC').toISOString()).toBe('2026-12-15T03:00:00.000Z');
    expect(shortestIntervalMinutes('*/5 * * * *', new Date(), 'Asia/Kolkata')).toBe(5);
  });

  it('validates time zones and retry counts with their codes', () => {
    expect(parseTimezone(undefined)).toBe('UTC');
    expect(parseTimezone(' Europe/Istanbul ')).toBe('Europe/Istanbul');
    for (const bad of ['Mars/Olympus', 'Europe/../etc', 'x'.repeat(65), 42, 'UTC; DROP']) {
      expect(() => parseTimezone(bad)).toThrow(BadRequestException);
      try {
        parseTimezone(bad);
      } catch (e: any) {
        expect(e.getResponse().code).toBe('INVALID_TIMEZONE');
      }
    }
    expect(parseRetries(undefined)).toBe(0);
    expect(parseRetries(MAX_SCHEDULE_RETRIES)).toBe(3);
    for (const bad of [-1, 4, 1.5, '2', null === null ? 'x' : 0]) {
      expect(() => parseRetries(bad)).toThrow(BadRequestException);
    }
  });

  it('retries 5xx, timeouts, crashes and 503 refusals, never the function\'s own 4xx or the quota', () => {
    expect(isRetryable({ status: 'error', httpStatus: 500 })).toBe(true);
    expect(isRetryable({ status: 'error', httpStatus: null })).toBe(true);
    expect(isRetryable({ status: 'timeout', httpStatus: 504 })).toBe(true);
    expect(isRetryable({ status: 'crashed', httpStatus: 502 })).toBe(true);
    expect(isRetryable({ status: 'rejected', httpStatus: 503 })).toBe(true);
    expect(isRetryable({ status: 'error', httpStatus: 404 })).toBe(false);
    expect(isRetryable({ status: 'rejected', httpStatus: 429 })).toBe(false);
    expect(isRetryable({ status: 'ok', httpStatus: 200 })).toBe(false);
    expect([0, 1, 2].map(retryDelayMs)).toEqual([60_000, 120_000, 240_000]);
  });
});

function scheduleSetup(outcomes: Array<{ status: string; httpStatus: number | null; error?: string }>) {
  const prisma = fakePrisma();
  prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hello', deletedAt: null, enabled: true, activeVersionId: 'v1', authMode: 'key' });
  const { config, flags } = gateDeps();
  const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
  const limits = { forProject: async () => PLAN_FUNCTION_LIMITS.pro };
  let hold: Promise<void> | null = null;
  const gateway = {
    invokeScheduled: jest.fn(async () => {
      if (hold) await hold;
      return outcomes.shift() ?? { status: 'ok', httpStatus: 200 };
    }),
  };
  (prisma as any).$queryRawUnsafe = jest.fn(async (_sql: string, now: Date) =>
    prisma.edgeFunctionSchedule.rows
      .filter((r: any) => r.enabled && ((r.nextRunAt && r.nextRunAt <= now) || (r.retryAt && r.retryAt <= now)))
      .map((r: any) => ({ id: r.id, projectId: r.projectId, functionId: r.functionId, cron: r.cron, timezone: r.timezone ?? 'UTC', payload: r.payload, nextRunAt: r.nextRunAt, retryAt: r.retryAt ?? null, attempt: r.attempt ?? 0, maxRetries: r.maxRetries ?? 0 })),
  );
  const alerts = { scheduleFailed: jest.fn(async () => true) };
  const svc = new FunctionSchedulesService(prisma, gates, limits as any, gateway as any, undefined, alerts as any);
  return { prisma, svc, gateway, alerts, hold: (p: Promise<void>) => (hold = p), unhold: () => (hold = null) };
}

describe('schedules: time zone, retries, run now', () => {
  it('stores the time zone and retry count, and refuses bad ones with their codes', async () => {
    const { svc } = scheduleSetup([]);
    const s = await svc.create('proj-a', 'hello', { cron: '0 3 * * *', timezone: 'Europe/Istanbul', maxRetries: 2 }, 'owner-a');
    expect(s).toMatchObject({ timezone: 'Europe/Istanbul', maxRetries: 2, attempt: 0, retryAt: null, lastError: null });
    expect(new Date(s.nextRunAt!).getUTCHours()).toBe(0);
    await expect(svc.create('proj-a', 'hello', { cron: '0 3 * * *', timezone: 'Nowhere/City' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_TIMEZONE' } });
    await expect(svc.create('proj-a', 'hello', { cron: '0 3 * * *', maxRetries: 9 }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_RETRIES' } });
    const u = await svc.update('proj-a', 'hello', s.id, { timezone: 'UTC', maxRetries: 0 }, 'owner-a');
    expect(u).toMatchObject({ timezone: 'UTC', maxRetries: 0 });
    expect(new Date(u.nextRunAt!).getUTCHours()).toBe(3);
  });

  it('a failed run is retried after 1 and 2 minutes, then alerted once when the retries are spent', async () => {
    const { prisma, svc, gateway, alerts } = scheduleSetup([
      { status: 'error', httpStatus: 500, error: 'Runtime answered 500' },
      { status: 'timeout', httpStatus: 504, error: 'too slow' },
      { status: 'crashed', httpStatus: 502, error: 'crash' },
    ]);
    const s = await svc.create('proj-a', 'hello', { cron: '0 3 * * *', maxRetries: 2 }, 'owner-a');
    const row = prisma.edgeFunctionSchedule.rows.find((r: any) => r.id === s.id);
    const t0 = new Date(row.nextRunAt.getTime() + 1000);
    expect(await svc.tick(t0)).toBe(1);
    await flush();
    expect(row).toMatchObject({ attempt: 1, lastStatus: 'error', lastError: 'Runtime answered 500' });
    expect(row.retryAt.getTime() - Date.now()).toBeGreaterThan(55_000);
    expect(alerts.scheduleFailed).not.toHaveBeenCalled();

    expect(await svc.tick(new Date(row.retryAt.getTime() - 30_000))).toBe(0); // retry not due yet
    expect(await svc.tick(new Date(row.retryAt.getTime() + 1000))).toBe(1);
    await flush();
    expect(row).toMatchObject({ attempt: 2, lastStatus: 'timeout' });
    expect(row.retryAt.getTime() - Date.now()).toBeGreaterThan(115_000);

    expect(await svc.tick(new Date(row.retryAt.getTime() + 1000))).toBe(1);
    await flush();
    expect(row).toMatchObject({ attempt: 0, retryAt: null, lastStatus: 'crashed', lastError: 'crash' });
    expect(gateway.invokeScheduled).toHaveBeenCalledTimes(3);
    expect(alerts.scheduleFailed).toHaveBeenCalledTimes(1);
    expect((alerts.scheduleFailed.mock.calls[0] as any)[0]).toMatchObject({ projectId: 'proj-a', scheduleId: s.id, status: 'crashed', attempts: 3 });
  });

  it("the function's own 4xx is not retried but alerted; a success clears the error", async () => {
    const { prisma, svc, alerts } = scheduleSetup([{ status: 'error', httpStatus: 400, error: 'Runtime answered 400' }, { status: 'ok', httpStatus: 200 }]);
    const s = await svc.create('proj-a', 'hello', { cron: '*/5 * * * *', maxRetries: 3 }, 'owner-a');
    const row = prisma.edgeFunctionSchedule.rows.find((r: any) => r.id === s.id);
    await svc.tick(new Date(row.nextRunAt.getTime() + 1000));
    await flush();
    expect(row).toMatchObject({ attempt: 0, retryAt: null, lastStatus: 'error' });
    expect(alerts.scheduleFailed).toHaveBeenCalledTimes(1);
    await svc.tick(new Date(row.nextRunAt.getTime() + 1000));
    await flush();
    expect(row).toMatchObject({ lastStatus: 'ok', lastError: null });
  });

  it('a regular slot drops a pending retry; a schedule without retries stays at most once', async () => {
    const { prisma, svc, gateway } = scheduleSetup([{ status: 'error', httpStatus: 500 }, { status: 'ok', httpStatus: 200 }]);
    const s = await svc.create('proj-a', 'hello', { cron: '* * * * *', maxRetries: 3 }, 'owner-a');
    const row = prisma.edgeFunctionSchedule.rows.find((r: any) => r.id === s.id);
    const t0 = new Date(row.nextRunAt.getTime() + 1000);
    await svc.tick(t0);
    await flush();
    expect(row.attempt).toBe(1);
    // The next minute's regular slot comes before the retry (60 s from the end of the run): it replaces it.
    row.retryAt = new Date(row.nextRunAt.getTime() + 30_000);
    await svc.tick(new Date(row.nextRunAt.getTime() + 1000));
    await flush();
    expect(row).toMatchObject({ attempt: 0, retryAt: null, lastStatus: 'ok' });
    expect(gateway.invokeScheduled).toHaveBeenCalledTimes(2);

    const once = scheduleSetup([{ status: 'error', httpStatus: 500 }]);
    const s2 = await once.svc.create('proj-a', 'hello', { cron: '*/5 * * * *' }, 'owner-a');
    const r2 = once.prisma.edgeFunctionSchedule.rows.find((r: any) => r.id === s2.id);
    await once.svc.tick(new Date(r2.nextRunAt.getTime() + 1000));
    await flush();
    expect(r2).toMatchObject({ attempt: 0, retryAt: null, lastStatus: 'error' });
    expect(once.alerts.scheduleFailed).toHaveBeenCalledTimes(1);
  });

  it('run now starts in the background, refuses a second run while one is active, and never retries or alerts', async () => {
    const { prisma, svc, gateway, alerts, hold, unhold } = scheduleSetup([{ status: 'error', httpStatus: 500, error: 'boom' }]);
    const s = await svc.create('proj-a', 'hello', { cron: '0 3 * * *', maxRetries: 3, enabled: false, payload: { job: 'x' } }, 'owner-a');
    let release!: () => void;
    hold(new Promise<void>((r) => (release = r)));
    await expect(svc.runNow('proj-a', 'hello', s.id, 'owner-a')).resolves.toEqual({ started: true, scheduleId: s.id });
    await expect(svc.runNow('proj-a', 'hello', s.id, 'owner-a')).rejects.toBeInstanceOf(ConflictException);
    unhold();
    release();
    await flush();
    await flush();
    const row = prisma.edgeFunctionSchedule.rows.find((r: any) => r.id === s.id);
    expect(gateway.invokeScheduled).toHaveBeenCalledWith('proj-a', 'fn-a', { job: 'x' });
    expect(row).toMatchObject({ lastStatus: 'error', lastError: 'boom' });
    expect(row.attempt ?? 0).toBe(0);
    expect(row.retryAt ?? null).toBeNull();
    expect(alerts.scheduleFailed).not.toHaveBeenCalled();
    // Free again once the run ended.
    await expect(svc.runNow('proj-a', 'hello', s.id, 'owner-a')).resolves.toMatchObject({ started: true });
  });

  it('run now needs the credentials permission and stays inside the project', async () => {
    const { svc } = scheduleSetup([]);
    const s = await svc.create('proj-a', 'hello', { cron: '0 3 * * *' }, 'owner-a');
    await expect(svc.runNow('proj-a', 'hello', s.id, 'member-a')).rejects.toMatchObject({ status: 403 });
    await expect(svc.runNow('proj-b', 'hello', s.id, 'owner-b')).rejects.toMatchObject({ status: 404 });
  });
});

// ── logs and metrics ────────────────────────────────────────────────────────

describe('log filters and the live-tail cursor', () => {
  it('parses level, text and after, and refuses bad values', () => {
    const f = parseLogFilters({ level: 'warn, ERROR,warn', q: '  timeout 50%  ', after: '00120' }, Date.parse('2026-12-17T10:00:00Z'));
    expect(f).toMatchObject({ levels: ['warn', 'error'], text: 'timeout 50%', after: '120', limit: 200 });
    expect(parseLogFilters({ level: 'debug,info,log,warn,error' }).levels).toBeNull();
    expect(() => parseLogFilters({ level: 'fatal' })).toThrow(BadRequestException);
    expect(() => parseLogFilters({ q: 'x'.repeat(201) })).toThrow(BadRequestException);
    expect(() => parseLogFilters({ after: '12a' })).toThrow(BadRequestException);
    // Documented range 1 to 1,000 (QA #544): out of range or not a whole number is 400, not clamped.
    expect(parseLogFilters({ limit: '1000' }).limit).toBe(1000);
    expect(parseLogFilters({ limit: '1' }).limit).toBe(1);
    expect(parseLogFilters({ limit: '' }).limit).toBe(200);
    for (const limit of ['1001', '0', '-5', '2.5', 'abc', '99999999999', ['5', '6']]) {
      expect(() => parseLogFilters({ limit })).toThrow(BadRequestException);
    }
    expect(() => parseLogFilters({ after: '1'.repeat(20) })).toThrow(BadRequestException);
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
  });

  it('builds a bounded, parameterised query and reports the highest id as nextAfter', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const prisma: any = {
      $queryRawUnsafe: jest.fn(async (sql: string, ...params: unknown[]) => {
        calls.push({ sql, params });
        return [
          { id: 7n, ts: new Date('2026-12-17T10:00:00Z'), level: 'error', invocation_id: null, message: 'boom' },
          { id: 9n, ts: new Date('2026-12-17T10:00:01Z'), level: 'warn', invocation_id: null, message: 'slow' },
        ];
      }),
    };
    const svc = new FunctionInvocationsService(prisma, { serverEnabled: () => true } as any);
    const page = await svc.logs('proj-a', 'hello', { after: '5', level: 'warn,error', q: "it's 100%" });
    expect(page.items.map((i) => i.id)).toEqual(['7', '9']);
    expect(page.nextAfter).toBe('9');
    const { sql, params } = calls[0];
    expect(sql).toContain("ts > now() - interval '15 minutes'");
    expect(sql).toContain('id > $3::bigint');
    expect(sql).toContain('level = ANY($4::text[])');
    expect(sql).toContain('message ILIKE $5');
    expect(sql).toMatch(/ORDER BY id LIMIT \$6$/);
    expect(params).toEqual(['proj-a', 'hello', '5', ['warn', 'error'], "%it's 100\\%%", 200]);
    expect(sql).not.toContain("it's");

    prisma.$queryRawUnsafe.mockResolvedValueOnce([]);
    expect((await svc.logs('proj-a', 'hello', { after: '42' })).nextAfter).toBe('42');
    prisma.$queryRawUnsafe.mockResolvedValueOnce([]);
    const byTime = await svc.logs('proj-a', 'hello', {});
    expect(byTime.nextAfter).toBeNull();
    expect(prisma.$queryRawUnsafe.mock.calls[2][0]).toMatch(/ts > \$3::timestamptz.*ORDER BY ts, id/s);
  });

  it('metrics ranges and their buckets', () => {
    expect(parseMetricsRange(undefined)).toBe('24h');
    expect(parseMetricsRange('7d')).toBe('7d');
    expect(() => parseMetricsRange('30d')).toThrow(BadRequestException);
    for (const r of Object.values(METRICS_RANGES)) expect(r.seconds / r.bucketSeconds).toBeLessThanOrEqual(96);
  });

  it('metrics: whole buckets, a statement timeout, numbers shaped for the chart', async () => {
    const statements: string[] = [];
    const prisma: any = {
      $executeRawUnsafe: jest.fn(async (sql: string) => {
        statements.push(sql);
        return 0;
      }),
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        statements.push(sql);
        if (sql.includes('GROUP BY 1'))
          return [{ t: new Date('2026-12-17T09:00:00Z'), calls: 4, errors: 1, server_errors: 1, rejected: 0, cold_starts: 1, p50: 12.4, p95: 80.6, avg_cpu: '3.5' }];
        return [{ calls: 4, errors: 1, server_errors: 1, rejected: 0, cold_starts: 1, p50: 12.4, p95: 80.6, avg_cpu: null }];
      }),
      $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    const svc = new FunctionInvocationsService(prisma, { serverEnabled: () => true } as any);
    const m = await svc.metrics('proj-a', 'hello', '1h', new Date('2026-12-17T10:00:30Z'));
    expect(m).toMatchObject({ range: '1h', bucketSeconds: 60, from: '2026-12-17T09:01:00.000Z', to: '2026-12-17T10:01:00.000Z' });
    expect(m.totals).toEqual({ calls: 4, errors: 1, serverErrors: 1, rejected: 0, coldStarts: 1, p50Ms: 12, p95Ms: 81, avgCpuMs: null });
    expect(m.series[0]).toEqual({ t: '2026-12-17T09:00:00.000Z', calls: 4, errors: 1, rejected: 0, coldStarts: 1, p50Ms: 12, p95Ms: 81, avgCpuMs: 4 });
    expect(statements[0]).toMatch(/SET LOCAL statement_timeout/);
  });

  it('the insights route caches metrics per function and range', async () => {
    const prisma = fakePrisma();
    prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hello', deletedAt: null });
    const { config, flags } = gateDeps();
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const store = new Map<string, string>();
    const redis = { get: jest.fn(async (k: string) => store.get(k) ?? null), set: jest.fn(async (k: string, v: string) => void store.set(k, v)) };
    const invocations = { metrics: jest.fn(async () => ({ range: '24h', totals: { calls: 1 }, series: [] })) };
    const svc = new FunctionsInsightsService(prisma, gates, {} as any, invocations as any, {} as any, {} as any, undefined, redis as any);
    await svc.metrics('proj-a', 'hello', '24h', 'member-a');
    await svc.metrics('proj-a', 'hello', '24h', 'member-a');
    expect(invocations.metrics).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledWith('fn:metrics:proj-a:hello:24h', expect.any(String), 30);
    await expect(svc.metrics('proj-a', 'hello', '24h', 'owner-b')).rejects.toMatchObject({ status: 403 });
    await expect(svc.metrics('proj-a', 'nope', '24h', 'member-a')).rejects.toMatchObject({ status: 404 });
  });
});

// ── alerts ──────────────────────────────────────────────────────────────────

describe('alert helpers', () => {
  it('validates addresses, webhook URLs and signs like the payment-webhook template checks', () => {
    expect(parseAlertEmails([' Ops@Example.com ', 'ops@example.com', 'b@example.org'])).toEqual(['ops@example.com', 'b@example.org']);
    for (const bad of [['not-an-address'], 'a@b.co', ['a@b.co', 'c@d.co', 'e@f.co', 'g@h.co', 'i@j.co', 'k@l.co'], ['x@y.co, z@w.co']]) {
      expect(() => parseAlertEmails(bad)).toThrow(BadRequestException);
    }
    expect(checkWebhookUrl('https://hooks.example.com/basefyio')).toBe('https://hooks.example.com/basefyio');
    expect(checkWebhookUrl(null)).toBeNull();
    for (const bad of ['http://hooks.example.com', 'ftp://x.example.com', 'https://user:pw@x.example.com', 'not a url', 7]) {
      expect(() => checkWebhookUrl(bad)).toThrow(BadRequestException);
    }
    const secret = `whsec_${randomBytes(8).toString('hex')}`;
    const header = signAlert(secret, '{"a":1}', 1_700_000_000_000);
    expect(header).toBe(`t=1700000000,v1=${createHmac('sha256', secret).update('1700000000.{"a":1}').digest('hex')}`);
  });

  it('error rate fires at the threshold with enough calls and resolves below half of it', () => {
    const s = { thresholdPct: 10, minCalls: 20 };
    expect(errorRateDecision({ calls: 19, serverErrors: 19 }, s, false)).toBeNull();
    expect(errorRateDecision({ calls: 20, serverErrors: 2 }, s, false)).toBe('fire');
    expect(errorRateDecision({ calls: 100, serverErrors: 9 }, s, false)).toBeNull();
    expect(errorRateDecision({ calls: 100, serverErrors: 9 }, s, true)).toBeNull(); // between half and the threshold: still firing
    expect(errorRateDecision({ calls: 100, serverErrors: 4 }, s, true)).toBe('resolve');
    expect(errorRateDecision(undefined, s, true)).toBe('resolve');
  });
});

function alertSetup(opts: { windows?: Array<{ projectId: string; slug: string; calls: number; serverErrors: number }>; redis?: boolean } = {}) {
  const prisma = fakePrisma();
  prisma.project.rows[0].name = 'Shop';
  (prisma.teamMember.rows as any[]).forEach((m) => (m.user = { email: `${m.userId}@example.com` }));
  prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hello', deletedAt: null });
  const settings = new Map<string, any>();
  prisma.edgeFunctionAlertSettings = {
    findUnique: jest.fn(async ({ where }: any) => settings.get(where.projectId) ?? null),
    findMany: jest.fn(async ({ where }: any) => [...settings.values()].filter((r) => where.projectId.in.includes(r.projectId))),
    upsert: jest.fn(async ({ where, create, update }: any) => {
      const cur = settings.get(where.projectId);
      const row = { ...(cur ?? DEFAULT_ALERT_SETTINGS), ...(cur ? update : create), projectId: where.projectId, updatedAt: new Date() };
      settings.set(where.projectId, row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const row = { ...settings.get(where.projectId), ...data };
      settings.set(where.projectId, row);
      return row;
    }),
  };
  const { config, flags } = gateDeps();
  const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
  const kv = new Map<string, string>();
  const set = new Set<string>();
  const client = {
    smembers: jest.fn(async () => [...set]),
    sadd: jest.fn(async (_k: string, v: string) => void set.add(v)),
    srem: jest.fn(async (_k: string, v: string) => void set.delete(v)),
    set: jest.fn(async (k: string, v: string, ..._rest: unknown[]) => {
      if (kv.has(k)) return null;
      kv.set(k, v);
      return 'OK';
    }),
  };
  const redis = opts.redis === false ? undefined : { durable: () => ({ expire: jest.fn(async () => 1), incrby: jest.fn(async () => 1) }), getDurableClient: () => client };
  const invocations = { errorWindow: jest.fn(async () => opts.windows ?? []) };
  const sendRawHtml = jest.fn(async (..._args: any[]) => undefined);
  const email = {
    sendRawHtml,
    sendRendered: jest.fn(async (to: string, _r: unknown, render: (l: string) => { subject: string; html: string }) => {
      const m = render('en');
      return sendRawHtml(to, m.subject, m.html);
    }),
  };
  const appConfig = { get: (k: string) => (k === 'appUrl' ? 'https://app.example.com' : undefined) };
  const svc = new FunctionAlertsService(prisma, gates, invocations as any, appConfig as any, email as any, redis as any);
  return { prisma, svc, email, invocations, settings, set };
}

describe('FunctionAlertsService', () => {
  beforeEach(() => {
    process.env.DB_CRED_ENC_KEY = randomBytes(32).toString('hex');
    resetFieldCryptoKeyCacheForTests();
    axiosRequest.mockClear();
  });

  it('answers the defaults, saves changes, returns the signing secret once and keeps it encrypted', async () => {
    const { svc, settings } = alertSetup();
    expect(await svc.settings('proj-a', 'member-a')).toEqual({
      notifyOwners: true,
      emails: [],
      webhookUrl: null,
      webhookSecretSet: false,
      errorRate: { enabled: true, thresholdPct: 10, minCalls: 20 },
      failedSchedules: true,
      quota: true,
      updatedAt: null,
    });
    const saved = await svc.update('proj-a', { webhookUrl: 'https://hooks.example.com/x', emails: ['ops@example.com'], errorRate: { thresholdPct: 25 } }, 'owner-a');
    expect(saved.webhookSecret).toMatch(/^whsec_[0-9a-f]{48}$/);
    expect(saved).toMatchObject({ webhookSecretSet: true, emails: ['ops@example.com'], errorRate: { thresholdPct: 25, minCalls: 20 } });
    const row = settings.get('proj-a');
    expect(row.webhookSecretEnc).not.toContain(saved.webhookSecret);
    expect(decryptRequired(row.webhookSecretEnc)).toBe(saved.webhookSecret);
    // Same URL again: no new secret.
    expect((await svc.update('proj-a', { webhookUrl: 'https://hooks.example.com/x', quota: false }, 'owner-a')).webhookSecret).toBeUndefined();
    const rotated = await svc.rotateSecret('proj-a', 'owner-a');
    expect(rotated.webhookSecret).not.toBe(saved.webhookSecret);
    // Clearing the URL drops the secret.
    expect(await svc.update('proj-a', { webhookUrl: null }, 'owner-a')).toMatchObject({ webhookUrl: null, webhookSecretSet: false });
  });

  it('says that it is the signing secret a server without a key cannot store', async () => {
    const { svc, settings } = alertSetup();
    delete process.env.DB_CRED_ENC_KEY;
    resetFieldCryptoKeyCacheForTests();
    const err: any = await svc.update('proj-a', { webhookUrl: 'https://hooks.example.com/x' }, 'owner-a').catch((e) => e);
    expect(err.getResponse()).toMatchObject({ statusCode: 503, code: 'FUNCTION_SECRETS_ENCRYPTION_UNAVAILABLE', details: { secret: 'signing' } });
    expect(settings.size).toBe(0);
  });

  it('refuses bad input, private webhook hosts, readers and other teams', async () => {
    const { svc } = alertSetup();
    await expect(svc.update('proj-a', { webhookUrl: 'https://hooks.internal-test/x' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_WEBHOOK_URL' } });
    await expect(svc.update('proj-a', { errorRate: { thresholdPct: 0 } }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_THRESHOLD' } });
    await expect(svc.update('proj-a', { emails: ['nope'] }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_EMAIL' } });
    await expect(svc.update('proj-a', { quota: 'yes' }, 'owner-a')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('proj-a', { quota: false }, 'member-a')).rejects.toMatchObject({ status: 403 });
    await expect(svc.settings('proj-a', 'owner-b')).rejects.toMatchObject({ status: 403 });
    await expect(svc.rotateSecret('proj-a', 'owner-a')).rejects.toMatchObject({ response: { code: 'NO_WEBHOOK' } });
  });

  it('error rate: one alert when a function crosses the threshold, none while it stays there, one when it recovers', async () => {
    const windows = [{ projectId: 'proj-a', slug: 'hello', calls: 40, serverErrors: 10 }];
    const { svc, email, invocations, set } = alertSetup({ windows });
    expect(await svc.checkErrorRates()).toEqual({ fired: 1, resolved: 0 });
    expect(email.sendRawHtml).toHaveBeenCalledTimes(1);
    expect((email.sendRawHtml.mock.calls[0] as any)[0]).toBe('owner-a@example.com');
    expect((email.sendRawHtml.mock.calls[0] as any)[1]).toBe('[Shop] Function hello is failing: 25% errors');
    expect((email.sendRawHtml.mock.calls[0] as any)[2]).toContain('https://app.example.com/dashboard/projects/proj-a/functions/hello');
    expect(set.has('proj-a|hello')).toBe(true);
    expect(await svc.checkErrorRates()).toEqual({ fired: 0, resolved: 0 });
    invocations.errorWindow.mockResolvedValueOnce([]);
    expect(await svc.checkErrorRates()).toEqual({ fired: 0, resolved: 1 });
    expect(email.sendRawHtml).toHaveBeenCalledTimes(2);
    expect((email.sendRawHtml.mock.calls[1] as any)[1]).toBe('[Shop] Function hello recovered');
    expect(set.size).toBe(0);
  });

  it('error rate respects the project settings and stays quiet without Redis or with the server switch off', async () => {
    const windows = [{ projectId: 'proj-a', slug: 'hello', calls: 40, serverErrors: 10 }];
    const a = alertSetup({ windows });
    await a.svc.update('proj-a', { errorRate: { enabled: false } }, 'owner-a');
    expect(await a.svc.checkErrorRates()).toEqual({ fired: 0, resolved: 0 });
    const b = alertSetup({ windows });
    await b.svc.update('proj-a', { errorRate: { thresholdPct: 50 } }, 'owner-a');
    expect(await b.svc.checkErrorRates()).toEqual({ fired: 0, resolved: 0 });
    const c = alertSetup({ windows, redis: false });
    expect(await c.svc.checkErrorRates()).toEqual({ fired: 0, resolved: 0 });
    expect(c.invocations.errorWindow).not.toHaveBeenCalled();
  });

  it('sends a signed webhook the payment-webhook template would accept, to extra addresses as well', async () => {
    const { svc, email } = alertSetup({ windows: [{ projectId: 'proj-a', slug: 'hello', calls: 20, serverErrors: 20 }] });
    const { webhookSecret } = await svc.update('proj-a', { webhookUrl: 'https://hooks.example.com/x', emails: ['ops@example.com'], notifyOwners: false }, 'owner-a');
    await svc.checkErrorRates();
    expect(email.sendRawHtml.mock.calls.map((c: any) => c[0])).toEqual(['ops@example.com']);
    expect(axiosRequest).toHaveBeenCalledTimes(1);
    const req = axiosRequest.mock.calls[0][0];
    expect(req).toMatchObject({ method: 'POST', url: 'https://hooks.example.com/x', maxRedirects: 0, proxy: false });
    const body = JSON.parse(req.data);
    expect(body).toMatchObject({ type: 'function.error_rate', project: { id: 'proj-a', name: 'Shop' }, function: 'hello', details: { calls: 20, serverErrors: 20 } });
    const [t, v1] = String(req.headers['x-basefyio-signature']).split(',').map((p: string) => p.split('=')[1]);
    expect(v1).toBe(createHmac('sha256', webhookSecret!).update(`${t}.${req.data}`).digest('hex'));
  });

  it('a failed schedule alerts once an hour per schedule, and not when switched off', async () => {
    const { svc, email, prisma } = alertSetup();
    prisma.edgeFunctionSchedule.rows.push({ id: 's1', projectId: 'proj-a', functionId: 'fn-a', cron: '0 3 * * *', timezone: 'Europe/Istanbul' });
    const e = { projectId: 'proj-a', functionId: 'fn-a', scheduleId: 's1', status: 'error', httpStatus: 500, error: 'Runtime answered 500', attempts: 3 };
    expect(await svc.scheduleFailed(e)).toBe(true);
    expect(await svc.scheduleFailed(e)).toBe(false);
    expect(email.sendRawHtml).toHaveBeenCalledTimes(1);
    expect((email.sendRawHtml.mock.calls[0] as any)[2]).toContain('0 3 * * * (Europe/Istanbul)');
    await svc.update('proj-a', { failedSchedules: false }, 'owner-a');
    expect(await svc.scheduleFailed({ ...e, scheduleId: 's2' })).toBe(false);
  });

  it('quota goes to the extra addresses and the webhook only (the owners have their own mail)', async () => {
    const { svc, email } = alertSetup();
    expect(await svc.quota('proj-a', 80, 80_000, 100_000)).toBe(0);
    await svc.update('proj-a', { emails: ['ops@example.com'], webhookUrl: 'https://hooks.example.com/x' }, 'owner-a');
    expect(await svc.quota('proj-a', 100, 100_000, 100_000)).toBe(2);
    expect(email.sendRawHtml.mock.calls.map((c: any) => c[0])).toEqual(['ops@example.com']);
    expect(JSON.parse(axiosRequest.mock.calls[0][0].data)).toMatchObject({ type: 'function.quota', details: { threshold: 100 } });
    await svc.update('proj-a', { quota: false }, 'owner-a');
    expect(await svc.quota('proj-a', 100, 100_000, 100_000)).toBe(0);
  });

  it('an account cannot spread test alerts over many projects past its own hourly limit (SEC-1218-3)', async () => {
    const { svc } = alertSetup();
    const counts = new Map<string, number>();
    (svc as any).redis = {
      durable: () => ({
        expire: jest.fn(async () => 1),
        incrby: jest.fn(async (k: string) => {
          const n = (counts.get(k) ?? 0) + 1;
          counts.set(k, n);
          return n;
        }),
      }),
    };
    jest.spyOn(svc as any, 'open').mockResolvedValue(undefined);
    jest.spyOn(svc as any, 'deliver').mockResolvedValue({ emails: 0, webhook: null });
    for (let i = 0; i < TESTS_PER_USER_HOUR; i++) await svc.test(`proj-${i}`, 'owner-a');
    await expect(svc.test('proj-new', 'owner-a')).rejects.toMatchObject({ response: expect.objectContaining({ code: 'TOO_MANY_TESTS' }) });
    await expect(svc.test('proj-new', 'owner-b')).resolves.toBeDefined();
  });

  it('a test alert reports what was delivered', async () => {
    const { svc } = alertSetup();
    await svc.update('proj-a', { webhookUrl: 'https://hooks.example.com/x' }, 'owner-a');
    expect(await svc.test('proj-a', 'owner-a')).toEqual({ emails: 1, webhook: { status: 204, error: null } });
  });
});

describe('routes and scopes', () => {
  const scopes = (cls: any, method: string) => Reflect.getMetadata('required_scopes', cls.prototype[method]);
  it('reading needs functions:read; changing alerts functions:write; run now the deploy scopes', () => {
    expect(scopes(FunctionAlertsController, 'get')).toEqual(['functions:read']);
    expect(scopes(FunctionAlertsController, 'update')).toEqual(['functions:write']);
    expect(scopes(FunctionAlertsController, 'test')).toEqual(['functions:write']);
    expect(scopes(FunctionSchedulesController, 'run')).toEqual(['functions:write', 'secrets:write']);
    expect(scopes(FunctionsInsightsController, 'metrics')).toEqual(['functions:read']);
    expect(Reflect.getMetadata('path', FunctionAlertsController)).toBe('projects/:projectId/function-alerts');
    expect(Reflect.getMetadata('path', FunctionSchedulesController.prototype.run)).toBe(':id/run');
  });
});

describe('status page', () => {
  it('lists a Functions line only where Functions is switched on, and incidents can name it', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const status = require('../platform-status/platform-status.service');
    expect(status.visibleTrackedComponents({ EDGE_FUNCTIONS_ENABLED: 'true' }).map((t: any) => t.id)).toContain('functions');
    expect(status.visibleTrackedComponents({}).map((t: any) => t.id)).not.toContain('functions');
    expect(status.COMPONENT_IDS).toContain('functions');
    expect(status.COMPONENT_LABELS.functions).toBe('Functions');
  });
});
