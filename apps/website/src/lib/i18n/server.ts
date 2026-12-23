import { headers } from "next/headers";
import { siteLocales } from "./enabled";
import { LOCALE_HEADER, LOCALE_SOURCE_HEADER, type SiteLocaleSource } from "./routing";
import { isTranslatedPath } from "./translations";

/**
 * The language of this request, as the middleware decided it. English with source "none" where the
 * middleware did not run: a missing file's 404 page, and /design, which is rendered at build time.
 */
export async function getSiteLocale(): Promise<{ locale: string; source: SiteLocaleSource; enabled: string[] }> {
  const h = await headers();
  const enabled = siteLocales();
  const wanted = h.get(LOCALE_HEADER);
  if (!wanted || !enabled.includes(wanted)) return { locale: "en", source: "none", enabled };
  return { locale: wanted, source: (h.get(LOCALE_SOURCE_HEADER) ?? "none") as SiteLocaleSource, enabled };
}

/** Attributes for the element that holds an English body on a page in another language; nothing otherwise. */
export async function bodyLanguage(path: string): Promise<{ lang?: string; dir?: "ltr" }> {
  const { locale } = await getSiteLocale();
  return isTranslatedPath(path, locale) ? {} : { lang: "en", dir: "ltr" };
}
