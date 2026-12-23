'use client';

import { Terminal, XCircle } from 'lucide-react';
import { LoginPasswordConfirm } from '@/components/login-password-confirm';

/** Only the CLI's own loopback listener is a valid next stop. */
export function isCliLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.pathname === '/callback';
  } catch {
    return false;
  }
}

/** The optional password step of `basefyio login` (components/login-password-confirm.tsx). */
export function CliPasswordConfirm({ confirmId }: { confirmId: string }) {
  return (
    <LoginPasswordConfirm
      confirmId={confirmId}
      icon={Terminal}
      title="Keep the CLI signed in"
      intro="Optional: confirm your password to create a separate CLI session. It stays signed in when you sign out of the dashboard, as long as you use the CLI at least once every 30 days."
      confirmLabel="Create separate CLI session"
      sharedNote="With the shared session, signing out of the dashboard also signs the CLI out."
      isReturnUrl={isCliLoopbackUrl}
      expired={
        <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
          <div className="max-w-sm w-full text-center space-y-4 rounded-lg border bg-card p-8">
            <XCircle className="mx-auto h-10 w-10 text-destructive" />
            <h1 className="text-lg font-semibold">Session expired or invalid</h1>
            <p className="text-sm text-muted-foreground">
              This CLI session has expired or is invalid. Run{' '}
              <code className="font-mono bg-muted px-1 rounded text-xs">basefyio login</code> again to start a new session.
            </p>
          </div>
        </div>
      }
    />
  );
}
