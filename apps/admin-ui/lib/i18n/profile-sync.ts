import { isLocale, type AnyLocaleCode, type LocaleCode } from '@basefyio/i18n';

export interface LocaleSyncInput {
  /** `locale` of the loaded profile: null is "never chosen", undefined an API that does not have the field yet. */
  profileLocale: string | null | undefined;
  /** The bf_locale cookie, which holds explicit choices only; undefined when there is none. */
  cookieLocale: AnyLocaleCode | undefined;
  /** A language chosen in this tab while signed out (takePendingLocale); undefined when there is none. */
  pendingLocale?: string | null;
  /** The languages switched on for this surface. */
  enabled: readonly string[];
}

export type LocaleSyncAction =
  | { type: 'none' }
  | { type: 'write-cookie'; locale: LocaleCode }
  /** Save to the account; the cookie ends up equal to it too. */
  | { type: 'save-profile'; locale: LocaleCode };

const NONE: LocaleSyncAction = { type: 'none' };

/**
 * Brings the saved language and the cookie together after sign-in. A language chosen while signed out,
 * just before this sign-in, wins; without one the saved language does.
 *
 * INVARIANT: no loop. Each action makes the saved language and the cookie equal (or, for an API without
 * the field, the cookie equal to the pending choice), and feeding the result back without a pending value
 * gives `none`. The pending value is consumed by the read that hands it in, and the caller runs this at
 * most once per page load, so a cookie the browser refuses or a request that fails cannot bring it back.
 * A detected language is not an input, so it is never saved.
 */
export function localeSyncAction({ profileLocale, cookieLocale, pendingLocale, enabled }: LocaleSyncInput): LocaleSyncAction {
  if (enabled.length < 2) return NONE; // one language: nothing to follow
  if (isLocale(pendingLocale) && enabled.includes(pendingLocale)) {
    if (profileLocale !== undefined && profileLocale !== pendingLocale) return { type: 'save-profile', locale: pendingLocale };
    return pendingLocale === cookieLocale ? NONE : { type: 'write-cookie', locale: pendingLocale };
  }
  if (isLocale(profileLocale) && enabled.includes(profileLocale)) {
    return profileLocale === cookieLocale ? NONE : { type: 'write-cookie', locale: profileLocale };
  }
  if (profileLocale === null && isLocale(cookieLocale)) return { type: 'save-profile', locale: cookieLocale };
  return NONE;
}

/** sessionStorage key: it lives as long as the tab, through the sign-in redirects that come back to it. */
export const PENDING_LOCALE_KEY = 'bf_locale_pending';

// Storage can be missing or refuse access (private windows, blocked site data): the choice then only lives in the cookie.
export function rememberPendingLocale(code: AnyLocaleCode): void {
  try {
    sessionStorage.setItem(PENDING_LOCALE_KEY, code);
  } catch {}
}

export function clearPendingLocale(): void {
  try {
    sessionStorage.removeItem(PENDING_LOCALE_KEY);
  } catch {}
}

/** Reads the pending choice and clears it, so it can only be applied once. */
export function takePendingLocale(): string | undefined {
  let value: string | null = null;
  try {
    value = sessionStorage.getItem(PENDING_LOCALE_KEY);
  } catch {}
  clearPendingLocale();
  return value ?? undefined;
}

/**
 * The language of the sign-up page as the account's first language, so that the first mails match the page.
 * Undefined while the page has only English: that is no preference, and an API without the field is then
 * never sent it.
 */
export function signupLocale(shown: string, enabled: readonly string[]): LocaleCode | undefined {
  return enabled.length > 1 && isLocale(shown) ? shown : undefined;
}

/** sessionStorage key: from the return of a Google or GitHub sign-up to the first load of the new account's profile. */
export const SIGNUP_LOCALE_KEY = 'bf_signup_locale';

export function rememberSignupLocale(code: LocaleCode | undefined): void {
  if (!code) return;
  try {
    sessionStorage.setItem(SIGNUP_LOCALE_KEY, code);
  } catch {}
}

/** Reads it and clears it. Only for an account that has no language saved: signing up again never changes one. */
export function takeSignupLocale(profileLocale: string | null | undefined): LocaleCode | undefined {
  let value: string | null = null;
  try {
    value = sessionStorage.getItem(SIGNUP_LOCALE_KEY);
    sessionStorage.removeItem(SIGNUP_LOCALE_KEY);
  } catch {}
  return profileLocale === null && isLocale(value) ? value : undefined;
}
