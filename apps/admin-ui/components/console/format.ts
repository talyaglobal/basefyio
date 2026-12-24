import { uiLocale } from '@/lib/format';

export { formatUsd } from '@/lib/format-usd';

export { formatBytes, formatDate, formatInstant as formatDateTime, formatNumber, formatPercent, utcIso } from '@/lib/format';

/** A count for a table cell or a tile, in the interface language: "9,999", "10K", "1.5M" in English. */
export function formatCount(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n < 10_000) return n.toLocaleString(uiLocale());
  const digits = n >= 1_000_000 && n < 10_000_000 ? 1 : 0;
  return new Intl.NumberFormat(uiLocale(), { notation: 'compact', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}
