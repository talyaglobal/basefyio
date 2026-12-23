import type { AlertSeverity } from '../../modules/platform-alerts/platform-alerts.service';
import type { HttpAuditClass } from '../interceptors/http-audit-class';

/**
 * What the platform operator hears about from the audit trail (#188).
 *
 * Domain events (see http-audit-class.ts) that are rare and consequential raise a root-console alert; a
 * refused attempt at the most serious one is a warning. Everything else stays in the log: an alert per
 * token revocation would bury the ones that matter. The alert service already absorbs repeats of one
 * kind for an hour, so a loop of failures is one alert, not a flood.
 */
export const AUDIT_ALERT_RULES: Record<string, { severity: AlertSeverity; title: string }> = {
  'project.deleted.permanent': { severity: 'critical', title: 'A project was deleted permanently' },
  'project.deleted.permanent.failed': { severity: 'warning', title: 'A permanent project deletion was refused' },
  'project.db_password.reset': { severity: 'warning', title: 'A project database password was reset' },
  'database_role.dropped': { severity: 'warning', title: 'A project database role was dropped' },
};

export function auditAlertFor(event: string | null): { kind: string; severity: AlertSeverity; title: string } | null {
  const rule = event ? AUDIT_ALERT_RULES[event] : undefined;
  return rule ? { kind: `audit.${event}`, ...rule } : null;
}

/**
 * Event id of an audit alert: kind + the resource it concerns + the hour. The alert service stores an
 * event id once, so repeats on one resource within the hour are one alert while another resource (or
 * the same one an hour later) raises its own. `subject` is the resource id, or the actor when none.
 */
export function auditAlertEventId(kind: string, subject: string, now: number = Date.now()): string {
  return `${kind}:${subject}:${Math.floor(now / 3_600_000)}`.slice(0, 120);
}

/**
 * A successful plain read (GET/HEAD, no domain event, LOW) says almost nothing and made up most of the audit
 * table. Each actor keeps at most `perMinute` of them per minute; the rest are counted, not stored. Failed,
 * refused and every non-GET request is never limited.
 */
export function isPlainRead(method: string, success: boolean, c: Pick<HttpAuditClass, 'severity' | 'event'>): boolean {
  const m = method.toUpperCase();
  return success && (m === 'GET' || m === 'HEAD') && c.event === null && c.severity === 'LOW';
}

/**
 * Console-shell polling reads that are never recorded when they succeed. The audit log is a security record,
 * so this is an explicit allow-list of exact routes, not a pattern: each one is a pure read the console shell
 * repeats on a timer (or on every page load), returns only the caller's own session data or aggregate counts
 * and carries no credentials, keys, exports or other users' data. Anything not named here is logged as before.
 *
 * Paths are compared after the `/api` prefix and the query string are removed, case- and slash-sensitive: a
 * variant spelling (`/Auth/Profile`, `//auth/profile`) is simply not on the list and so is still logged.
 * Only GET and HEAD qualify, and only successful responses: a failed poll (401/403/5xx) is still recorded.
 */
export const SKIPPED_POLLING_READS: readonly string[] = [
  '/auth/profile', // own profile, loaded by the shell on every page
  '/admin/console/alerts', // console alert badge, polled every 60 s
  '/admin/careers/summary', // NEW-applications counter in the console sidebar, polled every 60 s
  '/notifications', // own notification list (the bell); query string ignored
  '/admin/capacity/overview', // capacity page, polled every 30 s
];

const SKIPPED_POLLING_SET = new Set(SKIPPED_POLLING_READS);

export function isSkippedPollingRead(method: string, url: string, success: boolean): boolean {
  if (!success) return false;
  const m = (method || '').toUpperCase();
  if (m !== 'GET' && m !== 'HEAD') return false;
  let path = (url || '').split('?')[0];
  if (path.startsWith('/api/')) path = path.slice(4);
  return SKIPPED_POLLING_SET.has(path);
}

export class PlainReadLimiter {
  private window = 0;
  private counts = new Map<string, number>();
  dropped = 0;

  /** `perMinute` <= 0 turns the limit off. `maxActors` bounds memory: past it, further new actors are not kept that minute. */
  constructor(private readonly perMinute: number, private readonly maxActors = 5000) {}

  allow(actor: string, now = Date.now()): boolean {
    if (this.perMinute <= 0) return true;
    const minute = Math.floor(now / 60_000);
    if (minute !== this.window) {
      this.window = minute;
      this.counts = new Map();
    }
    const n = this.counts.get(actor) ?? 0;
    if (n >= this.perMinute || (n === 0 && this.counts.size >= this.maxActors)) {
      this.dropped++;
      return false;
    }
    this.counts.set(actor, n + 1);
    return true;
  }
}

export function plainReadLimitFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.AUDIT_GET_LOG_PER_MINUTE);
  return env.AUDIT_GET_LOG_PER_MINUTE !== undefined && env.AUDIT_GET_LOG_PER_MINUTE !== '' && Number.isFinite(raw)
    ? Math.floor(raw)
    : 60;
}
