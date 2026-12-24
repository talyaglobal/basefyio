import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { coded } from '../../common/errors/coded';
import { PLAN_SLOT_WHERE } from '../../common/project-hold';
import { RedisService } from '../redis/redis.service';
import { BillingService } from './billing.service';
import { capFor } from './plan-enforcement.rules';
import { UsageDaysService } from './usage-days.service';
import { UsageService, monthStartUtc } from './usage.service';
import { addDays, type DayCounts, functionUsageKey, utcDay } from './usage-days';

export const USAGE_RANGES = ['7d', '30d', '90d', '12m'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
export const USAGE_METRICS = ['requests', 'traffic', 'database', 'storage', 'functions'] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];

/** Counted per day, or measured: a size is what it was at the end of the period, never a sum. */
const GAUGES: readonly UsageMetric[] = ['database', 'storage'];
const isGauge = (m: UsageMetric) => GAUGES.includes(m);

const RANGE_DAYS: Record<Exclude<UsageRange, '12m'>, number> = { '7d': 7, '30d': 30, '90d': 90 };
const MONTHS = 12;
/** Projects named per metric; the rest is one figure, "other". */
export const TOP_PROJECTS = 5;
/** Below this many days of history a request without a range gets the closed months instead. */
const DAYS_FOR_DAILY_DEFAULT = 7;

/** `usage_records` names of the closed months. Calls of functions were never recorded there. */
const RECORD_METRIC: Partial<Record<UsageMetric, string>> = {
  requests: 'api_requests',
  traffic: 'bandwidth',
  database: 'db_size_bytes',
  storage: 'storage_bytes',
};

export interface UsageSeries {
  /** The sum of the range; for a size, its latest value. Null when nothing is known. */
  total: number | null;
  /** The running calendar month (UTC); for a size, its latest value. */
  month: number | null;
  /** One value per entry of `periods`; null where there are no figures, never an estimate. */
  values: (number | null)[];
  /** Against the time before, only when that time has figures for every day of it. */
  change: { percent: number; from: string; to: string; previousFrom: string; previousTo: string } | null;
  projects: { id: string; name: string; total: number; values: (number | null)[] }[];
  /** What the projects above leave of the total; null when they are all there is. */
  other: number | null;
}

export interface UsageHistory {
  range: UsageRange;
  unit: 'day' | 'month';
  /** First day of each period, `YYYY-MM-DD` (UTC), oldest first. The last one is still running. */
  periods: string[];
  /** The first day with daily figures; it is not a full day. Null before there is one. */
  dailySince: string | null;
  metrics: Record<UsageMetric, UsageSeries>;
  /** Organizations of the caller left out because the role there does not include billing. */
  hiddenOrganizations: number;
}

export interface PlanUsageItem {
  metric: 'projects' | 'members' | 'storage' | 'database' | 'api_requests' | 'bandwidth' | 'mau';
  unit: 'count' | 'bytes';
  used: number;
  /** Null: the plan has no limit for it. */
  limit: number | null;
}

export interface PlanUsage {
  /** When the monthly counters start again. */
  resetsAt: string;
  organizations: { teamId: string; name: string; planName: string | null; items: PlanUsageItem[] }[];
  hiddenOrganizations: number;
}

type Values = Record<UsageMetric, number | null>;
interface ScopeProject {
  id: string;
  name: string;
  /** False in the trash: its usage counts, but there is no page to open. */
  listed: boolean;
  /** Sizes stored now, for a project Billing counts. */
  database: number | null;
  storage: number | null;
}
interface Scope {
  teamIds: string[];
  /** Set for the chart of one project: its history is its own, whichever organization it was in. */
  projectId: string | null;
  projects: ScopeProject[];
}
/** Figures by period, for the whole scope or one project. */
type Series = Map<string, Values>;

const empty = (): Values => ({ requests: null, traffic: null, database: null, storage: null, functions: null });
const num = (v: bigint | number | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));

function add(series: Series, period: string, metric: UsageMetric, value: number | null): void {
  if (value === null) return;
  const row = series.get(period) ?? empty();
  row[metric] = (row[metric] ?? 0) + value;
  series.set(period, row);
}

/** Usage over time and against the plan, for the dashboard. Reads only. */
@Injectable()
export class UsageHistoryService {
  private readonly logger = new Logger(UsageHistoryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly usage: UsageService,
    private readonly days: UsageDaysService,
    private readonly redis: RedisService,
  ) {}

  /** One organization (`teamId`), every one of the caller's (`all`), or one project. */
  async history(
    userId: string,
    query: { teamId?: string; projectId?: string; range?: string },
    now: Date = new Date(),
  ): Promise<UsageHistory> {
    if (query.range !== undefined && !(USAGE_RANGES as readonly string[]).includes(query.range)) {
      throw new BadRequestException(coded('USAGE_RANGE_INVALID', 'range must be 7d, 30d, 90d or 12m.'));
    }
    const { teamIds, hidden, projectId } = await this.access(userId, query);
    const scope: Scope = { teamIds, projectId, projects: await this.scopeProjects(teamIds, projectId) };
    const [since, pending] = await Promise.all([this.days.dailySince(), this.pending(scope)]);
    const today = utcDay(now);
    const range =
      (query.range as UsageRange | undefined) ??
      ((since && since <= addDays(today, 1 - DAYS_FOR_DAILY_DEFAULT)) || !(await this.hasClosedMonth(scope)) ? '30d' : '12m');
    const [body, month] = await Promise.all([
      range === '12m' ? this.byMonth(scope, pending, since, now) : this.byDay(scope, pending, since ?? today, RANGE_DAYS[range], today),
      this.runningMonth(scope, pending, now),
    ]);
    for (const m of USAGE_METRICS) {
      // The running month of the chart by month is the figure Billing shows.
      body.metrics[m].month = isGauge(m) ? body.metrics[m].total : month[m];
    }
    return { range, unit: range === '12m' ? 'month' : 'day', ...body, dailySince: since, hiddenOrganizations: hidden };
  }

  /**
   * The plan's limits and what is used of them, for one or all of the caller's organizations. The same figures as
   * BillingService.planUsage, read for any number of organizations in the same few queries.
   */
  async planUsage(userId: string, query: { teamId?: string }, now: Date = new Date()): Promise<PlanUsage> {
    const { teamIds, hidden } = await this.access(userId, query);
    const [teams, projects, members, live, sizes] = await Promise.all([
      this.prisma.team.findMany({
        where: { id: { in: teamIds } },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, usage: true, subscription: { select: { plan: true } } },
      }),
      this.prisma.project.groupBy({ by: ['teamId'], where: { teamId: { in: teamIds }, ...PLAN_SLOT_WHERE, parentProjectId: null }, _count: true }),
      this.prisma.teamMember.groupBy({ by: ['teamId'], where: { teamId: { in: teamIds } }, _count: true }),
      this.usage.getLiveTeamCounters(teamIds).catch(() => new Map<string, { apiRequests: number; bandwidthBytes: number }>()),
      this.prisma.$queryRaw<{ team_id: string; db: bigint; storage: bigint }[]>`
        SELECT p.team_id, SUM(u.db_size_bytes)::bigint AS db, SUM(u.storage_bytes)::bigint AS storage
          FROM project_usage u JOIN projects p ON p.id = u.project_id
         WHERE p.team_id = ANY(${teamIds}) AND p.status IN ('ACTIVE', 'PAUSED')
         GROUP BY p.team_id`,
    ]);
    const projectCount = new Map(projects.map((r) => [r.teamId, r._count]));
    const memberCount = new Map(members.map((r) => [r.teamId, r._count]));
    const sizeOf = new Map(sizes.map((r) => [r.team_id, r]));
    const start = monthStartUtc(now);
    return {
      resetsAt: new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)).toISOString(),
      organizations: teams.map((team) => {
        const plan = team.subscription?.plan ?? null;
        const cap = (v: bigint | number | null | undefined) => (v === null || v === undefined || Number(v) <= 0 ? null : Number(v));
        const enforced = (m: Parameters<typeof capFor>[1]) => (plan ? num(capFor(plan as any, m)) : null);
        const pending = live.get(team.id) ?? { apiRequests: 0, bandwidthBytes: 0 };
        const size = sizeOf.get(team.id);
        const usage = team.usage;
        return {
          teamId: team.id,
          name: team.name,
          planName: plan?.displayName ?? null,
          items: [
            { metric: 'api_requests', unit: 'count', used: Number(usage?.apiRequestsMonth ?? 0) + pending.apiRequests, limit: enforced('api_requests') },
            { metric: 'bandwidth', unit: 'bytes', used: Number(usage?.bandwidthMonth ?? 0) + pending.bandwidthBytes, limit: enforced('egress') },
            { metric: 'database', unit: 'bytes', used: Number(size?.db ?? 0), limit: enforced('db_size') },
            { metric: 'storage', unit: 'bytes', used: Number(size?.storage ?? 0), limit: cap(plan?.maxStorageBytes) },
            { metric: 'mau', unit: 'count', used: Number(usage?.mauCount ?? 0), limit: enforced('mau') },
            { metric: 'projects', unit: 'count', used: projectCount.get(team.id) ?? 0, limit: cap(plan?.maxProjects) },
            { metric: 'members', unit: 'count', used: memberCount.get(team.id) ?? 0, limit: cap(plan?.maxTeamMembers) },
          ],
        };
      }),
      hiddenOrganizations: hidden,
    };
  }

  // ── Who may read what ──────────────────────────────────────────────────

  /** Every organization goes through the check of today's usage page. For `all`, those that fail it are left out. */
  private async access(
    userId: string,
    query: { teamId?: string; projectId?: string },
  ): Promise<{ teamIds: string[]; hidden: number; projectId: string | null }> {
    if (query.projectId !== undefined) {
      // Only a string is an id: `?projectId[not]=x` arrives as an object, which Prisma reads as an operator.
      const project =
        typeof query.projectId === 'string' && query.projectId
          ? await this.prisma.project.findFirst({ where: { id: query.projectId, status: { not: 'DELETED' } }, select: { id: true, teamId: true } })
          : null;
      // A project of someone else is answered like one that does not exist.
      const member = project && (await this.prisma.teamMember.findUnique({ where: { teamId_userId: { teamId: project.teamId, userId } } }));
      if (!project || !member) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
      await this.billing.verifyCanViewBilling(project.teamId, userId);
      return { teamIds: [project.teamId], hidden: 0, projectId: project.id };
    }
    if (query.teamId !== 'all') {
      const teamId = query.teamId || (await this.billing.getUserActiveTeamId(userId));
      await this.billing.verifyCanViewBilling(teamId, userId);
      return { teamIds: [teamId], hidden: 0, projectId: null };
    }
    const memberships = await this.prisma.teamMember.findMany({ where: { userId }, select: { teamId: true } });
    const allowed = await Promise.all(
      memberships.map(({ teamId }) =>
        this.billing.verifyCanViewBilling(teamId, userId).then(
          () => true,
          (err) => {
            if (err instanceof ForbiddenException) return false;
            throw err;
          },
        ),
      ),
    );
    const teamIds = memberships.filter((_, i) => allowed[i]).map((m) => m.teamId);
    if (teamIds.length === 0) {
      throw new ForbiddenException(
        coded('ORGANIZATION_PERMISSION_REQUIRED', 'Your role does not have the "canViewBilling" permission in this organization', { permission: 'canViewBilling' }),
      );
    }
    return { teamIds, hidden: memberships.length - teamIds.length, projectId: null };
  }

  private async scopeProjects(teamIds: string[], projectId: string | null): Promise<ScopeProject[]> {
    const rows = await this.prisma.project.findMany({
      where: projectId ? { id: projectId } : { teamId: { in: teamIds } },
      select: {
        id: true,
        name: true,
        status: true,
        usage: { select: { dbSizeBytes: true, storageBytes: true, dbSizeCalculatedAt: true, storageCalculatedAt: true } },
      },
    });
    return rows
      .filter((p) => p.status !== 'PROVISIONING' && p.status !== 'FAILED')
      .map((p) => {
        const counted = p.status === 'ACTIVE' || p.status === 'PAUSED';
        return {
          id: p.id,
          name: p.name,
          listed: p.status !== 'DELETED',
          database: counted && p.usage?.dbSizeCalculatedAt ? Number(p.usage.dbSizeBytes) : null,
          storage: counted && p.usage?.storageCalculatedAt ? Number(p.usage.storageBytes) : null,
        };
      });
  }

  /** What Redis still holds; the charts do without it when Redis does not answer. */
  private async pending(scope: Scope): Promise<Map<string, DayCounts>> {
    try {
      return await this.usage.pendingProjectDays(scope.projects.map((p) => p.id));
    } catch (err: any) {
      this.logger.warn(`Usage charts without the counts of the last hours: ${err?.message ?? err}`);
      return new Map();
    }
  }

  // ── By day ─────────────────────────────────────────────────────────────

  private async byDay(scope: Scope, pending: Map<string, DayCounts>, since: string, length: number, today: string) {
    const start = addDays(today, 1 - length);
    const previousStart = addDays(start, -length);
    const periods = Array.from({ length }, (_, i) => addDays(start, i));
    const where = scope.projectId ? Prisma.sql`project_id = ${scope.projectId}` : Prisma.sql`team_id = ANY(${scope.teamIds})`;
    const sums = Prisma.sql`
      SUM(api_requests)::bigint AS requests, SUM(bandwidth_bytes)::bigint AS traffic, SUM(db_size_bytes)::bigint AS database,
      SUM(storage_bytes)::bigint AS storage, SUM(function_invocations)::bigint AS functions`;
    type Row = Record<UsageMetric, bigint | null>;
    const [dayRows, projectRows] = await Promise.all([
      this.prisma.$queryRaw<(Row & { day: string })[]>`
        SELECT to_char(date, 'YYYY-MM-DD') AS day, ${sums} FROM project_usage_days
         WHERE ${where} AND date BETWEEN ${previousStart}::date AND ${today}::date GROUP BY date`,
      scope.projectId
        ? Promise.resolve([])
        : this.prisma.$queryRaw<(Row & { project_id: string })[]>`
            SELECT project_id, ${sums} FROM project_usage_days
             WHERE ${where} AND date BETWEEN ${start}::date AND ${today}::date GROUP BY project_id`,
    ]);

    const total: Series = new Map();
    for (const r of dayRows) total.set(r.day, this.values(r));
    const totals = new Map<string, Values>(projectRows.map((r) => [r.project_id, this.values(r)]));
    // The sizes of the running day are the ones stored now, the same as on the Usage page.
    const now = total.get(today);
    if (now) Object.assign(now, { database: null, storage: null });
    for (const p of scope.projects) {
      const own = totals.get(p.id) ?? empty();
      own.database = p.database;
      own.storage = p.storage;
      for (const m of GAUGES) add(total, today, m, p[m as 'database' | 'storage']);
      for (const [day, count] of pending.get(p.id) ?? []) {
        if (day < previousStart || day > today) continue;
        add(total, day, 'requests', count.api);
        add(total, day, 'traffic', Number(count.bw));
        if (day < start) continue;
        own.requests = (own.requests ?? 0) + count.api;
        own.traffic = (own.traffic ?? 0) + Number(count.bw);
      }
      totals.set(p.id, own);
    }

    const top = this.top(scope, totals);
    const topIds = [...new Set(Object.values(top).flat())];
    const series = new Map<string, Series>(topIds.map((id) => [id, new Map()]));
    if (topIds.length > 0) {
      const rows = await this.prisma.projectUsageDay.findMany({
        where: { projectId: { in: topIds }, date: { gte: new Date(`${start}T00:00:00Z`), lte: new Date(`${today}T00:00:00Z`) } },
      });
      for (const r of rows) {
        series.get(r.projectId)!.set(utcDay(r.date), this.values({
          requests: r.apiRequests, traffic: r.bandwidthBytes, database: r.dbSizeBytes, storage: r.storageBytes, functions: r.functionInvocations,
        }));
      }
      for (const p of scope.projects) {
        const own = series.get(p.id);
        if (!own) continue;
        for (const [day, count] of pending.get(p.id) ?? []) {
          add(own, day, 'requests', count.api);
          add(own, day, 'traffic', Number(count.bw));
        }
        own.set(today, { ...(own.get(today) ?? empty()), database: p.database, storage: p.storage });
      }
    }

    // A day since the daily figures exist without a row had no requests; an earlier one is unknown.
    const at = (s: Series, day: string, m: UsageMetric) => (day < since ? null : (s.get(day)?.[m] ?? (isGauge(m) ? null : 0)));
    const change = (m: UsageMetric): UsageSeries['change'] => {
      if (isGauge(m)) {
        const before = addDays(start, -1);
        return since <= before ? this.compare([at(total, today, m)], [at(total, before, m)], [today, today, before, before]) : null;
      }
      // Whole days on both sides: today is still running.
      const [from, to] = [start, addDays(today, -1)];
      const [previousFrom, previousTo] = [addDays(start, 1 - length), addDays(start, -1)];
      if (since >= previousFrom) return null;
      const span = (first: string) => Array.from({ length: length - 1 }, (_, i) => at(total, addDays(first, i), m));
      return this.compare(span(from), span(previousFrom), [from, to, previousFrom, previousTo]);
    };
    return { periods, metrics: this.metrics(scope, periods, top, total, totals, series, at, change) };
  }

  // ── By month ───────────────────────────────────────────────────────────

  /** Closed months as Billing recorded them, and the running one from the live counters. */
  private async byMonth(scope: Scope, pending: Map<string, DayCounts>, since: string | null, now: Date) {
    const monthOf = (back: number) => utcDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)));
    const periods = Array.from({ length: MONTHS }, (_, i) => monthOf(MONTHS - 1 - i));
    const running = periods[MONTHS - 1];
    const previousStart = monthOf(2 * MONTHS - 1);
    const ofScope = scope.projectId
      ? Prisma.sql`project_id = ${scope.projectId}`
      : Prisma.sql`team_id = ANY(${scope.teamIds}) AND project_id IS NULL`;
    const names = Object.values(RECORD_METRIC);
    type Row = { id: string; month: string; metric: string; value: bigint };
    // MAX: a month that an older version closed twice holds the same figure again, or a zero.
    const [scopeRows, projectRows, functionRows, first] = await Promise.all([
      this.prisma.$queryRaw<Row[]>`
        SELECT '' AS id, month, metric, SUM(value)::bigint AS value FROM (
          SELECT team_id, metric, to_char(period_start, 'YYYY-MM-01') AS month, MAX(value) AS value FROM usage_records
           WHERE ${ofScope} AND metric = ANY(${names}) AND period_start >= ${previousStart}::date
           GROUP BY 1, 2, 3) r
         GROUP BY month, metric`,
      scope.projectId
        ? Promise.resolve([] as Row[])
        : this.prisma.$queryRaw<Row[]>`
            SELECT project_id AS id, to_char(period_start, 'YYYY-MM-01') AS month, metric, MAX(value)::bigint AS value FROM usage_records
             WHERE project_id = ANY(${scope.projects.map((p) => p.id)}) AND metric = ANY(${names}) AND period_start >= ${periods[0]}::date
             GROUP BY 1, 2, 3`,
      this.prisma.$queryRaw<{ id: string; month: string; value: bigint }[]>`
        SELECT project_id AS id, to_char(date, 'YYYY-MM-01') AS month, SUM(function_invocations)::bigint AS value FROM project_usage_days
         WHERE ${scope.projectId ? Prisma.sql`project_id = ${scope.projectId}` : Prisma.sql`team_id = ANY(${scope.teamIds})`}
           AND date >= ${periods[0]}::date AND date < ${running}::date
         GROUP BY 1, 2 HAVING SUM(function_invocations) > 0`,
      this.prisma.$queryRaw<{ month: string | null }[]>`
        SELECT to_char(MIN(period_start), 'YYYY-MM-01') AS month FROM usage_records WHERE ${ofScope}`,
    ]);
    const metricOf = Object.fromEntries(Object.entries(RECORD_METRIC).map(([m, name]) => [name, m as UsageMetric]));

    const total: Series = new Map();
    for (const r of scopeRows) add(total, r.month, metricOf[r.metric], Number(r.value));
    const series = new Map<string, Series>(scope.projects.map((p) => [p.id, new Map()]));
    for (const r of projectRows) add(series.get(r.id)!, r.month, metricOf[r.metric], Number(r.value));
    for (const r of functionRows) {
      add(total, r.month, 'functions', Number(r.value));
      const own = series.get(r.id);
      if (own) add(own, r.month, 'functions', Number(r.value));
    }

    const [month, byProject] = await Promise.all([this.runningMonth(scope, pending, now), this.runningMonthOfProjects(scope, pending, now)]);
    total.set(running, { ...month });
    for (const p of scope.projects) series.get(p.id)!.set(running, byProject.get(p.id) ?? empty());

    const firstMonth = first[0]?.month ?? running;
    // Calls of functions were not recorded per month: known only for months the daily figures cover in full.
    const from = (m: UsageMetric) => (m === 'functions' ? (since && since < running ? monthOfNext(since) : running) : firstMonth);
    const at = (s: Series, day: string, m: UsageMetric) =>
      day < from(m) && day !== running ? null : (s.get(day)?.[m] ?? (isGauge(m) ? null : 0));
    const totals = new Map<string, Values>();
    for (const p of scope.projects) {
      const own = empty();
      const s = series.get(p.id)!;
      for (const m of USAGE_METRICS) {
        own[m] = isGauge(m) ? p[m as 'database' | 'storage'] : periods.reduce((sum, day) => sum + (at(s, day, m) ?? 0), 0);
      }
      totals.set(p.id, own);
    }
    const change = (m: UsageMetric): UsageSeries['change'] => {
      if (isGauge(m)) {
        const before = monthOf(MONTHS);
        return this.compare([at(total, running, m)], [at(total, before, m)], [running, running, before, before]);
      }
      const [previousFrom, previousTo] = [monthOf(2 * MONTHS - 1), monthOf(MONTHS + 1)];
      // The first recorded month is the one the organization was created in: not a full one.
      if (from(m) >= previousFrom) return null;
      const span = (newest: number) => Array.from({ length: MONTHS - 1 }, (_, i) => at(total, monthOf(newest + i), m));
      return this.compare(span(1), span(MONTHS + 1), [periods[0], periods[MONTHS - 2], previousFrom, previousTo]);
    };
    const top = this.top(scope, totals);
    return { periods, metrics: this.metrics(scope, periods, top, total, totals, series, at, change) };
  }

  private async hasClosedMonth(scope: Scope): Promise<boolean> {
    const row = await this.prisma.usageRecord.findFirst({
      where: scope.projectId ? { projectId: scope.projectId } : { teamId: { in: scope.teamIds }, projectId: null },
      select: { id: true },
    });
    return row !== null;
  }

  /** The running month as Billing shows it: the organization's own counters, or the project's. */
  private async runningMonth(scope: Scope, pending: Map<string, DayCounts>, now: Date): Promise<Values> {
    const sizes = (m: 'database' | 'storage') =>
      scope.projects.reduce<number | null>((sum, p) => (p[m] === null ? sum : (sum ?? 0) + p[m]!), null);
    if (scope.projectId) {
      const own = (await this.runningMonthOfProjects(scope, pending, now)).get(scope.projectId) ?? empty();
      return { ...own, requests: own.requests ?? 0, traffic: own.traffic ?? 0, functions: own.functions ?? 0 };
    }
    const [agg, live] = await Promise.all([
      this.prisma.teamUsage.aggregate({
        where: { teamId: { in: scope.teamIds }, periodStart: { gte: monthStartUtc(now) } },
        _sum: { apiRequestsMonth: true, bandwidthMonth: true },
      }),
      this.usage.getLiveTeamCounters(scope.teamIds).catch(() => new Map<string, { apiRequests: number; bandwidthBytes: number }>()),
    ]);
    const functions = await this.functionsThisMonth(scope, now);
    let requests = Number(agg._sum.apiRequestsMonth ?? 0);
    let traffic = Number(agg._sum.bandwidthMonth ?? 0);
    for (const c of live.values()) {
      requests += c.apiRequests;
      traffic += c.bandwidthBytes;
    }
    return { requests, traffic, database: sizes('database'), storage: sizes('storage'), functions: [...functions.values()].reduce((a, b) => a + b, 0) };
  }

  private async runningMonthOfProjects(scope: Scope, pending: Map<string, DayCounts>, now: Date): Promise<Map<string, Values>> {
    const start = monthStartUtc(now);
    const [rows, functions] = await Promise.all([
      this.prisma.projectUsage.findMany({
        where: { projectId: { in: scope.projects.map((p) => p.id) }, periodStart: { gte: start } },
        select: { projectId: true, apiRequestsMonth: true, bandwidthMonth: true },
      }),
      this.functionsThisMonth(scope, now),
    ]);
    const stored = new Map(rows.map((r) => [r.projectId, r]));
    return new Map(
      scope.projects.map((p) => {
        const row = stored.get(p.id);
        let requests = row?.apiRequestsMonth ?? 0;
        let traffic = Number(row?.bandwidthMonth ?? 0);
        for (const [day, c] of pending.get(p.id) ?? []) {
          if (!row && day < utcDay(start)) continue; // belongs to the month that is not closed yet
          requests += c.api;
          traffic += Number(c.bw);
        }
        return [p.id, { requests, traffic, database: p.database, storage: p.storage, functions: functions.get(p.id) ?? 0 }];
      }),
    );
  }

  /** The counters the Functions quota reads; without Redis, no calls. */
  private async functionsThisMonth(scope: Scope, now: Date): Promise<Map<string, number>> {
    if (scope.projects.length === 0) return new Map();
    const month = utcDay(now).slice(0, 7).replace('-', '');
    try {
      const counts = await this.redis.durable().mget(...scope.projects.map((p) => functionUsageKey(p.id, month, 'inv')));
      return new Map(scope.projects.map((p, i) => [p.id, Number(counts[i] ?? 0)]));
    } catch (err: any) {
      this.logger.warn(`Function calls of the month left out of a usage chart: ${err?.message ?? err}`);
      return new Map();
    }
  }

  // ── Shared ─────────────────────────────────────────────────────────────

  private values(r: Record<UsageMetric, bigint | null>): Values {
    return { requests: num(r.requests), traffic: num(r.traffic), database: num(r.database), storage: num(r.storage), functions: num(r.functions) };
  }

  /** The ids of the largest projects per metric; none for the chart of one project. */
  private top(scope: Scope, totals: Map<string, Values>): Record<UsageMetric, string[]> {
    const out = {} as Record<UsageMetric, string[]>;
    for (const m of USAGE_METRICS) {
      out[m] = scope.projectId
        ? []
        : scope.projects
            .filter((p) => p.listed && (totals.get(p.id)?.[m] ?? 0) > 0)
            .sort((a, b) => totals.get(b.id)![m]! - totals.get(a.id)![m]! || a.name.localeCompare(b.name))
            .slice(0, TOP_PROJECTS)
            .map((p) => p.id);
    }
    return out;
  }

  private metrics(
    scope: Scope,
    periods: string[],
    top: Record<UsageMetric, string[]>,
    total: Series,
    totals: Map<string, Values>,
    series: Map<string, Series>,
    at: (s: Series, day: string, m: UsageMetric) => number | null,
    change: (m: UsageMetric) => UsageSeries['change'],
  ): Record<UsageMetric, UsageSeries> {
    const nameOf = new Map(scope.projects.map((p) => [p.id, p.name]));
    return Object.fromEntries(
      USAGE_METRICS.map((m) => {
        const values = periods.map((day) => at(total, day, m));
        const known = values.filter((v): v is number => v !== null);
        const sum = known.length === 0 ? null : isGauge(m) ? values[values.length - 1] : known.reduce((a, b) => a + b, 0);
        const projects = top[m].map((id) => ({
          id,
          name: nameOf.get(id)!,
          total: totals.get(id)![m]!,
          values: periods.map((day) => at(series.get(id)!, day, m)),
        }));
        const rest = (sum ?? 0) - projects.reduce((a, p) => a + p.total, 0);
        return [m, { total: sum, month: null, values, change: change(m), projects, other: projects.length > 0 && rest > 0 ? rest : null }];
      }),
    ) as Record<UsageMetric, UsageSeries>;
  }

  /** Null unless every value of both sides is known and there is something to compare with. */
  private compare(current: (number | null)[], previous: (number | null)[], [from, to, previousFrom, previousTo]: string[]): UsageSeries['change'] {
    if ([...current, ...previous].some((v) => v === null)) return null;
    const sum = (v: (number | null)[]) => v.reduce<number>((a, b) => a + (b ?? 0), 0);
    const before = sum(previous);
    if (before <= 0) return null;
    return { percent: Math.round(((sum(current) - before) / before) * 1000) / 10, from, to, previousFrom, previousTo };
  }
}

/** The first of the month after the one `day` is in. */
function monthOfNext(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return utcDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)));
}
