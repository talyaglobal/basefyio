/**
 * Day labels for the admin charts. Search Console sends "2026-09-24", GA4 sends "20260924";
 * both are calendar days, so they are read and printed in UTC (no off-by-one near midnight)
 * and shown as "Sep 24" (the UI is English, like lib/format.ts) rather than cut up as a raw string.
 */
export function formatChartDate(raw: string, locale = 'en-US'): string {
  const iso = raw.length === 8 && /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : raw.slice(0, 10);
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "08:00 UTC (11:00 Europe/Istanbul)": a UTC schedule time next to the same moment in the browser's zone. */
export function utcTimeWithLocal(hourUtc: number, now: Date = new Date(), locale = 'en-US', timeZone?: string): string {
  const utc = `${String(hourUtc).padStart(2, '0')}:00 UTC`;
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc));
  let zone = timeZone;
  try {
    zone = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const local = at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: zone });
    return zone === 'UTC' ? utc : `${utc} (${local} ${zone})`;
  } catch {
    return utc;
  }
}
