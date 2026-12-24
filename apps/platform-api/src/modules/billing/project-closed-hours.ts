/**
 * How long a project was closed (asleep, or deactivated by a team member) inside a billing period. Only
 * the time it was open is compute time: without this, a project that opened again was shown as if it had
 * been open all along.
 *
 * Read from the activity log, which has a line for every closing and opening. Pure, so it is tested
 * without a database.
 */

/** Titles the closings and openings are stored under (text-codes/activity-texts.ts, older wordings included). */
export const CLOSED_TITLES = ['Project deactivated', 'Project put to sleep'];
export const OPENED_TITLES = ['Project activated by a request', 'Project woken by a request', 'Project reactivated'];

export interface OpenCloseEvent {
  title: string;
  createdAt: Date;
}

export function closedHoursInPeriod(
  project: { status: string; pausedAt?: Date | null; createdAt: Date },
  events: readonly OpenCloseEvent[],
  period: { start: Date; end: Date },
  now: Date,
): number {
  const from = Math.max(period.start.getTime(), project.createdAt.getTime());
  const to = Math.min(period.end.getTime(), now.getTime());
  if (to <= from) return 0;

  const inside = events
    .filter((e) => e.createdAt.getTime() >= from && e.createdAt.getTime() <= to)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  let closed = 0;
  // The first line says what came before it: an opening ends a closing from before the period.
  let closedAt: number | null = inside.length && OPENED_TITLES.includes(inside[0].title) ? from : null;
  for (const e of inside) {
    const at = e.createdAt.getTime();
    if (CLOSED_TITLES.includes(e.title)) closedAt ??= at;
    else if (closedAt !== null) {
      closed += at - closedAt;
      closedAt = null;
    }
  }
  // Closed right now, and no line of this period says since when: `pausedAt` does, or it was closed all along.
  if (project.status !== 'ACTIVE') closedAt ??= Math.max(from, project.pausedAt?.getTime() ?? from);
  if (closedAt !== null) closed += Math.max(0, to - closedAt);
  return closed / 3_600_000;
}
