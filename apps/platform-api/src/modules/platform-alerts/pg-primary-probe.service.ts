import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { escapeHtml } from '../email/html-to-text';
import { baseLayout } from '../email/templates/base.template';
import { AlertSeverity, PlatformAlertsService } from './platform-alerts.service';
import { expectedStandbySlots } from './standby-probe.service';

/** system_settings key of the last observation; shared by every replica, survives a restart. */
export const PG_PRIMARY_SETTING_KEY = 'platform_alerts.pg_primary';

/** What the primary looked like the last time it was seen differently. */
export interface PgObservation {
  /** Timeline id as 8 hex digits, e.g. `00000001`; a promotion starts a new one. */
  timeline: string;
  /** pg_postmaster_start_time() as ISO; changes when the server restarts. */
  startedAt: string;
  /** inet_server_addr() of the server the API reached; null over a local socket. */
  serverAddr: string | null;
  /** When this observation was first stored. */
  observedAt: string;
}

/** One row of the probe query. */
export interface PrimaryRow {
  tli: unknown;
  started_at: unknown;
  server_addr: unknown;
}

export interface PrimaryAlert {
  kind: 'pg_primary_changed' | 'pg_restarted';
  severity: AlertSeverity;
  title: string;
  detail: string;
  metadata: Record<string, unknown>;
  /** One alert per event, also when two replicas see it. */
  eventId: string;
}

export type PrimaryDecision =
  /** Nothing to compare or store: keep the stored observation, no alert. */
  | { outcome: 'failed'; reason: string }
  | { outcome: 'first'; store: PgObservation }
  | { outcome: 'unchanged' }
  | { outcome: 'primary_changed' | 'restarted'; store: PgObservation; alert: PrimaryAlert };

const TIMELINE = /^[0-9A-F]{8}$/;

function isoOrNull(v: unknown): string | null {
  if (!(v instanceof Date) && typeof v !== 'string') return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** The stored observation, or null when there is none or it is not one (then the next read is a first run). */
export function parseStoredObservation(value: unknown): PgObservation | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const startedAt = isoOrNull(v.startedAt);
  if (typeof v.timeline !== 'string' || !TIMELINE.test(v.timeline) || !startedAt) return null;
  return {
    timeline: v.timeline,
    startedAt,
    serverAddr: typeof v.serverAddr === 'string' ? v.serverAddr : null,
    observedAt: isoOrNull(v.observedAt) ?? startedAt,
  };
}

const addr = (a: string | null) => a ?? 'unknown (local socket)';

/**
 * Compare a fresh read of the primary with the stored observation.
 *
 * A new timeline means a standby was promoted (failover or switchover); it is an
 * event, so it alerts on the first run that sees it. The same timeline with a new
 * start time means the server restarted in place. A read that failed or returned
 * something unexpected decides nothing: the database health checks already cover
 * "unreachable", and on a server in recovery pg_current_wal_lsn() fails by design.
 */
export function primaryDecision(
  previous: PgObservation | null,
  read: PrimaryRow | Error | null | undefined,
  now: Date,
): PrimaryDecision {
  if (read instanceof Error) return { outcome: 'failed', reason: `check failed: ${read.message}` };
  if (!read) return { outcome: 'failed', reason: 'check failed: no row' };
  const timeline = typeof read.tli === 'string' ? read.tli.toUpperCase() : '';
  const startedAt = isoOrNull(read.started_at);
  if (!TIMELINE.test(timeline) || !startedAt) {
    return { outcome: 'failed', reason: `check failed: unexpected row ${JSON.stringify(read)}` };
  }
  const current: PgObservation = {
    timeline,
    startedAt,
    serverAddr: typeof read.server_addr === 'string' && read.server_addr ? read.server_addr : null,
    observedAt: now.toISOString(),
  };
  if (!previous) return { outcome: 'first', store: current };

  const restarted = previous.startedAt !== current.startedAt;
  const metadata = { previous, current };
  const noticed = `Noticed at ${current.observedAt}.`;
  if (previous.timeline !== current.timeline) {
    const from = parseInt(previous.timeline, 16);
    const to = parseInt(current.timeline, 16);
    return {
      outcome: 'primary_changed',
      store: current,
      alert: {
        kind: 'pg_primary_changed',
        severity: 'critical',
        title: 'PostgreSQL has a new primary',
        detail:
          `The PostgreSQL timeline moved from ${from} to ${to}: a standby was promoted to primary ` +
          `(failover or switchover). Server address before: ${addr(previous.serverAddr)}; now: ` +
          `${addr(current.serverAddr)}. ` +
          (restarted
            ? `The server start time also changed, from ${previous.startedAt} to ${current.startedAt}. `
            : '') +
          `${noticed} What to do: check that the standby is back and streaming (pg_standby_unhealthy is raised ` +
          'if it is not), and follow the runbook "the primary changed".',
        metadata,
        eventId: `pg_primary_changed:${current.timeline}:${Date.parse(current.startedAt)}`,
      },
    };
  }
  if (restarted) {
    return {
      outcome: 'restarted',
      store: current,
      alert: {
        kind: 'pg_restarted',
        severity: 'warning',
        title: 'PostgreSQL restarted',
        detail:
          `PostgreSQL restarted in place (same primary, timeline ${parseInt(current.timeline, 16)}): ` +
          `its start time moved from ${previous.startedAt} to ${current.startedAt}. Server address before: ` +
          `${addr(previous.serverAddr)}; now: ${addr(current.serverAddr)}. ${noticed} Every connection was ` +
          'dropped while it was down. If the restart was not planned, find its cause (operator upgrade, ' +
          'a changed setting, a crash) before the next one.',
        metadata,
        eventId: `pg_restarted:${current.timeline}:${Date.parse(current.startedAt)}`,
      },
    };
  }
  return { outcome: 'unchanged' };
}

/**
 * Notices when the PostgreSQL primary changes or restarts. On 2026-12-18 a planned
 * setting restarted the production primary (34 s down) and nothing told anyone.
 *
 * Every minute it reads the timeline and start time of the server the API is
 * connected to and compares them with the last observation in system_settings,
 * which survives an API restart and is shared by the replicas. Only the elected
 * cron leader runs it (CronLeaderService); if both replicas run anyway, the
 * alert's event id stores the event once, and only the run that stored it mails
 * the ROOT users. Hosted only: the same switch as the
 * standby probe (PG_STANDBY_SLOTS).
 */
@Injectable()
export class PgPrimaryProbeService {
  private readonly logger = new Logger(PgPrimaryProbeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly alerts: PlatformAlertsService,
    private readonly email: EmailService,
  ) {}

  /**
   * Mail the alert to the ROOT users, like the prober's "[ROOT Alert] … is down".
   * Never awaited by the run: a slow or failing mail neither delays nor undoes the
   * stored observation. One attempt, one log line on failure.
   */
  private mailRoots(alert: PrimaryAlert): Promise<void> {
    return (async () => {
      const roots = await this.prisma.user.findMany({ where: { role: 'ROOT' }, select: { email: true } });
      const html = baseLayout(
        `<div class="body"><h1 class="greeting">${escapeHtml(alert.title)}</h1>` +
          `<p class="text">${escapeHtml(alert.detail)}</p></div>`,
      );
      await Promise.all(roots.map((r) => this.email.sendRawHtml(r.email, `[ROOT Alert] ${alert.title}`, html)));
    })().catch((err: any) => {
      this.logger.warn(`Could not e-mail ROOT users about ${alert.kind}: ${err?.message ?? err}`);
    });
  }

  /** The mail of the last run, for tests; the run itself never waits for it. */
  lastMail: Promise<void> | null = null;

  @Cron('* * * * *')
  async run(): Promise<PrimaryDecision | null> {
    this.lastMail = null;
    if (expectedStandbySlots(this.config).length === 0) return null;

    let previous: PgObservation | null;
    let read: PrimaryRow | Error | undefined;
    try {
      const stored = await this.prisma.systemSetting.findUnique({ where: { key: PG_PRIMARY_SETTING_KEY } });
      previous = parseStoredObservation(stored?.value);
      if (stored && !previous) this.logger.warn('Stored PostgreSQL primary observation is unreadable; starting over');
      const rows = await this.prisma.$queryRaw<PrimaryRow[]>`
        SELECT substr(pg_walfile_name(pg_current_wal_lsn()), 1, 8) AS tli,
               pg_postmaster_start_time() AS started_at,
               host(inet_server_addr()) AS server_addr`;
      read = rows[0];
    } catch (err: any) {
      read = err instanceof Error ? err : new Error(String(err));
      previous = null;
    }

    const decision = primaryDecision(previous, read, new Date());
    if (decision.outcome === 'failed') {
      this.logger.warn(`PostgreSQL primary ${decision.reason}`);
      return decision;
    }
    if (decision.outcome === 'unchanged') return decision;
    if (decision.outcome !== 'first') {
      this.logger.warn(`${decision.alert.title}: ${decision.alert.detail}`);
      const raised = await this.alerts.raise(decision.alert);
      // Not stored = keep the old observation, so the next run raises it again (same event id).
      if (raised === 'failed') return decision;
      // Only the run whose insert created the row mails: a duplicate event id (the other replica) sends nothing.
      if (raised === 'created') this.lastMail = this.mailRoots(decision.alert);
    }
    try {
      const value = decision.store as unknown as Prisma.InputJsonValue;
      await this.prisma.systemSetting.upsert({
        where: { key: PG_PRIMARY_SETTING_KEY },
        create: { key: PG_PRIMARY_SETTING_KEY, value },
        update: { value },
      });
    } catch (err: any) {
      this.logger.warn(`Could not store the PostgreSQL primary observation: ${err?.message ?? err}`);
    }
    return decision;
  }
}
