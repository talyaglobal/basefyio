import { getRequestConfig } from "next-intl/server";
import { getSiteLocale } from "@/lib/i18n/server";
import { englishFallback, mergeMessages, type Messages } from "@/lib/i18n/messages";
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

/**
 * The language and the messages of one request, for next-intl. The language is the middleware's
 * decision (x-bf-locale). Every catalog is laid over the English one, so a missing translation shows
 * English, and a broken one never shows its key and never throws in production.
 */
export default getRequestConfig(async () => {
  const { locale } = await getSiteLocale();
  const entries = Object.entries(ENGLISH).map(
    async ([namespace, english]) => [namespace, mergeMessages(english, await translated(locale, namespace))] as const,
  );
  return {
    locale,
    messages: Object.fromEntries(await Promise.all(entries)),
    timeZone: "UTC",
    onError(error) {
      if (process.env.NODE_ENV !== "production") throw error;
      console.error("[i18n]", locale, error.message);
    },
    getMessageFallback: ({ namespace, key }) => englishFallback(ENGLISH, namespace ? `${namespace}.${key}` : key),
  };
});
