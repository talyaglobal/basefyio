/**
 * The words the status page chooses from live data: the message is picked by the code the API
 * sends. A code this page does not know keeps what it read before the text moved into the
 * catalog, never a message key. No runtime imports, so `node --test` runs it as is.
 */
import type { Translator } from "@/i18n/translator";
import type { ComponentState, DayFigure, IncidentView } from "@/lib/status-types";

type T = Translator<"status">;

const INCIDENT_STATUSES: readonly IncidentView["status"][] = ["INVESTIGATING", "IDENTIFIED", "MONITORING", "RESOLVED"];
const IMPACTS = ["MINOR", "MAJOR", "CRITICAL"] as const;

const knownStatus = (code: string) => INCIDENT_STATUSES.find((s) => s === code);

/** The badge of an incident: "Investigating". */
export function incidentStatus(code: string, t: T): string {
  const known = knownStatus(code);
  return known ? t(`incident.status.${known}`) : code.charAt(0) + code.slice(1).toLowerCase();
}

/** The stage named beside the time of one update: "investigating". */
export function updateStatus(code: string, t: T): string {
  const known = knownStatus(code);
  return known ? t(`incident.updateStatus.${known}`) : code.toLowerCase();
}

/** "critical impact". */
export function impactText(code: string, t: T): string {
  const known = IMPACTS.find((i) => i === code);
  return known ? t(`incident.impact.${known}`) : t("incident.impactOther", { impact: code.toLowerCase() });
}

/** The tooltip of one day's square. The figures are printed as the API sends them. */
export function dayTitle(d: DayFigure, t: T): string {
  if (d.future) return t("days.future", { day: d.day });
  if (d.availabilityPct === null) return t("days.none", { day: d.day });
  return t("days.measured", {
    day: d.day,
    availability: String(d.availabilityPct),
    down: String(d.downMinutes),
    total: String(d.totalMinutes),
  });
}

export function durationLabel(startIso: string, endIso: string | null, t: T): string {
  const ms = (endIso ? new Date(endIso).getTime() : Date.now()) - new Date(startIso).getTime();
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return t("duration.minutes", { minutes: String(minutes) });
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m
    ? t("duration.hoursMinutes", { hours: String(h), minutes: String(m) })
    : t("duration.hours", { hours: String(h) });
}

const STATES: readonly ComponentState[] = ["operational", "degraded", "down", "unknown"];

/**
 * The state behind the code the API sent. A newer API may send a code this page does not know:
 * it reads as "unknown", the neutral presentation, never as an outage and never as a crash.
 */
export function knownState(code: string): ComponentState {
  return STATES.find((s) => s === code) ?? "unknown";
}

/** One entry per state a component can be in, for the badges and the headline. */
export function byState<V>(of: (state: ComponentState) => V): Record<ComponentState, V> {
  return { operational: of("operational"), degraded: of("degraded"), down: of("down"), unknown: of("unknown") };
}
