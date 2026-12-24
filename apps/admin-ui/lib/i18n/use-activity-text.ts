'use client';

import { useCallback } from 'react';
import { useLocale } from 'next-intl';
import type { ProjectActivityItem } from '@/lib/types';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

/** What the API stored, and the codes it read from it. */
type Written = Pick<ProjectActivityItem, 'title' | 'detail' | 'titleCode' | 'detailCode'>;

/**
 * Title and detail of a row of the activity log in the language of the interface. In English they are the stored
 * text itself, letter for letter what the search of the log and the CSV file go by; so is everything without a code
 * (a name, SQL, the message of a database). A page that loads rows calls this too, so that the texts and the rows are
 * downloaded at the same time. `active`: a closed dialog does not download them.
 */
export function useActivityText(active = true): (item: Written) => { title: string; detail: string | null } {
  const stored = useLocale() === 'en';
  const texts = useServerTexts(active && !stored);
  return useCallback(
    ({ title, detail, titleCode, detailCode }) =>
      stored ? { title, detail } : { title: texts.text(title, titleCode), detail: detail && texts.text(detail, detailCode) },
    [stored, texts],
  );
}
