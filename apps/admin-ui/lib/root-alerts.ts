/** Helpers shared by the ROOT alert indicator in the dashboard shell and the alerts panel. */

import { humanizeMessage } from './format';
import type { ServerTexts } from './i18n/server-texts';
import type { RootAlert, TextCode } from './types';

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

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * An alert message as people read it: codes as words, ids after a name dropped, an id with no
 * name shortened to its first 8 characters ("on user 9f8e7d6c"), and the leftovers of a missing
 * actor or target removed: empty "()" and a dangling "on user:" with nothing after it.
 */
export function alertMessage(text: string | null | undefined): string {
  if (!text) return '';
  const short = (id: string) => id.slice(0, 8).toLowerCase();
  const out = humanizeMessage(
    text
      // No name for the actor: "Unknown user (<id>)" says only that; the id says which.
      .replace(new RegExp(String.raw`\bUnknown user\s*\((${UUID})\)`, 'gi'), (_m, id: string) => `user ${short(id)}`)
      // "user:<id>" (a target without a name): keep the type and a short id.
      .replace(new RegExp(String.raw`\b([a-z][\w-]*):\s*(${UUID})`, 'gi'), (_m, type: string, id: string) => `${type} ${short(id)}`),
  );
  return out
    .replace(/\s*\(\s*\)/g, '')
    .replace(/\s+on\s+[a-z][\w-]*:\s*-?(?=\s*(?:$|[,.;]))/gi, '')
    .replace(/\s+([,.;])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** An alert's code with its values as people read them, see `alertMessage`. A code without a text here changes nothing. */
function readable(code: TextCode): TextCode {
  const params = Object.fromEntries(
    Object.entries(code.params ?? {}).map(([name, value]) => [name, typeof value === 'string' && name !== 'action' ? alertMessage(value) : value]),
  );
  return { ...code, params };
}

/** Title and message of an alert in the language of the interface; one without a code is the stored English. */
export function alertText(alert: Pick<RootAlert, 'title' | 'titleCode' | 'message' | 'messageCode'>, texts: ServerTexts): { title: string; message: string } {
  return {
    title: texts.text(alert.title, alert.titleCode),
    message: texts.text(alertMessage(alert.message), alert.messageCode && readable(alert.messageCode)),
  };
}
