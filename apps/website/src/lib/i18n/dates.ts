/** Dates and times written out in the reader's language. In UTC, so the server and the reader agree. Pure. */
import { DEFAULT_LOCALE, getLocale } from "@basefyio/i18n";

/** `english`: the order English uses in this place. Some are month first, some day first; both stay as they are. */
const FORMAT = {
  /** "December 14, 2026" */
  long: { english: "en-US", options: { year: "numeric", month: "long", day: "numeric" } },
  /** "Dec 14, 2026" */
  medium: { english: "en-US", options: { year: "numeric", month: "short", day: "numeric" } },
  /** "14 Dec 2026" */
  short: { english: "en-GB", options: { year: "numeric", month: "short", day: "numeric" } },
  /** "December 2026" */
  month: { english: "en-GB", options: { year: "numeric", month: "long" } },
  /** "14 Dec 2026, 09:05"; formatDateTime() adds the zone. */
  dateTime: { english: "en-GB", options: { dateStyle: "medium", timeStyle: "short" } },
} as const satisfies Record<string, { english: string; options: Intl.DateTimeFormatOptions }>;

const code = (locale: string, english: string) => (locale === DEFAULT_LOCALE ? english : (getLocale(locale)?.intl ?? locale));

/** Creating a formatter costs far more than using it, and a page uses a few kinds hundreds of times. They hold no state. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(language: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${language} ${JSON.stringify(options)}`;
  let made = formatters.get(key);
  if (!made) formatters.set(key, (made = new Intl.DateTimeFormat(language, options)));
  return made;
}

/** `iso` is an ISO day or date-time; anything else comes back as it is. */
export function formatDate(iso: string, locale: string, style: keyof typeof FORMAT = "long"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const { english, options } = FORMAT[style];
  return formatter(code(locale, english), { ...options, timeZone: "UTC" }).format(d);
}

/** The day in figures: "2026-12-14" in English, "14.12.2026" and the like elsewhere. */
export function formatDay(iso: string, locale: string): string {
  if (locale === DEFAULT_LOCALE) return iso.slice(0, 10);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return formatter(code(locale, "en-US"), { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" }).format(d);
}

/** "14 Dec 2026, 09:05 UTC" */
export function formatDateTime(iso: string, locale: string): string {
  return `${formatDate(iso, locale, "dateTime")} UTC`;
}

/** "09:05" on the clock of the device this runs on: for the browser only. */
export function formatClock(d: Date, locale: string): string {
  return new Intl.DateTimeFormat(code(locale, "en-GB"), { hour: "2-digit", minute: "2-digit" }).format(d);
}
