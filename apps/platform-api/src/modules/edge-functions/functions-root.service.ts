import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { FeatureFlagsService } from '../features/feature-flags.service';
import {
  EdgeFunctionsGatesService,
  FUNCTIONS_MODULE_KEY,
  FUNCTIONS_SUSPENDED_KEY,
  functionsSwitchOn,
  suspensionOf,
} from './edge-functions-gates.service';
import { FUNCTION_RUNTIME, FunctionRuntime } from './function-runtime';
import { FunctionUsageService, usageMonth } from './function-usage.service';
import { FunctionLimitsService, isFreeTier } from './function-limits';
import { FunctionsGatewayService } from './functions-gateway.service';
import { FunctionsPlansService } from './functions-plans.service';
import { auditFunctions } from './functions-audit';
import { coded } from '../../common/errors/coded';
import { functionSignalCode } from '../../common/text-codes/console-texts';
import { codeBeside } from '../../common/text-codes/screen-text-codes';
import type { TextCode } from '../../common/text-codes/text-codes';

/** Egress host log: one Redis hash per UTC day, `project \t host \t port \t decision` -> count. */
export const EGRESS_LOG_DAYS = 7;
const EGRESS_FIELDS_PER_DAY = 100_000;
const EGRESS_ENTRIES_PER_REPORT = 5_000;
const HOST_RE = /^[a-z0-9.:\-\[\]_*]{1,253}$/i;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function egressDay(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

export interface AbuseSignal {
  kind: 'quota_near' | 'quota_reached' | 'rejected_calls' | 'failing_calls' | 'deploy_churn' | 'egress_denied' | 'free_account_over_cap' | 'switch_on_burst';
  severity: 'info' | 'warning' | 'high';
  projectId?: string;
  accountId?: string;
  value: number;
  detail: string;
  detailCode?: TextCode;
}

/** Thresholds of the abuse signals (Stage 19). Signals inform the operator; none of them acts on its own. */
export const ABUSE_THRESHOLDS = {
  /** Refused calls (rate limit, quota, auth) of one project in 24 h. */
  rejectedPerDay: 500,
  /** Timeouts and crashes of one project in 24 h. */
  failingPerDay: 200,
  /** Deploy attempts of one project in 24 h (the deploy guard already caps 60 an hour). */
  deploysPerDay: 100,
  /** Egress requests refused by the proxy for one project in 24 h. */
  egressDeniedPerDay: 100,
  /** Projects switched on across the platform in one hour. */
  switchOnPerHour: 30,
} as const;

/**
 * Root console for Functions (Stage 19): suspend a project's Functions (effective on the next call, every replica
 * reads the gate from the database), top consumers, abuse signals, the egress host log, and the platform flag that
 * starts new projects with Functions on. Every write is audited.
 */
@Injectable()
export class FunctionsRootService {
  private readonly logger = new Logger(FunctionsRootService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly flags: FeatureFlagsService,
    private readonly usage: FunctionUsageService,
    private readonly limits: FunctionLimitsService,
    private readonly plans: FunctionsPlansService,
    @Inject(FUNCTION_RUNTIME) private readonly runtime: FunctionRuntime,
    @Optional() private readonly gateway?: FunctionsGatewayService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  async overview(now = new Date()) {
    const [flags, enabledCount, suspended, top, signals] = await Promise.all([
      this.flags.all(),
      this.prisma.project.count({ where: { status: { not: 'DELETED' }, modules: { path: [FUNCTIONS_MODULE_KEY], equals: true } } }),
      this.suspendedProjects(),
      this.topConsumers(20, now),
      this.abuseSignals(now),
    ]);
    return {
      server: this.gates.serverEnabled(),
      killSwitchOpen: flags.edge_functions === true,
      defaultOnForNewProjects: flags.functions_default_on_for_new_projects === true,
      freeProjectsPerAccount: this.plans.freeProjectsPerAccount(),
      enabledProjects: enabledCount,
      inflight: this.gateway?.inflightSnapshot() ?? null,
      suspended,
      topConsumers: top,
      signals: signals.map((s) => ({ ...s, ...codeBeside('detailCode', functionSignalCode, s.detail) })),
    };
  }

  private async suspendedProjects() {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string; name: string; slug: string; modules: unknown }>>(
      `SELECT id, name, slug, modules FROM "projects" WHERE status::text <> 'DELETED' AND jsonb_typeof("modules") = 'object' AND "modules" -> $1 IS NOT NULL LIMIT 200`,
      FUNCTIONS_SUSPENDED_KEY,
    );
    return rows
      .map((r) => ({ projectId: r.id, name: r.name, slug: r.slug, suspension: suspensionOf(r.modules) }))
      .filter((r) => r.suspension);
  }

  /** The projects with the most function calls this month, with their plan limit and share of it. */
  async topConsumers(limit = 20, now = new Date()) {
    const totals = (await this.usage.monthTotals(usageMonth(now))).slice(0, Math.max(1, Math.min(100, limit)));
    if (!totals.length) return [];
    const projects = (await this.prisma.project.findMany({
      where: { id: { in: totals.map((t) => t.projectId) } },
      select: { id: true, name: true, slug: true, teamId: true, status: true, team: { select: { name: true } } },
    })) as Array<{ id: string; name: string; slug: string; teamId: string; status: string; team?: { name?: string } }>;
    const byId = new Map(projects.map((p) => [p.id, p]));
    const out = [];
    for (const t of totals) {
      const p = byId.get(t.projectId);
      const plan = await this.limits.planForProject(t.projectId).catch(() => null);
      const cap = plan?.limits.invocationsMonth ?? 0;
      out.push({
        projectId: t.projectId,
        name: p?.name ?? null,
        slug: p?.slug ?? null,
        teamId: p?.teamId ?? null,
        teamName: p?.team?.name ?? null,
        status: p?.status ?? 'UNKNOWN',
        planName: plan?.planName ?? null,
        freeTier: plan?.freeTier ?? null,
        invocationsMonth: t.invocationsMonth,
        computeMsMonth: t.computeMsMonth,
        invocationsLimit: cap,
        percentOfLimit: cap > 0 ? Math.round((Math.min(t.invocationsMonth, cap) / cap) * 1000) / 10 : null,
      });
    }
    return out;
  }

  /** Abuse signals (Stage 19). Each source is read on its own; a failing source is skipped, not fatal. */
  async abuseSignals(now = new Date()): Promise<AbuseSignal[]> {
    const out: AbuseSignal[] = [];
    const safe = async (name: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (err: any) {
        this.logger.warn(`Functions abuse signal "${name}" not read: ${err?.message ?? err}`);
      }
    };

    await safe('quota', async () => {
      for (const t of (await this.usage.monthTotals(usageMonth(now))).slice(0, 500)) {
        const { invocationsMonth: cap } = await this.limits.forProject(t.projectId);
        if (!(cap > 0) || t.invocationsMonth < cap * 0.8) continue;
        const reached = t.invocationsMonth >= cap;
        out.push({
          kind: reached ? 'quota_reached' : 'quota_near',
          severity: reached ? 'warning' : 'info',
          projectId: t.projectId,
          value: t.invocationsMonth,
          detail: `${t.invocationsMonth.toLocaleString('en-US')} of ${cap.toLocaleString('en-US')} calls this month${reached ? '; further calls are refused' : ''}.`,
        });
      }
    });

    await safe('invocations', async () => {
      const rows = await this.prisma.$queryRawUnsafe<Array<{ project_id: string; rejected: bigint | number; failing: bigint | number }>>(
        `SELECT project_id,
                count(*) FILTER (WHERE status = 'rejected') AS rejected,
                count(*) FILTER (WHERE status IN ('timeout', 'crashed')) AS failing
           FROM function_invocations
          WHERE started_at > $1::timestamptz
          GROUP BY project_id
         HAVING count(*) FILTER (WHERE status = 'rejected') >= $2 OR count(*) FILTER (WHERE status IN ('timeout', 'crashed')) >= $3
          LIMIT 100`,
        new Date(now.getTime() - 86_400_000),
        ABUSE_THRESHOLDS.rejectedPerDay,
        ABUSE_THRESHOLDS.failingPerDay,
      );
      for (const r of rows) {
        const rejected = Number(r.rejected);
        const failing = Number(r.failing);
        if (rejected >= ABUSE_THRESHOLDS.rejectedPerDay) {
          out.push({ kind: 'rejected_calls', severity: 'warning', projectId: r.project_id, value: rejected, detail: `${rejected} refused calls in 24 h (rate limit, quota or auth).` });
        }
        if (failing >= ABUSE_THRESHOLDS.failingPerDay) {
          out.push({ kind: 'failing_calls', severity: 'info', projectId: r.project_id, value: failing, detail: `${failing} timeouts or crashes in 24 h.` });
        }
      }
    });

    await safe('deploys', async () => {
      const rows = (await (this.prisma.auditLog as any).groupBy({
        by: ['resourceId'],
        where: { action: 'functions.deploy', createdAt: { gt: new Date(now.getTime() - 86_400_000) } },
        _count: { _all: true },
      })) as Array<{ resourceId: string | null; _count: { _all: number } }>;
      for (const r of rows) {
        if (r.resourceId && r._count._all >= ABUSE_THRESHOLDS.deploysPerDay) {
          out.push({ kind: 'deploy_churn', severity: 'warning', projectId: r.resourceId, value: r._count._all, detail: `${r._count._all} deploys in 24 h.` });
        }
      }
    });

    await safe('switch_on', async () => {
      const n = await this.prisma.auditLog.count({ where: { action: 'functions.switch_on', createdAt: { gt: new Date(now.getTime() - 3_600_000) } } });
      if (n >= ABUSE_THRESHOLDS.switchOnPerHour) {
        out.push({ kind: 'switch_on_burst', severity: 'high', value: n, detail: `${n} projects switched Functions on in the last hour (many new accounts filling the pool?).` });
      }
    });

    await safe('egress', async () => {
      const denied = new Map<string, number>();
      for (const e of await this.egressLog({ days: 1 }, now)) {
        if (e.decision === 'deny' && e.projectId) denied.set(e.projectId, (denied.get(e.projectId) ?? 0) + e.count);
      }
      for (const [projectId, n] of denied) {
        if (n >= ABUSE_THRESHOLDS.egressDeniedPerDay) {
          out.push({ kind: 'egress_denied', severity: 'warning', projectId, value: n, detail: `${n} outbound requests refused by the egress proxy today (scanning or a blocked host?).` });
        }
      }
    });

    await safe('free_cap', async () => {
      const cap = this.plans.freeProjectsPerAccount();
      const rows = (await this.prisma.project.findMany({
        where: { status: { not: 'DELETED' }, modules: { path: [FUNCTIONS_MODULE_KEY], equals: true } },
        select: {
          id: true,
          team: {
            select: {
              subscription: { select: { plan: { select: { name: true, features: true } } } },
              members: { where: { role: 'OWNER' }, orderBy: { createdAt: 'asc' }, take: 1, select: { userId: true } },
            },
          },
        },
        take: 20_000,
      })) as Array<{ id: string; team?: { subscription?: { plan?: { name: string; features: unknown } } | null; members?: Array<{ userId: string }> } }>;
      const perAccount = new Map<string, number>();
      for (const r of rows) {
        const sub = r.team?.subscription;
        const free = sub ? isFreeTier(sub.plan?.name, (sub.plan?.features as Record<string, unknown> | null) ?? null) : true;
        const account = r.team?.members?.[0]?.userId;
        if (free && account) perAccount.set(account, (perAccount.get(account) ?? 0) + 1);
      }
      for (const [accountId, n] of perAccount) {
        if (n > cap) {
          out.push({ kind: 'free_account_over_cap', severity: 'warning', accountId, value: n, detail: `${n} Free-plan projects with Functions on; the cap is ${cap} (a plan change or a switch made before the cap).` });
        }
      }
    });

    const rank = { high: 0, warning: 1, info: 2 } as const;
    return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.value - a.value);
  }

  /**
   * Suspend a project's Functions: every call, schedule and control-plane route of the project is refused from the
   * next request on (the gate reads the database on every call; no cache), the sandbox is stopped, and the owner
   * cannot turn it back on. The project's switch and code stay as they were.
   */
  async suspend(projectId: string, reason: unknown, actorId: string) {
    const text = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
    if (!text) throw new BadRequestException('A reason is required (it is shown to the project owner).');
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true, slug: true } });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const value = { at: new Date().toISOString(), by: actorId, reason: text };
    await this.prisma.$executeRawUnsafe(
      `UPDATE "projects" SET "modules" = jsonb_set(CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" ELSE '{}'::jsonb END, ARRAY[$1::text], $2::jsonb, true) WHERE "id" = $3`,
      FUNCTIONS_SUSPENDED_KEY,
      JSON.stringify(value),
      projectId,
    );
    let sandboxStopped = false;
    if (this.runtime.unload) {
      try {
        await this.runtime.unload(projectId);
        sandboxStopped = true;
      } catch (err: any) {
        this.logger.warn(`Sandbox of suspended project ${projectId} not stopped now (the orphan sweep retries): ${err?.message ?? err}`);
      }
    }
    await auditFunctions(this.prisma, this.logger, { userId: actorId, via: 'root', action: 'functions.suspend', projectId, severity: 'HIGH', metadata: { reason: text, sandboxStopped } });
    this.logger.warn(`Functions suspended for project ${project.slug} by ${actorId}`);
    return { projectId, suspended: true, suspension: value, sandboxStopped };
  }

  async unsuspend(projectId: string, actorId: string) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true, slug: true, modules: true } });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    if (!suspensionOf(project.modules)) return { projectId, suspended: false, switchOn: functionsSwitchOn(project.modules) };
    await this.prisma.$executeRawUnsafe(
      `UPDATE "projects" SET "modules" = (CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" ELSE '{}'::jsonb END) - $1::text WHERE "id" = $2`,
      FUNCTIONS_SUSPENDED_KEY,
      projectId,
    );
    await auditFunctions(this.prisma, this.logger, { userId: actorId, via: 'root', action: 'functions.unsuspend', projectId, severity: 'HIGH' });
    return { projectId, suspended: false, switchOn: functionsSwitchOn(project.modules) };
  }

  /** The platform flag that starts new projects with Functions on (GA gate). */
  async setDefaultOnForNewProjects(enabled: unknown, actorId: string) {
    if (typeof enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    await this.flags.set('functions_default_on_for_new_projects', enabled);
    await auditFunctions(this.prisma, this.logger, {
      userId: actorId,
      via: 'root',
      action: 'functions.default_on_for_new_projects',
      projectId: null,
      severity: 'HIGH',
      metadata: { enabled },
    });
    return { defaultOnForNewProjects: enabled };
  }

  /**
   * A report from the egress proxy (signed with the egress key; checked by the controller): counts per project,
   * host, port and decision since its last report. Host names only, never paths.
   */
  async recordEgress(body: unknown, now = new Date()): Promise<{ accepted: number; skipped: number }> {
    const entries = (body as { entries?: unknown })?.entries;
    if (!Array.isArray(entries) || entries.length > EGRESS_ENTRIES_PER_REPORT) throw new BadRequestException(`entries must be an array of at most ${EGRESS_ENTRIES_PER_REPORT} items`);
    if (!this.redis) return { accepted: 0, skipped: entries.length };
    const client = this.redis.getDurableClient();
    const key = `fn:egress:${egressDay(now)}`;
    if ((await client.hlen(key)) >= EGRESS_FIELDS_PER_DAY) return { accepted: 0, skipped: entries.length };
    const pipe = client.pipeline();
    let accepted = 0;
    let skipped = 0;
    for (const e of entries as any[]) {
      const project = e?.project == null ? '-' : String(e.project);
      const host = String(e?.host ?? '').toLowerCase();
      const port = Number(e?.port);
      const decision = e?.decision === 'allow' ? 'allow' : e?.decision === 'deny' ? 'deny' : null;
      const count = Math.floor(Number(e?.count));
      if ((project !== '-' && !ID_RE.test(project)) || !HOST_RE.test(host) || !Number.isInteger(port) || port < 0 || port > 65535 || !decision || !(count > 0) || count > 1e9) {
        skipped++;
        continue;
      }
      pipe.hincrby(key, `${project}\t${host}\t${port}\t${decision}`, count);
      accepted++;
    }
    if (accepted) {
      pipe.expire(key, (EGRESS_LOG_DAYS + 1) * 86_400);
      await pipe.exec();
    }
    return { accepted, skipped };
  }

  /** The egress host log of the last `days` UTC days, largest first; optionally one project only. */
  async egressLog(q: { days?: unknown; projectId?: unknown }, now = new Date()) {
    if (!this.redis) return [];
    const days = Math.max(1, Math.min(EGRESS_LOG_DAYS, Math.floor(Number(q.days) || 1)));
    const only = typeof q.projectId === 'string' && q.projectId ? q.projectId : null;
    const client = this.redis.getDurableClient();
    const sum = new Map<string, number>();
    for (let i = 0; i < days; i++) {
      const all = await client.hgetall(`fn:egress:${egressDay(new Date(now.getTime() - i * 86_400_000))}`);
      for (const [field, v] of Object.entries(all ?? {})) {
        if (only && !field.startsWith(`${only}\t`)) continue;
        sum.set(field, (sum.get(field) ?? 0) + Number(v));
      }
    }
    return [...sum.entries()]
      .map(([field, count]) => {
        const [project, host, port, decision] = field.split('\t');
        return { projectId: project === '-' ? null : project, host, port: Number(port), decision: decision as 'allow' | 'deny', count };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 1000);
  }
}
