/** Canonical and hreflang addresses of one page. Pure; the callers read the request. */
import { ADDRESS_MODE, isUnlocalizedPath, localizeAbsoluteUrl, type AddressMode } from "./href.ts";
import { hasTranslation, isTranslatedPath, type HasTranslation } from "./translations.ts";

export interface PageAddresses {
  /** This page in this language, or the English address when the page has no translation or languages share one address. */
  canonical: string;
  /** hreflang → address, "x-default" (English) last. Absent unless the page has an address in more than one enabled language. */
  languages?: Record<string, string>;
  /** The language of the page's own text: `locale`, or "en" when the page has no translation. */
  contentLocale: string;
}

export function pageAddresses(input: {
  /** The page's absolute English address. */
  url: string;
  /** Its app path ("/docs/auth" also on the docs host). */
  path: string;
  locale: string;
  enabled: ReadonlyArray<string>;
  has?: HasTranslation;
  mode?: AddressMode;
}): PageAddresses {
  const { url, path, locale, enabled, has = hasTranslation, mode = ADDRESS_MODE } = input;
  if (isUnlocalizedPath(path) || !isTranslatedPath(path, locale, has)) return { canonical: url, contentLocale: "en" };
  const canonical = localizeAbsoluteUrl(url, locale, mode);
  const addresses: Record<string, string> = {};
  for (const code of enabled) {
    if (!isTranslatedPath(path, code, has)) continue;
    const address = localizeAbsoluteUrl(url, code, mode);
    // The pseudo-locale has no address of its own, and in plain mode no language has.
    if (code === "en" || address !== url) addresses[code] = address;
  }
  if (Object.keys(addresses).length < 2) return { canonical, contentLocale: locale };
  return { canonical, languages: { ...addresses, "x-default": url }, contentLocale: locale };
}
