import type { Metadata } from 'next';
import { CONSOLE_TITLES, formatConsoleTitle } from '@/lib/console-titles';

/**
 * Server-side metadata of one console route. `absolute` skips the root layout's
 * "%s | basefyio beta" template, which would otherwise give "Storage · basefyio console | basefyio beta".
 */
export function consoleMetadata(href: string): Metadata {
  return {
    title: { absolute: formatConsoleTitle(CONSOLE_TITLES[href] ?? null) },
  };
}
