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
