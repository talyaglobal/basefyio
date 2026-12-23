'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CheckCircle, XCircle } from 'lucide-react';
import { mobileCallback, type MobileCallback } from '@/lib/mobile-authorize';
import { Button } from '@/components/ui/button';

/** Seen only when the phone did not hand this link to the app. */
export function MobileCallbackView({ customScheme }: { customScheme: boolean }) {
  const t = useTranslations('auth.mobileCallback');
  const [result, setResult] = useState<MobileCallback | null>(null);

  useEffect(() => {
    // The code leaves the address bar and the history at once. The second run of a development build finds it gone.
    const { search, pathname } = window.location;
    if (search) window.history.replaceState(window.history.state, '', pathname);
    setResult((seen) => seen ?? mobileCallback(new URLSearchParams(search)));
  }, []);

  if (!result) return null;
  const ok = result.kind === 'code';
  const Icon = ok ? CheckCircle : XCircle;
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <div className="max-w-sm w-full text-center space-y-4 rounded-lg border bg-card p-8">
        <Icon className={`mx-auto h-10 w-10 ${ok ? 'text-primary' : 'text-destructive'}`} />
        <h1 className="text-lg font-semibold">{t(`${result.kind}.title`)}</h1>
        <p className="text-sm text-muted-foreground">{t(`${result.kind}.text`)}</p>
        {ok && (
          <p className="text-xs text-muted-foreground">
            {t('neverShare')}
          </p>
        )}
        {customScheme && (
          <Button asChild className="w-full">
            <a href={result.appUrl}>{t('openApp')}</a>
          </Button>
        )}
      </div>
    </div>
  );
}
