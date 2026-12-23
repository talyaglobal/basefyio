'use client';

import { useState, type FormEvent } from 'react';
import { Loader2, Smartphone } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';

export interface Confirmation {
  confirmId: string;
  totp: boolean;
  provider: 'google' | 'github' | null;
}

const PROVIDER_LABEL = { google: 'Google', github: 'GitHub' } as const;

/**
 * After Allow: the user proves once more who they are, which gives the phone a session of its own. There is no way
 * around it, because a phone never shares the dashboard's session.
 */
export function ConfirmStep({
  confirmation: { confirmId, totp, provider },
  follow,
  onExpired,
}: {
  confirmation: Confirmation;
  follow: (url: string) => void;
  onExpired: () => void;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run(step: () => Promise<{ redirectUrl: string }>) {
    setBusy(true);
    setMessage(null);
    try {
      follow((await step()).redirectUrl);
    } catch (err) {
      const e = err as Error & { code?: string; status?: number; details?: { triesLeft?: number } };
      setBusy(false);
      setPassword('');
      setCode('');
      if (e.status === 404) onExpired();
      else if (e.code === 'password_invalid') {
        const left = e.details?.triesLeft ?? 0;
        const what = totp ? 'The password or the code is wrong. Use a new code from your authenticator app.' : 'Wrong password.';
        setMessage(`${what} ${left} ${left === 1 ? 'try' : 'tries'} left.`);
      } else if (e.status === 429) setMessage('Too many attempts. Wait a few minutes and try again.');
      else setMessage('That did not work. Wait a moment and try again.');
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (password && (!totp || code)) void run(() => api.auth.confirmMobileLogin(confirmId, password, code || undefined));
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-6 rounded-lg border bg-card p-8">
        <div className="flex flex-col items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Smartphone className="h-6 w-6" />
          </div>
          <div className="text-center">
            <h1 className="text-xl font-semibold">Confirm it is you</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              The app gets a session of its own. It stays signed in when you sign out of the dashboard, and you can sign it
              out at any time.
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="mobile-password">Password</Label>
          <PasswordInput
            id="mobile-password"
            autoComplete="current-password"
            autoFocus
            maxLength={1024}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
            aria-describedby={message ? 'mobile-confirm-message' : undefined}
          />
        </div>
        {totp && (
          <div className="space-y-2">
            <Label htmlFor="mobile-totp">Authenticator code</Label>
            <Input
              id="mobile-totp"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              disabled={busy}
              aria-describedby="mobile-totp-hint"
            />
            <p id="mobile-totp-hint" className="text-xs text-muted-foreground">
              A code works once. If you just used one to sign in, wait for the next.
            </p>
          </div>
        )}
        {message && (
          <p id="mobile-confirm-message" role="alert" className="text-sm text-destructive">
            {message}
          </p>
        )}

        <div className="flex flex-col gap-3">
          <Button type="submit" className="w-full" disabled={busy || !password || (totp && code.length < 6)}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Sign in to the app
          </Button>
          {provider && (
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              disabled={busy}
              onClick={() => void run(() => api.auth.useMobileLoginProvider(confirmId))}
            >
              Use {PROVIDER_LABEL[provider]} instead
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
