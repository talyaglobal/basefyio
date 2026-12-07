/**
 * Version skew detection and the reload guard (docs/ops/next-skew-protection.md).
 *
 * After a release, a tab that loaded the previous release keeps running its JavaScript.
 * When it then needs a chunk the server no longer has, or the server answers for a
 * different build, the fix is one full reload of the current URL. This module only
 * decides; components/version-skew-guard.tsx and the error boundaries act on it.
 *
 * The same file is kept in apps/website/src/lib/version-skew.ts; a unit test asserts the
 * two copies are identical. No React and no browser globals at import time, so it runs
 * under vitest in node.
 */

/** sessionStorage key of the last automatic reload. */
export const SKEW_RELOAD_KEY = 'basefyio:skew-reload';
/** A second automatic reload for the same build is allowed only after this long. */
export const SKEW_RELOAD_COOLDOWN_MS = 10 * 60 * 1000;

const SKEW_MESSAGE_PATTERNS: RegExp[] = [
  // webpack
  /Loading chunk [\w./-]+ failed/i,
  /Loading CSS chunk [\w./-]+ failed/i,
  // Turbopack (Next 16 default)
  /Failed to load chunk /i,
  // native dynamic import(): Chrome, Firefox, Safari
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  // a server action id from an older or newer build
  /Failed to find Server Action/i,
  /Server Action "?[\w-]+"? was not found/i,
  // the App Router could not read the RSC payload of the next page
  /Failed to fetch RSC payload/i,
];

const SKEW_ERROR_NAMES = new Set(['ChunkLoadError', 'UnrecognizedActionError']);

function messageOf(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && 'message' in err) {
    const m = (err as { message?: unknown }).message;
    return typeof m === 'string' ? m : '';
  }
  return '';
}

/**
 * True for errors that mean "this page runs a different build than the server".
 * Deliberately narrow: a plain network failure ("Failed to fetch", "Load failed") or an
 * API error must never trigger a reload.
 */
export function isVersionSkewError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const name = (err as { name?: unknown }).name;
    if (typeof name === 'string' && SKEW_ERROR_NAMES.has(name)) return true;
  }
  const message = messageOf(err);
  if (message && SKEW_MESSAGE_PATTERNS.some((re) => re.test(message))) return true;
  // Errors wrapped by React or Next keep the original under `cause`.
  if (err && typeof err === 'object' && 'cause' in err) {
    const cause = (err as { cause?: unknown }).cause;
    if (cause && cause !== err) return isVersionSkewError(cause);
  }
  return false;
}

/** A <script> or stylesheet <link> of the Next.js build that failed to load. */
export function isNextAssetUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return /\/_next\/static\//.test(url);
}

export interface SkewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type SkewAction = 'reload' | 'banner' | 'none';

export interface SkewPlanInput {
  /** The build this page runs (NEXT_PUBLIC_BUILD_ID). */
  buildId: string;
  /** sessionStorage, or null when unavailable (private mode, blocked storage). */
  storage: SkewStorage | null;
  /** The user typed into a form on this page and has not submitted it. */
  dirty: boolean;
  now: number;
}

/**
 * What to do about a detected skew. One automatic reload per build: a reload that lands
 * on the same build again (e.g. the page was served by an old pod) does not loop; after
 * the cooldown a later skew may reload once more. With unsaved input, or without
 * storage to guard the loop, the user decides through the banner instead.
 */
export function planSkewRecovery({ buildId, storage, dirty, now }: SkewPlanInput): SkewAction {
  if (dirty || !storage) return 'banner';
  let last: { buildId?: string; at?: number } | null = null;
  try {
    const raw = storage.getItem(SKEW_RELOAD_KEY);
    last = raw ? JSON.parse(raw) : null;
  } catch {
    last = null;
  }
  if (last && last.buildId === buildId && typeof last.at === 'number' && now - last.at < SKEW_RELOAD_COOLDOWN_MS) {
    return 'banner';
  }
  return 'reload';
}

/** Records the automatic reload so the next page load does not repeat it. */
export function markSkewReload(storage: SkewStorage | null, buildId: string, now: number): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SKEW_RELOAD_KEY, JSON.stringify({ buildId, at: now }));
    return true;
  } catch {
    return false;
  }
}

/** True when the server reports a build other than the one this page runs. */
export function isNewerBuildAvailable(clientBuildId: string, server: unknown): boolean {
  if (!server || typeof server !== 'object') return false;
  const serverBuildId = (server as { buildId?: unknown }).buildId;
  if (typeof serverBuildId !== 'string' || !serverBuildId) return false;
  if (!clientBuildId || clientBuildId === 'development') return false;
  return serverBuildId !== clientBuildId;
}
