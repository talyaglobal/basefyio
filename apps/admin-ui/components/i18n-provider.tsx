'use client';

import { createContext, useSyncExternalStore, type ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import type { AnyLocaleCode } from '@basefyio/i18n';
import { SERVER_TIME_ZONE, messageFallback, reportI18nError } from '@/lib/i18n/config';
import type { AppMessages } from '@/lib/i18n/messages';
import { setUiLocale } from '@/lib/format';

/** The languages this surface offers, English first (read by lib/i18n/use-language.ts). */
export const EnabledLocalesContext = createContext<readonly AnyLocaleCode[]>(['en']);

const never = () => () => {};

/** The viewer's zone; UTC when the browser reports one that Intl itself refuses ("Etc/Unknown"). */
function browserTimeZone(): string {
  try {
    const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone || SERVER_TIME_ZONE;
  } catch {
    return SERVER_TIME_ZONE;
  }
}

export function I18nProvider({
  locale,
  enabled,
  messages,
  children,
}: {
  locale: AnyLocaleCode;
  enabled: readonly AnyLocaleCode[];
  /** Of ROOT_NAMESPACES; the segments add theirs (components/segment-messages.tsx). */
  messages: Partial<AppMessages>;
  children: ReactNode;
}) {
  // While rendering, not in an effect: the components below format dates and numbers in this very pass.
  setUiLocale(locale);
  // UTC while hydrating, like the server's HTML; the viewer's zone right after (lib/i18n/config.ts).
  const timeZone = useSyncExternalStore(never, browserTimeZone, () => SERVER_TIME_ZONE);
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={messages}
      timeZone={timeZone}
      onError={reportI18nError}
      getMessageFallback={messageFallback}
    >
      <EnabledLocalesContext.Provider value={enabled}>{children}</EnabledLocalesContext.Provider>
    </NextIntlClientProvider>
  );
}
