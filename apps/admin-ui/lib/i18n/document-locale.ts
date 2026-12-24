import { getLocale, parseLocaleCookie } from '@basefyio/i18n';

/**
 * The language of the page on screen, for code that runs without the provider (app/global-error.tsx):
 * what the server wrote on <html>, then the visitor's own choice, then English.
 */
export function documentLocale() {
  const doc = typeof document === 'undefined' ? null : document;
  const found = getLocale(doc?.documentElement.lang) ?? getLocale(parseLocaleCookie(doc?.cookie));
  return { lang: found?.code ?? 'en', dir: found?.dir ?? 'ltr' } as const;
}
