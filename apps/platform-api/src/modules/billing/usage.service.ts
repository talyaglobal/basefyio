import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Pool } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { MauTracker, mauMonth, previousMauMonth } from './mau-tracker.service';
import { PLAN_SLOT_WHERE } from '../../common/project-hold';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { type DayCounts, dayField, parseDayCounters, splitByMonth, sumDays, utcDay, writeUsageDays } from './usage-days';

/** Counters outlive a month so a late reset never loses the tail of a period. */
const COUNTER_TTL_SECONDS = 35 * 24 * 60 * 60;

/** How often one row's month close is retried when a flush changes the row meanwhile. */
const MONTH_CLOSE_ATTEMPTS = 3;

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
   * A project's counts since the last flush, one field per UTC day and kind (`2026-12-24:api`), so that the
   * flush knows which day a request belongs to however late it runs. It replaces the two plain keys above,
   * which are still read and emptied: the previous version writes them while both run during a release.
   */
  private projectDaysKey(projectId: string): string {
    return `usage:days:project:${projectId}`;
  }

  private async countProjectDay(projectId: string, kind: 'api' | 'bw', by: number, day: string = utcDay()): Promise<void> {
    const key = this.projectDaysKey(projectId);
    await this.counters.hincrby(key, dayField(day, kind), by);
    await this.counters.expire(key, COUNTER_TTL_SECONDS);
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
    if (projectId) await this.countProjectDay(projectId, 'api', 1);
  }

  async trackBandwidth(teamId: string, bytes: number, projectId?: string | null): Promise<void> {
    const key = this.bandwidthKey(teamId);
    await this.counters.incrby(key, bytes);
    await this.counters.expire(key, COUNTER_TTL_SECONDS);
    if (projectId) await this.countProjectDay(projectId, 'bw', bytes);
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
      const [values, days] = await Promise.all([this.counters.mget(...keys), this.pendingProjectDays(projectIds)]);
      projectIds.forEach((id, i) => {
        const pending = sumDays(days.get(id) ?? new Map());
        out.set(id, {
          apiRequests: parseInt(values[i * 2] || '0', 10) + pending.api,
          bandwidthBytes: Number(values[i * 2 + 1] || '0') + Number(pending.bw),
        });
      });
    } catch (err: any) {
      // Live counters are a nicety on top of the stored snapshot.
      this.logger.debug(`Live project counters unavailable: ${err.message}`);
    }
    return out;
  }

  /** The same counters per UTC day; a project with nothing pending has an empty map. */
  async pendingProjectDays(projectIds: string[]): Promise<Map<string, DayCounts>> {
    const hashes = await this.counters.hashes(projectIds.map((id) => this.projectDaysKey(id)));
    return new Map(projectIds.map((id, i) => [id, parseDayCounters(hashes[i])]));
  }

  /** What each organization has used since its last flush (the counters getTeamUsage adds). */
  async getLiveTeamCounters(teamIds: string[]): Promise<Map<string, { apiRequests: number; bandwidthBytes: number }>> {
    if (teamIds.length === 0) return new Map();
    const values = await this.counters.mget(...teamIds.flatMap((id) => [this.apiRequestsKey(id), this.bandwidthKey(id)]));
    return new Map(
      teamIds.map((id, i) => [id, { apiRequests: parseInt(values[i * 2] || '0', 10), bandwidthBytes: Number(values[i * 2 + 1] || '0') }]),
    );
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
      const [api, bw, hash] = await Promise.all([
        this.counters.getdel(this.projectApiRequestsKey(p.id)),
        this.counters.getdel(this.projectBandwidthKey(p.id)),
        this.counters.takeHash(this.projectDaysKey(p.id)),
      ]);
      const undated = { api: parseInt(api || '0', 10), bw: BigInt(bw || '0') };
      const days = parseDayCounters(hash);
      if (undated.api === 0 && undated.bw === BigInt(0) && days.size === 0) continue;
      try {
        const later = await this.addToProjectMonth(p, undated, days);
        await this.restoreProjectDays(p.id, later);
      } catch (err) {
        // Taken out of Redis for this write: put them back so the next flush counts them.
        await this.restoreCounters(this.projectApiRequestsKey(p.id), this.projectBandwidthKey(p.id), undated.api, undated.bw);
        await this.restoreProjectDays(p.id, days);
        throw err;
      }
    }
  }

  /**
   * Add counts to a project's month and to its days, in one transaction: both or neither.
   *
   * @returns the counts of a later month than the row is in, which wait until that month is closed
   */
  private addToProjectMonth(p: { id: string; teamId: string }, undated: { api: number; bw: bigint }, days: DayCounts): Promise<DayCounts> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.projectUsage.findUnique({ where: { projectId: p.id }, select: { periodStart: true } });
      const { due, later } = splitByMonth(days, monthStartUtc(row?.periodStart ?? new Date()));
      const dated = sumDays(due);
      const api = undated.api + dated.api;
      const bw = undated.bw + dated.bw;
      // Only set where a request was actually counted — this is what the
      // idle sweep reads to decide a project is no longer in use.
      const seen = undated.api + sumDays(days).api > 0 ? { lastRequestAt: new Date() } : {};
      const update = {
        apiRequestsMonth: { increment: api },
        bandwidthMonth: { increment: bw },
        lastCalculatedAt: new Date(),
        ...seen,
      };
      if (row) {
        // Only the month that was read: closing it meanwhile matches nothing, and the counts go back.
        const { count } = await tx.projectUsage.updateMany({ where: { projectId: p.id, periodStart: row.periodStart }, data: update });
        if (count === 0) throw new Error(`the month of project ${p.id} was closed during the flush`);
      } else {
        await tx.projectUsage.upsert({
          where: { projectId: p.id },
          update,
          create: { projectId: p.id, teamId: p.teamId, apiRequestsMonth: api, bandwidthMonth: bw, ...seen },
        });
      }
      await writeUsageDays(tx, { projectId: p.id, teamId: p.teamId }, due);
      return later;
    });
  }

  /** Add counts back to a project's days in Redis; with `sign` -1 take them out. */
  private async restoreProjectDays(projectId: string, days: DayCounts, sign: 1 | -1 = 1): Promise<void> {
    try {
      for (const [day, count] of days) {
        if (count.api !== 0) await this.countProjectDay(projectId, 'api', sign * count.api, day);
        if (count.bw !== BigInt(0)) await this.countProjectDay(projectId, 'bw', sign * Number(count.bw), day);
      }
    } catch (err: any) {
      this.logger.error(`Could not ${sign === 1 ? 'restore' : 'reduce'} the daily counters of project ${projectId}: ${err?.message ?? err}`);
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
    await this.restoreCounters(this.apiRequestsKey(teamId), this.bandwidthKey(teamId), apiCount, bwBytes);
  }

  private async restoreCounters(apiKey: string, bwKey: string, apiCount: number, bwBytes: bigint): Promise<void> {
    try {
      if (apiCount !== 0) {
        await this.counters.incrby(apiKey, apiCount);
        await this.counters.expire(apiKey, COUNTER_TTL_SECONDS);
      }
      if (bwBytes !== BigInt(0)) {
        await this.counters.incrby(bwKey, Number(bwBytes));
        await this.counters.expire(bwKey, COUNTER_TTL_SECONDS);
      }
    } catch (err: any) {
      this.logger.error(`Could not restore usage counters ${apiKey}/${bwKey}: ${err?.message ?? err}`);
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
    const where = { periodStart: { lt: monthStartUtc(now) } };
    const [teams, projects] = await Promise.all([this.prisma.teamUsage.count({ where }), this.prisma.projectUsage.count({ where })]);
    const stale = teams + projects;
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
    let teamsClosed = 0;
    let teamsFailed = 0;
    for (const usage of allUsage) {
      try {
        if (await this.closeTeamMonth(usage, periodStart, periodEnd, now)) teamsClosed++;
      } catch (err: any) {
        // Left in the earlier month: the hourly catch-up closes it later.
        teamsFailed++;
        this.logger.error(`Monthly close failed for team ${usage.teamId}: ${err?.message ?? err}`);
      }
    }

    // Close the month per project as well, so the cost history can be
    // reconstructed project by project.
    const projectUsages = await this.prisma.projectUsage.findMany({ where: { periodStart: { lt: periodEnd } } });
    let projectsClosed = 0;
    let projectsFailed = 0;
    for (const pu of projectUsages) {
      try {
        if (await this.closeProjectMonth(pu, periodStart, periodEnd, now)) projectsClosed++;
      } catch (err: any) {
        projectsFailed++;
        this.logger.error(`Monthly close failed for project ${pu.projectId}: ${err?.message ?? err}`);
      }
    }

    this.logger.log(
      `Monthly counters reset for ${teamsClosed} team(s) and ${projectsClosed} project(s)` +
        (teamsFailed || projectsFailed ? `; ${teamsFailed} team(s) and ${projectsFailed} project(s) left for the next run` : ''),
    );
  }

  /**
   * Close one team's month. The records and the reset are one transaction, and
   * the reset matches only the figures the records were taken from: a run that
   * closed the month already, or a flush that added to the row meanwhile,
   * matches nothing, so no record is ever written twice (the attempt is then
   * repeated with fresh figures). The Redis counters are read, not taken, and
   * only what was recorded is subtracted after the commit: a failure before it
   * loses nothing.
   *
   * @returns whether this call closed the month
   */
  private async closeTeamMonth(
    first: { teamId: string; apiRequestsMonth: number; bandwidthMonth: bigint; storageBytes: bigint; dbSizeBytes: bigint; mauCount: number },
    periodStart: Date,
    periodEnd: Date,
    now: Date,
  ): Promise<boolean> {
    const keys = { api: this.apiRequestsKey(first.teamId), bw: this.bandwidthKey(first.teamId) };
    let usage = first;
    for (let attempt = 0; attempt < MONTH_CLOSE_ATTEMPTS; attempt++) {
      const pending = await this.readCounters(keys.api, keys.bw);
      const records = [
        { metric: 'api_requests', value: BigInt(usage.apiRequestsMonth + pending.api) },
        { metric: 'bandwidth', value: usage.bandwidthMonth + pending.bw },
        { metric: 'storage_bytes', value: usage.storageBytes },
        { metric: 'db_size_bytes', value: usage.dbSizeBytes },
        { metric: 'mau', value: BigInt(usage.mauCount) },
      ];
      const closed = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.teamUsage.updateMany({
          where: {
            teamId: usage.teamId,
            periodStart: { lt: periodEnd },
            apiRequestsMonth: usage.apiRequestsMonth,
            bandwidthMonth: usage.bandwidthMonth,
          },
          data: { apiRequestsMonth: 0, bandwidthMonth: BigInt(0), mauCount: 0, periodStart: periodEnd, lastCalculatedAt: now },
        });
        if (count === 0) return false;
        await tx.usageRecord.createMany({
          data: records.map((rec) => ({ teamId: usage.teamId, metric: rec.metric, value: rec.value, periodStart, periodEnd })),
        });
        return true;
      });
      if (closed) {
        await this.subtractCounters(keys.api, keys.bw, pending);
        return true;
      }
      const fresh = await this.prisma.teamUsage.findUnique({ where: { teamId: usage.teamId } });
      if (!fresh || fresh.periodStart >= periodEnd) return false; // closed by another run
      usage = fresh;
    }
    throw new Error(`usage row kept changing during ${MONTH_CLOSE_ATTEMPTS} attempts`);
  }

  /** Close one project's month; the same guarantees as closeTeamMonth. */
  private async closeProjectMonth(
    first: { projectId: string; teamId: string; apiRequestsMonth: number; bandwidthMonth: bigint; storageBytes: bigint; dbSizeBytes: bigint; periodStart: Date },
    periodStart: Date,
    periodEnd: Date,
    now: Date,
  ): Promise<boolean> {
    const keys = { api: this.projectApiRequestsKey(first.projectId), bw: this.projectBandwidthKey(first.projectId) };
    let pu = first;
    for (let attempt = 0; attempt < MONTH_CLOSE_ATTEMPTS; attempt++) {
      const pending = await this.readCounters(keys.api, keys.bw);
      // The days of the closing month only; those of the new one stay for the next flush.
      const waiting = (await this.pendingProjectDays([pu.projectId])).get(pu.projectId) ?? new Map();
      const closing: DayCounts = new Map([...waiting].filter(([day]) => day < utcDay(periodEnd)));
      const dated = sumDays(closing);
      const records = [
        { metric: 'api_requests', value: BigInt(pu.apiRequestsMonth + pending.api + dated.api) },
        { metric: 'bandwidth', value: pu.bandwidthMonth + pending.bw + dated.bw },
        { metric: 'storage_bytes', value: pu.storageBytes },
        { metric: 'db_size_bytes', value: pu.dbSizeBytes },
      ];
      const closed = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.projectUsage.updateMany({
          where: {
            projectId: pu.projectId,
            periodStart: { lt: periodEnd },
            apiRequestsMonth: pu.apiRequestsMonth,
            bandwidthMonth: pu.bandwidthMonth,
          },
          data: { apiRequestsMonth: 0, bandwidthMonth: BigInt(0), periodStart: periodEnd, lastCalculatedAt: now },
        });
        if (count === 0) return false;
        await tx.usageRecord.createMany({
          data: records.map((rec) => ({
            teamId: pu.teamId,
            projectId: pu.projectId,
            metric: rec.metric,
            value: rec.value,
            periodStart,
            periodEnd,
          })),
        });
        await writeUsageDays(tx, pu, splitByMonth(closing, monthStartUtc(pu.periodStart)).due);
        return true;
      });
      if (closed) {
        await this.subtractCounters(keys.api, keys.bw, pending);
        await this.restoreProjectDays(pu.projectId, closing, -1);
        return true;
      }
      const fresh = await this.prisma.projectUsage.findUnique({ where: { projectId: pu.projectId } });
      if (!fresh || fresh.periodStart >= periodEnd) return false;
      pu = fresh;
    }
    throw new Error(`usage row kept changing during ${MONTH_CLOSE_ATTEMPTS} attempts`);
  }

  private async readCounters(apiKey: string, bwKey: string): Promise<{ api: number; bw: bigint }> {
    const [api, bw] = await Promise.all([this.counters.get(apiKey), this.counters.get(bwKey)]);
    return { api: parseInt(api || '0', 10) || 0, bw: BigInt(bw || '0') };
  }

  /**
   * Take what a closed month recorded out of the counters. Requests counted
   * meanwhile stay for the new month. Should this fail, the amount is counted
   * once more in the new month: an over-count is logged, never a lost month.
   */
  private async subtractCounters(apiKey: string, bwKey: string, recorded: { api: number; bw: bigint }): Promise<void> {
    try {
      if (recorded.api !== 0) {
        await this.counters.incrby(apiKey, -recorded.api);
        await this.counters.expire(apiKey, COUNTER_TTL_SECONDS);
      }
      if (recorded.bw !== BigInt(0)) {
        await this.counters.incrby(bwKey, -Number(recorded.bw));
        await this.counters.expire(bwKey, COUNTER_TTL_SECONDS);
      }
    } catch (err: any) {
      this.logger.error(
        `Closed month recorded, but counters ${apiKey}/${bwKey} could not be reduced by ${recorded.api}/${recorded.bw}: ${err?.message ?? err}`,
      );
    }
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
