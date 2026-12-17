import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Pool } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { MauTracker, mauMonth, previousMauMonth } from './mau-tracker.service';
import { PLAN_SLOT_WHERE } from '../../common/project-hold';
import { platformPgSsl } from '../../common/pg/pg-ssl';

/** Counters outlive a month so a late reset never loses the tail of a period. */
const COUNTER_TTL_SECONDS = 35 * 24 * 60 * 60;

/** Projects that still occupy infrastructure and therefore get metered. */
const BILLABLE_STATUSES = ['ACTIVE', 'PAUSED'] as const;

/** First instant of the calendar month of `at`, in UTC: where a monthly counter period starts. */
export function monthStartUtc(at: Date = new Date()): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

@Injectable()
export class UsageService {
  private readonly logger = new Logger(UsageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
    @Optional() private readonly mau?: MauTracker,
  ) {}

  /**
   * Counters live on the durable Redis: they are flushed to the database only
   * every few hours, and the per-project request stamp derived from them is
   * what keeps a busy project from being deactivated as idle. An eviction
   * under memory pressure would lose both.
   */
  private get counters() {
    return this.redis.durable();
  }

  private apiRequestsKey(teamId: string): string {
    return `usage:api_requests:${teamId}`;
  }

  private bandwidthKey(teamId: string): string {
    return `usage:bandwidth:${teamId}`;
  }

  private projectApiRequestsKey(projectId: string): string {
    return `usage:api_requests:project:${projectId}`;
  }

  private projectBandwidthKey(projectId: string): string {
    return `usage:bandwidth:project:${projectId}`;
  }

  /**
   * Count one API request against the team and, when the request could be
   * attributed to a project, against that project too — the per-project
   * counter feeds the cost breakdown under Billing.
   */
  async trackApiRequest(teamId: string, projectId?: string | null): Promise<void> {
    const key = this.apiRequestsKey(teamId);
    await this.counters.incr(key);
    await this.counters.expire(key, COUNTER_TTL_SECONDS);
    if (projectId) {
      const pkey = this.projectApiRequestsKey(projectId);
      await this.counters.incr(pkey);
      await this.counters.expire(pkey, COUNTER_TTL_SECONDS);
    }
  }

  async trackBandwidth(teamId: string, bytes: number, projectId?: string | null): Promise<void> {
    const key = this.bandwidthKey(teamId);
    await this.counters.incrby(key, bytes);
    await this.counters.expire(key, COUNTER_TTL_SECONDS);
    if (projectId) {
      const pkey = this.projectBandwidthKey(projectId);
      await this.counters.incrby(pkey, bytes);
      await this.counters.expire(pkey, COUNTER_TTL_SECONDS);
    }
  }

  async getTeamUsage(teamId: string) {
    const usage = await this.prisma.teamUsage.findUnique({
      where: { teamId },
    });

    if (!usage) return null;

    const [apiReqs, bw] = await Promise.all([
      this.counters.get(this.apiRequestsKey(teamId)),
      this.counters.get(this.bandwidthKey(teamId)),
    ]);

    const footprint = await this.billableFootprint(teamId);

    return {
      ...usage,
      // File storage and database size are the sum of the project rows Billing lists
      // (#180, #69): a project moved to the trash or deactivated stops counting at
      // once, instead of when the next six-hourly measurement rewrites the team total.
      ...(footprint ?? {}),
      apiRequestsMonth: usage.apiRequestsMonth + parseInt(apiReqs || '0', 10),
      bandwidthMonth: usage.bandwidthMonth + BigInt(bw || '0'),
    };
  }

  /**
   * Stored file storage and database size of the team's billable (ACTIVE/PAUSED)
   * projects: the same rows, measured by the same passes, that the Billing project
   * table and the project Overview show. Null when the sum cannot be read, so the
   * caller keeps the team snapshot rather than reporting zero.
   */
  async billableFootprint(teamId: string): Promise<{ storageBytes: bigint; dbSizeBytes: bigint } | null> {
    try {
      const agg = await this.prisma.projectUsage.aggregate({
        where: { project: { teamId, status: { in: [...BILLABLE_STATUSES] } } },
        _sum: { storageBytes: true, dbSizeBytes: true },
      });
      return {
        storageBytes: agg._sum.storageBytes ?? BigInt(0),
        dbSizeBytes: agg._sum.dbSizeBytes ?? BigInt(0),
      };
    } catch (err: any) {
      this.logger.warn(`Could not sum project usage for team ${teamId}: ${err.message}`);
      return null;
    }
  }

  /**
   * Record bytes just written to a project's buckets on its stored storage figure, so
   * the next upload's quota check sees them (#322). Measured passes overwrite the
   * figure with the real total, which also corrects an overwrite counted twice.
   */
  async addStorageBytes(projectId: string, teamId: string, bytes: number): Promise<void> {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    const inc = BigInt(Math.round(bytes));
    await this.prisma.projectUsage.upsert({
      where: { projectId },
      update: { storageBytes: { increment: inc } },
      create: { projectId, teamId, storageBytes: inc },
    });
  }

  /** Per-project counters that have not been flushed to the database yet. */
  async getLiveProjectCounters(
    projectIds: string[],
  ): Promise<Map<string, { apiRequests: number; bandwidthBytes: number }>> {
    const out = new Map<string, { apiRequests: number; bandwidthBytes: number }>();
    if (projectIds.length === 0) return out;
    try {
      const keys = projectIds.flatMap((id) => [this.projectApiRequestsKey(id), this.projectBandwidthKey(id)]);
      const values = await this.counters.mget(...keys);
      projectIds.forEach((id, i) => {
        out.set(id, {
          apiRequests: parseInt(values[i * 2] || '0', 10),
          bandwidthBytes: Number(values[i * 2 + 1] || '0'),
        });
      });
    } catch (err: any) {
      // Live counters are a nicety on top of the stored snapshot.
      this.logger.debug(`Live project counters unavailable: ${err.message}`);
    }
    return out;
  }

  /**
   * Measure `pg_database_size` for every billable project (optionally one
   * team's or an explicit list), store it on ProjectUsage and roll the sums up
   * into TeamUsage.dbSizeBytes — which nothing else populates.
   *
   * @returns the number of projects measured
   */
  async refreshProjectDbSizes(filter?: { teamId?: string; projectIds?: string[] }): Promise<number> {
    const projects = await this.prisma.project.findMany({
      where: {
        status: { in: [...BILLABLE_STATUSES] },
        ...(filter?.teamId ? { teamId: filter.teamId } : {}),
        ...(filter?.projectIds ? { id: { in: filter.projectIds } } : {}),
      },
      select: { id: true, teamId: true, dbName: true },
    });
    if (projects.length === 0) return 0;

    const sizes = await this.queryDatabaseSizes(Array.from(new Set(projects.map((p) => p.dbName))));
    if (sizes.size === 0) return 0; // the query failed — keep the previous snapshot

    const now = new Date();
    const byTeam = new Map<string, bigint>();
    for (const p of projects) {
      const bytes = sizes.get(p.dbName) ?? BigInt(0);
      byTeam.set(p.teamId, (byTeam.get(p.teamId) ?? BigInt(0)) + bytes);
      await this.prisma.projectUsage.upsert({
        where: { projectId: p.id },
        update: { dbSizeBytes: bytes, teamId: p.teamId, lastCalculatedAt: now, dbSizeCalculatedAt: now },
        create: { projectId: p.id, teamId: p.teamId, dbSizeBytes: bytes, lastCalculatedAt: now, dbSizeCalculatedAt: now },
      });
    }
    for (const [teamId, bytes] of byTeam) {
      await this.prisma.teamUsage.upsert({
        where: { teamId },
        update: { dbSizeBytes: bytes },
        create: { teamId, dbSizeBytes: bytes },
      });
    }
    return projects.length;
  }

  /** Move the per-project Redis counters into ProjectUsage. */
  async flushProjectCounters(filter?: { teamId?: string }): Promise<void> {
    const projects = await this.prisma.project.findMany({
      where: {
        status: { in: [...BILLABLE_STATUSES] },
        ...(filter?.teamId ? { teamId: filter.teamId } : {}),
      },
      select: { id: true, teamId: true },
    });
    for (const p of projects) {
      const [api, bw] = await Promise.all([
        this.counters.getdel(this.projectApiRequestsKey(p.id)),
        this.counters.getdel(this.projectBandwidthKey(p.id)),
      ]);
      const apiCount = parseInt(api || '0', 10);
      const bwBytes = BigInt(bw || '0');
      if (apiCount === 0 && bwBytes === BigInt(0)) continue;
      await this.prisma.projectUsage.upsert({
        where: { projectId: p.id },
        update: {
          apiRequestsMonth: { increment: apiCount },
          bandwidthMonth: { increment: bwBytes },
          lastCalculatedAt: new Date(),
          // Only set where a request was actually counted — this is what the
          // idle sweep reads to decide a project is no longer in use.
          ...(apiCount > 0 ? { lastRequestAt: new Date() } : {}),
        },
        create: {
          projectId: p.id,
          teamId: p.teamId,
          apiRequestsMonth: apiCount,
          bandwidthMonth: bwBytes,
          ...(apiCount > 0 ? { lastRequestAt: new Date() } : {}),
        },
      });
    }
  }

  private async queryDatabaseSizes(dbNames: string[]): Promise<Map<string, bigint>> {
    const out = new Map<string, bigint>();
    if (dbNames.length === 0) return out;
    const pool = new Pool({
      host: this.config.get('database.host'),
      ssl: platformPgSsl(this.config.get('database.host')),
      port: this.config.get('database.port'),
      user: this.config.get('database.user'),
      password: this.config.get('database.password'),
      database: 'postgres',
      max: 1,
    });
    try {
      const result = await pool.query<{ datname: string; size_bytes: string }>(
        `SELECT datname, pg_database_size(datname)::bigint AS size_bytes
           FROM pg_database
          WHERE datname = ANY($1::text[])`,
        [dbNames],
      );
      for (const row of result.rows) out.set(row.datname, BigInt(row.size_bytes));
    } catch (err: any) {
      this.logger.warn(`Failed to measure project database sizes: ${err.message}`);
    } finally {
      await pool.end().catch(() => {});
    }
    return out;
  }

  async recalculateTeamUsage(teamId: string): Promise<void> {
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      include: {
        projects: {
          // Deactivated projects are frozen and must not consume the plan quota,
          // so only ACTIVE/PAUSED projects count toward projectCount. Preview
          // branches are free and capped per parent, so they do not count either. A PROVISIONING
          // project holds its slot; a FAILED one does not (#331).
          // A project a team member deactivated gives its slot back (#406).
          where: {
            status: { notIn: ['DELETED', 'DEACTIVATED', 'FAILED'] },
            NOT: PLAN_SLOT_WHERE.NOT,
            parentProjectId: null,
          },
          select: { id: true, slug: true },
        },
        members: { select: { id: true } },
      },
    });

    if (!team) return;

    const projectCount = team.projects.length;
    const memberCount = team.members.length;

    const apiReqs = await this.counters.getdel(this.apiRequestsKey(teamId));
    const bw = await this.counters.getdel(this.bandwidthKey(teamId));
    const apiCount = parseInt(apiReqs || '0', 10);
    const bwBytes = BigInt(bw || '0');

    try {
      await this.prisma.teamUsage.upsert({
        where: { teamId },
        update: {
          projectCount,
          memberCount,
          apiRequestsMonth: {
            increment: apiCount,
          },
          bandwidthMonth: {
            increment: bwBytes,
          },
          lastCalculatedAt: new Date(),
        },
        create: {
          teamId,
          projectCount,
          memberCount,
          storageBytes: BigInt(0),
          dbSizeBytes: BigInt(0),
          apiRequestsMonth: apiCount,
          bandwidthMonth: bwBytes,
          mauCount: 0,
        },
      });
    } catch (err) {
      // The counters were taken out of Redis for this write; put them back so
      // a failed flush never loses requests (they are flushed again next run).
      await this.restoreTeamCounters(teamId, apiCount, bwBytes);
      throw err;
    }

    // Per-project bookkeeping for the Billing cost breakdown. Best effort:
    // a failure here must not undo the team-level accounting above.
    try {
      await this.refreshProjectDbSizes({ teamId });
      await this.flushProjectCounters({ teamId });
    } catch (err: any) {
      this.logger.warn(`Project usage refresh failed for team ${teamId}: ${err.message}`);
    }
  }

  private async restoreTeamCounters(teamId: string, apiCount: number, bwBytes: bigint): Promise<void> {
    try {
      if (apiCount > 0) {
        await this.counters.incrby(this.apiRequestsKey(teamId), apiCount);
        await this.counters.expire(this.apiRequestsKey(teamId), COUNTER_TTL_SECONDS);
      }
      if (bwBytes > BigInt(0)) {
        await this.counters.incrby(this.bandwidthKey(teamId), Number(bwBytes));
        await this.counters.expire(this.bandwidthKey(teamId), COUNTER_TTL_SECONDS);
      }
    } catch (err: any) {
      this.logger.error(`Could not restore usage counters for team ${teamId}: ${err?.message ?? err}`);
    }
  }

  /**
   * Monthly active users per organization: the distinct end users of all its
   * projects' realms in `month` (UTC), from the MAU sets the sign-in path and
   * the API-key guard fill. Written to TeamUsage.mauCount. One PFCOUNT per
   * team; teams without a usage row are left alone.
   *
   * @returns the number of teams written
   */
  async measureMau(month: string = mauMonth()): Promise<number> {
    if (!this.mau) return 0;
    const projects = await this.prisma.project.findMany({
      // A project being set up, or whose setup failed, has no realm to count (#331).
      where: { status: { notIn: ['DELETED', 'PROVISIONING', 'FAILED'] } },
      select: { teamId: true, keycloakRealm: true },
    });
    const realmsByTeam = new Map<string, string[]>();
    for (const p of projects) {
      if (!p.keycloakRealm) continue;
      const list = realmsByTeam.get(p.teamId) ?? [];
      list.push(p.keycloakRealm);
      realmsByTeam.set(p.teamId, list);
    }
    let written = 0;
    for (const [teamId, realms] of realmsByTeam) {
      try {
        const count = await this.mau.count(realms, month);
        const { count: n } = await this.prisma.teamUsage.updateMany({ where: { teamId }, data: { mauCount: count } });
        written += n;
      } catch (err: any) {
        this.logger.warn(`MAU measurement failed for team ${teamId}: ${err?.message ?? err}`);
      }
    }
    return written;
  }

  /**
   * Hourly: database sizes (so the stored figure is never more than an hour
   * old), monthly active users, and the monthly reset if the 1st-of-month run
   * was missed. Each step is independent and failure-tolerant.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async hourlyMeasurements(): Promise<void> {
    try {
      await this.catchUpMonthlyReset();
    } catch (err: any) {
      this.logger.error(`Monthly reset catch-up failed: ${err?.message ?? err}`);
    }
    try {
      const n = await this.refreshProjectDbSizes();
      this.logger.debug(`Hourly database sizes measured for ${n} project(s)`);
    } catch (err: any) {
      this.logger.warn(`Hourly database size measurement failed: ${err?.message ?? err}`);
    }
    try {
      await this.measureMau();
    } catch (err: any) {
      this.logger.warn(`Hourly MAU measurement failed: ${err?.message ?? err}`);
    }
  }

  /** Runs the monthly reset when a usage row still belongs to an earlier month. */
  async catchUpMonthlyReset(now: Date = new Date()): Promise<boolean> {
    const stale = await this.prisma.teamUsage.count({ where: { periodStart: { lt: monthStartUtc(now) } } });
    if (stale === 0) return false;
    this.logger.warn(`${stale} usage row(s) still in an earlier month: running the monthly reset now`);
    await this.resetMonthlyCounters(now);
    return true;
  }

  async incrementProjectCount(teamId: string): Promise<void> {
    await this.prisma.teamUsage.update({
      where: { teamId },
      data: { projectCount: { increment: 1 } },
    });
  }

  async decrementProjectCount(teamId: string): Promise<void> {
    await this.prisma.teamUsage.update({
      where: { teamId },
      data: { projectCount: { decrement: 1 } },
    });
  }

  async incrementMemberCount(teamId: string): Promise<void> {
    await this.prisma.teamUsage.update({
      where: { teamId },
      data: { memberCount: { increment: 1 } },
    });
  }

  async decrementMemberCount(teamId: string): Promise<void> {
    await this.prisma.teamUsage.update({
      where: { teamId },
      data: { memberCount: { decrement: 1 } },
    });
  }

  /**
   * Close the month: write each row's totals to usage_records and zero the
   * monthly counters. Idempotent: only rows whose period started before this
   * calendar month (UTC) are closed, each one guarded on that condition, so a
   * second run (or the hourly catch-up after a missed 1st) closes nothing twice.
   */
  @Cron('0 0 1 * *', { timeZone: 'UTC' })
  async resetMonthlyCounters(now: Date = new Date()): Promise<void> {
    this.logger.log('Resetting monthly usage counters...');

    const periodEnd = monthStartUtc(now);
    const periodStart = new Date(Date.UTC(periodEnd.getUTCFullYear(), periodEnd.getUTCMonth() - 1, 1));

    // The closing month's MAU, measured once more so the record is not an hour stale.
    try {
      await this.measureMau(previousMauMonth(now));
    } catch (err: any) {
      this.logger.warn(`MAU measurement before the reset failed: ${err?.message ?? err}`);
    }

    const allUsage = await this.prisma.teamUsage.findMany({ where: { periodStart: { lt: periodEnd } } });

    for (const usage of allUsage) {
      const apiReqs = await this.counters.getdel(this.apiRequestsKey(usage.teamId));
      const bw = await this.counters.getdel(this.bandwidthKey(usage.teamId));
      const totalApi = usage.apiRequestsMonth + parseInt(apiReqs || '0', 10);
      const totalBw = usage.bandwidthMonth + BigInt(bw || '0');

      const records = [
        { metric: 'api_requests', value: BigInt(totalApi) },
        { metric: 'bandwidth', value: totalBw },
        { metric: 'storage_bytes', value: usage.storageBytes },
        { metric: 'db_size_bytes', value: usage.dbSizeBytes },
        { metric: 'mau', value: BigInt(usage.mauCount) },
      ];

      for (const rec of records) {
        await this.prisma.usageRecord.create({
          data: {
            teamId: usage.teamId,
            metric: rec.metric,
            value: rec.value,
            periodStart,
            periodEnd,
          },
        });
      }

      await this.prisma.teamUsage.updateMany({
        where: { teamId: usage.teamId, periodStart: { lt: periodEnd } },
        data: {
          apiRequestsMonth: 0,
          bandwidthMonth: BigInt(0),
          mauCount: 0,
          periodStart: periodEnd,
          lastCalculatedAt: now,
        },
      });
    }

    // Close the month per project as well, so the cost history can be
    // reconstructed project by project.
    const projectUsages = await this.prisma.projectUsage.findMany({ where: { periodStart: { lt: periodEnd } } });
    for (const pu of projectUsages) {
      const api = await this.counters.getdel(this.projectApiRequestsKey(pu.projectId));
      const bw = await this.counters.getdel(this.projectBandwidthKey(pu.projectId));
      const totalApi = pu.apiRequestsMonth + parseInt(api || '0', 10);
      const totalBw = pu.bandwidthMonth + BigInt(bw || '0');
      await this.prisma.usageRecord.createMany({
        data: [
          { metric: 'api_requests', value: BigInt(totalApi) },
          { metric: 'bandwidth', value: totalBw },
          { metric: 'storage_bytes', value: pu.storageBytes },
          { metric: 'db_size_bytes', value: pu.dbSizeBytes },
        ].map((rec) => ({
          teamId: pu.teamId,
          projectId: pu.projectId,
          metric: rec.metric,
          value: rec.value,
          periodStart,
          periodEnd,
        })),
      });
    }
    await this.prisma.projectUsage.updateMany({
      where: { periodStart: { lt: periodEnd } },
      data: {
        apiRequestsMonth: 0,
        bandwidthMonth: BigInt(0),
        periodStart: periodEnd,
        lastCalculatedAt: now,
      },
    });

    this.logger.log(
      `Monthly counters reset for ${allUsage.length} team(s) and ${projectUsages.length} project(s)`,
    );
  }

  @Cron(CronExpression.EVERY_6_HOURS)
  async recalculateAllTeams(): Promise<void> {
    this.logger.log('Starting periodic usage recalculation...');
    const teams = await this.prisma.team.findMany({ select: { id: true } });

    for (const team of teams) {
      try {
        await this.recalculateTeamUsage(team.id);
      } catch (err: any) {
        this.logger.error(`Failed to recalculate usage for team ${team.id}: ${err.message}`);
      }
    }

    this.logger.log(`Usage recalculated for ${teams.length} team(s)`);
  }
}
