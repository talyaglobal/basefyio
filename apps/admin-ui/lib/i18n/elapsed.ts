import type { useFormatter } from 'next-intl';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long ago, rounded down, in the reader's language: "5m ago", "3h ago", "2d ago" (`style: 'long'`:
 * "5 minutes ago"). Under a minute, and for a time ahead of this clock, it is `justNow`, or the
 * language's own "now". `format` is useFormatter(), `now` is Date.now() in an event or in text that is only
 * ever drawn in the browser, and useNow({ updateInterval: 60_000 }) in text the server draws too.
 */
export function elapsed(
  format: Pick<ReturnType<typeof useFormatter>, 'relativeTime'>,
  from: Date | string | number,
  now: Date | number,
  { style = 'narrow', justNow }: { style?: Intl.RelativeTimeFormatStyle; justNow?: string } = {},
): string {
  const end = Number(now);
  const passed = Math.max(0, end - new Date(from).getTime());
  const [unit, size] = passed < HOUR ? (['minute', MINUTE] as const) : passed < DAY ? (['hour', HOUR] as const) : (['day', DAY] as const);
  const count = Math.floor(passed / size);
  if (count === 0) return justNow ?? format.relativeTime(end, { now: end, unit: 'second', style });
  // A whole number of units: the formatter rounds to the nearest one, and "1h ago" after 40 minutes is wrong.
  return format.relativeTime(end - count * size, { now: end, unit, style });
}
