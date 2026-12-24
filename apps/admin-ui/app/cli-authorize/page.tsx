'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Terminal, CheckCircle, XCircle, Loader2, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { classifyCliStateError } from '@/lib/cli-authorize-error';
import { getAccessToken, getRefreshToken, clearTokens } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { CliPasswordConfirm } from './cli-password-confirm';

/** What the CLI may do, as messages of `auth.cli.permissions`. */
const PERMISSIONS = ['projects', 'migrations', 'secrets'] as const;

/** An https (or local http) OpenID Connect authorization URL, nothing else. */
function isKeycloakAuthUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    return (u.protocol === 'https:' || (local && u.protocol === 'http:')) && u.pathname.endsWith('/protocol/openid-connect/auth');
  } catch {
    return false;
  }
}

function CliAuthorizeContent() {
  const t = useTranslations('auth.cli');
  const searchParams = useSearchParams();
  const cliState = searchParams.get('cli_state');

  const [port, setPort] = useState<number | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'unreachable'>('loading');
  // Bumped by the retry button to read the CLI link again.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [actionLoading, setActionLoading] = useState(false);
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    // If not authenticated, redirect to login and come back here afterward
    if (!getAccessToken()) {
      window.location.assign(`/login?cli_state=${encodeURIComponent(cliState ?? '')}`);
      return;
    }

    if (!cliState) {
      setStatus('error');
      return;
    }

    api.auth.getCliStatePort(cliState)
      .then((data) => {
        setPort(data.port);
        setStatus('ready');
        api.auth.getProfile().then((p) => setEmail(p.email ?? null)).catch(() => {});
      })
      .catch((err) => {
        const failure = classifyCliStateError(err);
        // 5xx, timeouts and network errors keep the session: offer a retry.
        if (failure === 'retry') {
          setStatus('unreachable');
          return;
        }
        // The CLI link is unknown or expired: the session is fine, the link is not.
        if (failure === 'expired') {
          setStatus('error');
          return;
        }
        // Only a rejected refresh (or a 401 with a fresh token) signs in again, back to this
        // link. The `retried=1` flag prevents a redirect loop.
        const alreadyRetried = new URLSearchParams(window.location.search).get('retried') === '1';
        if (alreadyRetried) {
          setStatus('error');
          return;
        }
        clearTokens();
        window.location.assign(
          `/login?cli_state=${encodeURIComponent(cliState ?? '')}&retried=1`,
        );
      });
  }, [cliState, loadAttempt]);

  async function handleAllow() {
    if (!cliState || port === null) return;
    setActionLoading(true);
    try {
      // The proxy adds the refresh token from its HttpOnly cookie when this
      // tab holds no script-readable copy.
      const { exchangeCode, port: loopbackPort, offlineUrl } = await api.auth.cliAuthorize(cliState, getRefreshToken());
      // The CLI gets a session of its own through one silent Keycloak round
      // trip, which ends at the CLI either way (the dashboard session is the
      // fallback). Only a Keycloak URL is followed; anything else goes straight
      // to the CLI as before.
      if (offlineUrl && isKeycloakAuthUrl(offlineUrl)) {
        window.location.href = offlineUrl;
        return;
      }
      window.location.href = `http://127.0.0.1:${loopbackPort}/callback?code=${encodeURIComponent(exchangeCode)}${email ? `&email=${encodeURIComponent(email)}` : ''}`;
    } catch {
      setActionLoading(false);
      setStatus('error');
    }
  }

  function handleSwitchAccount() {
    clearTokens();
    window.location.assign(`/login?cli_state=${encodeURIComponent(cliState ?? '')}`);
  }

  function handleDeny() {
    if (port === null) return;
    window.location.href = `http://127.0.0.1:${port}/callback?error=access_denied`;
  }

  if (status === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (status === 'unreachable') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
        <div className="max-w-sm w-full text-center space-y-4 rounded-lg border bg-card p-8">
          <XCircle className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="text-lg font-semibold">{t('unreachableTitle')}</h1>
          <p className="text-sm text-muted-foreground">
            {t('unreachableText')}
          </p>
          <Button
            className="w-full"
            onClick={() => {
              setStatus('loading');
              setLoadAttempt((n) => n + 1);
            }}
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            {t('retry')}
          </Button>
        </div>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
        <div className="max-w-sm w-full text-center space-y-4 rounded-lg border bg-card p-8">
          <XCircle className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="text-lg font-semibold">{t('invalidTitle')}</h1>
          <p className="text-sm text-muted-foreground">
            {t.rich('invalidText', {
              command: 'basefyio login',
              code: (words) => <code className="font-mono bg-muted px-1 rounded text-xs">{words}</code>,
            })}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <div className="w-full max-w-sm space-y-6 rounded-lg border bg-card p-8">
        {/* Icon */}
        <div className="flex flex-col items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Terminal className="h-6 w-6" />
          </div>
          <div className="text-center">
            <h1 className="text-xl font-semibold">{t('title')}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {t('intro')}
            </p>
          </div>
        </div>

        {email && (
          <p className="text-center text-sm">
            {t.rich('signedInAs', { email, strong: (words) => <span className="font-medium">{words}</span> })}
            <br />
            <button
              type="button"
              onClick={handleSwitchAccount}
              disabled={actionLoading}
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              {t('switchAccount')}
            </button>
          </p>
        )}

        {/* Permissions list */}
        <ul className="space-y-2 rounded-lg border bg-muted/40 p-4 text-sm">
          {PERMISSIONS.map((item) => (
            <li key={item} className="flex items-center gap-2">
              <CheckCircle className="h-4 w-4 shrink-0 text-primary" />
              <span>{t(`permissions.${item}`)}</span>
            </li>
          ))}
        </ul>

        {/* Actions */}
        <div className="flex flex-col gap-3">
          <Button
            className="w-full"
            onClick={handleAllow}
            disabled={actionLoading}
          >
            {actionLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('allow')}
          </Button>
          <Button
            variant="ghost"
            className="w-full"
            onClick={handleDeny}
            disabled={actionLoading}
          >
            {t('cancel')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** /cli-authorize?cli_password=… is the optional password step; anything else is the grant screen. */
function CliAuthorizeRouter() {
  const confirmId = useSearchParams().get('cli_password');
  return confirmId ? <CliPasswordConfirm confirmId={confirmId} /> : <CliAuthorizeContent />;
}

export default function CliAuthorizePage() {
  return (
    <Suspense>
      <CliAuthorizeRouter />
    </Suspense>
  );
}
