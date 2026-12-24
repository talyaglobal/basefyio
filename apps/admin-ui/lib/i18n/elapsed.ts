import type { useFormatter } from 'next-intl';
import { uiLocale } from '../format';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Languages whose narrow form drops the words that say "ago": ru "-5 мин", fr "-5 min" read as negative numbers,
 * and de "vor 5 m" does not say of what. They get the short form ("5 мин. назад", "il y a 5 min", "vor 5 Min.").
 */
const NO_NARROW = new Set(['ru', 'fr', 'de']);

/**
 * How long ago, rounded down, in the reader's language: "5m ago", "3h ago", "2d ago" (short instead of narrow where NO_NARROW says so; `style: 'long'`:
 * "5 minutes ago"). Under a minute, and for a time ahead of this clock, it is `justNow`, or the
 * language's own "now". `format` is useFormatter(), `now` is Date.now() in an event or in text that is only
 * ever drawn in the browser, and useNow({ updateInterval: 60_000 }) in text the server draws too.
 */
export function elapsed(
  format: Pick<ReturnType<typeof useFormatter>, 'relativeTime'>,
  from: Date | string | number,
  now: Date | number,
  { style = NO_NARROW.has(uiLocale().split('-')[0]) ? 'short' : 'narrow', justNow }: { style?: Intl.RelativeTimeFormatStyle; justNow?: string } = {},
): string {
  const end = Number(now);
  const passed = Math.max(0, end - new Date(from).getTime());
  const [unit, size] = passed < HOUR ? (['minute', MINUTE] as const) : passed < DAY ? (['hour', HOUR] as const) : (['day', DAY] as const);
  const count = Math.floor(passed / size);
  if (count === 0) return justNow ?? format.relativeTime(end, { now: end, unit: 'second', style });
  // A whole number of units: the formatter rounds to the nearest one, and "1h ago" after 40 minutes is wrong.
  return format.relativeTime(end - count * size, { now: end, unit, style });
}
