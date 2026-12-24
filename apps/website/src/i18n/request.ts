import { getRequestConfig } from "next-intl/server";
import { getSiteLocale } from "@/lib/i18n/server";
import { englishFallback } from "@/lib/i18n/messages";
import { ENGLISH } from "./english";
import { messagesOf } from "./locale-messages";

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
