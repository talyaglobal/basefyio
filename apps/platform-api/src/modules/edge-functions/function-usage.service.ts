import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { addDays, dayDate, functionUsageKey, utcDay } from '../billing/usage-days';
import { FunctionLimits } from './function-limits';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';

export function usageMonth(now = new Date()): string {
  return `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** A day's counter outlives it long enough for the pass below to write it even after an outage of two days. */
const DAY_TTL_SECONDS = 4 * 86_400;
const DAYS_WRITTEN = 3;

/**
 * Metering of Functions (plan 3.5, Stage 3): calls and compute milliseconds per project and month in the
 * durable Redis (`fn:usage:<project>:<YYYYMM>:inv|ms`, kept 40 days). A new month is a new key, so nothing is
 * reset. The quota check reads the same counter before a call is relayed.
 *
 * A leader-only pass copies the current month's values into `project_usage` / `team_usage`
 * (`function_invocations_month`, `function_compute_ms_month`) as absolute values: idempotent, so two
 * replicas or a repeated run never double-count, and no existing usage counter or billing pass is touched.
 * No invoice line and no Stripe change (D6).
 *
 * Next to the month's counter the same call moves one of the UTC day (`fn:usage:<project>:<YYYYMMDD>:inv`), which
 * the pass writes to `project_usage_days` for the usage charts, again as an absolute value.
 */
@Injectable()
export class FunctionUsageService {
  private readonly logger = new Logger(FunctionUsageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  private key(projectId: string, kind: 'inv' | 'ms', month = usageMonth()): string {
    return functionUsageKey(projectId, month, kind);
  }

  private dayKey(projectId: string, day: string): string {
    return functionUsageKey(projectId, day.replace(/-/g, ''), 'inv');
  }

  /** Count one call and say whether it is within the month's quota. A Redis failure admits the call. */
  async admit(projectId: string, limits: FunctionLimits): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const d = this.redis.durable();
      const k = this.key(projectId, 'inv');
      const dk = this.dayKey(projectId, utcDay());
      // Sent together: the day costs the call no round trip of its own.
      const [n, today] = await Promise.all([d.incr(k), d.incr(dk)]);
      if (n === 1) await d.expire(k, 40 * 86_400);
      if (today === 1) await d.expire(dk, DAY_TTL_SECONDS);
      return n <= limits.invocationsMonth;
    } catch (err) {
      this.logger.warn(`Function quota not checked for ${projectId}: ${(err as Error)?.message ?? err}`);
      return true;
    }
  }

  async recordCompute(projectId: string, ms: number): Promise<void> {
    if (!this.redis || !(ms > 0)) return;
    const d = this.redis.durable();
    const k = this.key(projectId, 'ms');
    const n = await d.incrby(k, Math.round(ms));
    if (n === Math.round(ms)) await d.expire(k, 40 * 86_400);
  }

  async current(projectId: string): Promise<{ invocationsMonth: number; computeMsMonth: number }> {
    if (!this.redis) return { invocationsMonth: 0, computeMsMonth: 0 };
    const [inv, ms] = await this.redis.durable().mget(this.key(projectId, 'inv'), this.key(projectId, 'ms'));
    return { invocationsMonth: Number(inv ?? 0), computeMsMonth: Number(ms ?? 0) };
  }

  /**
   * Calls (attempts, refused ones included) and compute milliseconds of every project with a counter this month,
   * largest first. SCAN, not KEYS. Used by the quota mails and the root console's top consumers.
   */
  async monthTotals(month = usageMonth()): Promise<Array<{ projectId: string; invocationsMonth: number; computeMsMonth: number }>> {
    if (!this.redis) return [];
    const d = this.redis.durable();
    const keys = await d.scan(`fn:usage:*:${month}:inv`);
    const ids = keys.map((k) => k.split(':')[2]).filter(Boolean);
    const out: Array<{ projectId: string; invocationsMonth: number; computeMsMonth: number }> = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const values = await d.mget(...chunk.flatMap((id) => [this.key(id, 'inv', month), this.key(id, 'ms', month)]));
      chunk.forEach((projectId, j) => out.push({ projectId, invocationsMonth: Number(values[2 * j] ?? 0), computeMsMonth: Number(values[2 * j + 1] ?? 0) }));
    }
    return out.sort((a, b) => b.invocationsMonth - a.invocationsMonth);
  }

  /** Every 10 minutes on the leader; a no-op while the server switch is off. */
  @Cron('*/10 * * * *')
  async flush(now = new Date()): Promise<number> {
    if (!this.gates.serverEnabled() || !this.redis) return 0;
    await this.writeDays(now);
    const month = usageMonth(now);
    // SCAN, not KEYS: the durable Redis also holds rate limits and deploy slots (LOW-5).
    const keys = await this.redis.durable().scan(`fn:usage:*:${month}:inv`);
    const projectIds = keys.map((k) => k.split(':')[2]).filter(Boolean);
    let written = 0;
    const teamTotals = new Map<string, { inv: number; ms: number }>();
    for (const projectId of projectIds) {
      const u = await this.current(projectId);
      const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { teamId: true } });
      if (!project) continue;
      await this.prisma.projectUsage.updateMany({
        where: { projectId },
        data: { functionInvocationsMonth: BigInt(u.invocationsMonth), functionComputeMsMonth: BigInt(u.computeMsMonth) },
      });
      const t = teamTotals.get(project.teamId) ?? { inv: 0, ms: 0 };
      t.inv += u.invocationsMonth;
      t.ms += u.computeMsMonth;
      teamTotals.set(project.teamId, t);
      written++;
    }
    for (const [teamId, t] of teamTotals) {
      await this.prisma.teamUsage.updateMany({
        where: { teamId },
        data: { functionInvocationsMonth: BigInt(t.inv), functionComputeMsMonth: BigInt(t.ms) },
      });
    }
    return written;
  }

  /** Copy the calls of today and the two days before it into the day rows. Never fails the monthly pass. */
  private async writeDays(now: Date): Promise<void> {
    try {
      const d = this.redis!.durable();
      for (let back = 0; back < DAYS_WRITTEN; back++) {
        const day = addDays(utcDay(now), -back);
        const ids = (await d.scan(this.dayKey('*', day))).map((k) => k.split(':')[2]).filter(Boolean);
        if (ids.length === 0) continue;
        const [counts, projects] = await Promise.all([
          d.mget(...ids.map((id) => this.dayKey(id, day))),
          this.prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true, teamId: true } }),
        ]);
        const teamOf = new Map(projects.map((p) => [p.id, p.teamId]));
        for (const [i, projectId] of ids.entries()) {
          const teamId = teamOf.get(projectId);
          if (!teamId || counts[i] === null) continue;
          const functionInvocations = BigInt(counts[i]);
          await this.prisma.projectUsageDay.upsert({
            where: { projectId_date: { projectId, date: dayDate(day) } },
            update: { functionInvocations },
            create: { projectId, date: dayDate(day), teamId, functionInvocations },
          });
        }
      }
    } catch (err) {
      this.logger.warn(`Daily function calls not written: ${(err as Error)?.message ?? err}`);
    }
  }
}
