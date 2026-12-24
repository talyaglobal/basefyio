'use client';

import { useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { consoleTitle } from '@/lib/console-titles';
import { useTabProjectName } from '@/lib/tab-title';

/**
 * Keeps the tab title right for the parts the server cannot know: the admin tab in
 * /console/manage?tab= and the open project's name. Every route already has its section title
 * from server-side `generateMetadata` (lib/console-metadata), so a hard load is right before this runs.
 *
 * Next re-applies a layout's metadata title after a client navigation; the observer puts ours back
 * whenever the <title> element changes to something else. Render it inside <Suspense>
 * (useSearchParams).
 */
export function ConsoleTitleSync() {
  const pathname = usePathname() ?? '/console';
  const search = useSearchParams()?.toString() ?? '';
  const projectName = useTabProjectName();
  const t = useTranslations('consoleShell');

  useEffect(() => {
    const wanted = consoleTitle(t, pathname, search, projectName);
    document.title = wanted;
    const el = document.querySelector('title');
    if (!el) return;
    const observer = new MutationObserver(() => {
      if (document.title !== wanted) document.title = wanted;
    });
    observer.observe(el, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [t, pathname, search, projectName]);

  return null;
}
