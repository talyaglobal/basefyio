/**
 * Page size of the Data editor grid (feedback #589). The project setting
 * "Data editor page size" is the largest page the editor may load; the grid
 * defaults to a light 50 rows and offers every size up to that setting.
 */
export const DEFAULT_PAGE_SIZE = 50;
const STEPS = [50, 100, 250, 500, 1000, 10000, 100000];

/** The sizes the grid offers: the steps within the project setting (always at least 50). */
export function pageSizeOptions(cap: number): number[] {
  const max = Number.isFinite(cap) && cap >= 1 ? cap : 1000;
  const sizes = STEPS.filter((n) => n <= max);
  if (!sizes.includes(max) && max < STEPS[0]) sizes.push(max);
  return sizes.length ? sizes : [DEFAULT_PAGE_SIZE];
}

/** A saved or requested size, pulled back to the nearest offered size at or below the setting. */
export function clampPageSize(size: number, cap: number): number {
  const options = pageSizeOptions(cap);
  if (!Number.isFinite(size)) return Math.min(DEFAULT_PAGE_SIZE, options[options.length - 1]);
  const fits = options.filter((n) => n <= size);
  return fits.length ? fits[fits.length - 1] : options[0];
}

/** Plan ceilings for the setting (mirrors the API): Free 1,000, Pro 10,000, Business and Enterprise 100,000. */
export function planRowCeiling(planName: string | undefined | null, enterprise?: boolean): number {
  if (enterprise) return 100000;
  switch ((planName ?? 'free').toLowerCase()) {
    case 'pro': return 10000;
    case 'business':
    case 'enterprise': return 100000;
    default: return 1000;
  }
}

/** The plan to get for a page this large. A Business plan allows it too, but it is no longer offered. */
export function planNeededFor(rows: number): string {
  return rows > 10000 ? 'Enterprise' : 'Pro';
}
