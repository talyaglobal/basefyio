import { getLocale } from '@basefyio/i18n';

// One locale for every date and number the UI prints: the language of the interface, whatever the
// browser prefers. In English, dates read "Oct 21, 2026" and numbers "1,000".
const DEFAULT_INTL = 'en-US';
let activeIntl: string | null = null;

/** Called by components/i18n-provider.tsx whenever it renders. Ignored on a server, see uiLocale(). */
export function setUiLocale(code: string): void {
  if (typeof document !== 'undefined') activeIntl = getLocale(code)?.intl ?? DEFAULT_INTL;
}

/**
 * The `Intl` locale of the interface, for code outside React too. Before the provider has rendered it
 * is the language the server wrote on <html>.
 * On a server it is always English: one process renders many requests at once, so a module variable
 * would leak one visitor's language into another's page. Text that is formatted in the server's HTML
 * takes next-intl's useFormatter()/getFormatter(), which know their request.
 */
export function uiLocale(): string {
  if (typeof document === 'undefined') return DEFAULT_INTL;
  return (activeIntl ??= getLocale(document.documentElement.lang)?.intl ?? DEFAULT_INTL);
}

/** Building an Intl formatter is slow, so the two that tables call per row are kept per locale. */
function perLocale(options: Intl.DateTimeFormatOptions): (d: Date) => string {
  const byLocale = new Map<string, Intl.DateTimeFormat>();
  return (d) => {
    const locale = uiLocale();
    let fmt = byLocale.get(locale);
    if (!fmt) byLocale.set(locale, (fmt = new Intl.DateTimeFormat(locale, options)));
    return fmt.format(d);
  };
}

type DateInput = string | number | Date | null | undefined;

function toDate(value: DateInput): Date | null {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const dateText = perLocale({ year: 'numeric', month: 'short', day: 'numeric' });
// Times always carry the viewer's time zone ("GMT+3"), so a stored UTC instant is never read as local.
const dateTimeText = perLocale({
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
});

/** "Oct 21, 2026"; "—" for a missing or invalid date. */
export function formatDate(value: DateInput): string {
  const d = toDate(value);
  return d ? dateText(d) : '—';
}

/** "Oct 21, 2026, 11:21 PM GMT+3"; "—" for a missing or invalid date. */
export function formatDateTime(value: DateInput): string {
  const d = toDate(value);
  return d ? dateTimeText(d) : '—';
}

/**
 * "Dec 13, 2026, 02:10 GMT+3": 24-hour clock (hourCycle h23, so midnight is 00:10, never 24:10) with the zone named.
 * Pass `timeZone` to pin the zone (tests, UTC); omitted, it is the viewer's own.
 */
export function formatInstant(value: DateInput, timeZone?: string): string {
  const d = toDate(value);
  if (!d) return '—';
  return new Intl.DateTimeFormat(uiLocale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
    ...(timeZone ? { timeZone } : {}),
  }).format(d);
}

/** "2026-12-13T23:10:00.000Z" for a tooltip, so a local reading can be checked against UTC logs; '' when missing. */
export function utcIso(value: DateInput): string {
  const d = toDate(value);
  return d ? d.toISOString() : '';
}

/** "2026-12-19" (the value of an <input type="date">) -> "Dec 19, 2026"; "" or anything else -> "". Read as a calendar date, never shifted by the time zone. */
export function formatDateInputValue(value: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!m) return '';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return '';
  return new Intl.DateTimeFormat(uiLocale(), { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(date);
}

/** A long id for a table cell: UUIDs keep their first 8 characters, other ids are cut at 12; short values stay whole. */
export function shortId(id: string | null | undefined): string {
  if (!id) return '';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return `${id.slice(0, 8)}…`;
  return id.length > 16 ? `${id.slice(0, 12)}…` : id;
}

/** Digits grouped the way the language does it ("1,000" in English). */
export function formatNumber(n: number | null | undefined): string {
  return n == null ? '—' : n.toLocaleString(uiLocale());
}

/**
 * A share of 100 as the language writes it: 45 is "45%" in English, "45\u00a0%" in German, "%45" in Turkish. At most two
 * decimals, or exactly `digits`.
 */
export function formatPercent(value: number | null | undefined, digits?: number): string {
  if (value == null) return '—';
  return new Intl.NumberFormat(uiLocale(), { style: 'percent', minimumFractionDigits: digits ?? 0, maximumFractionDigits: digits ?? 2 }).format(value / 100);
}

/** "a, b and c" the way the language joins a list. */
export function formatList(items: string[]): string {
  return new Intl.ListFormat(uiLocale(), { type: 'conjunction' }).format(items);
}

/** "AUTH_ROLE_UPDATED_TO_ROOT" -> "Auth role updated to root"; anything else is returned unchanged. */
export function humanizeCode(code: string | null | undefined): string {
  if (!code) return '—';
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(code)) return code;
  const words = code.toLowerCase().split('_').join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const UUID_SRC = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// Built with String.raw so `\s`, `\(`, `\)` and `\b` reach the RegExp intact (in a plain template literal
// they lose their backslash and the pattern turns into "any uuid").
/** A bare "(uuid)", with the space before it. */
const PAREN_UUID = new RegExp(String.raw`\s*\(${UUID_SRC}\)`, 'gi');
/** "team:uuid" / "user: uuid" -> the word before it. */
const LABEL_UUID = new RegExp(String.raw`\b(\w+):\s*${UUID_SRC}`, 'gi');

/**
 * Alert text as stored holds codes and ids ("AUTH_USER_DEACTIVATED … (uuid) on team:uuid"); show words only.
 * Only an id in bare parentheses and an id right after "word:" are hidden. Any other id stays, so alerts that
 * name their project ("Project "Shop" (id <uuid>): …", "(verification <uuid>)") keep what the reader needs.
 */
export function humanizeMessage(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replace(PAREN_UUID, '')
    .replace(LABEL_UUID, '$1')
    .replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, (m) => humanizeCode(m).toLowerCase());
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** Binary units (1 MB = 1024 KB) that step up on their own, so one size reads the same on every screen: "8.95 GB", "2.42 KB", "0 B". */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toLocaleString(uiLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${BYTE_UNITS[i]}`;
}
