import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { consoleSectionLabel, formatConsoleTitle, type ConsoleTitleText } from '@/lib/console-titles';

/**
 * `generateMetadata` of one console route, in the request's language. `absolute` skips the root layout's
 * "%s | basefyio beta" template, which would otherwise give "Storage · basefyio console | basefyio beta".
 */
export function consoleMetadata(href: string): () => Promise<Metadata> {
  return async () => {
    const t = (await getTranslations('consoleShell')) as unknown as ConsoleTitleText;
    return { title: { absolute: formatConsoleTitle(t, consoleSectionLabel(t, href)) } };
  };
}
