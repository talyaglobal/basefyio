/** Helpers shared by the ROOT alert indicator in the dashboard shell and the alerts panel. */

/** How often the shell indicator asks for new alerts while the tab is visible. */
export const ROOT_ALERTS_POLL_MS = 60_000;

/** Fired on `window` after an alert was read, done or reopened, so every view refreshes. */
export const ROOT_ALERTS_CHANGED_EVENT = 'basefyio:root-alerts-changed';

export function notifyRootAlertsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ROOT_ALERTS_CHANGED_EVENT));
}

const SEVERITY_RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };

/** The most serious severity with at least one open alert; null when nothing is open. */
export function highestSeverity(openBySeverity: Record<string, number> | null | undefined): string | null {
  let best: string | null = null;
  let bestRank = -1;
  for (const [severity, n] of Object.entries(openBySeverity ?? {})) {
    if (!(n > 0)) continue;
    const s = severity.toUpperCase();
    const rank = SEVERITY_RANK[s] ?? 0;
    if (rank > bestRank) {
      best = s;
      bestRank = rank;
    }
  }
  return best;
}

/** The badge text for `n` open alerts: nothing for none, 99+ past 99. */
export function badgeCount(n: number): string | null {
  if (!(n > 0)) return null;
  return n > 99 ? '99+' : String(n);
}

/** Solid badge colours by severity (design tokens only). */
export function severityBadgeClass(severity: string | null | undefined): string {
  const v = String(severity ?? '').toUpperCase();
  if (v === 'CRITICAL') return 'bg-danger text-danger-foreground';
  if (v === 'HIGH' || v === 'MEDIUM') return 'bg-warning text-warning-foreground';
  return 'bg-muted text-muted-foreground';
}

/**
 * Whether the indicator should fetch now: never while the tab is hidden, otherwise once the
 * interval has passed since the last fetch (so a tab that comes back after a missed poll
 * catches up at once instead of waiting a full interval).
 */
export function shouldPoll(input: {
  visibility: 'visible' | 'hidden' | string;
  lastFetchedAt: number | null;
  now: number;
  intervalMs?: number;
}): boolean {
  if (input.visibility === 'hidden') return false;
  if (input.lastFetchedAt == null) return true;
  return input.now - input.lastFetchedAt >= (input.intervalMs ?? ROOT_ALERTS_POLL_MS);
}
