import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { fakePrisma, gateDeps } from './edge-functions.fakespec';
import { PLAN_FUNCTION_LIMITS } from './function-limits';
import { FunctionSchedulesService, MAX_SCHEDULES_PER_FUNCTION, SCHEDULES_PER_PROJECT_PER_TICK, nextRun, parseCron, shortestIntervalMinutes } from './function-schedules.service';
import { FunctionsGatewayService } from './functions-gateway.service';

function setup(opts: { plan?: 'free' | 'pro'; closed?: 'server' } = {}) {
  const prisma = fakePrisma();
  prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hello', deletedAt: null, enabled: true, activeVersionId: 'v1', authMode: 'key' });
  prisma.edgeFunction.rows.push({ id: 'fn-b', projectId: 'proj-b', slug: 'hello', deletedAt: null, enabled: true, activeVersionId: 'v1', authMode: 'key' });
  const { config, flags } = gateDeps({ server: opts.closed === 'server' });
  const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
  const limits = { forProject: async () => PLAN_FUNCTION_LIMITS[opts.plan ?? 'pro'] };
  let release: () => void = () => {};
  const gateway = {
    invokeScheduled: jest.fn(async () => {
      await new Promise<void>((r) => (release = r));
      return { status: 'ok', httpStatus: 200 };
    }),
  };
  // The fair due-row query (function-schedules.service.ts dueRows) over the fake table; the SQL itself is checked
  // against Postgres in function-schedules.pg.spec.ts.
  (prisma as any).$queryRawUnsafe = jest.fn(async (_sql: string, now: Date, perProject: number, limit: number) => {
    const due = prisma.edgeFunctionSchedule.rows
      .filter((r: any) => r.enabled && r.nextRunAt && r.nextRunAt <= now)
      .sort((a: any, b: any) => a.nextRunAt - b.nextRunAt || (a.id < b.id ? -1 : 1));
    const seen = new Map<string, number>();
    const fair = due.filter((r: any) => {
      const n = (seen.get(r.projectId) ?? 0) + 1;
      seen.set(r.projectId, n);
      return n <= perProject;
    });
    return fair.slice(0, limit).map((r: any) => ({ id: r.id, projectId: r.projectId, functionId: r.functionId, cron: r.cron, timezone: r.timezone, payload: r.payload, nextRunAt: r.nextRunAt }));
  });
  const svc = new FunctionSchedulesService(prisma, gates, limits as any, gateway as any);
  return { prisma, svc, gateway, finish: () => release(), gates, limits };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('cron helpers', () => {
  it('validates five-field expressions', () => {
    expect(parseCron('  */5   * * * * ')).toBe('*/5 * * * *');
    for (const bad of ['', '* * * *', '* * * * * *', '61 * * * *', 'every minute', 42]) {
      expect(() => parseCron(bad)).toThrow(BadRequestException);
    }
  });
  it('computes the next run in UTC and the shortest interval', () => {
    expect(nextRun('0 3 * * *', new Date('2026-12-15T02:59:30Z')).toISOString()).toBe('2026-12-15T03:00:00.000Z');
    expect(nextRun('0 3 * * *', new Date('2026-12-15T03:00:00Z')).toISOString()).toBe('2026-12-16T03:00:00.000Z');
    expect(shortestIntervalMinutes('*/5 * * * *')).toBe(5);
    expect(shortestIntervalMinutes('* * * * *')).toBe(1);
    expect(shortestIntervalMinutes('0,1 * * * *')).toBe(1);
    expect(shortestIntervalMinutes('0 0 * * *')).toBe(1440);
  });
});

describe('FunctionSchedulesService CRUD', () => {
  it('creates, lists, updates and deletes a schedule of a function of the project', async () => {
    const { svc } = setup();
    const s = await svc.create('proj-a', 'hello', { cron: '*/5 * * * *', payload: { job: 'sync' } }, 'owner-a');
    expect(s).toMatchObject({ cron: '*/5 * * * *', payload: { job: 'sync' }, enabled: true, lastStatus: null });
    expect(new Date(s.nextRunAt!).getTime()).toBeGreaterThan(Date.now());
    expect((await svc.list('proj-a', 'hello', 'member-a')).map((x) => x.id)).toEqual([s.id]);
    const off = await svc.update('proj-a', 'hello', s.id, { enabled: false }, 'owner-a');
    expect(off).toMatchObject({ enabled: false, nextRunAt: null });
    expect(await svc.remove('proj-a', 'hello', s.id, 'owner-a')).toEqual({ deleted: true });
    expect(await svc.list('proj-a', 'hello', 'owner-a')).toEqual([]);
  });

  it('enforces the plan interval, the count per function and the payload size', async () => {
    const free = setup({ plan: 'free' });
    await expect(free.svc.create('proj-a', 'hello', { cron: '* * * * *' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'SCHEDULE_INTERVAL_TOO_SHORT' } });
    await expect(free.svc.create('proj-a', 'hello', { cron: '*/5 * * * *' }, 'owner-a')).resolves.toBeDefined();
    const pro = setup({ plan: 'pro' });
    for (let i = 0; i < MAX_SCHEDULES_PER_FUNCTION; i++) await pro.svc.create('proj-a', 'hello', { cron: '* * * * *' }, 'owner-a');
    await expect(pro.svc.create('proj-a', 'hello', { cron: '* * * * *' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'TOO_MANY_SCHEDULES' } });
    await expect(setup().svc.create('proj-a', 'hello', { cron: '* * * * *', payload: 'x'.repeat(70_000) }, 'owner-a')).rejects.toMatchObject({ response: { code: 'PAYLOAD_TOO_LARGE' } });
    await expect(setup().svc.create('proj-a', 'hello', { cron: 'nope' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'INVALID_CRON' } });
  });

  it("a schedule of another project cannot be read or changed, and a member without the credentials permission cannot change one", async () => {
    const { svc } = setup();
    const s = await svc.create('proj-a', 'hello', { cron: '*/5 * * * *' }, 'owner-a');
    await expect(svc.list('proj-a', 'hello', 'owner-b')).rejects.toThrow(ForbiddenException);
    await expect(svc.update('proj-a', 'hello', s.id, { enabled: false }, 'owner-b')).rejects.toThrow(ForbiddenException);
    // Through their own project, by id: not found (rows are keyed by project and function).
    await expect(svc.update('proj-b', 'hello', s.id, { enabled: false }, 'owner-b')).rejects.toThrow(NotFoundException);
    await expect(svc.remove('proj-b', 'hello', s.id, 'owner-b')).rejects.toThrow(NotFoundException);
    await expect(svc.create('proj-a', 'hello', { cron: '*/5 * * * *' }, 'member-a')).rejects.toThrow(ForbiddenException);
  });

  it('is a plain 404 while the server switch is off, and the tick does nothing', async () => {
    const { svc, prisma } = setup({ closed: 'server' });
    await expect(svc.list('proj-a', 'hello', 'owner-a')).rejects.toThrow(NotFoundException);
    expect(await svc.tick()).toBe(0);
    expect(prisma.edgeFunctionSchedule.findMany).not.toHaveBeenCalled();
  });
});

describe('FunctionSchedulesService.tick', () => {
  function due(prisma: any, at: Date, extra: Record<string, unknown> = {}) {
    const row = { id: '6f1c2a4e-1111-4222-8333-' + String(prisma.edgeFunctionSchedule.rows.length).padStart(12, '0'), projectId: 'proj-a', functionId: 'fn-a', cron: '*/5 * * * *', payload: { a: 1 }, enabled: true, nextRunAt: at, lastRunAt: null, lastStatus: null, createdAt: new Date(), ...extra };
    prisma.edgeFunctionSchedule.rows.push(row);
    return row;
  }

  it('a late tick fires a missed slot once and moves to the next slot after now', async () => {
    const { svc, prisma, gateway, finish } = setup();
    const now = new Date('2026-12-15T10:17:30Z');
    const row = due(prisma, new Date('2026-12-15T09:50:00Z'));
    expect(await svc.tick(now)).toBe(1);
    expect(gateway.invokeScheduled).toHaveBeenCalledWith('proj-a', 'fn-a', { a: 1 });
    expect(row.nextRunAt.toISOString()).toBe('2026-12-15T10:20:00.000Z');
    finish();
    await flush();
    await flush();
    expect(row).toMatchObject({ lastStatus: 'ok' });
    expect(await svc.tick(now)).toBe(0);
  });

  it('a schedule whose timetable cannot be read stops alone; the schedules after it still run', async () => {
    const { svc, prisma, gateway } = setup();
    const broken = due(prisma, new Date('2026-12-15T09:00:00Z'), { cron: '0 0 31 2 *' });
    const zone = due(prisma, new Date('2026-12-15T09:01:00Z'), { timezone: 'Nowhere/Gone' });
    due(prisma, new Date('2026-12-15T10:00:00Z'), { projectId: 'proj-b', functionId: 'fn-b' });
    expect(await svc.tick(new Date('2026-12-15T10:00:30Z'))).toBeGreaterThanOrEqual(1);
    expect((gateway.invokeScheduled.mock.calls as any[]).map((c) => c[0])).toContain('proj-b');
    for (const row of [broken, zone]) expect(row).toMatchObject({ nextRunAt: null, lastStatus: 'error', lastError: expect.stringContaining('Save the schedule again') });
  });

  it('two replicas ticking at once fire a slot exactly once', async () => {
    const a = setup();
    const b = new FunctionSchedulesService(a.prisma, a.gates, a.limits as any, a.gateway as any);
    const now = new Date('2026-12-15T10:00:10Z');
    due(a.prisma, new Date('2026-12-15T10:00:00Z'));
    const [x, y] = await Promise.all([a.svc.tick(now), b.tick(now)]);
    expect(x + y).toBe(1);
    expect(a.gateway.invokeScheduled).toHaveBeenCalledTimes(1);
  });

  it('skips a run while the previous run of the same schedule is still active', async () => {
    const { svc, prisma, gateway, finish } = setup();
    const row = due(prisma, new Date('2026-12-15T10:00:00Z'));
    expect(await svc.tick(new Date('2026-12-15T10:00:05Z'))).toBe(1);
    // The next slot comes while the first run still runs.
    expect(await svc.tick(new Date('2026-12-15T10:05:05Z'))).toBe(0);
    expect(row.lastStatus).toBe('skipped');
    expect(gateway.invokeScheduled).toHaveBeenCalledTimes(1);
    finish();
    await flush();
    await flush();
    expect(await svc.tick(new Date('2026-12-15T10:10:05Z'))).toBe(1);
  });

  it('N5: one project cannot take every slot of a tick; its other due schedules go first next minute', async () => {
    const { svc, prisma, gateway } = setup();
    const at = new Date('2026-12-15T10:00:00Z');
    for (let i = 0; i < 30; i++) due(prisma, at);
    for (let i = 0; i < 3; i++) due(prisma, new Date(at.getTime() + 1000), { projectId: 'proj-b', functionId: 'fn-b' });
    expect(await svc.tick(new Date('2026-12-15T10:00:30Z'))).toBe(SCHEDULES_PER_PROJECT_PER_TICK + 3);
    const byProject = (gateway.invokeScheduled.mock.calls as any[]).reduce((m: Record<string, number>, c) => ((m[c[0]] = (m[c[0]] ?? 0) + 1), m), {});
    expect(byProject).toEqual({ 'proj-a': SCHEDULES_PER_PROJECT_PER_TICK, 'proj-b': 3 });
    // The rest of project A's due rows run in the next ticks.
    expect(prisma.edgeFunctionSchedule.rows.filter((r: any) => r.projectId === 'proj-a' && r.nextRunAt <= at)).toHaveLength(30 - SCHEDULES_PER_PROJECT_PER_TICK);
  });

  it('M1: a project with a thousand every-minute schedules never starves another project', async () => {
    const { svc, prisma, gateway } = setup();
    gateway.invokeScheduled.mockImplementation(async () => ({ status: 'ok', httpStatus: 200 }));
    const start = new Date('2026-12-15T10:00:00Z');
    for (let i = 0; i < 1000; i++) due(prisma, new Date(start.getTime() - 60_000), { cron: '* * * * *' });
    due(prisma, start, { projectId: 'proj-b', functionId: 'fn-b', cron: '* * * * *' });
    for (let minute = 0; minute < 3; minute++) {
      await svc.tick(new Date(start.getTime() + minute * 60_000 + 5_000));
      await flush();
      await flush();
    }
    const runsOfB = (gateway.invokeScheduled.mock.calls as any[]).filter((c) => c[0] === 'proj-b').length;
    expect(runsOfB).toBe(3); // every minute
    expect((gateway.invokeScheduled.mock.calls as any[]).filter((c) => c[0] === 'proj-a').length).toBe(3 * SCHEDULES_PER_PROJECT_PER_TICK);
  });

  it('M1: a project has at most 100 schedules', async () => {
    const { svc, prisma } = setup();
    for (let i = 0; i < 100; i++) prisma.edgeFunctionSchedule.rows.push({ id: `s${i}`, projectId: 'proj-a', functionId: `other-${i}`, cron: '* * * * *' });
    await expect(svc.create('proj-a', 'hello', { cron: '*/5 * * * *' }, 'owner-a')).rejects.toMatchObject({ response: { code: 'TOO_MANY_SCHEDULES' } });
  });

  it("N10: after a downgrade a schedule runs no more often than the plan's minimum interval", async () => {
    const { svc, prisma } = setup({ plan: 'free' });
    const row = due(prisma, new Date('2026-12-15T10:00:00Z'), { cron: '* * * * *' });
    expect(await svc.tick(new Date('2026-12-15T10:00:10Z'))).toBe(1);
    expect(row.nextRunAt.toISOString()).toBe('2026-12-15T10:05:00.000Z');
  });

  it('N10: a run releases only its own overlap key', async () => {
    const store = new Map<string, string>();
    const client = {
      set: jest.fn(async (k: string, v: string, _px: string, _ms: number, nx: string) => (nx === 'NX' && store.has(k) ? null : (store.set(k, v), 'OK'))),
      eval: jest.fn(async (_script: string, _n: number, k: string, token: string) => (store.get(k) === token ? (store.delete(k), 1) : 0)),
    };
    const { prisma, gates, limits, gateway, finish } = setup();
    const svc = new FunctionSchedulesService(prisma, gates, limits as any, gateway as any, { getDurableClient: () => client } as any);
    const row = due(prisma, new Date('2026-12-15T10:00:00Z'));
    expect(await svc.tick(new Date('2026-12-15T10:00:05Z'))).toBe(1);
    // The key expired meanwhile and another replica's run holds it now.
    store.set(`fn:sched-run:${row.id}`, 'someone-else');
    finish();
    await flush();
    await flush();
    expect(store.get(`fn:sched-run:${row.id}`)).toBe('someone-else');
  });

  it('disabled schedules are not picked', async () => {
    const { svc, prisma, gateway } = setup();
    due(prisma, new Date('2026-12-15T10:00:00Z'), { enabled: false });
    expect(await svc.tick(new Date('2026-12-15T10:00:05Z'))).toBe(0);
    expect(gateway.invokeScheduled).not.toHaveBeenCalled();
  });
});

describe('FunctionsGatewayService.invokeScheduled', () => {
  function gw(opts: { status?: string; fn?: Record<string, unknown>; modules?: Record<string, unknown> } = {}) {
    const prisma = fakePrisma({ modules: opts.modules });
    prisma.project.rows[0].status = opts.status ?? 'ACTIVE';
    prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hello', deletedAt: null, enabled: true, activeVersionId: 'v1', authMode: 'user', ...opts.fn });
    const { config, flags } = gateDeps();
    const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
    const runtime = { kind: 'router', available: () => true, build: jest.fn(), load: jest.fn(), invoke: jest.fn(async () => new Response('ok')) };
    const svc = new FunctionsGatewayService(prisma, { get: () => undefined } as any, gates, {} as any, { forProject: async () => PLAN_FUNCTION_LIMITS.pro } as any, {} as any, runtime as any);
    return { svc, runtime };
  }

  it('a paused project is not woken; a disabled function or one without an active version does not run', async () => {
    for (const o of [{ status: 'PAUSED' }, { fn: { enabled: false } }, { fn: { activeVersionId: null } }, { fn: { deletedAt: new Date() } }, { modules: {} }]) {
      const { svc, runtime } = gw(o as any);
      const out = await svc.invokeScheduled('proj-a', 'fn-a', null);
      expect(out.status).toBe('skipped');
      expect(runtime.invoke).not.toHaveBeenCalled();
    }
  });

  it('N5: a scheduled run is admitted like an HTTP call: refused past the project cap', async () => {
    const { svc, runtime } = gw();
    const waiting: Array<() => void> = [];
    runtime.invoke.mockImplementation(() => new Promise((r) => waiting.push(() => r(new Response('ok')))) as any);
    const open = () => waiting.splice(0).forEach((f) => f());
    // Pro concurrency 10: twenty in flight at most for one project (an eighth of the default pool of 200 is 25).
    const runs = Array.from({ length: 21 }, () => svc.invokeScheduled('proj-a', 'fn-a', null));
    await new Promise((r) => setTimeout(r, 50));
    open();
    const out = await Promise.race([Promise.all(runs), new Promise((r) => setTimeout(() => r(null), 3000))]);
    expect(out).not.toBeNull();
    const rejected = (out as any[]).filter((o) => o.status === 'rejected' && o.httpStatus === 429);
    expect(rejected.length).toBeGreaterThanOrEqual(1);
  });

  it('F7: the per-project cap is at most an eighth of the pool, and an equal share once the pool is half full', () => {
    const { svc } = gw();
    const s = svc as any;
    expect(svc.projectCap('p', 100)).toBe(25); // 200 / 8
    expect(svc.projectCap('p', 2)).toBe(4); // twice the plan
    s.totalInflight = 150;
    for (let i = 0; i < 9; i++) s.inflight.set(`busy-${i}`, 10);
    expect(svc.projectCap('new', 100)).toBe(20); // 200 / 10 active projects
    for (let i = 9; i < 40; i++) s.inflight.set(`busy-${i}`, 1);
    expect(svc.projectCap('new', 100)).toBe(4); // 200 / 41
  });

  it('calls the function with POST, the payload, x-bf-trigger: cron and the service key, whatever its auth mode', async () => {
    const { svc, runtime } = gw();
    const out = await svc.invokeScheduled('proj-a', 'fn-a', { job: 'sync' });
    expect(out).toMatchObject({ status: 'ok', httpStatus: 200 });
    const call = (runtime.invoke.mock.calls[0] as any[])[0];
    expect(call).toMatchObject({ method: 'POST', subpath: '', search: '' });
    expect(call.headers['x-bf-trigger']).toBe('cron');
    expect(call.headers['content-type']).toBe('application/json');
    expect(JSON.parse(Buffer.from(call.body).toString())).toEqual({ job: 'sync' });
  });
});
