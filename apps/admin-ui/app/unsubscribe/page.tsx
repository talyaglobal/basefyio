'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, Loader2, MailX } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';

type State = 'confirm' | 'working' | 'done' | 'resubscribed' | 'invalid' | 'error';

/**
 * The page behind "Unsubscribe from product news" in announcement mail. Works
 * signed out: the signed token in the link is the authority. It asks for one
 * click instead of acting on load, because mail scanners open every link.
 */
function UnsubscribeContent() {
  const token = useSearchParams().get('token') ?? '';
  const [state, setState] = useState<State>(token ? 'confirm' : 'invalid');

  const unsubscribe = async () => {
    setState('working');
    try {
      await api.auth.unsubscribeProductNews(token);
      setState('done');
    } catch (err: any) {
      setState(err?.status === 400 || /invalid/i.test(String(err?.message)) ? 'invalid' : 'error');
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
      <div className="w-full max-w-md space-y-4 rounded-lg border bg-card p-8 text-center shadow-sm">
        {state === 'confirm' || state === 'working' ? (
          <>
            <MailX className="mx-auto h-10 w-10 text-muted-foreground" />
            <h1 className="text-xl font-semibold">Unsubscribe from product news</h1>
            <p className="text-sm text-muted-foreground">
              You will stop getting product news and feature announcement emails from basefyio. Account,
              billing and security emails are not affected.
            </p>
            <Button onClick={() => void unsubscribe()} disabled={state === 'working'}>
              {state === 'working' && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Unsubscribe
            </Button>
          </>
        ) : null}
        {state === 'done' && (
          <>
            <CheckCircle2 className="mx-auto h-10 w-10 text-green-600" />
            <h1 className="text-xl font-semibold">You are unsubscribed</h1>
            <p className="text-sm text-muted-foreground">
              You will no longer get product news emails. Changed your mind?
            </p>
            <Button variant="outline" onClick={() => void resubscribe()}>
              Subscribe again
            </Button>
          </>
        )}
        {state === 'resubscribed' && (
          <>
            <CheckCircle2 className="mx-auto h-10 w-10 text-green-600" />
            <h1 className="text-xl font-semibold">You are subscribed again</h1>
            <p className="text-sm text-muted-foreground">We will keep you posted about new features.</p>
          </>
        )}
        {state === 'invalid' && (
          <>
            <h1 className="text-xl font-semibold">This link is not valid</h1>
            <p className="text-sm text-muted-foreground">
              The unsubscribe link is incomplete or was changed. You can turn product news off in your
              account settings instead.
            </p>
          </>
        )}
        {state === 'error' && (
          <>
            <h1 className="text-xl font-semibold">Something went wrong</h1>
            <p className="text-sm text-muted-foreground">Please try again in a moment.</p>
            <Button variant="outline" onClick={() => setState('confirm')}>
              Try again
            </Button>
          </>
        )}
        <p className="pt-2 text-xs text-muted-foreground">
          <Link href="/dashboard/account" className="underline">
            Manage email preferences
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
