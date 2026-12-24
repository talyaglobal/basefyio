'use client';

// How the console says when something happened, in the interface language. The English output is
// the same as timeAgo() and monthLabel() of components/console/format.ts.
import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { uiLocale } from '@/lib/format';

/** "3 min ago", "2 h ago", "just now"; "never" without a date. */
export function useTimeAgo(): (iso: string | null | undefined) => string {
  const t = useTranslations('consoleShell.time');
  return useCallback(
    (iso: string | null | undefined) => {
      if (!iso) return t('never');
      const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
      if (s < 60) return t('justNow');
      if (s < 3600) return t('minutesAgo', { count: Math.floor(s / 60) });
      if (s < 86400) return t('hoursAgo', { count: Math.floor(s / 3600) });
      return t('daysAgo', { count: Math.floor(s / 86400) });
    },
    [t],
  );
}

/** "Dec 2026" for "2026-12" or a date inside that month, read as UTC. */
export function monthName(isoMonth: string): string {
  const [y, m] = isoMonth.slice(0, 7).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(uiLocale(), { month: 'short', year: 'numeric', timeZone: 'UTC' });
}
