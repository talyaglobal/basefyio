import type { Messages, NamespaceKeys, NestedKeyOf } from "next-intl";
import { getTranslations } from "next-intl/server";
import { getSiteLocale } from "@/lib/i18n/server";
import { hasTranslation, type ContentKind } from "@/lib/i18n/translations";
import { englishTranslator } from "./english-translator";
import type { Translator } from "./translator";

/**
 * getTranslations() for a <title>, a description, Open Graph text or JSON-LD. A page whose body has no
 * translation names the English address as its canonical, so its whole head is the English source;
 * only the visible frame follows the reader. Everywhere else this is getTranslations().
 */
export async function getHeadTranslations<Path extends NamespaceKeys<Messages, NestedKeyOf<Messages>>>(namespace: Path): Promise<Translator<Path>> {
  const { locale, contentLocale } = await getSiteLocale();
  return contentLocale === locale ? ((await getTranslations(namespace)) as Translator<Path>) : englishTranslator(namespace);
}

/** The catalog of a long page, read from another page (a list that names it): in the reader's language only when the whole page is. */
export async function getPageTranslations<Path extends NamespaceKeys<Messages, NestedKeyOf<Messages>>>(kind: ContentKind, slug: string, namespace: Path): Promise<Translator<Path>> {
  const { locale } = await getSiteLocale();
  return hasTranslation(kind, slug, locale) ? ((await getTranslations(namespace)) as Translator<Path>) : englishTranslator(namespace);
}
