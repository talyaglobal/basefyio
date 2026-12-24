'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** Second way to connect GitHub for a team: a personal access token, for when the sign-in screen cannot be used. */
export function GitHubTokenConnect({ teamId, onConnected }: { teamId: string; onConnected: () => void }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const t = useTranslations('team.githubToken');
  const tIntegrations = useTranslations('team.integrations');
  const tErrors = useTranslations('errors');

  if (!open) {
    return (
      <Button variant="link" size="sm" className="h-auto w-full whitespace-normal" onClick={() => setOpen(true)}>
        {t('open')}
      </Button>
    );
  }

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await api.teamIntegrations.connectGitHubWithPat(teamId, token.trim());
      toast.success(tIntegrations('connectedToast', { provider: 'GitHub' }));
      setToken('');
      setOpen(false);
      onConnected();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('failed') }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={connect} className="space-y-2">
      <Label htmlFor="github-token">{t('label')}</Label>
      <Input id="github-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
      <p className="text-xs text-muted-foreground">
        {t.rich('help', {
          repoScope: 'repo',
          orgScope: 'read:org',
          link: (words) => (
            <a className="underline" href="https://github.com/settings/tokens/new?scopes=repo,read:org&description=basefyio" target="_blank" rel="noreferrer">
              {words}
            </a>
          ),
        })}
      </p>
      <Button type="submit" size="sm" className="w-full" disabled={saving || !token.trim()}>
        {saving ? t('connecting') : t('submit')}
      </Button>
    </form>
  );
}
