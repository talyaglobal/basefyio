import { createTranslator } from "next-intl";
import type { Messages as Catalog, NamespaceKeys, NestedKeyOf } from "next-intl";
import { mergeMessages, oncePerLocale, type Messages } from "@/lib/i18n/messages";
import SOURCE_ONLY from "../../messages/source-only.json";
import { ENGLISH } from "./english";
import type { Translator } from "./translator";

async function translated(locale: string, namespace: string): Promise<Messages | undefined> {
  if (locale === "en" || SOURCE_ONLY.includes(namespace)) return undefined;
  try {
    return (await import(`../../messages/${locale}/${namespace}.json`)).default;
  } catch {
    return undefined; // Not translated yet: English.
  }
}

/** Every catalog, laid over the English one, so a missing translation shows English. */
async function merged(locale: string): Promise<Messages> {
  const entries = Object.entries(ENGLISH).map(
    async ([namespace, english]) => [namespace, mergeMessages(english, await translated(locale, namespace))] as const,
  );
  return Object.fromEntries(await Promise.all(entries));
}

/**
 * Merged once per language in production, not on every request; `next dev` reads the files again, so an
 * edited catalog shows. The object is shared by all requests and therefore frozen. Its readers only
 * read: next-intl looks messages up, and pickMessages (lib/i18n/messages.ts) copies what it hands on.
 */
export const messagesOf = oncePerLocale(merged, process.env.NODE_ENV === "production");

/** A translator for a language of its own choice, not the request's: for what is made once per language (the search index). */
export async function translatorFor<Path extends NamespaceKeys<Catalog, NestedKeyOf<Catalog>>>(locale: string, namespace: Path): Promise<Translator<Path>> {
  return createTranslator({ locale, messages: await messagesOf(locale), namespace: namespace as never, timeZone: "UTC" }) as unknown as Translator<Path>;
}
