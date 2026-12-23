/**
 * The number to hand an ICU plural for a plan limit, or null when the limit has no number:
 * `formatted` is what formatPlanCount() printed, which is digits only for a capped limit.
 */
export function cappedCount(formatted: string, value: number | string | null | undefined): number | null {
  return /^\d/.test(formatted) ? Number(value) : null;
}
