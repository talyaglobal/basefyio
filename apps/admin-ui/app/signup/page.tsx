'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { AuthShell } from '@/components/auth-shell';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { pendingMobileLogin } from '@/lib/mobile-authorize';
import { api } from '@/lib/api';
import { PlanOption } from '@/components/plan-option';
import type { DisplayPlan } from '@/lib/plan-display';
import type { LaunchPricing } from '@/lib/types';
import { setTokens, startProactiveRefresh, isAuthenticated } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { TurnstileWidget } from '@/components/turnstile-widget';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { Label } from '@/components/ui/label';
import { formatMoney, PLAN_CURRENCY } from '@/lib/billing-summary';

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

export default function SignupPage() {
  return (
    <Suspense>
      <SignupForm />
    </Suspense>
  );
}

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://basefyio.com').replace(/\/+$/, '');

type SignupPlan = {
  name: string;
  label: string;
  price: string;
  desc: string;
  raw: DisplayPlan;
};

/** The plan chosen before an OAuth round trip (the redirect leaves this page, so it is kept here). */
const OAUTH_PLAN_KEY = 'basefyio_signup_plan';

function formatPlanPrice(priceMonthly: number): string {
  if (priceMonthly <= 0) return formatMoney(0, PLAN_CURRENCY);
  return `${formatMoney(priceMonthly, PLAN_CURRENCY)}/mo`;
}

function formatPlanDescription(plan: {
  maxProjects?: number | null;
  maxStorageBytes?: string | number | null;
}): string {
  const projects =
    plan.maxProjects === null || plan.maxProjects === undefined
      ? 'Unlimited projects'
      : `${plan.maxProjects} projects`;
  const storage =
    plan.maxStorageBytes === null || plan.maxStorageBytes === undefined
      ? 'Unlimited storage'
      : `${Math.max(1, Math.round(Number(plan.maxStorageBytes) / (1024 * 1024 * 1024)))} GB storage`;
  return `${projects}, ${storage}`;
}

function SignupForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [selectedPlan, setSelectedPlan] = useState('free');
  const [plans, setPlans] = useState<SignupPlan[]>([]);
  const [launch, setLaunch] = useState<LaunchPricing | null>(null);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansUnavailable, setPlansUnavailable] = useState(false);
  const [form, setForm] = useState({
    email: '',
    password: '',
    firstName: '',
    lastName: '',
  });
  const [accepted, setAccepted] = useState(false);
  // Optional and never ticked for the visitor: marketing is a separate consent from the terms.
  const [marketingConsent, setMarketingConsent] = useState(false);
  // Re-evaluated on every render, so editing a field back to invalid disables Sign up again.
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.email.trim());
  const passwordValid =
    form.password.length >= 8 &&
    /[a-z]/.test(form.password) &&
    /[A-Z]/.test(form.password) &&
    /[0-9]/.test(form.password) &&
    /[^A-Za-z0-9]/.test(form.password);
  const [loading, setLoading] = useState(false);
  const [oauthLoading, setOauthLoading] = useState<string | null>(null);
  const [providers, setProviders] = useState<string[]>(['github']);
  const [step, setStep] = useState<'form' | 'otp'>('form');
  const [otp, setOtp] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const verifyOtpInFlight = useRef(false);

  useEffect(() => {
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
        window.history.replaceState(null, '', '/signup');
        toast.success('Account created');
        const mobileLogin = pendingMobileLogin();
        if (mobileLogin) {
          router.push(mobileLogin);
          return;
        }
        // The plan chosen before the OAuth redirect: open billing on the plans so it can be taken.
        let chosenPlan: string | null = null;
        try {
          chosenPlan = window.sessionStorage.getItem(OAUTH_PLAN_KEY);
          window.sessionStorage.removeItem(OAUTH_PLAN_KEY);
        } catch {
          /* storage blocked: the account is on Free and billing is one click away */
        }
        if (chosenPlan && chosenPlan !== 'free') {
          toast.info('Choose your plan in Billing to start it.');
          router.push('/dashboard/billing#plans');
        } else {
          router.push('/dashboard');
        }
        return;
      }
    }

    // Already signed in: the sign-up form has nothing to offer, same as /login.
    if (isAuthenticated()) {
      router.replace(pendingMobileLogin() ?? '/dashboard');
      return;
    }

    const emailParam = searchParams.get('email');
    if (emailParam) {
      setForm((prev) => ({ ...prev, email: emailParam }));
    }

    const planParam = searchParams.get('plan');
    if (planParam) {
      setSelectedPlan(planParam);
    }

    api.auth.getOAuthProviders()
      .then((data) => { if (data.providers.length > 0) setProviders(data.providers); })
      .catch(() => {});

    api.billing.publicLaunchPricing().then(setLaunch);
    api.billing
      .plans()
      .then((dbPlans) => {
        const mappedPlans: SignupPlan[] = dbPlans.map((plan: any) => ({
          name: plan.name,
          label: plan.displayName || plan.name,
          price: formatPlanPrice(plan.priceMonthly ?? 0),
          desc: formatPlanDescription(plan),
          raw: { ...plan, priceMonthly: Number(plan.priceMonthly ?? 0) } as DisplayPlan,
        }));
        if (mappedPlans.length > 0) {
          setPlans(mappedPlans);
          if (!mappedPlans.some((p) => p.name === selectedPlan)) {
            const fallbackSelected =
              mappedPlans.find((p) => p.name === planParam)?.name ||
              mappedPlans[0].name;
            setSelectedPlan(fallbackSelected);
          }
        } else {
          // Empty answer: no plan is shown rather than a price that may contradict the live plans.
          setPlansUnavailable(true);
          setSelectedPlan('free');
        }
      })
      .catch(() => {
        setPlansUnavailable(true);
        setSelectedPlan('free');
      })
      .finally(() => {
        setPlansLoading(false);
      });
  }, [searchParams, router]);

  // Countdown timer for resend cooldown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  function update(field: string, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  // A Turnstile token is single use: the server spends it on every submit, even one that
  // fails for another reason (e.g. the email is taken). Remounting the widget after a failed
  // submit gets a fresh token, so a second press never fails the human check (#310, #344).
  const [turnstileNonce, setTurnstileNonce] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  useEffect(() => {
    api.auth.publicConfig().then((c) => setTurnstileSiteKey(c.turnstileSiteKey)).catch(() => {});
  }, []);

  // Step 1: send OTP to email
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!accepted || !emailValid || !passwordValid) return;
    setLoading(true);
    setFormError(null);
    try {
      await api.auth.signup({ ...form, planName: selectedPlan, acceptedTerms: true, marketingConsent, turnstileToken: turnstileToken ?? undefined });
      setStep('otp');
      setResendCooldown(60);
      toast.success('Verification code sent to your email');
    } catch (err: any) {
      // The same failure shows the same message, in the form, every time.
      setFormError(err?.message || 'Sign-up failed. Please try again.');
      if (turnstileSiteKey) {
        setTurnstileToken(null);
        setTurnstileNonce((n) => n + 1);
      }
    } finally {
      setLoading(false);
    }
  }

  // Step 2: verify OTP and complete registration
  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    if (verifyOtpInFlight.current || loading) return;
    verifyOtpInFlight.current = true;
    setLoading(true);
    try {
      const result = await api.auth.verifySignupOtp(form.email, otp, form.password);
      if (!result?.accessToken) {
        throw new Error('Invalid response from server. Please try again.');
      }
      setTokens(result);
      startProactiveRefresh();
      toast.success('Account created');
      // The mobile app waits for this sign-up: back to its request. Invites and plans are one visit away.
      const mobileLogin = pendingMobileLogin();
      if (mobileLogin) {
        router.push(mobileLogin);
      } else if (result.hasPendingInvites) {
        toast.info('You have pending team invites!');
        router.push('/dashboard/team');
      } else if (selectedPlan !== 'free') {
        const planLabel = plans.find((p) => p.name === selectedPlan)?.label ?? selectedPlan;
        toast.info(`You're on the Free plan. Add a payment method to start the ${planLabel} plan.`);
        router.push('/dashboard/billing?addCard=1');
      } else {
        router.push('/dashboard');
      }
    } catch (err: any) {
      toast.error(err.message || 'Verification failed');
    } finally {
      setLoading(false);
      verifyOtpInFlight.current = false;
    }
  }

  async function handleResendOtp() {
    try {
      await api.auth.resendSignupOtp(form.email);
      setResendCooldown(60);
      toast.success('New code sent');
    } catch (err: any) {
      toast.error(err.message || 'Failed to resend code');
    }
  }

  async function handleOAuthSignup(provider: string) {
    if (!accepted) return;
    setOauthLoading(provider);
    try {
      try {
        window.sessionStorage.setItem(OAUTH_PLAN_KEY, selectedPlan);
      } catch {
        /* storage blocked: the plan is not carried through the redirect */
      }
      const { url } = await api.auth.getOAuthRedirect(provider, window.location.origin + '/signup');
      window.location.href = url;
    } catch (err: any) {
      toast.error(err.message || `${provider} signup failed`);
      setOauthLoading(null);
    }
  }

  return (
    <AuthShell wide title={step === 'form' ? 'Create your account' : 'Check your email'}>

        {step === 'otp' ? (
          <>
            <p className="text-center text-sm text-muted-foreground">
              We sent a 6-digit code to <span className="font-medium text-foreground">{form.email}</span>
            </p>

            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="otp">Verification Code</Label>
                <Input
                  id="otp"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  className="text-center text-2xl tracking-[0.5em] font-mono"
                  autoFocus
                  required
                />
              </div>

              <Button type="submit" className="w-full" disabled={loading || otp.length !== 6}>
                {loading ? 'Verifying...' : 'Verify'}
              </Button>
            </form>

            <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
              <button
                type="button"
                onClick={handleResendOtp}
                disabled={resendCooldown > 0}
                className="font-medium text-link hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              >
                {resendCooldown > 0 ? `Resend code (${resendCooldown}s)` : 'Resend code'}
              </button>
              <button
                type="button"
                onClick={() => { setStep('form'); setOtp(''); }}
                className="hover:underline"
              >
                Back
              </button>
            </div>
          </>
        ) : (
          <>
            {/* Plan Selection */}
            <div className="space-y-2">
              <label className="text-sm font-medium">Choose a plan</label>
              <div className="grid grid-cols-3 gap-2">
                {plansLoading
                  ? // Skeleton cards while plans load
                    Array.from({ length: 3 }).map((_, i) => (
                      <div key={i} className="rounded-lg border border-border p-3 space-y-2">
                        <div className="h-3.5 w-12 rounded bg-muted" />
                        <div className="h-3 w-10 rounded bg-muted" />
                        <div className="mt-1 h-2.5 w-full rounded bg-muted" />
                        <div className="h-2.5 w-3/4 rounded bg-muted" />
                      </div>
                    ))
                  : plansUnavailable
                  ? null
                  : plans.map((plan) => (
                      <PlanOption
                        key={plan.name}
                        plan={plan.raw}
                        launch={launch}
                        selected={selectedPlan === plan.name}
                        onSelect={() => setSelectedPlan(plan.name)}
                        compact
                      />
                    ))}
              </div>
              {!plansLoading && plansUnavailable && (
                <p role="status" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  Plans are unavailable right now. Continue on the Free plan; you can choose a paid plan later in Billing.
                </p>
              )}
            </div>

            <label className="flex items-start gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0"
              />
              <span>
                I accept the{' '}
                <a href={`${SITE_URL}/terms`} target="_blank" rel="noopener noreferrer" className="font-medium text-link hover:underline">Terms of Use</a>
                {' '}and I have read the{' '}
                <a href={`${SITE_URL}/privacy`} target="_blank" rel="noopener noreferrer" className="font-medium text-link hover:underline">Privacy Policy</a>{' '}
                and the{' '}
                <a href={`${SITE_URL}/kvkk`} target="_blank" rel="noopener noreferrer" className="font-medium text-link hover:underline">Data Notice (KVKK)</a>.
              </span>
            </label>

            {providers.length > 0 && (
              <div className="space-y-2">
                {providers.includes('google') && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={!!oauthLoading || !accepted}
                    aria-describedby={!accepted ? 'oauth-terms-hint' : undefined}
                    onClick={() => handleOAuthSignup('google')}
                  >
                    {oauthLoading === 'google' ? (
                      <div className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                    ) : (
                      <GoogleIcon className="mr-2 h-4 w-4" />
                    )}
                    Continue with Google
                  </Button>
                )}
                {providers.includes('github') && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={!!oauthLoading || !accepted}
                    aria-describedby={!accepted ? 'oauth-terms-hint' : undefined}
                    onClick={() => handleOAuthSignup('github')}
                  >
                    {oauthLoading === 'github' ? (
                      <div className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                    ) : (
                      <GitHubIcon className="mr-2 h-4 w-4" />
                    )}
                    Continue with GitHub
                  </Button>
                )}

                {!accepted && (
                  <p id="oauth-terms-hint" className="text-xs text-muted-foreground">
                    Tick the box above to continue with {providers.includes('google') && providers.includes('github') ? 'Google or GitHub' : providers.includes('google') ? 'Google' : 'GitHub'}.
                  </p>
                )}

                <div className="relative my-4">
                  <div className="absolute inset-0 flex items-center">
                    <span className="w-full border-t" />
                  </div>
                  <div className="relative flex justify-center text-xs">
                    <span className="bg-background px-2 text-muted-foreground">or</span>
                  </div>
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="firstName">First Name</Label>
                  <Input
                    id="firstName"
                    name="firstName"
                    autoComplete="given-name"
                    value={form.firstName}
                    onChange={(e) => update('firstName', e.target.value)}
                    placeholder="John"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="lastName">Last Name</Label>
                  <Input
                    id="lastName"
                    name="lastName"
                    autoComplete="family-name"
                    value={form.lastName}
                    onChange={(e) => update('lastName', e.target.value)}
                    placeholder="Doe"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={form.email}
                  onChange={(e) => update('email', e.target.value)}
                  placeholder="john@example.com"
                  required
                  autoFocus
                  aria-invalid={form.email !== '' && !emailValid}
                />
                {form.email !== '' && !emailValid && (
                  <p className="text-xs text-danger-text">Enter a valid email address.</p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <PasswordInput
                  id="password"
                  name="password"
                  autoComplete="new-password"
                  aria-describedby="password-rules"
                  value={form.password}
                  onChange={(e) => update('password', e.target.value)}
                  placeholder="At least 8 characters"
                  required
                  minLength={8}
                />
                <p id="password-rules" className={form.password !== '' && !passwordValid ? 'text-xs text-danger-text' : 'text-xs text-muted-foreground'}>
                  At least 8 characters, with an uppercase letter, a lowercase letter, a number and a special character.
                </p>
              </div>

              <label className="flex items-start gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={marketingConsent}
                  onChange={(e) => setMarketingConsent(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <span>
                  Optional: I consent to receiving product news and promotional emails about basefyio and related products and services of Talya Smart. I can withdraw this consent at any time with the unsubscribe link or in my account settings; the service does not depend on it.
                </span>
              </label>

              {turnstileSiteKey && (
                <TurnstileWidget key={turnstileNonce} siteKey={turnstileSiteKey} onToken={setTurnstileToken} />
              )}

              {formError && (
                <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {formError}
                  {/already (registered|exists)/i.test(formError) && (
                    <>
                      {' '}
                      <Link href="/login" className="font-medium underline">Sign in</Link> or{' '}
                      <Link href="/forgot-password" className="font-medium underline">reset your password</Link>.
                    </>
                  )}
                </p>
              )}

              <Button type="submit" className="w-full" disabled={loading || plansLoading || !accepted || !emailValid || !passwordValid || (!!turnstileSiteKey && !turnstileToken)}>
                {loading ? 'Sending code...' : 'Sign up'}
              </Button>
            </form>

            <p className="text-center text-sm text-muted-foreground">
              Already have an account?{' '}
              <Link href="/login" className="font-medium text-link hover:underline">
                Sign in
              </Link>
            </p>
          </>
        )}
    </AuthShell>
  );
}
