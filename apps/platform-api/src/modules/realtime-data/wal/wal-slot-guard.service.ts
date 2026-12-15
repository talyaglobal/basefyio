import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../../prisma/prisma.service';
import { MetricsService } from '../../health/metrics.service';
import { PlatformAlertsService } from '../../platform-alerts/platform-alerts.service';
import { RedisService } from '../../redis/redis.service';
import { dropWalSlot, type AdminTarget, type WalSlotRow } from './wal-admin';
import { walSwitchOn, WalGatesService } from './wal-gates.service';
import { WAL_BREAKER_KEY, WAL_SLOT_PREFIX } from './wal.constants';

/**
 * The WAL and disk guard (plan 2.6, layers 2 to 4). It never relies on a stream being alive: it reads
 * pg_replication_slots itself every 30 s on the cron leader and drops any `bf_rt_%` slot that holds back
 * too much WAL, is lost or unreserved, has no reader, belongs to a project that is not ACTIVE or not
 * switched on, or outlives the feature's gates. A global breaker drops every slot and closes the feature
 * when the database volume, the archiver or the WAL directory are in trouble; a ROOT reopens it.
 *
 * Nothing here deletes a WAL file. Dropping a slot only lets Postgres recycle WAL at its next checkpoint.
 * With the feature off and no slot it is one read of pg_replication_slots per run.
 */

export interface GuardLimits {
  softBytes: number;
  hardBytes: number;
  /** A slot with no reader for longer than this is dropped. */
  inactiveMs: number;
  /** A slot whose project is unknown is dropped after this long. */
  orphanMs: number;
  /** Breaker thresholds. */
  volumePct: number;
  walDirBytes: number;
}

export const DEFAULT_GUARD_LIMITS: GuardLimits = {
  softBytes: 256 * 1024 ** 2,
  hardBytes: 1024 ** 3,
  inactiveMs: 120_000,
  orphanMs: 10 * 60_000,
  volumePct: 80,
  walDirBytes: 20 * 1024 ** 3,
};

export interface GuardProject {
  status: string;
  switchOn: boolean;
}

export interface GuardInput {
  now: number;
  slots: WalSlotRow[];
  /** slot name -> when it was first seen without a reader. */
  inactiveSince: Map<string, number>;
  /** slot name -> when it was first seen without a known project. */
  orphanSince: Map<string, number>;
  /** By project id without dashes (as in the slot name). */
  projects: Map<string, GuardProject>;
  /** Gates 1 and 2 open (mode on, wal_level logical, flag on, breaker closed). */
  featureOpen: boolean;
  limits: GuardLimits;
  /** Database volume use in percent, when the volume size is known. */
  volumeUsedPct: number | null;
  walDirBytes: number | null;
  /** The archiver failed on this run and the previous one. */
  archiverFailingTwice: boolean;
  breakerAlreadyOpen: boolean;
}

export type DropReason =
  | 'breaker'
  | 'gate_closed'
  | 'orphan'
  | 'project_not_active'
  | 'switched_off'
  | 'wal_lost'
  | 'hard_limit'
  | 'inactive';

export interface GuardDecision {
  drop: { slot: string; database: string | null; reason: DropReason; retainedBytes: number }[];
  lagging: { slot: string; retainedBytes: number }[];
  breaker: string | null;
}

/** Pure: what to do with the slots this run (plan Stage 3 "pure decision function"). */
export function decideSlotActions(i: GuardInput): GuardDecision {
  const out: GuardDecision = { drop: [], lagging: [], breaker: null };
  if (!i.breakerAlreadyOpen) {
    if (i.volumeUsedPct !== null && i.volumeUsedPct >= i.limits.volumePct) {
      out.breaker = `database volume at ${i.volumeUsedPct.toFixed(1)}% (limit ${i.limits.volumePct}%)`;
    } else if (i.archiverFailingTwice) {
      out.breaker = 'WAL archiving failed on two checks in a row';
    } else if (i.walDirBytes !== null && i.walDirBytes > i.limits.walDirBytes) {
      out.breaker = `WAL directory holds ${(i.walDirBytes / 1024 ** 3).toFixed(1)} GB (limit ${(i.limits.walDirBytes / 1024 ** 3).toFixed(0)} GB)`;
    }
  }
  const closed = !!out.breaker || i.breakerAlreadyOpen;

  for (const s of i.slots) {
    if (!s.slot_name.startsWith(WAL_SLOT_PREFIX)) continue;
    const retained = Number(s.retained_bytes) || 0;
    const drop = (reason: DropReason) => out.drop.push({ slot: s.slot_name, database: s.database, reason, retainedBytes: retained });
    const project = i.projects.get(s.slot_name.slice(WAL_SLOT_PREFIX.length));

    if (closed) drop('breaker');
    else if (!i.featureOpen) drop('gate_closed');
    else if (s.wal_status === 'lost' || s.wal_status === 'unreserved') drop('wal_lost');
    else if (retained >= i.limits.hardBytes) drop('hard_limit');
    else if (!project) {
      const since = i.orphanSince.get(s.slot_name) ?? i.now;
      if (i.now - since >= i.limits.orphanMs) drop('orphan');
    } else if (project.status !== 'ACTIVE') drop('project_not_active');
    else if (!project.switchOn) drop('switched_off');
    else if (!s.active && i.now - (i.inactiveSince.get(s.slot_name) ?? i.now) >= i.limits.inactiveMs) drop('inactive');
    else if (retained >= i.limits.softBytes) out.lagging.push({ slot: s.slot_name, retainedBytes: retained });
  }
  return out;
}

/** Reasons that mean something went wrong (worth an alert), as opposed to an orderly close. */
const ALERTING: ReadonlySet<DropReason> = new Set(['breaker', 'wal_lost', 'hard_limit', 'inactive', 'orphan']);

@Injectable()
export class WalSlotGuardService {
  private readonly logger = new Logger(WalSlotGuardService.name);
  private readonly inactiveSince = new Map<string, number>();
  private readonly orphanSince = new Map<string, number>();
  private archiverFailedLastRun = false;
  private running = false;
  lastRun: { at: string; slots: number; dropped: number; breaker: string | null } | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly gates: WalGatesService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly alerts?: PlatformAlertsService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  private admin(): AdminTarget {
    return {
      host: this.config.get<string>('database.host')!,
      port: Number(this.config.get<number>('database.port')),
      user: this.config.get<string>('database.user')!,
      password: this.config.get<string>('database.password')!,
    };
  }

  limits(): GuardLimits {
    return {
      ...DEFAULT_GUARD_LIMITS,
      softBytes: Number(this.config.get<number>('realtimeWal.slotSoftBytes')) || DEFAULT_GUARD_LIMITS.softBytes,
      hardBytes: Number(this.config.get<number>('realtimeWal.slotHardBytes')) || DEFAULT_GUARD_LIMITS.hardBytes,
      volumePct: Number(this.config.get<number>('realtimeWal.diskBreakerPct')) || DEFAULT_GUARD_LIMITS.volumePct,
    };
  }

  /** Every 30 s; @Cron jobs run on the cron leader only (cluster/cron-leader.service.ts). */
  @Cron(CronExpression.EVERY_30_SECONDS)
  async run(): Promise<GuardDecision | null> {
    if (this.running) return null;
    this.running = true;
    try {
      return await this.check();
    } catch (err: any) {
      this.logger.warn(`slot guard failed: ${err?.message ?? err}`);
      return null;
    } finally {
      this.running = false;
    }
  }

  async readSlots(): Promise<WalSlotRow[]> {
    const rows = await this.prisma.$queryRawUnsafe<WalSlotRow[]>(
      `SELECT slot_name, database, temporary, active, active_pid, wal_status,
              COALESCE(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn), 0)::float8 AS retained_bytes,
              confirmed_flush_lsn::text AS confirmed_flush_lsn
         FROM pg_replication_slots
        WHERE slot_type = 'logical' AND slot_name LIKE 'bf\\_rt\\_%'`,
    );
    return rows.map((r) => ({ ...r, retained_bytes: Number(r.retained_bytes) || 0 }));
  }

  private async check(): Promise<GuardDecision> {
    const slots = await this.readSlots();
    const breakerOpen = this.gates.modeOn() ? await this.gates.breakerOpen() : false;
    this.publishMetrics(slots, breakerOpen);
    // Feature off and nothing to guard: done, without any further query.
    if (slots.length === 0 && !this.gates.modeOn()) {
      this.lastRun = { at: new Date().toISOString(), slots: 0, dropped: 0, breaker: null };
      return { drop: [], lagging: [], breaker: null };
    }

    const now = Date.now();
    const names = new Set(slots.map((s) => s.slot_name));
    for (const m of [this.inactiveSince, this.orphanSince]) for (const k of [...m.keys()]) if (!names.has(k)) m.delete(k);
    for (const s of slots) {
      if (s.active) this.inactiveSince.delete(s.slot_name);
      else if (!this.inactiveSince.has(s.slot_name)) this.inactiveSince.set(s.slot_name, now);
    }

    const projects = await this.projectsFor(slots);
    for (const s of slots) {
      const known = projects.has(s.slot_name.slice(WAL_SLOT_PREFIX.length));
      if (known) this.orphanSince.delete(s.slot_name);
      else if (!this.orphanSince.has(s.slot_name)) this.orphanSince.set(s.slot_name, now);
    }

    const featureOpen = (await this.gates.platformBlockedBy()) === null;
    const health = this.gates.modeOn() ? await this.serverHealth() : { volumeUsedPct: null, walDirBytes: null, archiverFailing: false };
    const archiverFailingTwice = health.archiverFailing && this.archiverFailedLastRun;
    this.archiverFailedLastRun = health.archiverFailing;

    const decision = decideSlotActions({
      now,
      slots,
      inactiveSince: this.inactiveSince,
      orphanSince: this.orphanSince,
      projects,
      featureOpen,
      limits: this.limits(),
      volumeUsedPct: health.volumeUsedPct,
      walDirBytes: health.walDirBytes,
      archiverFailingTwice,
      breakerAlreadyOpen: breakerOpen,
    });
    await this.apply(decision);
    this.lastRun = { at: new Date().toISOString(), slots: slots.length, dropped: decision.drop.length, breaker: decision.breaker };
    return decision;
  }

  private async projectsFor(slots: WalSlotRow[]): Promise<Map<string, GuardProject>> {
    const out = new Map<string, GuardProject>();
    if (slots.length === 0) return out;
    // Slot names carry the id without dashes; compare the same way.
    const keys = slots.map((s) => s.slot_name.slice(WAL_SLOT_PREFIX.length));
    const rows = await this.prisma.$queryRawUnsafe<{ id: string; status: string; modules: unknown }[]>(
      `SELECT id, status::text AS status, modules FROM projects WHERE replace(id, '-', '') = ANY($1::text[])`,
      keys,
    );
    for (const r of rows) out.set(r.id.replace(/-/g, '').toLowerCase(), { status: r.status, switchOn: walSwitchOn(r.modules) });
    return out;
  }

  /** Volume use (when REALTIME_WAL_VOLUME_BYTES is known), WAL directory size, archiver state. */
  private async serverHealth(): Promise<{ volumeUsedPct: number | null; walDirBytes: number | null; archiverFailing: boolean }> {
    let walDirBytes: number | null = null;
    let volumeUsedPct: number | null = null;
    let archiverFailing = false;
    try {
      const [w] = await this.prisma.$queryRawUnsafe<{ b: number }[]>(`SELECT COALESCE(sum(size), 0)::float8 AS b FROM pg_ls_waldir()`);
      walDirBytes = Number(w?.b ?? 0);
    } catch (err: any) {
      this.logger.debug(`pg_ls_waldir unavailable: ${err?.message}`);
    }
    const volume = Number(this.config.get<number>('realtimeWal.volumeBytes')) || 0;
    if (volume > 0) {
      try {
        const [d] = await this.prisma.$queryRawUnsafe<{ b: number }[]>(
          `SELECT COALESCE(sum(pg_database_size(datname)), 0)::float8 AS b FROM pg_database`,
        );
        volumeUsedPct = ((Number(d?.b ?? 0) + (walDirBytes ?? 0)) / volume) * 100;
      } catch (err: any) {
        this.logger.debug(`database sizes unavailable: ${err?.message}`);
      }
    }
    try {
      const [a] = await this.prisma.$queryRawUnsafe<{ failing: boolean }[]>(
        `SELECT (last_failed_time IS NOT NULL AND (last_archived_time IS NULL OR last_failed_time > last_archived_time)) AS failing
           FROM pg_stat_archiver`,
      );
      archiverFailing = a?.failing === true;
    } catch {
      archiverFailing = false;
    }
    return { volumeUsedPct, walDirBytes, archiverFailing };
  }

  private async apply(d: GuardDecision): Promise<void> {
    if (d.breaker) {
      await this.openBreaker(d.breaker);
    }
    const dropped: string[] = [];
    for (const x of d.drop) {
      if (!x.database) continue;
      try {
        if (await dropWalSlot(this.admin(), x.slot, x.database)) {
          dropped.push(`${x.slot} (${x.reason}, ${(x.retainedBytes / 1024 ** 2).toFixed(0)} MB held)`);
          this.inactiveSince.delete(x.slot);
          this.orphanSince.delete(x.slot);
          this.metrics?.addCounter('basefyio_wal_slots_dropped_total', 'Log slots dropped by the guard.', `reason="${x.reason}"`);
        }
      } catch (err: any) {
        this.logger.warn(`could not drop ${x.slot}: ${err?.message ?? err}`);
      }
    }
    if (dropped.length) this.logger.warn(`slot guard dropped ${dropped.join(', ')}`);
    const alerting = d.drop.filter((x) => ALERTING.has(x.reason) && x.reason !== 'breaker');
    if (alerting.length) {
      await this.alerts?.raise({
        kind: 'wal_slot_dropped',
        severity: 'warning',
        title: 'A database stream slot was dropped',
        detail:
          `${alerting.map((x) => `${x.slot}: ${x.reason}`).join('; ')}. The stream restarts on its own and announces a gap; ` +
          'until then the API path publishes changes.',
        metadata: { slots: alerting },
      });
    }
    if (d.lagging.length) {
      await this.alerts?.raise({
        kind: 'wal_slot_lagging',
        severity: 'warning',
        title: 'A database stream is falling behind',
        detail: d.lagging.map((x) => `${x.slot}: ${(x.retainedBytes / 1024 ** 2).toFixed(0)} MB of WAL held`).join('; '),
        metadata: { slots: d.lagging },
      });
    } else {
      await this.alerts?.resolve('wal_slot_lagging');
    }
  }

  private async openBreaker(reason: string): Promise<void> {
    this.logger.error(`realtime from the database log closed by the breaker: ${reason}`);
    try {
      // No TTL: it stays closed until a ROOT reopens it.
      await this.redis?.getClient().set(WAL_BREAKER_KEY, JSON.stringify({ reason, at: new Date().toISOString() }));
    } catch (err: any) {
      this.logger.warn(`could not store the breaker: ${err?.message}`);
    }
    await this.alerts?.raise({
      kind: 'wal_realtime_breaker',
      severity: 'critical',
      title: 'Realtime from the database log was switched off by the disk guard',
      detail:
        `${reason}. Every log slot was dropped so Postgres can recycle WAL; realtime falls back to API writes. ` +
        'A root user reopens it from the console once the cause is fixed.',
      metadata: { reason },
    });
  }

  /** ROOT console: reopen after the cause was fixed. */
  async reopenBreaker(): Promise<{ reopened: boolean }> {
    if (!this.redis?.isReady()) return { reopened: false };
    await this.redis.del(WAL_BREAKER_KEY);
    await this.alerts?.resolve('wal_realtime_breaker');
    return { reopened: true };
  }

  async breakerState(): Promise<{ open: boolean; reason: string | null; at: string | null }> {
    if (!this.redis?.isReady()) return { open: false, reason: null, at: null };
    const raw = await this.redis.get(WAL_BREAKER_KEY).catch(() => null);
    if (raw === null) return { open: false, reason: null, at: null };
    try {
      const v = JSON.parse(raw);
      return { open: true, reason: v.reason ?? null, at: v.at ?? null };
    } catch {
      return { open: true, reason: raw, at: null };
    }
  }

  private publishMetrics(slots: WalSlotRow[], breakerOpen: boolean): void {
    if (!this.metrics) return;
    this.metrics.setGauge('basefyio_wal_slots', 'Log slots of realtime from the database log.', '', slots.length);
    this.metrics.setGauge('basefyio_wal_breaker_open', 'Whether the disk guard closed realtime from the database log.', '', breakerOpen ? 1 : 0);
    const max = slots.reduce((m, s) => Math.max(m, Number(s.retained_bytes) || 0), 0);
    this.metrics.setGauge('basefyio_wal_slot_retained_bytes_max', 'Most WAL any log slot holds back, in bytes.', '', max);
  }
}
