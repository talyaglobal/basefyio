// One shared GET /api/changelog/latest for every component that needs it (sidebar version, "what's
// new" widget and popup, feedback modal). They mount together, so each used to send its own request.
let pending: Promise<any | null> | null = null;
let fetchedAt = 0;
const TTL_MS = 60_000;

export function fetchLatestChangelog(): Promise<any | null> {
  if (pending && Date.now() - fetchedAt < TTL_MS) return pending;
  fetchedAt = Date.now();
  pending = fetch('/api/changelog/latest')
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
export function appVersionLabel(latest: { version?: string } | null | undefined): string {
  const baked = process.env.NEXT_PUBLIC_RELEASE_VERSION;
  if (baked) return `v${baked}`;
  return latest?.version ?? '';
}
