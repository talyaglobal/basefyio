import { isLocale, type AnyLocaleCode, type LocaleCode } from '@basefyio/i18n';

export interface LocaleSyncInput {
  /** `locale` of the loaded profile: null is "never chosen", undefined an API that does not have the field yet. */
  profileLocale: string | null | undefined;
  /** The bf_locale cookie, which holds explicit choices only; undefined when there is none. */
  cookieLocale: AnyLocaleCode | undefined;
  /** The languages switched on for this surface. */
  enabled: readonly string[];
}

export type LocaleSyncAction =
  | { type: 'none' }
  | { type: 'write-cookie'; locale: LocaleCode }
  | { type: 'save-profile'; locale: LocaleCode };

const NONE: LocaleSyncAction = { type: 'none' };

/**
 * Brings the saved language and the cookie together after sign-in. The saved one wins.
 *
 * INVARIANT: no loop. Each action makes the two sides equal, and equal sides give `none`; on top of
 * that the caller runs it at most once per page load, so a cookie the browser refuses or a request
 * that fails cannot bring it back either. A detected language is not an input, so it is never saved.
 */
export function localeSyncAction({ profileLocale, cookieLocale, enabled }: LocaleSyncInput): LocaleSyncAction {
  if (enabled.length < 2) return NONE; // one language: nothing to follow
  if (isLocale(profileLocale) && enabled.includes(profileLocale)) {
    return profileLocale === cookieLocale ? NONE : { type: 'write-cookie', locale: profileLocale };
  }
  if (profileLocale === null && isLocale(cookieLocale)) return { type: 'save-profile', locale: cookieLocale };
  return NONE;
}
