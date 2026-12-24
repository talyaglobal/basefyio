'use client';

import { useState, Suspense, useEffect } from 'react';
import { AuthShell } from '@/components/auth-shell';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { authRefusal } from '@/lib/i18n/auth-refusal';
import { errorText } from '@/lib/i18n/error-text';
import { setTokens, startProactiveRefresh } from '@/lib/auth';
import { passwordChangeFollowUp } from '@/lib/session-end';
import { Button } from '@/components/ui/button';
import { PasswordInput } from '@/components/ui/password-input';
import { Label } from '@/components/ui/label';
import { ArrowLeft, CheckCircle2, Loader2 } from 'lucide-react';
import { validatePlatformPassword } from '@/lib/password-policy';

function ResetPasswordForm() {
  const t = useTranslations('auth.resetPassword');
  const tErrors = useTranslations('errors');
  const tSessions = useTranslations('common.sessions');
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token');

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [tokenStatus, setTokenStatus] = useState<'checking' | 'ok' | 'bad'>(
    'checking',
  );

  useEffect(() => {
    if (!token) {
      setTokenStatus('bad');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { valid } = await api.auth.verifyResetToken(token);
        if (!cancelled) {
          setTokenStatus(valid ? 'ok' : 'bad');
        }
      } catch {
        if (!cancelled) {
          setTokenStatus('bad');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (!token) {
    return (
      <div className="space-y-4 text-center">
        <p className="text-sm text-destructive">
          {t('missingToken')}
        </p>
        <Link
          href="/forgot-password"
          className="inline-flex items-center gap-1 text-sm font-medium text-link hover:underline"
        >
          {t('requestNewLink')}
        </Link>
      </div>
    );
  }

  if (tokenStatus === 'checking') {
    return (
      <div className="flex flex-col items-center gap-3 py-8 text-center text-sm text-muted-foreground">
        <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden />
        <p>{t('checkingLink')}</p>
      </div>
    );
  }

  if (tokenStatus === 'bad') {
    return (
      <div className="space-y-4 text-center">
        <p className="text-sm text-destructive">
          {t('badLink')}
        </p>
        <Link
          href="/forgot-password"
          className="inline-flex items-center gap-1 text-sm font-medium text-link hover:underline"
        >
          {t('requestAnotherLink')}
        </Link>
      </div>
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (password !== confirmPassword) {
      toast.error(t('error.mismatch'));
      return;
    }

    const pwdError = validatePlatformPassword(password);
    if (pwdError) {
      toast.error(t(`error.${pwdError}`));
      return;
    }

    setLoading(true);

    try {
      const result = await api.auth.resetPassword(token!, password);
      const { warning } = passwordChangeFollowUp(result);
      if (warning) toast.warning(tSessions('othersNotEnded'));
      // Platform reset auto-signs-in: go straight to the dashboard.
      if (result?.accessToken) {
        setTokens(result as any);
        startProactiveRefresh();
        toast.success(t('toast.signingIn'));
        router.replace('/dashboard');
        return;
      }
      setSuccess(true);
      toast.success(t('toast.done'));
    } catch (err: any) {
      toast.error(errorText(authRefusal(err), tErrors, { fallback: t('error.failed') }));
    } finally {
      setLoading(false);
    }
  }

  if (success) {
    return (
      <div className="space-y-4">
        <div className="flex flex-col items-center gap-3 rounded-lg border border-success-border bg-success-subtle p-6 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-success-subtle">
            <CheckCircle2 className="h-6 w-6 text-success-text" />
          </div>
          <div>
            <p className="font-medium text-success-text">
              {t('successTitle')}
            </p>
            <p className="mt-1 text-sm text-success-text">
              {t('successText')}
            </p>
          </div>
        </div>

        <Button className="w-full" onClick={() => router.push('/login')}>
          {t('goToSignIn')}
        </Button>
      </div>
    );
  }

  return (
    <form method="post" onSubmit={handleSubmit} className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {t('intro')}
      </p>

      <div className="space-y-2">
        <Label htmlFor="password">{t('newPassword')}</Label>
        <PasswordInput
          id="password"
          name="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t('newPasswordPlaceholder')}
          required
          minLength={8}
          autoFocus
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="confirmPassword">{t('confirmPassword')}</Label>
        <PasswordInput
          id="confirmPassword"
          name="confirmPassword"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder={t('confirmPasswordPlaceholder')}
          required
          minLength={8}
        />
      </div>

      <Button type="submit" className="w-full" disabled={loading}>
        {loading ? t('submitting') : t('submit')}
      </Button>
    </form>
  );
}

export default function ResetPasswordPage() {
  const t = useTranslations('auth.resetPassword');
  const tShared = useTranslations('auth.shared');
  return (
    <AuthShell title={t('title')}>

        <Suspense fallback={<div className="text-center text-sm text-muted-foreground">{t('loading')}</div>}>
          <ResetPasswordForm />
        </Suspense>

        <p className="text-center text-sm text-muted-foreground">
          <Link
            href="/login"
            className="inline-flex items-center gap-1 font-medium text-link hover:underline"
          >
            <ArrowLeft className="h-3 w-3" />
            {tShared('backToSignIn')}
          </Link>
        </p>
    </AuthShell>
  );
}
