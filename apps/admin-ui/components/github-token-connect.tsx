'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** Second way to connect GitHub for a team: a personal access token, for when the sign-in screen cannot be used. */
export function GitHubTokenConnect({ teamId, onConnected }: { teamId: string; onConnected: () => void }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);

  if (!open) {
    return (
      <Button variant="link" size="sm" className="w-full" onClick={() => setOpen(true)}>
        Use a personal access token instead
      </Button>
    );
  }

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await api.teamIntegrations.connectGitHubWithPat(teamId, token.trim());
      toast.success('GitHub connected successfully!');
      setToken('');
      setOpen(false);
      onConnected();
    } catch (err: any) {
      toast.error(err.message || 'Failed to connect GitHub');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={connect} className="space-y-2">
      <Label htmlFor="github-token">Personal access token</Label>
      <Input id="github-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
      <p className="text-xs text-muted-foreground">
        Create a classic token with the repo and read:org scopes in{' '}
        <a className="underline" href="https://github.com/settings/tokens/new?scopes=repo,read:org&description=basefyio" target="_blank" rel="noreferrer">
          your GitHub settings
        </a>
        . The connection lasts as long as the token does.
      </p>
      <Button type="submit" size="sm" className="w-full" disabled={saving || !token.trim()}>
        {saving ? 'Connecting...' : 'Connect with token'}
      </Button>
    </form>
  );
}
