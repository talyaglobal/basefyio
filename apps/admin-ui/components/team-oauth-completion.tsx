'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';

type Provider = 'github' | 'vercel' | 'buildfyio';
const PROVIDERS: Provider[] = ['github', 'vercel', 'buildfyio'];

/**
 * Where GitHub, Vercel and Buildfyio connections finish (rendered on the team page). The provider sends the browser to the
 * API's callback, which checks the state and forwards `provider`, `code` and `state` to the team page in the
 * URL fragment (never sent to a server). This component posts them once with the signed-in session, so
 * only the person who pressed Connect can complete the connection, then returns to the team page
 * with the usual `<provider>_connected` / `<provider>_error` result.
 */
export function TeamOAuthCompletion() {
  const router = useRouter();
  const t = useTranslations('team.oauth');
  const started = useRef(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const hash = new URLSearchParams(window.location.hash.slice(1));
    // Only a hash that carries a provider is a returning OAuth redirect; any other hash (#integrations) is left alone.
    if (!hash.get('provider')) return;
    const params = hash;
    // The code leaves the address bar and the history entry at once.
    window.history.replaceState(null, '', window.location.pathname);

    const provider = params.get('provider') as Provider | null;
    const code = params.get('code');
    const state = params.get('state');
    const finish = (query: string) => router.replace(`/dashboard/team?${query}#integrations`);

    if (!provider || !PROVIDERS.includes(provider)) {
      router.replace('/dashboard/team#integrations');
      return;
    }
    setBusy(true);
    if (!code || !state) {
      finish(`${provider}_error=invalid_state`);
      return;
    }
    api.teamIntegrations
      .completeOAuth(provider, code, state)
      .then((r) =>
        finish(r.connected ? `${provider}_connected=1` : `${provider}_error=${encodeURIComponent(r.error || 'oauth_failed')}`),
      )
      .catch(() => finish(`${provider}_error=oauth_failed`));
  }, [router]);

  if (!busy) return null;
  return (
    <div className="mb-4 rounded-md border px-3 py-2 text-sm text-muted-foreground" role="status">
      {t('finishing')}
    </div>
  );
}
