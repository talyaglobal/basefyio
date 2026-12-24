'use client';

/**
 * Shown when a request finds the session gone (another tab signed out, #620). The page and its
 * unsaved input stay untouched: the sign-in link opens in a new tab, and the notice goes away
 * once a session is back in this browser.
 */
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { LogIn } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { hasSession } from '@/lib/auth';
import { SESSION_ENDED_EVENT, signInHref } from '@/lib/session-ended';

export function SessionEndedNotice() {
  const t = useTranslations('shell.sessionEnded');
  const [shown, setShown] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    const show = () => setShown(true);
    // Signing in from the other tab stores a token again; the storage event reaches this tab.
    const recheck = () => {
      if (hasSession()) setShown(false);
    };
    window.addEventListener(SESSION_ENDED_EVENT, show);
    window.addEventListener('storage', recheck);
    window.addEventListener('focus', recheck);
    return () => {
      window.removeEventListener(SESSION_ENDED_EVENT, show);
      window.removeEventListener('storage', recheck);
      window.removeEventListener('focus', recheck);
    };
  }, []);

  if (!shown) return null;
  const href = signInHref(pathname || '/dashboard', typeof window === 'undefined' ? '' : window.location.search);
  return (
    <div
      role="alert"
      className="fixed left-1/2 top-3 z-[1000] flex w-[calc(100%-1.5rem)] max-w-xl -translate-x-1/2 items-center gap-3 rounded-lg border border-warning-border bg-warning-subtle px-4 py-3 text-sm text-warning-text shadow-float"
    >
      <p className="min-w-0 flex-1">{t('message')}</p>
      <Button asChild size="sm">
        <a href={href} target="_blank" rel="noopener noreferrer">
          <LogIn className="mr-1.5 h-3.5 w-3.5" />
          {t('signIn')}
        </a>
      </Button>
    </div>
  );
}
