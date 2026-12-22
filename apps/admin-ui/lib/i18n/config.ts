// Settings shared by the server configuration (i18n/request.ts) and the browser provider
// (components/i18n-provider.tsx): both must agree, or the first client render differs from the HTML.

/**
 * The zone the server renders in, and the browser during hydration. The server cannot know the
 * viewer's zone, so the provider switches to it right after hydration: no markup mismatch, and
 * every date ends up in local time.
 * There is deliberately no global `now`: it would freeze "5 minutes ago" in a tab that stays open.
 */
export const SERVER_TIME_ZONE = 'UTC';

/** Logs, never throws: a bad message must not take a page down. */
export function reportI18nError(error: { code: string; message: string }): void {
  console.warn(`[i18n] ${error.code}: ${error.message}`);
}

/**
 * What a message that cannot be shown becomes. English lies under every language, so this is only
 * reached by a key English lacks too (a type error) or by broken ICU syntax (scripts/i18n-verify.mjs).
 * Production shows nothing instead of a raw key.
 */
export function messageFallback({ namespace, key }: { namespace?: string; key: string }): string {
  if (process.env.NODE_ENV === 'production') return '';
  return [namespace, key].filter(Boolean).join('.');
}
