/**
 * Numbers in the reader's language. English prints what the site has always printed, which is not one
 * style: a grouped "50,000" in a plan table, a plain "2000" in a form message. Each helper keeps one of
 * them. Units written as words ("GB", "ms", "min") stay with the caller. Pure.
 */
import { DEFAULT_LOCALE, getLocale } from "@basefyio/i18n";

const isEnglish = (locale: string) => locale === DEFAULT_LOCALE;

/** Creating a formatter costs far more than using it, and a page uses a few kinds hundreds of times. They hold no state. */
const formatters = new Map<string, Intl.NumberFormat>();
function formatter(language: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${language} ${JSON.stringify(options)}`;
  let made = formatters.get(key);
  if (!made) formatters.set(key, (made = new Intl.NumberFormat(language, options)));
  return made;
}

/** `digits` is a number as English writes it without separators: the same value with the same decimals. */
function rewrite(digits: string, locale: string, options?: Intl.NumberFormatOptions, value = Number(digits)): string {
  const decimals = digits.split(".")[1]?.length ?? 0;
  return formatter(getLocale(locale)?.intl ?? locale, { ...options, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
}

const DOLLARS = { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" } as const;

/** "50,000". */
export function formatNumber(n: number, locale: string): string {
  return n.toLocaleString(isEnglish(locale) ? "en-US" : (getLocale(locale)?.intl ?? locale));
}

/** A figure English prints without separators, as `String()` or `toFixed()` wrote it: "2000", "99.95". */
export function formatFigure(figure: number | string, locale: string): string {
  return isEnglish(locale) ? String(figure) : rewrite(String(figure), locale);
}

/** "$20", "$1,450". `cents`: a price that is not whole has two decimals ("$19.50"). Always US dollars. */
export function formatUsd(usd: number, locale: string, { cents = false }: { cents?: boolean } = {}): string {
  if (cents && !Number.isInteger(usd)) return isEnglish(locale) ? `$${usd.toFixed(2)}` : rewrite(usd.toFixed(2), locale, DOLLARS);
  if (isEnglish(locale)) return `$${usd.toLocaleString("en-US")}`;
  return rewrite(String(Number(usd.toFixed(3))), locale, DOLLARS);
}

/** A rate in US dollars with as many decimals as it needs to stay readable ($0.0028, $0.1425). */
export function formatUsdRate(usd: number, locale: string): string {
  const digits = Math.max(2, Math.min(6, -Math.floor(Math.log10(usd)) + 3));
  const figure = usd === 0 ? "0" : usd >= 1 ? usd.toFixed(2) : usd.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
  return isEnglish(locale) ? `$${figure}` : rewrite(figure, locale, DOLLARS);
}

/** "90%". `sign` is how this place writes it in English: the status page has "99.95 %". */
export function formatPercent(figure: number | string, locale: string, sign: "%" | " %" = "%"): string {
  return isEnglish(locale) ? `${figure}${sign}` : rewrite(String(figure), locale, { style: "percent" }, Number(figure) / 100);
}

/** "99 – 99.9 %": English writes the sign once, the others as each figure on its own. */
export function formatPercentRange(from: number, to: number, locale: string): string {
  return `${isEnglish(locale) ? from : formatPercent(from, locale)} – ${formatPercent(to, locale, " %")}`;
}
