import type { ConsoleAlertFeed, ConsoleAlertSeverity } from './console-alert-types';

/** 'critical' when any alert or condition is critical, otherwise 'warning'. */
export function alertBarSeverity(feed: Pick<ConsoleAlertFeed, 'alerts' | 'conditions'>): ConsoleAlertSeverity {
  const all = [...feed.conditions, ...feed.alerts];
  return all.some((a) => a.severity === 'critical') ? 'critical' : 'warning';
}

/** The item the bar's headline names: a critical one first, conditions before events within a severity. */
export function alertBarHeadline<C extends { severity: ConsoleAlertSeverity }, A extends { severity: ConsoleAlertSeverity }>(
  conditions: C[],
  alerts: A[],
): { kind: 'condition'; item: C } | { kind: 'alert'; item: A } | null {
  const ordered: Array<{ kind: 'condition'; item: C } | { kind: 'alert'; item: A }> = [
    ...conditions.map((item) => ({ kind: 'condition' as const, item })),
    ...alerts.map((item) => ({ kind: 'alert' as const, item })),
  ];
  return ordered.find((o) => o.item.severity === 'critical') ?? ordered[0] ?? null;
}
