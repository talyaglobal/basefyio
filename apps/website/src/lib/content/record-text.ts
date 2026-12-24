/**
 * The text of an SEO record (a comparison, a guide, a glossary term, an integration, a use case) by path:
 * "rows.0.feature", "faqs.2.question". scripts/export-records.mjs writes it for the translators, and a
 * translation is laid over the English record by the same paths. Pure.
 */

/** What is not text for a reader: addresses, dates, code, product names and links between records. Everything else is. */
const NOT_TEXT: readonly RegExp[] = [
  /^(slug|updated|lastUpdated|name|competitor|yourApp|install|setup|usage|code)$/,
  /\.(url|href|competitorSource)$/,
  /^uses\.\d+$/,
];
/** `related` is a list of slugs in a glossary term and of [label, address] pairs in a guide. */
const isText = (path: string) => !NOT_TEXT.some((re) => re.test(path)) && !/^related\.\d+(\.1)?$/.test(path);

function map(value: unknown, path: string, text: (path: string, value: string) => string): unknown {
  if (typeof value === "string") return isText(path) ? text(path, value) : value;
  const at = (key: string | number) => (path ? `${path}.${key}` : String(key));
  if (Array.isArray(value)) return value.map((v, i) => map(v, at(i), text));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, map(v, at(k), text)]));
  return value;
}

/** Every text of the record by its path, in the order of the record. */
export function recordTexts(record: object): Record<string, string> {
  const out: Record<string, string> = {};
  map(record, "", (path, value) => (out[path] = value));
  return out;
}

/** The record with its texts replaced; a text the translation lacks stays English. */
export function withRecordTexts<T extends object>(record: T, texts: Record<string, string>): T {
  return map(record, "", (path, value) => texts[path] || value) as T;
}
