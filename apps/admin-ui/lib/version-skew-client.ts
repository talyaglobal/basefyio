/**
 * Browser side of the version skew recovery (docs/ops/next-skew-protection.md): the
 * unsaved-input tracker, safe sessionStorage access and the one place that reloads.
 * Used by components/version-skew-guard.tsx and by the error boundaries. Call only from
 * effects or event handlers (it touches window). The same file is kept in
 * apps/website/src/lib/version-skew-client.ts.
 */
import {
  isVersionSkewError,
  markSkewReload,
  planSkewRecovery,
  type SkewAction,
  type SkewStorage,
} from './version-skew';

/** The build this page runs, inlined at build time by next.config. */
export const CLIENT_BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID || 'development';
export const CLIENT_RELEASE_VERSION = process.env.NEXT_PUBLIC_RELEASE_VERSION || '';

/** Fired on window when a newer build is available and the user should reload. */
export const NEW_VERSION_EVENT = 'basefyio:new-version';

let dirty = false;
let trackerInstalled = false;

function isEditable(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as HTMLElement;
  if (el.closest('[data-skew-ignore]')) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    // A search or filter box is not work the user would lose.
    return !['search', 'button', 'submit', 'reset', 'hidden', 'image'].includes(type);
  }
  return false;
}

/**
 * Remembers whether the user typed into a form field since the page (or route) loaded
 * and has not submitted it. Cheap: two document listeners, installed once.
 */
export function installUnsavedInputTracker(): void {
  if (trackerInstalled || typeof document === 'undefined') return;
  trackerInstalled = true;
  document.addEventListener(
    'input',
    (e) => {
      if (isEditable(e.target)) dirty = true;
    },
    true,
  );
  document.addEventListener('submit', () => {
    dirty = false;
  }, true);
}

/** Called on a client-side route change: the previous page's inputs are gone. */
export function resetUnsavedInput(): void {
  dirty = false;
}

export function hasUnsavedInput(): boolean {
  if (dirty) return true;
  // A page can also declare unsaved work explicitly.
  return typeof document !== 'undefined' && !!document.querySelector('[data-unsaved="true"]');
}

export function sessionStore(): SkewStorage | null {
  try {
    const s = window.sessionStorage;
    const probe = '__basefyio_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

export function announceNewVersion(): void {
  try {
    window.dispatchEvent(new CustomEvent(NEW_VERSION_EVENT));
  } catch {
    /* very old browser: the error UI still offers a reload */
  }
}

/** Full reload of the current URL (path, query and hash are kept). */
export function hardReload(): void {
  window.location.reload();
}

const NAV_INTENT_MS = 10_000;
let navIntent: { href: string; at: number } | null = null;

/** Remembers the same-origin link the user just clicked, so a skew reload can still arrive there. */
export function rememberNavigation(href: string): void {
  navIntent = { href, at: Date.now() };
}

/**
 * Reload after skew: when the user had just clicked an internal link (the chunk for that page
 * failed, so the URL never changed), go to that page; otherwise reload the current URL.
 */
function reloadTowardIntent(): void {
  const intent = navIntent;
  navIntent = null;
  if (intent && Date.now() - intent.at < NAV_INTENT_MS) {
    try {
      const url = new URL(intent.href, window.location.href);
      if (url.origin === window.location.origin) {
        window.location.assign(url.href);
        return;
      }
    } catch {
      /* fall through to a plain reload */
    }
  }
  hardReload();
}

/**
 * Reacts to an error: returns 'none' when it is not a skew error, otherwise reloads once
 * ('reload') or shows the new-version banner ('banner'). Never touches tokens or the session.
 */
export function recoverFromSkew(error: unknown): SkewAction {
  if (!isVersionSkewError(error)) return 'none';
  return recoverFromKnownSkew();
}

/** Same as recoverFromSkew, for callers that already know the page is stale. */
export function recoverFromKnownSkew(): SkewAction {
  const storage = sessionStore();
  const now = Date.now();
  const action = planSkewRecovery({ buildId: CLIENT_BUILD_ID, storage, dirty: hasUnsavedInput(), now });
  if (action === 'reload' && markSkewReload(storage, CLIENT_BUILD_ID, now)) {
    reloadTowardIntent();
    return 'reload';
  }
  announceNewVersion();
  return 'banner';
}
