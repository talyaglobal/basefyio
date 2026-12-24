import { changelogUrl } from '@/lib/changelog-language';

// One shared GET /api/changelog/latest for every component that needs it (sidebar version, "what's
// new" widget and popup, feedback modal). They mount together, so each used to send its own request.
let pending: Promise<any | null> | null = null;
let pendingLanguage = '';
let fetchedAt = 0;
const TTL_MS = 60_000;

export function fetchLatestChangelog(): Promise<any | null> {
  // The page's own language, so that every caller shares the one request whether it shows the entry's words or not.
  const language = document.documentElement.lang || 'en';
  if (pending && pendingLanguage === language && Date.now() - fetchedAt < TTL_MS) return pending;
  fetchedAt = Date.now();
  pendingLanguage = language;
  pending = fetch(changelogUrl(language, '/latest'))
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return pending;
}

/**
 * The version label for the sidebar and the feedback form. The number baked into the running
 * bundle is the build the page really is, so after a "new version" reload it is always the new
 * one. The changelog route is only a fallback (dev builds have no baked-in number); its answer
 * can lag behind a deploy in shared caches.
 */
/** "5.7.31" or "v5.7.31" → "v05.07.31": every part two digits, as the release rule says. Anything else is shown as given. */
export function paddedVersion(raw: string): string {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  return m ? `v${m[1].padStart(2, '0')}.${m[2].padStart(2, '0')}.${m[3].padStart(2, '0')}` : raw;
}

export function appVersionLabel(latest: { version?: string } | null | undefined): string {
  const baked = process.env.NEXT_PUBLIC_RELEASE_VERSION;
  if (baked) return paddedVersion(baked);
  return latest?.version ? paddedVersion(latest.version) : '';
}
