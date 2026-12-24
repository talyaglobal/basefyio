'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { AuthShell } from '@/components/auth-shell';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { oauthLoginError } from '@/lib/oauth-errors';
import { loginNoticeKey, loginNoticeWarns } from '@/lib/session-end';
import { pendingMobileLogin } from '@/lib/mobile-authorize';
import { api } from '@/lib/api';
import { authRefusal } from '@/lib/i18n/auth-refusal';
import { providerName } from '@/lib/i18n/provider-name';
import { errorText } from '@/lib/i18n/error-text';
import { setTokens, startProactiveRefresh, isAuthenticated, hasSessionMarker } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { Label } from '@/components/ui/label';
import { TurnstileWidget } from '@/components/turnstile-widget';

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://basefyio.com').replace(/\/+$/, '');

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24">
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
    </svg>
  );
}

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 24 24">
      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/>
    </svg>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const t = useTranslations('auth.login');
  const tShared = useTranslations('auth.shared');
  const tErrors = useTranslations('errors');
  const tSessions = useTranslations('common.sessions');
  const router = useRouter();
  const searchParams = useSearchParams();
  // Where to land after auth: a `?next=` path (must be a same-origin path) or
  // the dashboard. Lets the marketing Feedback button return here then go to
  // the feedback composer once signed in. The admin host lands on the console.
  const safeNext = () => {
    const n = searchParams.get('next');
    // A backslash or control character lets a browser read `/\host` as `//host`.
    // eslint-disable-next-line no-control-regex
    if (n && n.startsWith('/') && !n.startsWith('//') && !/[\\\u0000-\u001f\u007f]/.test(n)) return n;
    // The mobile app waits for this sign-in, and `next` was lost on the way (social sign-in, sign-up).
    const mobileLogin = pendingMobileLogin();
    if (mobileLogin) return mobileLogin;
    return window.location.hostname.startsWith('admin.') ? '/console' : '/dashboard';
  };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [oauthLoading, setOauthLoading] = useState<string | null>(null);
  const [providers, setProviders] = useState<string[]>(['github']);
  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [captchaQuestion, setCaptchaQuestion] = useState('');
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  // After repeated failed sign-ins the server asks for a Cloudflare Turnstile check (#419).
  // Its token is single use, so the widget is re-rendered after every submit.
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileNonce, setTurnstileNonce] = useState(0);
  // The widget could not load (script blocked, network, Cloudflare error): say what to do instead.
  const [turnstileFailed, setTurnstileFailed] = useState(false);
  const [handingOff, setHandingOff] = useState(false);
  // Two-factor (#196): the code step, and the setup a team requires.
  const [totpRequired, setTotpRequired] = useState(false);
  const [totp, setTotp] = useState('');
  const [enrollment, setEnrollment] = useState<{ url: string; message: string } | null>(null);

  useEffect(() => {
    // Already signed in (session persists in localStorage across tabs/restarts):
    // don't show the login form, go straight to the dashboard.
    if (typeof window !== 'undefined' && !window.location.hash && isAuthenticated()) {
      router.replace(safeNext());
      return;
    }

    // Admin console with no session of its own while app.<domain> is signed in:
    // borrow that session (app/auth/handoff) instead of asking again. A
    // `handoff=none` reply means the app had nothing to give, so show the form.
    if (
      !window.location.hash &&
      window.location.hostname.startsWith('admin.') &&
      searchParams.get('handoff') !== 'none' &&
      !searchParams.get('error') &&
      hasSessionMarker()
    ) {
      setHandingOff(true);
      const appOrigin = `https://app.${window.location.hostname.slice('admin.'.length)}`;
      window.location.replace(`${appOrigin}/auth/handoff?next=${encodeURIComponent(safeNext())}`);
      return;
    }

    const errorParam = searchParams.get('error');
    if (errorParam) {
      const { key, cancelled } = oauthLoginError(errorParam);
      if (cancelled) toast.info(t(`oauthError.${key}`));
      else toast.error(t(`oauthError.${key}`));
      window.history.replaceState(null, '', '/login');
    }

    // A password change or "Sign out of all devices" ended this session (SEC-61).
    const notice = loginNoticeKey(searchParams.get('notice'));
    const devicesLeft = loginNoticeWarns(searchParams.get('notice'));
    if (notice) toast.info(t(`notice.${notice}`));
    if (devicesLeft) toast.warning(tSessions('othersNotEnded'));
    if (notice || devicesLeft) window.history.replaceState(null, '', '/login');

    const hash = window.location.hash.substring(1);
    if (hash) {
      const params = new URLSearchParams(hash);
      const accessToken = params.get('access_token');
      const refreshToken = params.get('refresh_token');
      const idToken = params.get('id_token');
      const expiresIn = params.get('expires_in');

      if (accessToken && refreshToken) {
        setTokens({
          accessToken,
          refreshToken,
          idToken: idToken || undefined,
          expiresIn: parseInt(expiresIn || '300', 10),
          tokenType: params.get('token_type') || 'Bearer',
        });
        startProactiveRefresh();
        window.history.replaceState(null, '', '/login');
        toast.success(t('toast.welcome'));
        // Restore CLI state that was stashed before the OAuth redirect
        const cliState = sessionStorage.getItem('basefyio_cli_state');
        const retried = sessionStorage.getItem('basefyio_cli_retried');
        sessionStorage.removeItem('basefyio_cli_state');
        sessionStorage.removeItem('basefyio_cli_retried');
        window.location.assign(cliState ? `/cli-authorize?cli_state=${cliState}${retried ? '&retried=1' : ''}` : safeNext());
        return;
      }
    }

    api.auth.getOAuthProviders()
      .then((data) => { if (data.providers.length > 0) setProviders(data.providers); })
      .catch(() => {});
  }, [router, searchParams]);

  // Set synchronously, so a fast double Enter cannot send a second request before `loading` re-renders.
  const submittingRef = useRef(false);

  async function submitLogin() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setLoading(true);

    try {
      const challengeAnswer = captchaRequired ? captchaAnswer : undefined;
      const challengeToken = turnstileSiteKey && turnstileToken ? turnstileToken : undefined;
      const send = () =>
        api.auth.login(email, password, challengeAnswer, totpRequired ? totp.replace(/\s+/g, '') : undefined, challengeToken);
      let tokens: Awaited<ReturnType<typeof send>>;
      try {
        tokens = await send();
      } catch (first: any) {
        // Another sign-in of this account was still running: try once more after a moment.
        // Not with a challenge answer: the server has already spent it.
        if (first?.code !== 'SIGN_IN_IN_PROGRESS' || challengeAnswer || challengeToken) throw first;
        await new Promise((r) => setTimeout(r, 1000));
        tokens = await send();
      }
      setTokens(tokens);
      startProactiveRefresh();
      if (tokens.forcePasswordChange) {
        toast.warning(t('toast.mustChangePassword'));
        window.location.assign('/set-new-password');
        return;
      }
      toast.success(t('toast.welcome'));
      const cliState = searchParams.get('cli_state');
      const retried = searchParams.get('retried');
      window.location.assign(cliState ? `/cli-authorize?cli_state=${cliState}${retried ? '&retried=1' : ''}` : safeNext());
    } catch (err: any) {
      const refusal = authRefusal(err);
      // The token is single use, so a new check is rendered after a refusal. Not after the
      // two-factor prompt: the server has not spent the token yet, it goes with the code.
      if (turnstileSiteKey && refusal.code !== 'MFA_REQUIRED') {
        setTurnstileToken(null);
        setTurnstileFailed(false);
        setTurnstileNonce((n) => n + 1);
      }

      if (refusal.code === 'MFA_REQUIRED') {
        if (totpRequired) toast.error(t('twoFactor.codeMissing'));
        setTotpRequired(true);
        return;
      }

      if (refusal.code === 'MFA_ENROLLMENT_REQUIRED') {
        const details = refusal.details as { enrollUrl?: string; requiredBy?: unknown } | undefined;
        const url = details?.enrollUrl;
        if (url) {
          // Without a team name the server's own sentence is shown.
          const teams = Array.isArray(details?.requiredBy) ? details.requiredBy.join(', ') : '';
          setEnrollment({ url, message: teams ? t('twoFactor.requiredByTeams', { teams }) : refusal.message });
          return;
        }
      }

      if (refusal.code === 'ACCOUNT_LOCKED') {
        setCaptchaRequired(false);
        setCaptchaQuestion('');
        setCaptchaAnswer('');
        setTurnstileSiteKey(null);
        setTurnstileToken(null);
        setTurnstileFailed(false);
        toast.error(t('error.locked'));
        return;
      }

      if (refusal.code === 'CAPTCHA_REQUIRED') {
        try {
          const captcha = await api.auth.getCaptcha(email);
          if (captcha.required && captcha.provider === 'turnstile' && captcha.siteKey) {
            setCaptchaRequired(false);
            setTurnstileSiteKey(captcha.siteKey);
            toast.error(t('humanCheck.required'));
            return;
          }
          if (captcha.required && captcha.question) {
            setCaptchaRequired(true);
            setCaptchaQuestion(captcha.question);
            toast.error(t('captcha.required'));
            return;
          }
        } catch {
          toast.error(t('captcha.loadFailed'));
        }
      }

      if (refusal.code === 'CAPTCHA_INVALID') {
        toast.error(t('captcha.incorrect'));
        return;
      }

      if (refusal.code === 'INVALID_CREDENTIALS') {
        if (totpRequired) {
          setTotp('');
          toast.error(t('twoFactor.incorrect'));
        } else {
          toast.error(t('error.credentials'));
        }
        return;
      }

      if (refusal.code === 'ACCOUNT_INACTIVE') {
        toast.error(t('error.inactive'));
        return;
      }

      toast.error(errorText(refusal, tErrors, { fallback: t('error.failed'), values: { form: 'login' } }));
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  }

  // The social buttons this page actually renders, for the "human check could not load" hint.
  const google = providers.includes('google');
  const github = providers.includes('github');
  const shownProviders = google && github ? 'both' : google ? 'google' : github ? 'github' : 'none';

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading || submittingRef.current) return;
    if (turnstileSiteKey && !turnstileToken) {
      toast.error(t('humanCheck.incomplete'));
      return;
    }
    void submitLogin();
  }

  async function handleOAuthLogin(provider: string) {
    setOauthLoading(provider);
    try {
      // Stash CLI state so we can restore it after the OAuth redirect
      const cliState = searchParams.get('cli_state');
      const retried = searchParams.get('retried');
      if (cliState) sessionStorage.setItem('basefyio_cli_state', cliState);
      if (retried) sessionStorage.setItem('basefyio_cli_retried', retried);
      const { url } = await api.auth.getOAuthRedirect(provider, window.location.origin + '/login');
      window.location.href = url;
    } catch (err: any) {
      toast.error(errorText(authRefusal(err), tErrors, { fallback: t('error.providerFailed', { provider: providerName(provider) }) }));
      setOauthLoading(null);
    }
  }

  if (handingOff) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-subtle px-4">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted border-t-foreground" />
      </div>
    );
  }

  return (
    <AuthShell title={t('title')} subtitle={t('subtitle')}>

        {providers.length > 0 && (
          <div className="space-y-2">
            {providers.includes('google') && (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={!!oauthLoading}
                onClick={() => handleOAuthLogin('google')}
              >
                {oauthLoading === 'google' ? (
                  <div className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                ) : (
                  <GoogleIcon className="mr-2 h-4 w-4" />
                )}
                {tShared('continueWithGoogle')}
              </Button>
            )}
            {providers.includes('github') && (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={!!oauthLoading}
                onClick={() => handleOAuthLogin('github')}
              >
                {oauthLoading === 'github' ? (
                  <div className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                ) : (
                  <GitHubIcon className="mr-2 h-4 w-4" />
                )}
                {tShared('continueWithGithub')}
              </Button>
            )}

            <div className="relative my-4">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t" />
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-background px-2 text-muted-foreground">{tShared('or')}</span>
              </div>
            </div>
          </div>
        )}

        <form method="post" onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="email">{tShared('email')}</Label>
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
              autoFocus
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="password">{tShared('password')}</Label>
              <Link
                href="/forgot-password"
                className="text-xs font-medium text-link hover:underline"
              >
                {t('forgotPassword')}
              </Link>
            </div>
            <PasswordInput
              id="password"
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="********"
              required
            />
          </div>

          {turnstileSiteKey && (
            <div className="space-y-2" role="group" aria-labelledby="login-human-check">
              <p id="login-human-check" className="text-sm font-medium leading-none">
                {t('humanCheck.label')}
              </p>
              <TurnstileWidget
                key={turnstileNonce}
                siteKey={turnstileSiteKey}
                action="login"
                onToken={(t) => {
                  setTurnstileToken(t);
                  if (t) setTurnstileFailed(false);
                }}
                onError={() => setTurnstileFailed(true)}
              />
              {turnstileFailed && (
                <p id="login-human-check-error" role="alert" className="text-xs text-destructive">
                  {t.rich('humanCheck.unavailable', {
                    providers: shownProviders,
                    link: (words) => (
                      <Link href="/forgot-password" className="font-medium text-link hover:underline">
                        {words}
                      </Link>
                    ),
                  })}
                </p>
              )}
            </div>
          )}

          {captchaRequired && (
            <div className="space-y-2">
              <Label htmlFor="captcha">{t('captcha.label', { question: captchaQuestion })}</Label>
              <Input
                id="captcha"
                type="text"
                value={captchaAnswer}
                onChange={(e) => setCaptchaAnswer(e.target.value)}
                placeholder={t('captcha.placeholder')}
                required={captchaRequired}
              />
            </div>
          )}

          {totpRequired && (
            <div className="space-y-2">
              <Label htmlFor="totp">{t('twoFactor.label')}</Label>
              <Input
                id="totp"
                name="totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={totp}
                onChange={(e) => setTotp(e.target.value)}
                placeholder="123456"
                maxLength={16}
                autoFocus
                required
              />
              <p className="text-xs text-muted-foreground">
                {t('twoFactor.hint')}
              </p>
            </div>
          )}

          {enrollment && (
            <div role="alert" className="space-y-2 rounded-md border border-warning-border bg-warning-subtle p-3 text-sm text-warning-text">
              <p>{enrollment.message}</p>
              <Button type="button" className="w-full" onClick={() => { window.location.href = enrollment.url; }}>
                {t('twoFactor.setUp')}
              </Button>
            </div>
          )}

          {/* A real submit button: without one the browser does not submit the form on Enter in the
              email or password field. handleSubmit (the form's onSubmit) holds the double-submit guard. */}
          <Button
            type="submit"
            className="w-full"
            disabled={loading || (totpRequired && !totp.trim()) || (!!turnstileSiteKey && !turnstileToken)}
            aria-describedby={turnstileSiteKey && turnstileFailed ? 'login-human-check-error' : undefined}
          >
            {loading ? t('submitting') : totpRequired ? t('submitWithCode') : t('submit')}
          </Button>
        </form>

        <p className="text-center text-sm text-muted-foreground">
          {t.rich('noAccount', {
            link: (words) => (
              <Link href="/signup" className="font-medium text-link hover:underline">
                {words}
              </Link>
            ),
          })}
        </p>

        <p className="text-center text-xs text-muted-foreground">
          {t.rich('legal', {
            terms: (words) => <a href={`${SITE_URL}/terms`} target="_blank" rel="noopener noreferrer" className="font-medium text-link hover:underline">{words}</a>,
            privacy: (words) => <a href={`${SITE_URL}/privacy`} target="_blank" rel="noopener noreferrer" className="font-medium text-link hover:underline">{words}</a>,
            kvkk: (words) => <a href={`${SITE_URL}/kvkk`} target="_blank" rel="noopener noreferrer" className="font-medium text-link hover:underline">{words}</a>,
          })}
        </p>
    </AuthShell>
  );
}
