'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { CheckCircle, XCircle } from 'lucide-react';
import { mobileCallback } from '@/lib/mobile-authorize';
import { Button } from '@/components/ui/button';

const TEXT = {
  code: {
    title: 'Almost there',
    body: 'Open the basefyio app to finish signing in. This works for five minutes.',
  },
  denied: {
    title: 'Sign-in cancelled',
    body: 'The app was not given access to your account. You can close this page.',
  },
  failed: {
    title: 'Sign-in did not finish',
    body: 'Go back to the basefyio app and sign in again.',
  },
} as const;

/**
 * Seen only when the phone did not hand this link to the app (an unverified link, or a browser that keeps it).
 * The code in the address works once and only with the nonce the app kept.
 */
function MobileCallbackContent() {
  const result = mobileCallback(new URLSearchParams(useSearchParams().toString()));
  const { title, body } = TEXT[result.kind];
  const Icon = result.kind === 'code' ? CheckCircle : XCircle;
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <div className="max-w-sm w-full text-center space-y-4 rounded-lg border bg-card p-8">
        <Icon className={`mx-auto h-10 w-10 ${result.kind === 'code' ? 'text-primary' : 'text-destructive'}`} />
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{body}</p>
        <Button asChild className="w-full">
          <a href={result.appUrl}>Open the app</a>
        </Button>
      </div>
    </div>
  );
}

export default function MobileCallbackPage() {
  return (
    <Suspense>
      <MobileCallbackContent />
    </Suspense>
  );
}
