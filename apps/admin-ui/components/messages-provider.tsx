'use client';

import { useMemo, type ReactNode } from 'react';
import { NextIntlClientProvider, useLocale, useMessages } from 'next-intl';
import type { AppMessages } from '@/lib/i18n/messages';

/**
 * The browser half of SegmentMessages. next-intl replaces the messages of an outer provider, so they
 * are laid together here; time zone and error handling are inherited from I18nProvider.
 */
export function MessagesProvider({ messages, children }: { messages: Partial<AppMessages>; children: ReactNode }) {
  const outer = useMessages();
  const all = useMemo(() => ({ ...outer, ...messages }), [outer, messages]);
  return (
    <NextIntlClientProvider locale={useLocale()} messages={all}>
      {children}
    </NextIntlClientProvider>
  );
}
