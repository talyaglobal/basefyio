'use client';

import { useEffect, useState } from 'react';
import { Terminal, Loader2, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { getAccessToken } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';

/** Only the CLI's own loopback listener is a valid next stop. */
export function isCliLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.pathname === '/callback';
  } catch {
    return false;
  }
}

/**
 * Shown after "Allow access" when the browser has no sign-in-server session
 * (the dashboard was signed in with a password). Confirming the password gives
 * the CLI a separate session that a dashboard sign-out does not end. It is
 * optional: "Skip" gives the CLI the shared dashboard session, as before.
 */
export function CliPasswordConfirm({ confirmId }: { confirmId: string }) {
  const [status, setStatus] = useState<'loading' | 'form' | 'redirecting' | 'error'>('loading');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  function go(url: string) {
    if (!isCliLoopbackUrl(url)) {
      setStatus('error');
      return;
    }
    setStatus('redirecting');
    window.location.href = url;
  }

  async function skip() {
    setBusy(true);
    try {
      const { redirectUrl } = await api.auth.skipCliPasswordSession(confirmId);
      go(redirectUrl);
    } catch {
      setBusy(false);
      setStatus('error');
    }
  }

  useEffect(() => {
    if (!getAccessToken()) {
      setStatus('error');
      return;
    }
    api.auth
      .getCliPasswordSession(confirmId)
      .then(({ eligible }) => {
        // Accounts that cannot use a password here (authenticator app, social
        // sign-in only, locked) keep the shared session without being asked.
        if (eligible) setStatus('form');
        else void skip();
      })
      .catch(() => setStatus('error'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmId]);

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setMessage(null);
    try {
      const { redirectUrl } = await api.auth.confirmCliPasswordSession(confirmId, password);
      setPassword('');
      go(redirectUrl);
    } catch (err) {
      const e2 = err as Error & { code?: string; status?: number; details?: { triesLeft?: number } };
      setPassword('');
      setBusy(false);
      if (e2.code === 'CLI_PASSWORD_INVALID') {
        const left = e2.details?.triesLeft;
        setMessage(`Wrong password.${typeof left === 'number' ? ` ${left} ${left === 1 ? 'try' : 'tries'} left.` : ''}`);
      } else if (e2.status === 429) {
        setMessage('Too many attempts. Wait a few minutes, or skip and use the shared session.');
      } else {
        setStatus('error');
      }
    }
  }

  if (status === 'loading' || status === 'redirecting') {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
        <div className="max-w-sm w-full text-center space-y-4 rounded-lg border bg-card p-8 shadow-sm">
          <XCircle className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="text-lg font-semibold">Session expired or invalid</h1>
          <p className="text-sm text-muted-foreground">
            This CLI session has expired or is invalid. Run{' '}
            <code className="font-mono bg-muted px-1 rounded text-xs">basefyio login</code> again to start a new session.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <form onSubmit={confirm} className="w-full max-w-sm space-y-6 rounded-lg border bg-card p-8 shadow-sm">
        <div className="flex flex-col items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Terminal className="h-6 w-6" />
          </div>
          <div className="text-center">
            <h1 className="text-xl font-semibold">Keep the CLI signed in</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Optional: confirm your password to create a separate CLI session. It stays signed in when you sign
              out of the dashboard, as long as you use the CLI at least once every 30 days.
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="cli-password">Password</Label>
          <PasswordInput
            id="cli-password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
            aria-describedby={message ? 'cli-password-message' : undefined}
          />
          {message && (
            <p id="cli-password-message" role="alert" className="text-sm text-destructive">
              {message}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-3">
          <Button type="submit" className="w-full" disabled={busy || !password}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Create separate CLI session
          </Button>
          <Button type="button" variant="ghost" className="w-full" onClick={skip} disabled={busy}>
            Skip: use shared session
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            With the shared session, signing out of the dashboard also signs the CLI out.
          </p>
        </div>
      </form>
    </div>
  );
}
