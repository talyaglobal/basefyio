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
export function formatUsageSize(value: string | number | null): string {
  const bytes = typeof value === 'string' ? parseInt(value, 10) : value;
  if (!bytes) return '0 B';
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${formatFixed(bytes / Math.pow(1024, i), 1)} ${SIZES[i]}`;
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
