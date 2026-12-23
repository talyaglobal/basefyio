import { cookieDomain, LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE } from '../../packages/i18n';

/** The specs select by English text, so the browser is English and says so in the language cookie too. */
export const E2E_LOCALE = 'en-US';

/**
 * The `bf_locale=en` cookie for the host under test, in Playwright's storage-state form. The domain is the
 * one the product uses: `.basefyio.com` for app.basefyio.com (the site, docs and status hosts get it as
 * well), the bare host for localhost and IP addresses.
 */
export function englishCookie(baseURL: string) {
  const { hostname, protocol } = new URL(baseURL);
  return {
    name: LOCALE_COOKIE,
    value: 'en',
    domain: cookieDomain(hostname) ?? hostname,
    path: '/',
    expires: Math.floor(Date.now() / 1000) + LOCALE_COOKIE_MAX_AGE,
    httpOnly: false,
    secure: protocol === 'https:',
    sameSite: 'Lax' as const,
  };
}
