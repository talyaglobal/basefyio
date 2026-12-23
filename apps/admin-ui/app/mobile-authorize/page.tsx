'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Smartphone, CheckCircle, XCircle, Loader2, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { classifyCliStateError } from '@/lib/cli-authorize-error';
import { isKeycloakAuthUrl } from '@/lib/keycloak-auth-url';
import {
  forgetMobileLogin,
  isMobileCallbackUrl,
  isMobileLoginState,
  mobileAuthorizePath,
  rememberMobileLogin,
} from '@/lib/mobile-authorize';
import { getAccessToken, getRefreshToken, clearTokens } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { LoginPasswordConfirm } from '@/components/login-password-confirm';

const PLATFORM_LABEL = { ios: 'iOS', android: 'Android' } as const;

/** Sign in (again), then come back to this request. */
function signIn(state: string, retried = false) {
  const path = mobileAuthorizePath(state, retried);
  rememberMobileLogin(path);
  window.location.assign(`/login?next=${encodeURIComponent(path)}`);
}

function Expired() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <div className="max-w-sm w-full text-center space-y-4 rounded-lg border bg-card p-8">
        <XCircle className="mx-auto h-10 w-10 text-destructive" />
        <h1 className="text-lg font-semibold">Sign-in request expired</h1>
        <p className="text-sm text-muted-foreground">
          This request has expired or was already used. Go back to the basefyio app and sign in again.
        </p>
      </div>
    </div>
  );
}

function MobileAuthorizeContent() {
  const searchParams = useSearchParams();
  const state = searchParams.get('state');

  const [device, setDevice] = useState<{ platform: 'ios' | 'android'; deviceName: string; appVersion: string } | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'expired' | 'unreachable'>('loading');
  // Bumped by the retry button to read the request again.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [action, setAction] = useState<'allow' | 'deny' | null>(null);
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!isMobileLoginState(state)) {
      setStatus('expired');
      return;
    }
    if (!getAccessToken()) {
      signIn(state);
      return;
    }
    forgetMobileLogin();
    api.auth
      .getMobileLoginRequest(state)
      .then((data) => {
        setDevice(data);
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
        // Only a rejected refresh (or a 401 with a fresh token) signs in again; `retried=1` prevents a loop.
        if (failure === 'relogin' && new URLSearchParams(window.location.search).get('retried') !== '1') {
          clearTokens();
          signIn(state, true);
          return;
        }
        setStatus('expired');
      });
  }, [state, loadAttempt]);

  /** The end of the sign-in: the app takes this link, or /mobile-callback offers to open it. */
  function finish(redirectUrl: string) {
    if (isMobileCallbackUrl(redirectUrl, window.location.origin)) window.location.href = redirectUrl;
    else setStatus('expired');
  }

  async function handleAllow() {
    if (!state) return;
    setAction('allow');
    try {
      // The proxy adds the refresh token from its HttpOnly cookie when this tab holds no script-readable copy.
      const { redirectUrl, offlineUrl } = await api.auth.authorizeMobileLogin(state, getRefreshToken());
      // One silent trip through the sign-in server gives the device a session of its own; it ends at the app
      // either way. Only a sign-in server URL is followed.
      if (offlineUrl && isKeycloakAuthUrl(offlineUrl)) window.location.href = offlineUrl;
      else finish(redirectUrl);
    } catch {
      setAction(null);
      setStatus('expired');
    }
  }

  async function handleDeny() {
    if (!state) return;
    setAction('deny');
    try {
      finish((await api.auth.denyMobileLogin(state)).redirectUrl);
    } catch {
      setAction(null);
      setStatus('expired');
    }
  }

  function handleSwitchAccount() {
    if (!state) return;
    clearTokens();
    signIn(state);
  }

  if (status === 'expired') return <Expired />;

  if (status === 'unreachable') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
        <div className="max-w-sm w-full text-center space-y-4 rounded-lg border bg-card p-8">
          <XCircle className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="text-lg font-semibold">Could not reach basefyio</h1>
          <p className="text-sm text-muted-foreground">
            The connection failed for a moment. You are still signed in; try again.
          </p>
          <Button
            className="w-full"
            onClick={() => {
              setStatus('loading');
              setLoadAttempt((n) => n + 1);
            }}
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            Try again
          </Button>
        </div>
      </div>
    );
  }

  if (status === 'loading' || !device) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <div className="w-full max-w-sm space-y-6 rounded-lg border bg-card p-8">
        <div className="flex flex-col items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Smartphone className="h-6 w-6" />
          </div>
          <div className="text-center">
            <h1 className="text-xl font-semibold">Sign in to the mobile app</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              The basefyio app on this device is requesting access to your account.
            </p>
          </div>
        </div>

        <dl className="space-y-2 rounded-lg border bg-muted/40 p-4 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Device</dt>
            <dd className="min-w-0 break-words text-right font-medium">{device.deviceName}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Platform</dt>
            <dd className="font-medium">{PLATFORM_LABEL[device.platform] ?? device.platform}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">App version</dt>
            <dd className="font-medium">{device.appVersion}</dd>
          </div>
        </dl>

        {email && (
          <p className="text-center text-sm">
            Signed in as <span className="font-medium">{email}</span>
            <br />
            <Button variant="link" size="sm" onClick={handleSwitchAccount} disabled={action !== null}>
              Not you? Switch account
            </Button>
          </p>
        )}

        <ul className="space-y-2 text-sm">
          {['See and manage your projects', 'See your teams, usage and invoices'].map((item) => (
            <li key={item} className="flex items-center gap-2">
              <CheckCircle className="h-4 w-4 shrink-0 text-primary" />
              <span>{item}</span>
            </li>
          ))}
        </ul>

        <div className="flex flex-col gap-3">
          <Button className="w-full" onClick={handleAllow} disabled={action !== null}>
            {action === 'allow' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Allow
          </Button>
          <Button variant="ghost" className="w-full" onClick={handleDeny} disabled={action !== null}>
            {action === 'deny' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Deny
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            Allow only if you started this sign-in yourself, on a device you own.
          </p>
        </div>
      </div>
    </div>
  );
}

/** /mobile-authorize?confirm=… is the optional password step; anything else is the question. */
function MobileAuthorizeRouter() {
  const confirmId = useSearchParams().get('confirm');
  return confirmId ? (
    <LoginPasswordConfirm
      confirmId={confirmId}
      icon={Smartphone}
      title="Keep the app signed in"
      intro="Optional: confirm your password to create a separate session for this device. It stays signed in when you sign out of the dashboard, as long as you use the app at least once every 30 days."
      confirmLabel="Create separate app session"
      sharedNote="With the shared session, signing out of the dashboard also signs the app out."
      isReturnUrl={(url) => isMobileCallbackUrl(url, window.location.origin)}
      expired={<Expired />}
    />
  ) : (
    <MobileAuthorizeContent />
  );
}

export default function MobileAuthorizePage() {
  return (
    <Suspense>
      <MobileAuthorizeRouter />
    </Suspense>
  );
}
