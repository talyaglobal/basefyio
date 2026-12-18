'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';

type Provider = 'github' | 'vercel' | 'buildfyio';
const PROVIDERS: Provider[] = ['github', 'vercel', 'buildfyio'];

/**
 * Where GitHub, Vercel and Buildfyio connections finish. The provider sends the browser to the
 * API's callback, which checks the state and forwards `provider`, `code` and `state` here in the
 * URL fragment (never sent to a server). This page posts them once with the signed-in session, so
 * only the person who pressed Connect can complete the connection, then returns to the team page
 * with the usual `<provider>_connected` / `<provider>_error` result.
 */
export default function TeamConnectPage() {
  const router = useRouter();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const params = new URLSearchParams(window.location.hash.slice(1));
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

  return (
    <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground" role="status">
      Finishing the connection…
    </div>
  );
}
