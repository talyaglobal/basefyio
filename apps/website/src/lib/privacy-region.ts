export type PrivacyRegion = "tr" | "eu" | "us";

// EEA countries and the United Kingdom. Switzerland, Russia and the rest of "Europe/" are not GDPR.
const EU_ZONES = new Set([
  ...[
    "Amsterdam", "Athens", "Berlin", "Bratislava", "Brussels", "Bucharest", "Budapest", "Busingen",
    "Copenhagen", "Dublin", "Helsinki", "Lisbon", "Ljubljana", "London", "Luxembourg", "Madrid",
    "Malta", "Mariehamn", "Nicosia", "Oslo", "Paris", "Prague", "Riga", "Rome", "Sofia",
    "Stockholm", "Tallinn", "Vaduz", "Vienna", "Vilnius", "Warsaw", "Zagreb",
  ].map((city) => `Europe/${city}`),
  "Asia/Nicosia", "Atlantic/Azores", "Atlantic/Canary", "Atlantic/Madeira", "Atlantic/Reykjavik",
]);

const US_ZONES = new Set([
  ...[
    "Adak", "Anchorage", "Boise", "Chicago", "Denver", "Detroit", "Juneau", "Los_Angeles",
    "Menominee", "Metlakatla", "New_York", "Nome", "Phoenix", "Sitka", "Yakutat",
  ].map((city) => `America/${city}`),
  "Pacific/Honolulu",
]);

/**
 * Which regional privacy notice to open first, from the browser's time zone. Consent never rests on
 * the country Cloudflare reports for the connection (that header picks the page language and nothing
 * else), and every notice stays readable whatever this returns. `"us"` is the
 * only region where analytics may load before a choice (see `needsOptIn` in consent.ts): a zone
 * that is not recognised returns null and is treated as opt-in.
 */
export function regionForTimeZone(zone: string | undefined): PrivacyRegion | null {
  if (!zone) return null;
  if (zone === "Europe/Istanbul" || zone === "Asia/Istanbul") return "tr";
  if (EU_ZONES.has(zone)) return "eu";
  if (US_ZONES.has(zone) || /^America\/(Indiana|Kentucky|North_Dakota)\//.test(zone)) return "us";
  return null;
}
