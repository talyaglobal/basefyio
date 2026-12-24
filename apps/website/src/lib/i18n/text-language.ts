/** The `lang` and `dir` of an element whose text is not in the language around it. Pure. */
import { DEFAULT_LOCALE, getLocale } from "@basefyio/i18n";

/** Spread on an element. Empty wherever the text is in the page's language, so an English page never carries it. */
export type TextLanguage = { lang?: string; dir?: "ltr" | "rtl" };
export type EnglishText = { lang?: string; dir?: "ltr" };

/** For English text (a body or a title without a translation) on a page in `locale`. */
export function englishText(locale: string): EnglishText {
  return locale === DEFAULT_LOCALE ? {} : { lang: DEFAULT_LOCALE, dir: "ltr" };
}

/**
 * For the site's own words where they may sit inside an English body: "Copy" on a code block, the
 * name of a table. They are in the reader's language whatever surrounds them.
 */
export function frameText(locale: string): TextLanguage {
  return locale === DEFAULT_LOCALE ? {} : { lang: locale, dir: getLocale(locale)?.dir ?? "ltr" };
}
