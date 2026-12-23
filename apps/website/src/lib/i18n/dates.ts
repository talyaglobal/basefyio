/** Dates written out in the reader's language. In UTC, so the server and the reader agree. Pure. */
import { getLocale } from "@basefyio/i18n";

const FORMAT = {
  /** "December 14, 2026" */
  long: { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" },
  /** "Dec 14, 2026" */
  medium: { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" },
} as const;

/** `iso` is an ISO day or date-time; anything else comes back as it is. English dates are month first. */
export function formatDate(iso: string, locale: string, style: keyof typeof FORMAT = "long"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : (getLocale(locale)?.intl ?? locale), FORMAT[style]).format(d);
}
