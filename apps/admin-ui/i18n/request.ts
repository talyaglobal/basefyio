import { getRequestConfig } from 'next-intl/server';
import { SERVER_TIME_ZONE, messageFallback, reportI18nError } from '@/lib/i18n/config';
import { loadMessages } from '@/lib/i18n/messages';
import { getRequestLocale } from '@/lib/i18n/request-locale';

/** next-intl's per-request configuration (wired in next.config.js). Dashboard URLs carry no language. */
export default getRequestConfig(async ({ locale: override }) => {
  const locale = override ?? (await getRequestLocale()).locale;
  return {
    locale,
    messages: await loadMessages(locale),
    timeZone: SERVER_TIME_ZONE,
    onError: reportI18nError,
    getMessageFallback: messageFallback,
  };
});
