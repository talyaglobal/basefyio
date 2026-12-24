'use client';

/**
 * Keeps a tab working across releases (docs/ops/next-skew-protection.md):
 * - a stylesheet that fails to load, also before this component mounted, is asked for again;
 * - a chunk or dynamic import of this build that fails to load, a server answer for another
 *   build, or a stylesheet that never arrives, reloads the page once (current URL kept);
 * - with unsaved input, or if the one reload already happened, it shows a small
 *   non-blocking "new version" banner instead;
 * - while the tab is visible it asks /api/version every few minutes and shows the banner
 *   when the server runs a newer build.
 * It never touches tokens or the session: a reload keeps the user signed in.
 */
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { isNewerBuildAvailable, isNextAssetUrl } from '@/lib/version-skew';
import { retryStylesheet, stylesheetFailed } from '@/lib/stylesheet-retry';
import {
  CLIENT_BUILD_ID,
  NEW_VERSION_EVENT,
  announceNewVersion,
  hardReload,
  installUnsavedInputTracker,
  recoverFromKnownSkew,
  recoverFromSkew,
  rememberNavigation,
  resetUnsavedInput,
} from '@/lib/version-skew-client';

const POLL_MS = 5 * 60 * 1000;
const MIN_GAP_MS = 60 * 1000;

function failedAssetUrl(target: EventTarget | null): string | null {
  if (!target || typeof (target as Element).tagName !== 'string') return null;
  const el = target as HTMLElement;
  if (el.tagName === 'SCRIPT') return (el as HTMLScriptElement).src;
  if (el.tagName === 'LINK' && (el as HTMLLinkElement).rel === 'stylesheet') return (el as HTMLLinkElement).href;
  return null;
}

/** In the reader's language (shell.newVersion). */
export type NewVersionText = Record<'message' | 'reload' | 'dismiss', string>;

export function VersionSkewGuard({ text }: { text: NewVersionText }) {
  const [showBanner, setShowBanner] = useState(false);
  const pathname = usePathname();
  const lastCheck = useRef(0);

  useEffect(() => {
    resetUnsavedInput();
  }, [pathname]);

  useEffect(() => {
    installUnsavedInputTracker();

    const recoverStylesheet = (link: HTMLLinkElement) =>
      retryStylesheet(link, () => {
        if (navigator.onLine !== false) recoverFromKnownSkew();
      });
    // A stylesheet that failed before this listener existed fires no further event. It is
    // told by its sheet once the window has loaded.
    const checkStylesheets = () => {
      document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]').forEach((link) => {
        if (isNextAssetUrl(link.href) && stylesheetFailed(link)) recoverStylesheet(link);
      });
    };
    if (document.readyState === 'complete') checkStylesheets();
    else window.addEventListener('load', checkStylesheets, { once: true });

    const onError = (event: Event) => {
      // Resource errors (a <script> or <link> that 404s) do not bubble: this listener runs
      // in the capture phase and sees them with the element as target.
      const assetUrl = failedAssetUrl(event.target);
      if (assetUrl !== null) {
        if (!isNextAssetUrl(assetUrl) || navigator.onLine === false) return;
        const el = event.target as HTMLElement;
        if (el.tagName === 'LINK') {
          // A failed retry copy is handled by its own onerror.
          if (!el.dataset.retry) recoverStylesheet(el as HTMLLinkElement);
        } else recoverFromKnownSkew();
        return;
      }
      if (event instanceof ErrorEvent) recoverFromSkew(event.error ?? event.message);
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      recoverFromSkew(event.reason);
    };
    const onNewVersion = () => setShowBanner(true);
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented && event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      if (link.origin === window.location.origin) rememberNavigation(link.href);
    };
    document.addEventListener('click', onClick, true);

    window.addEventListener('error', onError, true);
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener(NEW_VERSION_EVENT, onNewVersion);
    return () => {
      window.removeEventListener('load', checkStylesheets);
      window.removeEventListener('error', onError, true);
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener(NEW_VERSION_EVENT, onNewVersion);
      document.removeEventListener('click', onClick, true);
    };
  }, []);

  useEffect(() => {
    if (CLIENT_BUILD_ID === 'development') return;
    let stopped = false;

    const check = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastCheck.current < MIN_GAP_MS) return;
      lastCheck.current = now;
      try {
        const res = await fetch('/api/version', { credentials: 'omit' });
        if (!res.ok) return;
        if (isNewerBuildAvailable(CLIENT_BUILD_ID, await res.json())) announceNewVersion();
      } catch {
        /* offline or a blip: try again at the next tick */
      }
    };

    lastCheck.current = Date.now();
    const timer = window.setInterval(check, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  if (!showBanner) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="new-version-banner"
      data-skew-ignore
      className="fixed bottom-4 right-4 z-[1000] max-md:bottom-20 flex max-w-sm items-center gap-3 rounded-lg border border-border bg-background px-4 py-3 text-sm text-foreground shadow-float"
    >
      <span>{text.message}</span>
      <button
        type="button"
        onClick={hardReload}
        className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
      >
        {text.reload}
      </button>
      <button
        type="button"
        aria-label={text.dismiss}
        onClick={() => setShowBanner(false)}
        className="text-muted-foreground hover:text-foreground"
      >
        ×
      </button>
    </div>
  );
}
