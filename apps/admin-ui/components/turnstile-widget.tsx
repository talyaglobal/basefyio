'use client';

import { useContext, useEffect, useRef } from 'react';
import { useLocale } from 'next-intl';
import { EnabledLocalesContext } from '@/components/i18n-provider';
import { turnstileLanguage } from '@/lib/i18n/turnstile-language';

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
      reset: (id?: string) => void;
      remove: (id: string) => void;
    };
  }
}

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = SCRIPT_SRC;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        scriptPromise = null;
        reject(new Error('Turnstile script failed to load'));
      };
      document.head.appendChild(s);
    });
  }
  return scriptPromise;
}

/**
 * Cloudflare Turnstile human check. `onToken(null)` is sent when the token expires or the
 * widget errors; a script that cannot load (blocked network) leaves the token empty and the
 * server decides (it fails open only when Cloudflare is unreachable from the server).
 *
 * It speaks the language of the page. While English is the only language switched on it keeps its
 * default, the browser's language.
 */
export function TurnstileWidget({
  siteKey,
  onToken,
  action,
  onError,
}: {
  siteKey: string;
  onToken: (token: string | null) => void;
  /** Turnstile `action`; the server checks it where it expects one (sign-in: `login`). */
  action?: string;
  /** The widget could not load or failed: the caller can explain what to do instead. */
  onError?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const locale = useLocale();
  const language = useContext(EnabledLocalesContext).length > 1 ? turnstileLanguage(locale) : undefined;

  useEffect(() => {
    let widgetId: string | undefined;
    let cancelled = false;
    loadScript()
      .then(() => {
        if (cancelled || !ref.current || !window.turnstile) return;
        widgetId = window.turnstile.render(ref.current, {
          sitekey: siteKey,
          ...(action ? { action } : {}),
          ...(language ? { language } : {}),
          callback: (t: string) => onTokenRef.current(t),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => {
            onTokenRef.current(null);
            onErrorRef.current?.();
          },
        });
      })
      .catch(() => {
        onTokenRef.current(null);
        onErrorRef.current?.();
      });
    return () => {
      cancelled = true;
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
    };
  }, [siteKey, action, language]);

  return <div ref={ref} className="min-h-[65px]" />;
}
