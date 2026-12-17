import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EmailService } from '../email/email.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { FunctionLimitsService } from './function-limits';
import { FunctionUsageService, usageMonth } from './function-usage.service';
import { FunctionAlertsService } from './function-alerts.service';

/** A sent notice is remembered a little longer than the month it belongs to. */
const SENT_TTL_SECONDS = 40 * 24 * 60 * 60;

export const FUNCTION_QUOTA_CONSEQUENCE = {
  at80: "Nothing changes yet. At 100% of the limit, calls to this project's functions are refused (HTTP 429, quota_exceeded) until the counter resets on the 1st of next month (UTC) or you upgrade the plan. Nothing is billed for Functions.",
  at100:
    "Calls to this project's functions are now refused (HTTP 429, quota_exceeded) until the counter resets on the 1st of next month (UTC) or you upgrade the plan. Nothing is billed for Functions; there is no overage charge.",
} as const;

export function functionQuotaAlertKey(projectId: string, month: string, threshold: 80 | 100): string {
  return `fn_quota_alert:${projectId}:${month}:${threshold}`;
}

/** The threshold a project's monthly calls crossed, or null below 80%. */
export function functionQuotaThreshold(used: number, limit: number): 80 | 100 | null {
  if (!(limit > 0)) return null;
  if (used >= limit) return 100;
  if (used >= limit * 0.8) return 80;
  return null;
}

/**
 * Quota mails of Functions (Stage 19): hourly, the owners of a team whose project's function calls this month
 * crossed 80% or 100% of the plan's monthly calls get the same plan-usage notice as the other limits (the existing
 * mail path, EmailService.sendPlanUsageNotice). Once per project, threshold and month (a marker in the durable Redis);
 * a notice that reached nobody is not marked and is tried again next hour. 100% also marks 80%.
 *
 * The limit is a hard stop (owner decision O3): the gateway refuses the call past it. Nothing is billed.
 */
@Injectable()
export class FunctionQuotaAlertsService {
  private readonly logger = new Logger(FunctionQuotaAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly limits: FunctionLimitsService,
    private readonly usage: FunctionUsageService,
    @Optional() private readonly email?: EmailService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly alerts?: FunctionAlertsService,
  ) {}

  @Cron('25 * * * *')
  async run(now: Date = new Date()): Promise<number> {
    if (!this.gates.serverEnabled() || !this.redis || !this.email) return 0;
    const month = usageMonth(now);
    const rows = await this.usage.monthTotals(month);
    let sent = 0;
    for (const row of rows) {
      try {
        sent += await this.alertProject(row.projectId, row.invocationsMonth, month);
      } catch (err: any) {
        this.logger.warn(`Function quota notice for project ${row.projectId} failed: ${err?.message ?? err}`);
      }
    }
    if (sent > 0) this.logger.log(`Function quota notices sent: ${sent}`);
    return sent;
  }

  async alertProject(projectId: string, used: number, month: string): Promise<number> {
    if (!this.redis || !this.email) return 0;
    const { invocationsMonth: limit } = await this.limits.forProject(projectId);
    const threshold = functionQuotaThreshold(used, limit);
    if (!threshold) return 0;
    const store = this.redis.durable();
    const key = functionQuotaAlertKey(projectId, month, threshold);
    if (await store.get(key)) return 0;
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { name: true, teamId: true, team: { select: { name: true } } },
    });
    if (!project) return 0;
    const sub = await this.prisma.subscription.findUnique({ where: { teamId: project.teamId }, select: { plan: { select: { displayName: true, name: true } } } });
    const to = await this.owners(project.teamId);
    let delivered = 0;
    for (const address of to) {
      try {
        await this.email.sendPlanUsageNotice(address, {
          teamName: `${project.team?.name ?? 'Your organization'} / ${project.name}`,
          planName: sub?.plan?.displayName ?? sub?.plan?.name ?? 'Free',
          label: 'Function calls',
          current: Math.min(used, limit).toLocaleString('en-US'),
          limit: limit.toLocaleString('en-US'),
          threshold,
          consequence: threshold >= 100 ? FUNCTION_QUOTA_CONSEQUENCE.at100 : FUNCTION_QUOTA_CONSEQUENCE.at80,
        });
        delivered++;
      } catch (err: any) {
        this.logger.warn(`Function quota notice to a team owner failed: ${err?.message ?? err}`);
      }
    }
    // The project's extra addresses and webhook (Stage 18 alert settings), on top of the owners.
    if (this.alerts) {
      delivered += await this.alerts.quota(projectId, threshold, used, limit).catch((err: any) => {
        this.logger.warn(`Function quota alert to the project's channels failed: ${err?.message ?? err}`);
        return 0;
      });
    }
    if (delivered === 0) return 0;
    await store.set(key, '1', SENT_TTL_SECONDS);
    if (threshold === 100) await store.set(functionQuotaAlertKey(projectId, month, 80), '1', SENT_TTL_SECONDS);
    return 1;
  }

  private async owners(teamId: string): Promise<string[]> {
    const members = await this.prisma.teamMember.findMany({
      where: { teamId, role: 'OWNER' },
      select: { user: { select: { email: true } } },
    });
    const seen = new Set<string>();
    for (const m of members as Array<{ user?: { email?: string | null } }>) {
      const email = m.user?.email?.trim();
      if (email) seen.add(email.toLowerCase());
    }
    return [...seen];
  }
}
