'use client';

import { useState } from 'react';
import { AuthShell } from '@/components/auth-shell';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { authRefusal } from '@/lib/i18n/auth-refusal';
import { errorText } from '@/lib/i18n/error-text';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ArrowLeft, Mail } from 'lucide-react';

export default function ForgotPasswordPage() {
  const t = useTranslations('auth.forgotPassword');
  const tShared = useTranslations('auth.shared');
  const tErrors = useTranslations('errors');
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);

    try {
      await api.auth.forgotPassword(email);
      setSent(true);
      toast.success(t('sentToast'));
    } catch (err: any) {
      toast.error(errorText(authRefusal(err), tErrors, { fallback: tShared('genericError') }));
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell title={t('title')}>

        {sent ? (
          <div className="space-y-4">
            <div className="flex flex-col items-center gap-3 rounded-lg border border-success-border bg-success-subtle p-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-success-subtle">
                <Mail className="h-6 w-6 text-success-text" />
              </div>
              <div>
                <p className="font-medium text-success-text">
                  {t('sentTitle')}
                </p>
                <p className="mt-1 text-sm text-success-text">
                  {t.rich('sentTo', { email, strong: (words) => <strong>{words}</strong> })}
                </p>
              </div>
            </div>

            <p className="text-sm text-muted-foreground">
              {t('sentHint')}
            </p>

            <Button
              variant="outline"
              className="w-full"
              onClick={() => setSent(false)}
            >
              {t('sendAgain')}
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t('intro')}
            </p>

            <div className="space-y-2">
              <Label htmlFor="email">{tShared('email')}</Label>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
                autoFocus
              />
            </div>

            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? t('submitting') : t('submit')}
            </Button>
          </form>
        )}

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
