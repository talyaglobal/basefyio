'use client';

import { useState } from 'react';
import { BetaBadge } from '@/components/beta-badge';
import { Logo } from '@/components/ui/logo';
import Link from 'next/link';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ArrowLeft, Mail } from 'lucide-react';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);

    try {
      await api.auth.forgotPassword(email);
      setSent(true);
      toast.success('Reset link sent! Check your email.');
    } catch (err: any) {
      toast.error(err.message || 'Something went wrong');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-subtle px-4">
      <div className="w-full max-w-sm space-y-6 rounded-md border bg-background p-8">
        <div className="flex flex-col items-start gap-2">
          <h1 className="flex items-center gap-2 text-foreground">
            <Logo height={24} title="basefyio" />
            <BetaBadge />
          </h1>
          <p className="text-sm text-muted-foreground">
            Reset your password
          </p>
        </div>

        {sent ? (
          <div className="space-y-4">
            <div className="flex flex-col items-center gap-3 rounded-lg border border-success-border bg-success-subtle p-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-success-subtle">
                <Mail className="h-6 w-6 text-success-text" />
              </div>
              <div>
                <p className="font-medium text-success-text">
                  Check your email
                </p>
                <p className="mt-1 text-sm text-success-text">
                  We sent a password reset link to{' '}
                  <strong>{email}</strong>. The link expires in 30 minutes for
                  security.
                </p>
              </div>
            </div>

            <p className="text-sm text-muted-foreground">
              It usually arrives within a minute. If it has not, check your spam or junk folder,
              then send the link again.
            </p>

            <Button
              variant="outline"
              className="w-full"
              onClick={() => setSent(false)}
            >
              Send the link again
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Enter your email address and we&apos;ll send you a link to reset
              your password.
            </p>

            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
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
              {loading ? 'Sending...' : 'Send reset link'}
            </Button>
          </form>
        )}

        <p className="text-center text-sm text-muted-foreground">
          <Link
            href="/login"
            className="inline-flex items-center gap-1 font-medium text-link hover:underline"
          >
            <ArrowLeft className="h-3 w-3" />
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
