import { getRequestConfig } from "next-intl/server";
import { getSiteLocale } from "@/lib/i18n/server";
import { englishFallback, mergeMessages, oncePerLocale, type Messages } from "@/lib/i18n/messages";
import SOURCE_ONLY from "../../messages/source-only.json";
import { ENGLISH } from "./english";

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
const messagesOf = oncePerLocale(merged, process.env.NODE_ENV === "production");

/**
 * The language and the messages of one request, for next-intl. The language is the middleware's
 * decision (x-bf-locale). A broken translation never shows its key and never throws in production.
 */
export default getRequestConfig(async () => {
  const { locale } = await getSiteLocale();
  return {
    locale,
    messages: await messagesOf(locale),
    timeZone: "UTC",
    onError(error) {
      if (process.env.NODE_ENV !== "production") throw error;
      console.error("[i18n]", locale, error.message);
    },
    getMessageFallback: ({ namespace, key }) => englishFallback(ENGLISH, namespace ? `${namespace}.${key}` : key),
  };
});
