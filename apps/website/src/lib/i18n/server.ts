import { headers } from "next/headers";
import { siteLocales } from "./enabled";
import { CONTENT_LOCALE_HEADER, LOCALE_HEADER, LOCALE_SOURCE_HEADER, type SiteLocaleSource } from "./routing";
import { englishText, type EnglishText } from "./text-language";
import { isTranslatedPath } from "./translations";

export interface SiteLocale {
  /** The language of the frame: menus, headings of the template, buttons. */
  locale: string;
  source: SiteLocaleSource;
  enabled: string[];
  /** The language of the page's own text, its <head> and its JSON-LD: `locale`, or "en" while the body has no translation. */
  contentLocale: string;
}

/**
 * The language of this request, as the middleware decided it. English with source "none" where the
 * middleware did not run: a missing file's 404 page, and /design, which is rendered at build time.
 */
export async function getSiteLocale(): Promise<SiteLocale> {
  const h = await headers();
  const enabled = siteLocales();
  const wanted = h.get(LOCALE_HEADER);
  if (!wanted || !enabled.includes(wanted)) return { locale: "en", source: "none", enabled, contentLocale: "en" };
  return {
    locale: wanted,
    source: (h.get(LOCALE_SOURCE_HEADER) ?? "none") as SiteLocaleSource,
    enabled,
    contentLocale: h.get(CONTENT_LOCALE_HEADER) === wanted ? wanted : "en",
  };
}

/**
 * Attributes by page: `language("/blog/x")` for an element that shows that page's own text (its body,
 * or its title in a list), nothing where the text is in the reader's language.
 */
export async function recordLanguage(): Promise<(path: string) => EnglishText> {
  const { locale } = await getSiteLocale();
  return (path) => (isTranslatedPath(path, locale) ? {} : englishText(locale));
}

/** Attributes for the element that holds an English body on a page in another language; nothing otherwise. */
export async function bodyLanguage(path: string): Promise<EnglishText> {
  return (await recordLanguage())(path);
}

/** As bodyLanguage(), for the page being rendered: for components inside a body that do not know its address. */
export async function currentBodyLanguage(): Promise<EnglishText> {
  const { locale, contentLocale } = await getSiteLocale();
  return contentLocale === locale ? {} : englishText(locale);
}
