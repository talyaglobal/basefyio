'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, Loader2, MailX } from 'lucide-react';
import { api } from '@/lib/api';
import { authRefusal } from '@/lib/i18n/auth-refusal';
import { Button } from '@/components/ui/button';

type State = 'confirm' | 'working' | 'done' | 'resubscribed' | 'invalid' | 'error';

/**
 * The page behind "Unsubscribe from product news" in announcement mail. Works
 * signed out: the signed token in the link is the authority. It asks for one
 * click instead of acting on load, because mail scanners open every link.
 */
function UnsubscribeContent() {
  const t = useTranslations('auth.unsubscribe');
  const token = useSearchParams().get('token') ?? '';
  const [state, setState] = useState<State>(token ? 'confirm' : 'invalid');

  const unsubscribe = async () => {
    setState('working');
    try {
      await api.auth.unsubscribeProductNews(token);
      setState('done');
    } catch (err) {
      const { code, status } = authRefusal(err);
      setState(code === 'UNSUBSCRIBE_LINK_INVALID' || status === 400 ? 'invalid' : 'error');
    }
  };

  const resubscribe = async () => {
    setState('working');
    try {
      await api.auth.resubscribeProductNews(token);
      setState('resubscribed');
    } catch {
      setState('error');
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 px-4">
      <div className="w-full max-w-md space-y-4 rounded-lg border bg-card p-8 text-center">
        {state === 'confirm' || state === 'working' ? (
          <>
            <MailX className="mx-auto h-10 w-10 text-muted-foreground" />
            <h1 className="text-xl font-semibold">{t('title')}</h1>
            <p className="text-sm text-muted-foreground">
              {t('intro')}
            </p>
            <Button onClick={() => void unsubscribe()} disabled={state === 'working'}>
              {state === 'working' && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {t('submit')}
            </Button>
          </>
        ) : null}
        {state === 'done' && (
          <>
            <CheckCircle2 className="mx-auto h-10 w-10 text-success-text" />
            <h1 className="text-xl font-semibold">{t('doneTitle')}</h1>
            <p className="text-sm text-muted-foreground">
              {t('doneText')}
            </p>
            <Button variant="outline" onClick={() => void resubscribe()}>
              {t('subscribeAgain')}
            </Button>
          </>
        )}
        {state === 'resubscribed' && (
          <>
            <CheckCircle2 className="mx-auto h-10 w-10 text-success-text" />
            <h1 className="text-xl font-semibold">{t('subscribedTitle')}</h1>
            <p className="text-sm text-muted-foreground">{t('subscribedText')}</p>
          </>
        )}
        {state === 'invalid' && (
          <>
            <h1 className="text-xl font-semibold">{t('invalidTitle')}</h1>
            <p className="text-sm text-muted-foreground">
              {t('invalidText')}
            </p>
          </>
        )}
        {state === 'error' && (
          <>
            <h1 className="text-xl font-semibold">{t('errorTitle')}</h1>
            <p className="text-sm text-muted-foreground">{t('errorText')}</p>
            <Button variant="outline" onClick={() => setState('confirm')}>
              {t('retry')}
            </Button>
          </>
        )}
        <p className="pt-2 text-xs text-muted-foreground">
          <Link href="/dashboard/account" className="underline">
            {t('managePreferences')}
          </Link>
        </p>
      </div>
    </div>
  );
}

export default function UnsubscribePage() {
  return (
    <Suspense fallback={null}>
      <UnsubscribeContent />
    </Suspense>
  );
}
