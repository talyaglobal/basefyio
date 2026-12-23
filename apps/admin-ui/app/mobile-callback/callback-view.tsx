'use client';

import { useEffect, useState } from 'react';
import { CheckCircle, XCircle } from 'lucide-react';
import { mobileCallback, type MobileCallback } from '@/lib/mobile-authorize';
import { Button } from '@/components/ui/button';

const TEXT: Record<MobileCallback['kind'], { title: string; body: string }> = {
  code: {
    title: 'Go back to the app',
    body: 'If the basefyio app did not open by itself, close this page and sign in again in the app.',
  },
  access_denied: {
    title: 'Sign-in cancelled',
    body: 'The app was not given access to your account. You can close this page.',
  },
  account_locked: {
    title: 'Too many failed sign-ins',
    body: 'Your account is locked for a while. Sign in to the dashboard once it is open again, then sign in again in the app.',
  },
  too_many_attempts: {
    title: 'Too many wrong passwords',
    body: 'Sign in again in the app. If you forgot your password, reset it on the sign-in page first.',
  },
  wrong_account: {
    title: 'That was another account',
    body: 'You confirmed with a different account than the one signed in to the dashboard. Sign in again in the app and pick the same one.',
  },
  no_sign_in_method: {
    title: 'Set a password first',
    body: 'This account has no password and no Google or GitHub sign-in that works here. Reset your password on the sign-in page, then sign in again in the app.',
  },
  session_not_created: {
    title: 'Sign-in did not finish',
    body: 'Go back to the basefyio app and sign in again.',
  },
};

/** Seen only when the phone did not hand this link to the app. */
export function MobileCallbackView({ customScheme }: { customScheme: boolean }) {
  const [result, setResult] = useState<MobileCallback | null>(null);

  useEffect(() => {
    // The code leaves the address bar and the history at once. The second run of a development build finds it gone.
    const { search, pathname } = window.location;
    if (search) window.history.replaceState(window.history.state, '', pathname);
    setResult((seen) => seen ?? mobileCallback(new URLSearchParams(search)));
  }, []);

  if (!result) return null;
  const ok = result.kind === 'code';
  const { title, body } = TEXT[result.kind];
  const Icon = ok ? CheckCircle : XCircle;
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <div className="max-w-sm w-full text-center space-y-4 rounded-lg border bg-card p-8">
        <Icon className={`mx-auto h-10 w-10 ${ok ? 'text-primary' : 'text-destructive'}`} />
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{body}</p>
        {ok && (
          <p className="text-xs text-muted-foreground">
            Never share the address of this page or a code with anyone. basefyio does not ask for it.
          </p>
        )}
        {customScheme && (
          <Button asChild className="w-full">
            <a href={result.appUrl}>Open the app</a>
          </Button>
        )}
      </div>
    </div>
  );
}
