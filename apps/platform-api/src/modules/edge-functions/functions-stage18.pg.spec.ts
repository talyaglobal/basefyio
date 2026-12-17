/**
 * Stage 16/18 SQL against a real Postgres with the migrations applied (metrics, log filters and the tail cursor,
 * the error-rate window, due rows with retries). Runs only with FN_PG_TEST_URL set; see function-invocations.pg.spec.ts.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { FunctionInvocationsService } from './function-invocations.service';
import { FunctionSchedulesService } from './function-schedules.service';

const url = process.env.FN_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('Stage 18 queries on Postgres', () => {
  let prisma: PrismaClient;
  let svc: FunctionInvocationsService;
  const gates = { serverEnabled: () => true } as any;
  const project = `s18-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    svc = new FunctionInvocationsService(prisma as any, gates);
  });
  afterAll(async () => {
    await svc.removeProject(project);
    await prisma.$executeRawUnsafe(`DELETE FROM "edge_function_schedules" WHERE "project_id" LIKE 's18-%'`);
    await prisma.$disconnect();
  });

  const call = (at: Date, status: string, http: number, ms: number, cold: boolean | undefined, cpu?: number, slug = 'hello') =>
    svc.record({ id: randomUUID(), projectId: project, functionId: 'f', slug, versionId: 'v', status: status as any, httpStatus: http, durationMs: ms, trigger: 'http', startedAt: at, error: null, coldStart: cold }).then(async () => {
      if (cpu !== undefined) await prisma.$executeRawUnsafe(`UPDATE function_invocations SET cpu_ms = $1 WHERE project_id = $2 AND started_at = $3`, cpu, project, at);
    });

  it('metrics: buckets, percentiles without rejected calls, cold starts, CPU and server errors', async () => {
    const now = new Date();
    let n = 0;
    const m = (minAgo: number) => new Date(now.getTime() - minAgo * 60_000 + n++); // distinct times
    await call(m(5), 'ok', 200, 10, true, 4);
    await call(m(5), 'ok', 200, 20, false, 6);
    await call(m(5), 'error', 404, 30, undefined);
    await call(m(4), 'error', 500, 40, false);
    await call(m(4), 'timeout', 504, 1000, false);
    await call(m(4), 'rejected', 429, 1, undefined);
    await call(m(90), 'ok', 200, 5, false); // outside the hour
    const r = await svc.metrics(project, 'hello', '1h', now);
    expect(r.totals).toMatchObject({ calls: 6, errors: 3, serverErrors: 2, rejected: 1, coldStarts: 1, p50Ms: 30, avgCpuMs: 5 });
    expect(r.totals.p95Ms).toBeGreaterThan(700);
    expect(r.series).toHaveLength(2);
    expect(r.series.reduce((a, p) => a + p.calls, 0)).toBe(6);
    expect(new Date(r.series[0].t).getTime() % 60_000).toBe(0);
    const day = await svc.metrics(project, 'hello', '24h', now);
    expect(day.totals.calls).toBe(7);
    expect(new Date(day.series[0].t).getTime() % 900_000).toBe(0);
    // Another function's calls are not mixed in.
    await call(m(3), 'ok', 200, 1, false, undefined, 'other');
    expect((await svc.metrics(project, 'hello', '1h', now)).totals.calls).toBe(6);
  });

  it('error window per function: 5xx, timeouts and crashes over calls that reached the code', async () => {
    const w = (await svc.errorWindow(15)).filter((x) => x.projectId === project);
    expect(w.find((x) => x.slug === 'hello')).toEqual({ projectId: project, slug: 'hello', calls: 5, serverErrors: 2 });
    expect(w.find((x) => x.slug === 'other')).toMatchObject({ calls: 1, serverErrors: 0 });
  });

  it('logs: level and text filters (LIKE characters literal) and the id cursor', async () => {
    const ts = new Date();
    await svc.ingest({
      events: [
        { type: 'log', project, slug: 'hello', ts: ts.toISOString(), level: 'info', message: 'started 50% done' },
        { type: 'log', project, slug: 'hello', ts: ts.toISOString(), level: 'error', message: 'Payment FAILED for 500_x' },
        { type: 'log', project, slug: 'hello', ts: ts.toISOString(), level: 'warn', message: 'slow 5000 ms' },
      ],
    });
    const all = await svc.logs(project, 'hello', {});
    expect(all.items).toHaveLength(3);
    expect((await svc.logs(project, 'hello', { level: 'warn,error' })).items.map((i) => i.level).sort()).toEqual(['error', 'warn']);
    expect((await svc.logs(project, 'hello', { q: 'payment failed' })).items).toHaveLength(1);
    expect((await svc.logs(project, 'hello', { q: '50%' })).items.map((i) => i.message)).toEqual(['started 50% done']);
    expect((await svc.logs(project, 'hello', { q: '500_' })).items).toHaveLength(1);
    expect((await svc.logs(project, 'hello', { q: '5_0' })).items).toHaveLength(0);
    const first = all.items[0].id;
    const tail = await svc.logs(project, 'hello', { after: first });
    expect(tail.items.map((i) => i.id)).toEqual(all.items.slice(1).map((i) => i.id));
    expect(tail.nextAfter).toBe(all.items[2].id);
    // A line that arrives late (an older timestamp) is still caught by the id cursor.
    await svc.ingest({ events: [{ type: 'log', project, slug: 'hello', ts: new Date(ts.getTime() - 120_000).toISOString(), level: 'log', message: 'late line' }] });
    const late = await svc.logs(project, 'hello', { after: tail.nextAfter! });
    expect(late.items.map((i) => i.message)).toEqual(['late line']);
    expect(Number(late.nextAfter)).toBeGreaterThan(Number(tail.nextAfter));
  });

  it('due rows include retries that are due, oldest first, regular slots and retries together', async () => {
    const sched = new FunctionSchedulesService(prisma as any, gates, { forProject: async () => ({ scheduleMinMinutes: 1 }) } as any, {} as any);
    const now = new Date();
    const ago = (s: number) => new Date(now.getTime() - s * 1000);
    const later = new Date(now.getTime() + 3_600_000);
    const ins = (id: string, next: Date | null, retry: Date | null, enabled = true) =>
      prisma.$executeRawUnsafe(
        `INSERT INTO "edge_function_schedules" ("id", "project_id", "function_id", "cron", "timezone", "enabled", "next_run_at", "retry_at", "attempt", "max_retries", "updated_at")
         VALUES ($1, $2, 'f', '0 3 * * *', 'Europe/Istanbul', $3, $4, $5, 1, 2, now())`,
        id,
        `${project}-x`,
        enabled,
        next,
        retry,
      );
    const a = randomUUID(), b = randomUUID(), c = randomUUID(), e = randomUUID();
    await ins(a, later, ago(30));
    await ins(b, ago(10), null);
    await ins(c, later, later);
    await ins(e, later, ago(60), false);
    const due = (await sched.dueRows(now)).filter((r) => r.projectId === `${project}-x`);
    expect(due.map((r) => r.id)).toEqual([a, b]);
    expect(due[0]).toMatchObject({ timezone: 'Europe/Istanbul', attempt: 1, maxRetries: 2 });
    expect(due[0].retryAt).toBeInstanceOf(Date);
  });
});
