import type { ReactNode } from 'react';
import { MessagesProvider } from '@/components/messages-provider';
import { pickMessages, type Namespace } from '@/lib/i18n/messages';
import { getRequestLocale } from '@/lib/i18n/request-locale';

/**
 * Gives the client components of a route segment their texts, on top of what the layouts above gave:
 * `<SegmentMessages namespaces={['auth']}>` around the children of a server layout.tsx. Only the named
 * namespaces travel to the browser. lib/__tests__/i18n-segments.test.ts checks that every page has
 * what it reads. See "Dashboard" in docs/ops/i18n-guards.md.
 */
export async function SegmentMessages({ namespaces, children }: { namespaces: readonly Namespace[]; children: ReactNode }) {
  const { locale } = await getRequestLocale();
  return <MessagesProvider messages={await pickMessages(locale, namespaces)}>{children}</MessagesProvider>;
}
