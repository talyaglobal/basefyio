'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import Cookies from 'js-cookie';
import { toast } from 'sonner';
import { ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { authRefusal } from '@/lib/i18n/auth-refusal';
import { errorText } from '@/lib/i18n/error-text';
import { isAuthenticated } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { PasswordInput } from '@/components/ui/password-input';
import { Label } from '@/components/ui/label';
import { validatePlatformPassword } from '@/lib/password-policy';
import { passwordChangeFollowUp, passwordChangedNotice } from '@/lib/session-end';
import { signOutThisTab } from '@/lib/sign-out';

/** The messages of `auth.setNewPassword.rules`, in the order they are shown. */
const RULES = ['length', 'uppercase', 'lowercase', 'number', 'punctuation'] as const;

export default function SetNewPasswordPage() {
  const t = useTranslations('auth.setNewPassword');
  const tErrors = useTranslations('errors');
  const tSessions = useTranslations('common.sessions');
  const router = useRouter();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    if (!isAuthenticated()) {
      router.replace('/login');
      return;
    }

    api.auth
      .getProfile()
      .then((profile) => {
        if (!profile.forcePasswordChange) {
          Cookies.remove('basefyio_force_password_change', { path: '/' });
          router.replace('/dashboard');
          return;
        }
      })
      .catch(() => {
        router.replace('/login');
      })
      .finally(() => setChecking(false));
  }, [router]);

  const policyValid = useMemo(() => validatePlatformPassword(newPassword) === null, [newPassword]);
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;
  const canSubmit = policyValid && passwordsMatch && !saving;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canSubmit) return;

    setSaving(true);
    try {
      const next = passwordChangeFollowUp(await api.auth.completeForcedPasswordChange(newPassword));
      Cookies.remove('basefyio_force_password_change', { path: '/' });
      if (next.signOut) {
        // Every session ended with the old password, this one too.
        signOutThisTab(passwordChangedNotice(next));
        return;
      }
      toast.success(t('updatedToast'));
      if (next.warning) toast.warning(tSessions('othersNotEnded'));
      router.replace('/dashboard');
    } catch (err: any) {
      toast.error(errorText(authRefusal(err), tErrors, { fallback: t('failed') }));
    } finally {
      setSaving(false);
    }
  }

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <section className="w-full max-w-md rounded-md border bg-card p-6 sm:p-8">
        <div className="mb-6 flex items-start gap-3">
          <div className="rounded-lg bg-selected p-2 text-primary">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold">{t('title')}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {t('intro')}
            </p>
          </div>
        </div>

        <form method="post" className="space-y-4" onSubmit={onSubmit}>
          <div className="space-y-2">
            <Label htmlFor="new-password">{t('newPassword')}</Label>
            <PasswordInput
              id="new-password"
              name="new-password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t('newPasswordPlaceholder')}
              required
              autoFocus
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="confirm-password">{t('confirmPassword')}</Label>
            <PasswordInput
              id="confirm-password"
              name="confirm-password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t('confirmPasswordPlaceholder')}
              required
            />
          </div>

          <div className="rounded-lg border bg-muted/30 p-3">
            <p className="mb-2 text-xs font-medium text-foreground">{t('rulesTitle')}</p>
            <ul className="space-y-1 text-xs text-muted-foreground">
              {RULES.map((rule) => (
                <li key={rule}>- {t(`rules.${rule}`)}</li>
              ))}
            </ul>
          </div>

          {confirmPassword.length > 0 && !passwordsMatch && (
            <p className="text-xs text-destructive">{t('mismatch')}</p>
          )}

          <Button type="submit" className="w-full" disabled={!canSubmit}>
            {saving ? t('submitting') : t('submit')}
          </Button>
        </form>
      </section>
    </main>
  );
}
