import type { Messages, NamespaceKeys, NestedKeyOf } from "next-intl";
import { getTranslations } from "next-intl/server";
import { getSiteLocale } from "@/lib/i18n/server";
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
