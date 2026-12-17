/**
 * Calendar rules for prepaid monthly billing (no processor subscription):
 * which billing days are due on a date, when the next charge falls, and which
 * cycle a charge belongs to. Dates use the process's local time zone, as the
 * rest of the renewal job does (the API runs in UTC).
 *
 * A stored billing day of 29, 30 or 31 is kept as it is; in a shorter month it
 * falls on that month's last day, so February is never skipped.
 */

/** How far back the renewal job still charges a renewal it missed (an outage, a failed job). */
export const RENEWAL_CATCH_UP_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

/** The day a billing day falls on in a given month: 29-31 become the last day of a shorter month. */
export function billingDayIn(year: number, month: number, billingDay: number): number {
  return Math.min(billingDay, daysInMonth(year, month));
}

/** The stored billing days that are due on `date`: its own day, and 29-31 on the last day of a shorter month. */
export function billingDaysDueOn(date: Date): number[] {
  const day = date.getDate();
  const last = daysInMonth(date.getFullYear(), date.getMonth());
  if (day < last) return [day];
  const days: number[] = [];
  for (let d = day; d <= 31; d++) days.push(d);
  return days;
}

/**
 * The first date after `from`'s calendar day on which the billing day falls,
 * keeping `from`'s time of day. Jan 31 with day 31 gives Feb 28 (or 29), then
 * Mar 31; the old `setMonth(+1)` gave Mar 3 and skipped February.
 */
export function nextBillingDateAfter(from: Date, billingDay: number): Date {
  const y = from.getFullYear();
  const m = from.getMonth();
  const next = new Date(from);
  const thisMonth = billingDayIn(y, m, billingDay);
  if (thisMonth > from.getDate()) {
    next.setFullYear(y, m, thisMonth);
    return next;
  }
  const ny = m === 11 ? y + 1 : y;
  const nm = (m + 1) % 12;
  next.setFullYear(ny, nm, billingDayIn(ny, nm, billingDay));
  return next;
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * The due date of the renewal the job is about to charge: the stored
 * `nextBillingDate` when it has passed within the catch-up window (a missed or
 * retried renewal), otherwise `now` (the billing day itself).
 */
export function renewalDueDate(nextBillingDate: Date | null | undefined, now: Date): Date {
  if (
    nextBillingDate &&
    nextBillingDate.getTime() <= now.getTime() &&
    nextBillingDate.getTime() >= now.getTime() - RENEWAL_CATCH_UP_DAYS * DAY_MS
  ) {
    return nextBillingDate;
  }
  return now;
}

/** `YYYY-MM` of the due date: one renewal per subscription per cycle. */
export function billingCycleKey(due: Date): string {
  return `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * The renewal for this due date has already been charged: the paid period
 * started on or after the due day (a charge earlier today, an upgrade made this
 * morning that set today as the billing day, a Payfyio settlement).
 */
export function alreadyChargedForDue(currentPeriodStart: Date | null | undefined, due: Date): boolean {
  return !!currentPeriodStart && currentPeriodStart.getTime() >= startOfLocalDay(due).getTime();
}
