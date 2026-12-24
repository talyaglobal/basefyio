import type { Prisma } from '@prisma/client';

/** What a project used on one day: counts still in Redis, or about to be written. */
export interface DayCount {
  api: number;
  bw: bigint;
}

/** Counts per UTC day, `YYYY-MM-DD`. */
export type DayCounts = Map<string, DayCount>;

/** The UTC day of an instant, `YYYY-MM-DD`. */
export function utcDay(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}

/** A `YYYY-MM-DD` as the instant Prisma stores in a DATE column. */
export function dayDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/** The day `n` days after `day` (before it when negative). */
export function addDays(day: string, n: number): string {
  const d = dayDate(day);
  d.setUTCDate(d.getUTCDate() + n);
  return utcDay(d);
}

/** The Redis hash fields of one day. */
export const dayField = (day: string, kind: 'api' | 'bw') => `${day}:${kind}`;

/** The hash of one project as counts per day; zeros and anything unreadable are left out. */
export function parseDayCounters(hash: Record<string, string> | null | undefined): DayCounts {
  const out: DayCounts = new Map();
  for (const [field, value] of Object.entries(hash ?? {})) {
    const m = /^(\d{4}-\d{2}-\d{2}):(api|bw)$/.exec(field);
    if (!m || !/^-?\d+$/.test(value) || Number(value) === 0) continue;
    const count = out.get(m[1]) ?? { api: 0, bw: BigInt(0) };
    if (m[2] === 'api') count.api = Number(value);
    else count.bw = BigInt(value);
    out.set(m[1], count);
  }
  return out;
}

export function sumDays(days: DayCounts): DayCount {
  let api = 0;
  let bw = BigInt(0);
  for (const d of days.values()) {
    api += d.api;
    bw += d.bw;
  }
  return { api, bw };
}

/**
 * Which counts belong to the month a usage row is in. Days of a later month wait in Redis until the
 * row's month is closed. A straggler from before the month (it was closed already) counts in the
 * running month, as it always did, on that month's first day: the days of a month add up to it.
 */
export function splitByMonth(days: DayCounts, monthStart: Date): { due: DayCounts; later: DayCounts } {
  const first = utcDay(monthStart);
  const next = utcDay(new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1)));
  const due: DayCounts = new Map();
  const later: DayCounts = new Map();
  for (const [day, count] of days) {
    if (day >= next) {
      later.set(day, count);
      continue;
    }
    const key = day < first ? first : day;
    const seen = due.get(key);
    due.set(key, seen ? { api: seen.api + count.api, bw: seen.bw + count.bw } : count);
  }
  return { due, later };
}

/** Add counts to the project's day rows; called inside the transaction that adds them to the month. */
export async function writeUsageDays(
  tx: Pick<Prisma.TransactionClient, 'projectUsageDay'>,
  project: { projectId: string; teamId: string },
  days: DayCounts,
): Promise<void> {
  for (const [day, count] of days) {
    const date = dayDate(day);
    const api = BigInt(count.api);
    await tx.projectUsageDay.upsert({
      where: { projectId_date: { projectId: project.projectId, date } },
      update: { apiRequests: { increment: api }, bandwidthBytes: { increment: count.bw }, teamId: project.teamId },
      create: { projectId: project.projectId, date, teamId: project.teamId, apiRequests: api, bandwidthBytes: count.bw },
    });
  }
}

/**
 * Redis counter of a project's function calls (`inv`) or compute milliseconds (`ms`) in a month (`202612`) or, for
 * the calls, on a UTC day (`20261224`).
 */
export function functionUsageKey(projectId: string, period: string, kind: 'inv' | 'ms'): string {
  return `fn:usage:${projectId}:${period}:${kind}`;
}
