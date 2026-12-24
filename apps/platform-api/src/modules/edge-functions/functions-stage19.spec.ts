/**
 * Stage 19: plans, limits, the project switch, the Functions line of Billing / Usage, quota mails, audit, the root
 * console (suspend, top consumers, abuse signals, egress host log) and the pool-fill rule. No Stripe code is touched:
 * the owner decision O3 is a hard stop at the limit with nothing billed.
 */
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { EdgeFunctionsService } from './edge-functions.service';
import { FunctionRuntime } from './function-runtime';
import { FUNCTION_LIMITS_VERSION, FunctionLimitsService, PLAN_FUNCTION_LIMITS, SERVER_FUNCTION_CAPS, isFreeTier, limitsForPlan } from './function-limits';
import { FunctionUsageService } from './function-usage.service';
import { FunctionsPlansService } from './functions-plans.service';
import { planUsageTemplate } from '../email/templates/plan-usage.template';
import { FunctionQuotaAlertsService, functionQuotaAlertKey, functionQuotaThreshold } from './function-quota-alerts.service';
import { FunctionsRootService, egressDay } from './functions-root.service';
import { FunctionsGatewayService } from './functions-gateway.service';
import { HELLO, fakePrisma, gateDeps } from './edge-functions.fakespec';
import { signRequest, sha256Hex } from '../../common/net/fn-wire';
import { FunctionsEgressReportController } from './functions-gateway.controller';

// ── fakes ─────────────────────────────────────────────────────────────────────

/** The two JSON statements the services run on `projects.modules`, applied to the fake rows. */
function withJsonb(prisma: any) {
  prisma.$executeRawUnsafe = jest.fn(async (sql: string, ...args: unknown[]) => {
    if (/jsonb_set/.test(sql)) {
      const [key, value, id] = args as [string, string, string];
      const row = prisma.project.rows.find((r: any) => r.id === id);
      if (!row) return 0;
      row.modules = { ...(row.modules && typeof row.modules === 'object' ? row.modules : {}), [key]: JSON.parse(value) };
      return 1;
    }
    if (/- \$1::text/.test(sql)) {
      const [key, id] = args as [string, string];
      const row = prisma.project.rows.find((r: any) => r.id === id);
      if (!row) return 0;
      const next = { ...(row.modules ?? {}) };
      delete next[key];
      row.modules = next;
      return 1;
    }
    throw new Error(`unexpected SQL in test: ${sql}`);
  });
  prisma.$queryRawUnsafe = jest.fn(async () => []);
  // Prisma's JSON path filter, as the services use it: { modules: { path: [key], equals: true } }.
  const count = prisma.project.count;
  prisma.project.count = jest.fn(async (a: any = {}) => {
    const where = { ...(a.where ?? {}) };
    const json = where.modules;
    delete where.modules;
    const notId = where.id?.not;
    delete where.id;
    const teamIn = where.teamId?.in;
    delete where.teamId;
    return prisma.project.rows.filter(
      (r: any) =>
        (!json || r.modules?.[json.path[0]] === json.equals) &&
        (notId === undefined || r.id !== notId) &&
        (!teamIn || teamIn.includes(r.teamId)) &&
        (where.status?.not === undefined || r.status !== where.status.not),
    ).length;
    void count;
  });
  return prisma;
}

/** Owners' teams with their plans, for the free-account cap. */
function withOwnedTeams(prisma: any, plans: Record<string, string | null>) {
  prisma.teamMember.findMany = jest.fn(async (a: any) =>
    prisma.teamMember.rows
      .filter((m: any) => m.userId === a.where.userId && m.role === a.where.role)
      .map((m: any) => ({ teamId: m.teamId, team: { subscription: plans[m.teamId] === null ? null : { plan: { name: plans[m.teamId] ?? 'free', features: {} } } } })),
  );
  prisma.subscription.findUnique = jest.fn(async (a: any) => {
    const name = plans[a.where.teamId];
    return name === null ? null : { plan: { name: name ?? 'free', features: {}, displayName: (name ?? 'free').toUpperCase() } };
  });
  return prisma;
}

function fakeRedis() {
  const store = new Map<string, string>();
  const hashes = new Map<string, Map<string, number>>();
  const d = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    incr: jest.fn(async (k: string) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    }),
    incrby: jest.fn(async (k: string, by: number) => {
      const n = Number(store.get(k) ?? 0) + by;
      store.set(k, String(n));
      return n;
    }),
    expire: jest.fn(async () => undefined),
    mget: jest.fn(async (...ks: string[]) => ks.map((k) => store.get(k) ?? null)),
    scan: jest.fn(async (pattern: string) => {
      const re = new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      return [...store.keys()].filter((k) => re.test(k));
    }),
  };
  const client = {
    hlen: jest.fn(async (k: string) => hashes.get(k)?.size ?? 0),
    hgetall: jest.fn(async (k: string) => Object.fromEntries([...(hashes.get(k) ?? new Map()).entries()].map(([f, v]) => [f, String(v)]))),
    pipeline: () => {
      const ops: Array<() => void> = [];
      const p = {
        hincrby: (k: string, f: string, n: number) => {
          ops.push(() => {
            const h = hashes.get(k) ?? new Map<string, number>();
            h.set(f, (h.get(f) ?? 0) + n);
            hashes.set(k, h);
          });
          return p;
        },
        expire: () => p,
        exec: async () => ops.forEach((o) => o()),
      };
      return p;
    },
  };
  return { store, hashes, redis: { durable: () => d, getDurableClient: () => client } as any };
}

function gatesFor(prisma: any, flagValues: Record<string, unknown> = {}) {
  const { config } = gateDeps();
  const flags = { all: jest.fn(async () => ({ edge_functions: true, ...flagValues })), set: jest.fn(async () => ({})) };
  return { gates: new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma)), flags };
}

const auditOf = (prisma: any, action: string) => prisma.auditLog.rows.filter((r: any) => r.action === action);

// ── limits v2 and the plan matrix ─────────────────────────────────────────────

describe('Stage 19: limits table v2 and the plan matrix', () => {
  it('is version 2 with the owner-approved figures (B1 wall clock, B5 functions per project)', () => {
    expect(FUNCTION_LIMITS_VERSION).toBe(2);
    expect(PLAN_FUNCTION_LIMITS.free).toMatchObject({ wallClockMs: 30_000, functions: 10, concurrency: 2, invocationsMonth: 100_000 });
    expect(PLAN_FUNCTION_LIMITS.pro).toMatchObject({ wallClockMs: 150_000, functions: 50, concurrency: 10, invocationsMonth: 2_000_000 });
    expect(PLAN_FUNCTION_LIMITS.business).toMatchObject({ wallClockMs: 150_000, functions: 100, concurrency: 30 });
    expect(PLAN_FUNCTION_LIMITS.legacy).toEqual(PLAN_FUNCTION_LIMITS.pro);
    for (const l of Object.values(PLAN_FUNCTION_LIMITS)) {
      for (const k of Object.keys(SERVER_FUNCTION_CAPS) as Array<keyof typeof SERVER_FUNCTION_CAPS>) {
        if (k === 'scheduleMinMinutes') continue;
        expect(l[k]).toBeLessThanOrEqual(SERVER_FUNCTION_CAPS[k]);
      }
    }
  });

  it('an override never adds keys that are not limits', () => {
    const l = limitsForPlan('free', { edge_functions_limits: { functions: 20, bogus: 5 } });
    expect(l.functions).toBe(20);
    expect((l as any).bogus).toBeUndefined();
  });

  it.each([
    ['free', {}, true],
    ['FREE', {}, true],
    [null, {}, true],
    ['starter-2027', {}, true],
    ['pro', {}, false],
    ['business', {}, false],
    ['enterprise', {}, false],
    ['legacy', {}, false],
    ['acme-contract', { enterprise: true }, false],
    ['free', { edge_functions_paid_pool: true }, false],
  ])('plan %s %j draws from the free share: %s', (name, features, free) => {
    expect(isFreeTier(name as any, features)).toBe(free);
  });

  it('FunctionLimitsService: no subscription counts as Free', async () => {
    const prisma = fakePrisma();
    prisma.subscription.findUnique = jest.fn(async () => null);
    const plan = await new FunctionLimitsService(prisma).planForProject('proj-a');
    expect(plan).toEqual({ limits: PLAN_FUNCTION_LIMITS.free, freeTier: true, planName: 'free' });
  });
});

// ── the project switch ────────────────────────────────────────────────────────

describe('Stage 19: the project switch (settings) and the free-account cap', () => {
  function setup(opts: { modules?: Record<string, unknown>; plans?: Record<string, string | null>; cap?: number; flagValues?: Record<string, unknown> } = {}) {
    const prisma = withOwnedTeams(withJsonb(fakePrisma({ modules: opts.modules ?? {} })), opts.plans ?? { 'team-a': 'free', 'team-b': 'pro' });
    const { gates, flags } = gatesFor(prisma, opts.flagValues);
    const config = { get: jest.fn((k: string) => (k === 'edgeFunctions.freeProjectsPerAccount' ? opts.cap : undefined)) };
    const svc = new FunctionsPlansService(prisma, gates, config as any);
    return { prisma, svc, gates, flags };
  }

  it("names the plan the way people see it, beside its internal name", async () => {
    const { prisma, svc } = setup({ plans: { 'team-a': 'internal-pilot' } });
    const plan = { name: 'internal-pilot', displayName: 'Legacy (internal pilot)', features: { edge_functions: true } };
    prisma.subscription.findUnique = jest.fn(async () => ({ plan }));
    expect(await svc.settings('proj-a', 'owner-a')).toMatchObject({ planName: 'internal-pilot', planDisplayName: 'Legacy (internal pilot)' });
    expect(prisma.subscription.findUnique).toHaveBeenCalledWith(expect.objectContaining({ select: { plan: { select: expect.objectContaining({ displayName: true }) } } }));
    prisma.subscription.findUnique = jest.fn(async () => null);
    expect(await svc.settings('proj-a', 'owner-a')).toMatchObject({ planName: 'free', planDisplayName: 'Free' });
  });

  it('turns on and off, audits both, and reports the plan facts', async () => {
    const { prisma, svc } = setup({ plans: { 'team-a': 'pro' } });
    const on = await svc.setSwitch('proj-a', true, 'owner-a');
    expect(on).toMatchObject({ enabled: true, suspended: false, planIncluded: true, planName: 'pro', freeTier: false });
    expect(on.limits.functions).toBe(50);
    expect(prisma.project.rows[0].modules.edge_functions).toBe(true);
    const off = await svc.setSwitch('proj-a', false, 'owner-a', 'token');
    expect(off.enabled).toBe(false);
    expect(auditOf(prisma, 'functions.switch_on')).toHaveLength(1);
    expect(auditOf(prisma, 'functions.switch_off')[0].metadataJson).toMatchObject({ projectId: 'proj-a', via: 'token' });
    // No change, no second row.
    await svc.setSwitch('proj-a', false, 'owner-a');
    expect(auditOf(prisma, 'functions.switch_off')).toHaveLength(1);
  });

  it('refuses a non-boolean, a member without the credentials permission, and a closed platform (404)', async () => {
    const { svc } = setup();
    await expect(svc.setSwitch('proj-a', 'yes', 'owner-a')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.setSwitch('proj-a', true, 'member-a')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.setSwitch('proj-a', true, 'owner-b')).rejects.toBeInstanceOf(ForbiddenException);
    const prisma = withJsonb(fakePrisma({ modules: {} }));
    const { config } = gateDeps({ kill_switch: true });
    const closed = new FunctionsPlansService(prisma, new EdgeFunctionsGatesService(config as any, gateDeps({ kill_switch: true }).flags as any, prisma, new EntitlementService(prisma)));
    await expect(closed.setSwitch('proj-a', true, 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
    await expect(closed.settings('proj-a', 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses to turn on a plan this code does not know (default-deny) and a suspended project; off always works', async () => {
    const unknown = setup({ plans: { 'team-a': 'starter-2027' } });
    const e1 = await unknown.svc.setSwitch('proj-a', true, 'owner-a').catch((e) => e);
    expect(e1.getResponse().code).toBe('FUNCTIONS_PLAN_REQUIRED');

    const susp = setup({ plans: { 'team-a': 'pro' }, modules: { edge_functions: true, edge_functions_suspended: { at: 'x', by: 'root', reason: 'abuse' } } });
    const e2 = await susp.svc.setSwitch('proj-a', true, 'owner-a').catch((e) => e);
    expect(e2.getResponse().code).toBe('FUNCTIONS_SUSPENDED');
    const view = await susp.svc.setSwitch('proj-a', false, 'owner-a');
    expect(view).toMatchObject({ enabled: false, suspended: true, suspendedReason: 'abuse' });
  });

  it('pool-fill rule: one account holds at most N Functions projects across its Free teams', async () => {
    const { prisma, svc } = setup({ cap: 1, plans: { 'team-a': 'free', 'team-c': 'free', 'team-d': 'pro' } });
    // owner-a also owns a second free team with Functions on, and a Pro team (not counted).
    prisma.teamMember.rows.push({ teamId: 'team-c', userId: 'owner-a', role: 'OWNER', createdAt: new Date(0) }, { teamId: 'team-d', userId: 'owner-a', role: 'OWNER', createdAt: new Date(0) });
    prisma.project.rows.push({ id: 'proj-c', teamId: 'team-c', status: 'ACTIVE', modules: { edge_functions: true } });
    prisma.project.rows.push({ id: 'proj-d', teamId: 'team-d', status: 'ACTIVE', modules: { edge_functions: true } });
    const err = await svc.setSwitch('proj-a', true, 'owner-a').catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse().code).toBe('FUNCTIONS_FREE_PROJECT_LIMIT');
    // Turning the other one off makes room.
    prisma.project.rows.find((r: any) => r.id === 'proj-c').modules = {};
    await expect(svc.setSwitch('proj-a', true, 'owner-a')).resolves.toMatchObject({ enabled: true, freeProjects: { used: 0, cap: 1 } });
  });

  it('a paid team is never held by the free cap', async () => {
    const { prisma, svc } = setup({ cap: 0, plans: { 'team-a': 'business' } });
    await expect(svc.setSwitch('proj-a', true, 'owner-a')).resolves.toMatchObject({ enabled: true, freeTier: false });
    expect(prisma.project.rows[0].modules.edge_functions).toBe(true);
  });

  it('default on for new projects: only with the platform flag, a plan that includes it, and room under the free cap', async () => {
    expect(await setup().svc.defaultOnForNewProject('team-a')).toBe(false); // flag off (default)
    expect(await setup({ flagValues: { functions_default_on_for_new_projects: true }, plans: { 'team-b': 'pro' } }).svc.defaultOnForNewProject('team-b')).toBe(true);
    expect(await setup({ flagValues: { functions_default_on_for_new_projects: true }, plans: { 'team-b': 'starter-2027' } }).svc.defaultOnForNewProject('team-b')).toBe(false);
    const full = setup({ cap: 1, flagValues: { functions_default_on_for_new_projects: true }, plans: { 'team-a': 'free' } });
    full.prisma.project.rows[0].modules = { edge_functions: true };
    expect(await full.svc.defaultOnForNewProject('team-a')).toBe(false);
    const room = setup({ cap: 2, flagValues: { functions_default_on_for_new_projects: true }, plans: { 'team-a': null } });
    expect(await room.svc.defaultOnForNewProject('team-a')).toBe(true);
  });
});

// ── Billing / Usage line ──────────────────────────────────────────────────────

describe('Stage 19: the Functions line of Billing / Usage', () => {
  it('lists the projects with Functions on and their calls this month; members only; nothing is billed', async () => {
    const prisma = withOwnedTeams(withJsonb(fakePrisma()), { 'team-a': 'free' });
    prisma.project.rows.push({ id: 'proj-off', teamId: 'team-a', status: 'ACTIVE', modules: {}, name: 'Off', createdAt: new Date(2) });
    prisma.project.rows[0].name = 'App';
    const { gates } = gatesFor(prisma);
    const { redis, store } = fakeRedis();
    const usage = new FunctionUsageService(prisma, gates, redis);
    store.set(`fn:usage:proj-a:${new Date().toISOString().slice(0, 7).replace('-', '')}:inv`, '1234');
    const svc = new FunctionsPlansService(prisma, gates, undefined, usage);
    const out = await svc.teamUsage('team-a', 'member-a');
    expect(out).toMatchObject({ planName: 'free', billed: false, freeTier: true, limits: { invocationsMonth: 100_000 } });
    expect(out.projects).toEqual([{ projectId: 'proj-a', name: 'App', enabled: true, suspended: false, invocationsMonth: 1234, computeMsMonth: 0 }]);
    expect(out.totals.invocationsMonth).toBe(1234);
    await expect(svc.teamUsage('team-a', 'owner-b')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

// ── quota mails ───────────────────────────────────────────────────────────────

describe('Stage 19: quota mails at 80% and 100%', () => {
  function setup(used: number, plan = 'free') {
    const prisma = withOwnedTeams(fakePrisma(), { 'team-a': plan });
    prisma.project.rows[0].name = 'App';
    prisma.project.findFirst = jest.fn(async () => ({ name: 'App', teamId: 'team-a', team: { name: 'Acme' } }));
    prisma.teamMember.findMany = jest.fn(async () => [{ user: { email: 'Owner@Example.test' } }, { user: { email: 'owner@example.test' } }]);
    const { gates } = gatesFor(prisma);
    const { redis, store } = fakeRedis();
    const month = '202612';
    store.set(`fn:usage:proj-a:${month}:inv`, String(used));
    const usage = new FunctionUsageService(prisma, gates, redis);
    const email = { sendPlanUsageNotice: jest.fn(async () => ({})) };
    const svc = new FunctionQuotaAlertsService(prisma, { serverEnabled: () => true } as any, new FunctionLimitsService(prisma), usage, email as any, redis);
    return { svc, email, store, month };
  }

  it('thresholds', () => {
    expect(functionQuotaThreshold(79_999, 100_000)).toBeNull();
    expect(functionQuotaThreshold(80_000, 100_000)).toBe(80);
    expect(functionQuotaThreshold(100_000, 100_000)).toBe(100);
    expect(functionQuotaThreshold(5, 0)).toBeNull();
  });

  it('80%: one notice per owner address, once a month, through the existing plan-usage mail', async () => {
    const { svc, email, store, month } = setup(85_000);
    expect(await svc.run(new Date('2026-12-15T10:00:00Z'))).toBe(1);
    expect(email.sendPlanUsageNotice).toHaveBeenCalledTimes(1);
    expect(email.sendPlanUsageNotice).toHaveBeenCalledWith('owner@example.test', expect.objectContaining({ metric: 'function_calls', threshold: 80, limit: 100_000, current: 85_000, teamName: 'Acme / App' }));
    expect(store.get(functionQuotaAlertKey('proj-a', month, 80))).toBe('1');
    expect(await svc.run(new Date('2026-12-15T11:00:00Z'))).toBe(0);
    expect(email.sendPlanUsageNotice).toHaveBeenCalledTimes(1);
  });

  it('100%: the hard-stop notice, which also covers 80%; it says nothing is billed', async () => {
    const { svc, email, store, month } = setup(100_250);
    expect(await svc.run(new Date('2026-12-15T10:00:00Z'))).toBe(1);
    const data = (email.sendPlanUsageNotice.mock.calls[0] as any[])[1];
    expect(data).toMatchObject({ threshold: 100, metric: 'function_calls', current: 100_000 });
    const html = planUsageTemplate({ ...data, billingUrl: 'https://app.example.test/dashboard/billing' });
    expect(html).toContain('refused');
    expect(html).toContain('no overage');
    expect(store.get(functionQuotaAlertKey('proj-a', month, 80))).toBe('1');
  });

  it('below 80% or with the server switch off: nothing', async () => {
    const { svc, email } = setup(10);
    expect(await svc.run(new Date('2026-12-15T10:00:00Z'))).toBe(0);
    const off = new FunctionQuotaAlertsService({} as any, { serverEnabled: () => false } as any, {} as any, {} as any, email as any, {} as any);
    expect(await off.run()).toBe(0);
    expect(email.sendPlanUsageNotice).not.toHaveBeenCalled();
  });

  it('a notice that reached nobody is not marked, so it is tried again', async () => {
    const { svc, email, store, month } = setup(90_000);
    email.sendPlanUsageNotice.mockRejectedValueOnce(new Error('smtp down'));
    expect(await svc.run(new Date('2026-12-15T10:00:00Z'))).toBe(0);
    expect(store.get(functionQuotaAlertKey('proj-a', month, 80))).toBeUndefined();
    expect(await svc.run(new Date('2026-12-15T11:00:00Z'))).toBe(1);
  });
});

// ── audit of deploy, activate, delete ─────────────────────────────────────────

describe('Stage 19: audit rows for deploy, activate and delete', () => {
  it('writes one row each, with names and numbers only', async () => {
    const prisma = fakePrisma();
    const { gates } = gatesFor(prisma);
    const storage = {
      ensurePlatformBucket: jest.fn(async () => undefined),
      putPlatformObjectStream: jest.fn(async (_b: string, _k: string, s: any) => {
        for await (const _ of s) void _;
      }),
      removePlatformObject: jest.fn(async () => undefined),
    };
    const runtime: FunctionRuntime = {
      kind: 'router',
      available: () => true,
      build: async (r) => ({ status: 'READY', log: 'built', bundleKey: `${r.projectId}/${r.functionId}/${r.versionId}.js`, bundleSha256: 'b'.repeat(64) }),
    };
    const svc = new EdgeFunctionsService(prisma, gates, storage as any, runtime);
    await svc.deploy('proj-a', 'hello', HELLO, {}, 'owner-a');
    await svc.deploy('proj-a', 'hello', HELLO, { activate: false }, 'owner-a', 'token');
    await svc.activate('proj-a', 'hello', 2, 'owner-a');
    await svc.remove('proj-a', 'hello', 'owner-a');
    const deploys = auditOf(prisma, 'functions.deploy');
    expect(deploys).toHaveLength(2);
    expect(deploys[0]).toMatchObject({ actorUserId: 'owner-a', actorRole: 'TEAM_MEMBER', resourceType: 'edge_function', resourceId: 'proj-a', success: true });
    expect(deploys[0].metadataJson).toMatchObject({ slug: 'hello', version: 1, status: 'READY', activated: true });
    expect(deploys[1].metadataJson).toMatchObject({ version: 2, activated: false, via: 'token' });
    expect(deploys[1].actorRole).toBe('API_TOKEN');
    expect(auditOf(prisma, 'functions.activate')[0].metadataJson).toMatchObject({ slug: 'hello', version: 2 });
    expect(auditOf(prisma, 'functions.delete')[0].metadataJson).toMatchObject({ slug: 'hello', versionsRemoved: 2 });
    expect(JSON.stringify(prisma.auditLog.rows)).not.toContain('export default');
  });

  it('a failed audit write never fails the action', async () => {
    const prisma = fakePrisma();
    prisma.auditLog.create = jest.fn(async () => {
      throw new Error('audit table locked');
    });
    const { gates } = gatesFor(prisma);
    prisma.edgeFunction.rows.push({ id: 'fn-1', projectId: 'proj-a', slug: 'hello', name: 'hello', authMode: 'key', enabled: true, activeVersionId: null, deletedAt: null });
    const svc = new EdgeFunctionsService(prisma, gates, { removePlatformObject: async () => undefined } as any, { kind: 'none', available: () => false, build: async () => ({ status: 'FAILED', log: '' }) });
    await expect(svc.remove('proj-a', 'hello', 'owner-a')).resolves.toMatchObject({ deleted: true });
  });
});

// ── root console ──────────────────────────────────────────────────────────────

describe('Stage 19: root console', () => {
  function setup() {
    const prisma = withJsonb(fakePrisma());
    prisma.edgeFunction.rows.push({ id: 'fn-a', projectId: 'proj-a', slug: 'hello', deletedAt: null, enabled: true, activeVersionId: 'v1', authMode: 'public' });
    const { gates, flags } = gatesFor(prisma);
    const { redis, store } = fakeRedis();
    const usage = new FunctionUsageService(prisma, gates, redis);
    const limits = new FunctionLimitsService(prisma);
    const plans = new FunctionsPlansService(prisma, gates);
    const runtime = { kind: 'router', available: () => true, build: jest.fn(), load: jest.fn(), invoke: jest.fn(async () => new Response('ok')), unload: jest.fn(async () => undefined) };
    const root = new FunctionsRootService(prisma, gates, flags as any, usage, limits, plans, runtime as any, undefined, redis);
    return { prisma, gates, flags, root, runtime, store, redis, limits };
  }

  function fakeRes() {
    const { Writable } = require('stream');
    const chunks: Buffer[] = [];
    const headers: Record<string, string> = {};
    const res: any = new Writable({ write: (c: Buffer, _e: string, cb: () => void) => (chunks.push(Buffer.from(c)), cb()) });
    res.statusCode = 200;
    res.status = (n: number) => ((res.statusCode = n), res);
    res.setHeader = (k: string, v: string) => (headers[k.toLowerCase()] = v);
    res.flushHeaders = () => undefined;
    return { res, headers, body: () => Buffer.concat(chunks).toString('utf8') };
  }

  it('suspend: the very next call and scheduled run are refused (well within 30 s), the sandbox is stopped, the owner cannot undo it', async () => {
    const { prisma, gates, root, runtime } = setup();
    const gw = new FunctionsGatewayService(prisma, { get: () => undefined } as any, gates, {} as any, { forProject: async () => PLAN_FUNCTION_LIMITS.pro } as any, {} as any, runtime as any);
    const call = async () => {
      const { res, headers, body } = fakeRes();
      await gw.handle({ method: 'GET', url: '/functions/v1/hello', body: Buffer.alloc(0), headers: { 'x-bf-project': 'proj-a', host: 'api.example.test' } }, res, 'hello', '');
      return { status: res.statusCode, code: headers['sb-error-code'], body: body() };
    };
    const before = await call();
    expect(before.code).not.toBe('FUNCTIONS_DISABLED');
    const reached = runtime.invoke.mock.calls.length + runtime.load.mock.calls.length;
    expect(reached).toBeGreaterThan(0); // before the suspension the call reaches the runtime

    const started = Date.now();
    await expect(root.suspend('proj-a', '  ', 'root-1')).rejects.toBeInstanceOf(BadRequestException);
    const s = await root.suspend('proj-a', 'Crypto mining against the acceptable-use rules', 'root-1');
    expect(s).toMatchObject({ suspended: true, sandboxStopped: true });
    expect(runtime.unload).toHaveBeenCalledWith('proj-a');
    const after = await call();
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(after.status).toBe(403);
    expect(after.code).toBe('FUNCTIONS_DISABLED');
    expect(after.body).toContain('suspended');
    expect((await gw.invokeScheduled('proj-a', 'fn-a', null)).status).toBe('skipped');
    expect(runtime.invoke.mock.calls.length + runtime.load.mock.calls.length).toBe(reached); // nothing reached it since
    await expect(gates.evaluate('proj-a')).resolves.toEqual({ available: false, blockedBy: 'suspended' });
    // The switch stays as it was; the project owner cannot turn Functions back on.
    expect(prisma.project.rows[0].modules.edge_functions).toBe(true);
    const plans = new FunctionsPlansService(prisma, gates);
    expect((await plans.setSwitch('proj-a', true, 'owner-a').catch((e) => e)).getResponse().code).toBe('FUNCTIONS_SUSPENDED');
    expect(auditOf(prisma, 'functions.suspend')[0]).toMatchObject({ actorRole: 'ROOT', severity: 'HIGH' });

    await root.unsuspend('proj-a', 'root-1');
    expect((await call()).code).not.toBe('FUNCTIONS_DISABLED');
    expect(auditOf(prisma, 'functions.unsuspend')).toHaveLength(1);
    await expect(root.suspend('nope', 'x', 'root-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a runtime that cannot be reached does not stop the suspension', async () => {
    const { root, runtime, gates } = setup();
    runtime.unload.mockRejectedValueOnce(new Error('router down'));
    await expect(root.suspend('proj-a', 'abuse', 'root-1')).resolves.toMatchObject({ suspended: true, sandboxStopped: false });
    await expect(gates.projectSwitchOn('proj-a')).resolves.toBe(false);
  });

  it('the default-on platform flag: flipped through the flag store and audited', async () => {
    const { root, flags, prisma } = setup();
    await expect(root.setDefaultOnForNewProjects('yes', 'root-1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(root.setDefaultOnForNewProjects(true, 'root-1')).resolves.toEqual({ defaultOnForNewProjects: true });
    expect(flags.set).toHaveBeenCalledWith('functions_default_on_for_new_projects', true);
    expect(auditOf(prisma, 'functions.default_on_for_new_projects')[0].metadataJson).toMatchObject({ enabled: true });
  });

  it('top consumers and quota signals, largest first, with the plan limit', async () => {
    const { root, store, prisma } = setup();
    prisma.project.rows[0].name = 'App A';
    prisma.subscription.findUnique = jest.fn(async () => ({ plan: { name: 'free', features: {} } }));
    const month = '202612';
    store.set(`fn:usage:proj-a:${month}:inv`, '100000');
    store.set(`fn:usage:proj-b:${month}:inv`, '85000');
    store.set(`fn:usage:proj-b:${month}:ms`, '42');
    const now = new Date('2026-12-15T10:00:00Z');
    const top = await root.topConsumers(10, now);
    expect(top.map((t) => [t.projectId, t.invocationsMonth, t.percentOfLimit])).toEqual([
      ['proj-a', 100000, 100],
      ['proj-b', 85000, 85],
    ]);
    expect(top[0]).toMatchObject({ name: 'App A', planName: 'free', freeTier: true, invocationsLimit: 100_000 });
    const signals = await root.abuseSignals(now);
    expect(signals.find((s) => s.projectId === 'proj-a')?.kind).toBe('quota_reached');
    expect(signals.find((s) => s.projectId === 'proj-b')?.kind).toBe('quota_near');
  });

  it('abuse signals from invocations, deploys, switch-on bursts and accounts over the free cap', async () => {
    const { root, prisma } = setup();
    const now = new Date('2026-12-15T10:00:00Z');
    prisma.$queryRawUnsafe = jest.fn(async () => [{ project_id: 'proj-b', rejected: 900n, failing: 250n }]);
    prisma.auditLog.groupBy = jest.fn(async () => [{ resourceId: 'proj-a', _count: { _all: 150 } }, { resourceId: 'proj-b', _count: { _all: 3 } }]);
    prisma.auditLog.count = jest.fn(async () => 45);
    prisma.project.findMany = jest.fn(async () => [
      { id: 'p1', team: { subscription: { plan: { name: 'free', features: {} } }, members: [{ userId: 'acct-1' }] } },
      { id: 'p2', team: { subscription: null, members: [{ userId: 'acct-1' }] } },
      { id: 'p3', team: { subscription: { plan: { name: 'free', features: {} } }, members: [{ userId: 'acct-1' }] } },
      { id: 'p4', team: { subscription: { plan: { name: 'pro', features: {} } }, members: [{ userId: 'acct-1' }] } },
    ]);
    const kinds = (await root.abuseSignals(now)).map((s) => `${s.kind}:${s.projectId ?? s.accountId ?? '-'}:${s.value}`);
    expect(kinds).toEqual(
      expect.arrayContaining([
        'switch_on_burst:-:45',
        'rejected_calls:proj-b:900',
        'failing_calls:proj-b:250',
        'deploy_churn:proj-a:150',
        'free_account_over_cap:acct-1:3',
      ]),
    );
    expect(kinds).not.toContain('deploy_churn:proj-b:3');
    // A failing source is skipped, not fatal.
    prisma.$queryRawUnsafe = jest.fn(async () => {
      throw new Error('no such table');
    });
    await expect(root.abuseSignals(now)).resolves.toBeInstanceOf(Array);
  });

  it('egress host log: signed reports are counted per project, host, port and decision; bad entries are skipped', async () => {
    const { root } = setup();
    const now = new Date('2026-12-15T10:00:00Z');
    const r = await root.recordEgress(
      {
        entries: [
          { project: 'proj-a', host: 'api.stripe.com', port: 443, decision: 'allow', count: 10 },
          { project: 'proj-a', host: 'api.stripe.com', port: 443, decision: 'allow', count: 5 },
          { project: 'proj-a', host: '169.254.169.254', port: 80, decision: 'deny', count: 120 },
          { project: null, host: 'x.example', port: 443, decision: 'deny', count: 1 },
          { project: '../etc', host: 'x', port: 443, decision: 'allow', count: 1 },
          { project: 'proj-a', host: 'bad host', port: 443, decision: 'allow', count: 1 },
          { project: 'proj-a', host: 'ok.example', port: 99999, decision: 'allow', count: 1 },
          { project: 'proj-a', host: 'ok.example', port: 443, decision: 'maybe', count: 1 },
        ],
      },
      now,
    );
    expect(r).toEqual({ accepted: 4, skipped: 4 });
    const log = await root.egressLog({ days: 1 }, now);
    expect(log[0]).toEqual({ projectId: 'proj-a', host: '169.254.169.254', port: 80, decision: 'deny', count: 120 });
    expect(log.find((e) => e.host === 'api.stripe.com')?.count).toBe(15);
    expect(log.find((e) => e.host === 'x.example')?.projectId).toBeNull();
    expect((await root.egressLog({ days: 1, projectId: 'proj-b' }, now))).toEqual([]);
    expect((await root.abuseSignals(now)).some((s) => s.kind === 'egress_denied' && s.projectId === 'proj-a' && s.value === 120)).toBe(true);
    expect(egressDay(now)).toBe('20261215');
    await expect(root.recordEgress({ entries: 'nope' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('the egress report route accepts only a request signed with the egress key', async () => {
    const KEY = ['egress', 'key', '0123456789abcdef'].join('-');
    const root = { recordEgress: jest.fn(async () => ({ accepted: 1, skipped: 0 })) };
    const config = { get: (k: string) => (k === 'edgeFunctions.egressKey' ? KEY : k === 'edgeFunctions.enabled' ? true : undefined) };
    const ctl = new FunctionsEgressReportController(config as any, root as any);
    const body = Buffer.from(JSON.stringify({ entries: [{ project: 'p', host: 'a.example', port: 443, decision: 'allow', count: 1 }] }));
    const req = (headers: Record<string, string>) => ({ originalUrl: '/api/internal/functions/egress', headers, rawBody: body, body: JSON.parse(body.toString()) });
    await expect(ctl.report(req(signRequest(KEY, 'POST', '/api/internal/functions/egress', sha256Hex(body))))).resolves.toEqual({ accepted: 1, skipped: 0 });
    await expect(ctl.report(req(signRequest('another-key-0123456789', 'POST', '/api/internal/functions/egress', sha256Hex(body))))).rejects.toThrow();
    await expect(ctl.report(req({}))).rejects.toThrow();
    expect(root.recordEgress).toHaveBeenCalledTimes(1);
  });
});

// ── pool-fill rule in the gateway ─────────────────────────────────────────────

describe('Stage 19: pool-fill rule (free share of the gateway budget)', () => {
  it('Free-plan projects together hold at most their share; paid projects are still admitted', async () => {
    const prisma = fakePrisma();
    const { gates } = gatesFor(prisma);
    const values: Record<string, unknown> = { 'edgeFunctions.gatewayMaxInflight': 8, 'edgeFunctions.gatewayFreeShare': 0.25 };
    const gw = new FunctionsGatewayService(prisma, { get: (k: string) => values[k] } as any, gates, {} as any, {} as any, {} as any, {} as any);
    const enter = (p: string, free: boolean) => (gw as any).enter(p, { concurrency: 10 }, free);
    const r1 = await enter('free-1', true);
    const r2 = await enter('free-2', true);
    const refused = await enter('free-3', true).catch((e: any) => e);
    expect(refused.status).toBe(429);
    expect(refused.code).toBe('rate_limited');
    expect(refused.message).toContain('Free-plan');
    const paid = await enter('paid-1', false);
    expect(gw.inflightSnapshot()).toMatchObject({ total: 3, free: 2, maxInflight: 8, maxFreeInflight: 2 });
    r1();
    r1(); // a second release is a no-op
    const r3 = await enter('free-3', true);
    expect(gw.inflightSnapshot().free).toBe(2);
    r2();
    r3();
    paid();
    expect(gw.inflightSnapshot()).toMatchObject({ total: 0, free: 0 });
  });
});
