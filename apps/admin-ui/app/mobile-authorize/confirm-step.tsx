'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Loader2, Smartphone } from 'lucide-react';
import { api } from '@/lib/api';
import type { LoginChallenge } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { TurnstileWidget } from '@/components/turnstile-widget';

export interface Confirmation {
  confirmId: string;
  totp: boolean;
  /** After repeated failed sign-ins: the human check of the sign-in page, before the password is looked at. */
  challenge: LoginChallenge | null;
}

/**
 * After Allow: the user proves once more who they are, which gives the phone a session of its own. There is no way
 * around it, because a phone never shares the dashboard's session.
 */
export function ConfirmStep({
  confirmation: { confirmId, totp, challenge: firstChallenge },
  follow,
  onExpired,
}: {
  confirmation: Confirmation;
  follow: (url: string) => void;
  onExpired: () => void;
}) {
  const t = useTranslations('auth.mobile.confirm');
  const tMobile = useTranslations('auth.mobile');
  const tShared = useTranslations('auth.shared');
  const tLogin = useTranslations('auth.login');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [challenge, setChallenge] = useState(firstChallenge);
  // Turnstile token or answer to the question. It works once, so every attempt renders a new check.
  const [humanAnswer, setHumanAnswer] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [checkFailed, setCheckFailed] = useState(false);

  const ready = !!password && (!totp || code.length >= 6) && (!challenge || !!humanAnswer.trim());

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setMessage(null);
    try {
      const { redirectUrl } = await api.auth.confirmMobileLogin(confirmId, password, {
        ...(totp ? { totp: code } : {}),
        ...(challenge?.provider === 'turnstile' ? { turnstileToken: humanAnswer } : {}),
        ...(challenge?.provider === 'question' ? { captchaAnswer: humanAnswer } : {}),
      });
      follow(redirectUrl);
    } catch (err) {
      const e = err as Error & {
        code?: string;
        status?: number;
        details?: { triesLeft?: number; challenge?: LoginChallenge | null };
      };
      setBusy(false);
      setCode('');
      setHumanAnswer('');
      setCheckFailed(false);
      setAttempt((n) => n + 1);
      if (e.details?.challenge !== undefined) setChallenge(e.details.challenge);
      // The password was not looked at: keep it.
      if (e.code === 'human_check_required') return setMessage(tLogin('humanCheck.required'));
      if (e.code === 'human_check_failed') return setMessage(t('humanCheckFailed'));
      setPassword('');
      if (e.status === 404) onExpired();
      else if (e.code === 'password_invalid') {
        const count = e.details?.triesLeft ?? 0;
        setMessage(totp ? t('wrongPasswordOrCode', { count }) : t('wrongPassword', { count }));
      } else if (e.status === 429) setMessage(t('tooManyAttempts'));
      else setMessage(tMobile('failed'));
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <form method="post" onSubmit={submit} className="w-full max-w-sm space-y-6 rounded-lg border bg-card p-8">
        <div className="flex flex-col items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Smartphone className="h-6 w-6" />
          </div>
          <div className="text-center">
            <h1 className="text-xl font-semibold">{t('title')}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {t('intro')}
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="mobile-password">{tShared('password')}</Label>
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
            <Label htmlFor="mobile-totp">{t('codeLabel')}</Label>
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
              {t('codeHint')}
            </p>
          </div>
        )}
        {challenge?.provider === 'turnstile' && (
          <div className="space-y-2" role="group" aria-labelledby="mobile-human-check">
            <p id="mobile-human-check" className="text-sm font-medium leading-none">
              {tLogin('humanCheck.label')}
            </p>
            <TurnstileWidget
              key={attempt}
              siteKey={challenge.siteKey}
              action="login"
              onToken={(token) => {
                setHumanAnswer(token ?? '');
                if (token) setCheckFailed(false);
              }}
              onError={() => setCheckFailed(true)}
            />
            {checkFailed && (
              <p role="alert" className="text-xs text-destructive">
                {tLogin.rich('humanCheck.unavailable', {
                  providers: 'none',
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
        {challenge?.provider === 'question' && (
          <div className="space-y-2">
            <Label htmlFor="mobile-captcha">{tLogin('captcha.label', { question: challenge.question })}</Label>
            <Input
              id="mobile-captcha"
              autoComplete="off"
              maxLength={16}
              placeholder={tLogin('captcha.placeholder')}
              value={humanAnswer}
              onChange={(e) => setHumanAnswer(e.target.value)}
              disabled={busy}
            />
          </div>
        )}
        {message && (
          <p id="mobile-confirm-message" role="alert" className="text-sm text-destructive">
            {message}
          </p>
        )}

        <Button type="submit" className="w-full" disabled={busy || !ready}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t('submit')}
        </Button>
      </form>
    </div>
  );
}
