'use client';

import { useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { leavingPath } from '@/lib/leave-guard';

/**
 * Asks before unsaved changes are lost: on closing or reloading the tab, and on following a link
 * inside the app (the browser's own warning does not cover client-side navigation).
 * Returns the same question for buttons that navigate by code.
 */
export function useLeaveGuard(dirty: boolean): () => Promise<boolean> {
  const router = useRouter();
  const t = useTranslations('common.leaveGuard');
  // A new `t` (a change of language) only changes the words of the question asked next.

  const confirmLeave = useCallback(
    async () =>
      !dirty ||
      (await confirmDialog({
        title: t('title'),
        description: t('text'),
        confirmText: t('confirm'),
        destructive: true,
      })),
    [dirty, t],
  );

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    // Capture phase on the document: this runs before the router sees the click.
    const onClick = (e: MouseEvent) => {
      const anchor = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const path = leavingPath(
        e,
        { href: anchor.href, target: anchor.target, download: anchor.hasAttribute('download') },
        window.location.href,
      );
      if (!path) return;
      e.preventDefault();
      e.stopPropagation();
      void confirmLeave().then((ok) => {
        if (ok) router.push(path);
      });
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty, confirmLeave, router]);

  return confirmLeave;
}
