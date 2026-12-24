import { uiLocale } from '@/lib/format';
import { PLAN_CURRENCY } from '@/lib/billing-summary';

const SIZES = ['B', 'KB', 'MB', 'GB', 'TB'];

/** A number with exactly this many decimals and no thousands separator, in the language's own digits. */
export function formatFixed(n: number, digits: number): string {
  // toFixed first: Intl rounds 1.45 up, toFixed (what these pages always printed) down.
  return Number(n.toFixed(digits)).toLocaleString(uiLocale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  });
}

/**
 * The sizes of the plan cards and the usage meters: always one decimal ("5.0 GB"), unlike
 * formatBytes() in lib/format.ts.
 */
export function formatUsageSize(value: string | number | null, digits = 1): string {
  const bytes = typeof value === 'string' ? parseInt(value, 10) : value;
  if (!bytes) return '0 B';
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${formatFixed(bytes / Math.pow(1024, i), digits)} ${SIZES[i]}`;
}

/** More decimals than this say nothing to a reader. */
const MAX_PAIR_DIGITS = 6;

/**
 * What is used and what is allowed. Two different sizes never read the same: a small overrun is
 * "8.02 GB" of "8.00 GB", not "8.0 GB of 8.0 GB". A limit of null is no limit.
 */
export function formatUsagePair(used: number, limit: number): [string, string];
export function formatUsagePair(used: number, limit: number | null): [string, string | null];
export function formatUsagePair(used: number, limit: number | null): [string, string | null] {
  if (limit === null) return [formatUsageSize(used), null];
  let digits = 1;
  while (used !== limit && digits < MAX_PAIR_DIGITS && formatUsageSize(used, digits) === formatUsageSize(limit, digits)) digits++;
  return [formatUsageSize(used, digits), formatUsageSize(limit, digits)];
}

function formatDollars(n: number, digits: number): string {
  return new Intl.NumberFormat(uiLocale(), {
    style: 'currency',
    currency: PLAN_CURRENCY.toUpperCase(),
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
}

/** A cost in dollars with two decimals; a tiny amount reads "< $0.01", not "$0.00". The console has its own, in English (format-usd.ts). */
export function formatCost(n: number): string {
  return n > 0 && n < 0.005 ? `<\u00a0${formatDollars(0.01, 2)}` : formatDollars(n, 2);
}

/** A usage rate in dollars, with more decimals the smaller it is; null when there is no charge. */
export function formatRate(n: number): string | null {
  if (n === 0) return null;
  return formatDollars(n, n >= 1 ? 2 : n >= 0.01 ? 3 : 4);
}

/** The price of a plan from cents, without decimals when there are none: "$20", "$20.50". */
export function formatPlanPrice(cents: number): string {
  const digits = cents % 100 === 0 ? 0 : 2;
  return Number((cents / 100).toFixed(digits)).toLocaleString(uiLocale(), {
    style: 'currency',
    currency: PLAN_CURRENCY.toUpperCase(),
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  });
}
