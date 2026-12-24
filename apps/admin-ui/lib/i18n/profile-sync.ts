import { isLocale, type AnyLocaleCode, type LocaleCode } from '@basefyio/i18n';

export interface LocaleSyncInput {
  /** `locale` of the loaded profile: null is "never chosen", undefined an API that does not have the field yet. */
  profileLocale: string | null | undefined;
  /** The bf_locale cookie, which holds explicit choices only; undefined when there is none. */
  cookieLocale: AnyLocaleCode | undefined;
  /** The cookie's language when it last agreed with an account on this browser (readLocaleBase); undefined when not known. */
  baseLocale?: string | null;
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
 * Brings the saved language and the cookie together after sign-in, so that the language chosen last wins.
 * Neither side carries a date, so the base tells which one moved since they last agreed:
 *
 * - Chosen in this tab while signed out (pending): it wins and is saved.
 * - The cookie is not the base: chosen since on this browser (the site, the docs, the sign-in pages). It
 *   wins and is saved, also when the account changed as well.
 * - The cookie is the base, or there is none, or its language is off here: the saved language wins.
 * - No base (first load after this rule came, storage cleared or blocked, a save that never finished): the
 *   cookie wins. It holds choices, while the saved language may be the guess of the sign-up page. The price:
 *   a change made earlier on another device is lost once to the older cookie of this browser.
 *
 * The base belongs to the browser, not to a person: it says "this cookie is dealt with". So the language
 * one person leaves behind is never saved on the account of the next, not even on one without a language.
 *
 * INVARIANT: no loop. Each action makes the saved language and the cookie equal (or, for an API without
 * the field, the cookie equal to the pending choice), and feeding the result back without a pending value
 * gives `none`, whatever the base. The pending value is consumed by the read that hands it in, and the
 * caller runs this at most once per page load. The base is written only once both sides are seen to be
 * equal, and dropped before a choice is saved (applyLocaleSync, saveLocaleChoice). So a cookie the browser
 * refuses is never taken for a choice, and a save that fails is tried again by the next page load, once,
 * instead of bringing the old language back.
 * A detected language is not an input, so it is never saved.
 */
export function localeSyncAction({ profileLocale, cookieLocale, baseLocale, pendingLocale, enabled }: LocaleSyncInput): LocaleSyncAction {
  if (enabled.length < 2) return NONE; // one language: nothing to follow
  if (isLocale(pendingLocale) && enabled.includes(pendingLocale)) {
    if (profileLocale !== undefined && profileLocale !== pendingLocale) return { type: 'save-profile', locale: pendingLocale };
    return pendingLocale === cookieLocale ? NONE : { type: 'write-cookie', locale: pendingLocale };
  }
  if (profileLocale === cookieLocale) return NONE;
  if (profileLocale !== undefined && isLocale(cookieLocale) && cookieLocale !== baseLocale) {
    // An account without a language takes one that is off here too: the mails may have it.
    if (profileLocale === null || enabled.includes(cookieLocale)) return { type: 'save-profile', locale: cookieLocale };
  }
  if (isLocale(profileLocale) && enabled.includes(profileLocale)) return { type: 'write-cookie', locale: profileLocale };
  return NONE;
}

/** localStorage key: the language at which the cookie and an account last agreed on this browser. */
export const LOCALE_BASE_KEY = 'bf_locale_base';

export function readLocaleBase(): string | undefined {
  try {
    return localStorage.getItem(LOCALE_BASE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** From here on the cookie counts as a choice no account has yet. */
export function forgetLocaleBase(): void {
  try {
    localStorage.removeItem(LOCALE_BASE_KEY);
  } catch {}
}

/** What the sync does outside this file; the caller hands it in, so that the rules can be tested without a browser. */
export interface LocaleSyncEffects {
  readCookie: () => AnyLocaleCode | undefined;
  writeCookie: (code: AnyLocaleCode) => void;
  saveProfile: (code: LocaleCode) => Promise<unknown>;
}

/** The account holds `code`. It becomes the base only if the cookie, read back, holds it too. */
function rememberAgreement(code: string | null | undefined, { readCookie }: LocaleSyncEffects): void {
  if (!code || readCookie() !== code) return;
  try {
    localStorage.setItem(LOCALE_BASE_KEY, code);
  } catch {}
}

/** Writes a choice to the cookie at once and to the account; rejects when the account could not be saved. */
export async function saveLocaleChoice(code: LocaleCode, effects: LocaleSyncEffects): Promise<void> {
  forgetLocaleBase();
  effects.writeCookie(code);
  await effects.saveProfile(code);
  rememberAgreement(code, effects);
}

/** Carries out the answer of localeSyncAction(). The cookie is written before this returns; it never rejects. */
export async function applyLocaleSync(
  action: LocaleSyncAction,
  profileLocale: string | null | undefined,
  effects: LocaleSyncEffects,
): Promise<void> {
  if (action.type === 'save-profile') return saveLocaleChoice(action.locale, effects).catch(() => {});
  if (action.type === 'write-cookie') effects.writeCookie(action.locale);
  rememberAgreement(profileLocale, effects);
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
