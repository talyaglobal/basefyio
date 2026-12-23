import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnyLocaleCode } from '@basefyio/i18n';
import {
  PENDING_LOCALE_KEY,
  clearPendingLocale,
  localeSyncAction,
  rememberPendingLocale,
  SIGNUP_LOCALE_KEY,
  rememberSignupLocale,
  signupLocale,
  takePendingLocale,
  takeSignupLocale,
  type LocaleSyncAction,
} from '@/lib/i18n/profile-sync';

const enabled = ['en', 'tr', 'de'];

describe('localeSyncAction', () => {
  it('lets the saved language win over the cookie', () => {
    const write = { type: 'write-cookie', locale: 'tr' };
    expect(localeSyncAction({ profileLocale: 'tr', cookieLocale: 'de', enabled })).toEqual(write);
    expect(localeSyncAction({ profileLocale: 'tr', cookieLocale: undefined, enabled })).toEqual(write);
    expect(localeSyncAction({ profileLocale: 'tr', cookieLocale: 'tr', enabled })).toEqual({ type: 'none' });
  });

  it('saves an explicit choice when the account has none', () => {
    expect(localeSyncAction({ profileLocale: null, cookieLocale: 'de', enabled })).toEqual({ type: 'save-profile', locale: 'de' });
  });

  it('does nothing without an explicit choice: a detected language is never saved', () => {
    expect(localeSyncAction({ profileLocale: null, cookieLocale: undefined, enabled })).toEqual({ type: 'none' });
  });

  it('leaves alone a saved language that is unknown or not enabled here', () => {
    expect(localeSyncAction({ profileLocale: 'ja', cookieLocale: 'de', enabled })).toEqual({ type: 'none' });
    expect(localeSyncAction({ profileLocale: 'xx', cookieLocale: 'de', enabled })).toEqual({ type: 'none' });
  });

  it('never sends the field to an API that does not have it, nor the pseudo-locale', () => {
    expect(localeSyncAction({ profileLocale: undefined, cookieLocale: 'de', enabled })).toEqual({ type: 'none' });
    expect(localeSyncAction({ profileLocale: null, cookieLocale: 'en-XA', enabled: [...enabled, 'en-XA'] })).toEqual({ type: 'none' });
  });

  it('is inert while one language is enabled', () => {
    expect(localeSyncAction({ profileLocale: 'en', cookieLocale: undefined, enabled: ['en'] })).toEqual({ type: 'none' });
    expect(localeSyncAction({ profileLocale: null, cookieLocale: 'de', enabled: ['en'] })).toEqual({ type: 'none' });
  });

  it('lets a language chosen while signed out win over the saved one', () => {
    const save = { type: 'save-profile', locale: 'de' };
    expect(localeSyncAction({ profileLocale: 'tr', cookieLocale: 'de', pendingLocale: 'de', enabled })).toEqual(save);
    expect(localeSyncAction({ profileLocale: null, cookieLocale: 'de', pendingLocale: 'de', enabled })).toEqual(save);
    expect(localeSyncAction({ profileLocale: 'ja', cookieLocale: 'de', pendingLocale: 'de', enabled })).toEqual(save);
    expect(localeSyncAction({ profileLocale: 'de', cookieLocale: 'de', pendingLocale: 'de', enabled })).toEqual({ type: 'none' });
    // English counts as a choice like any other.
    expect(localeSyncAction({ profileLocale: 'tr', cookieLocale: 'en', pendingLocale: 'en', enabled })).toEqual({
      type: 'save-profile',
      locale: 'en',
    });
  });

  it('keeps the pending choice in the cookie when there is nothing to save', () => {
    const write = { type: 'write-cookie', locale: 'de' };
    expect(localeSyncAction({ profileLocale: undefined, cookieLocale: 'tr', pendingLocale: 'de', enabled })).toEqual(write);
    expect(localeSyncAction({ profileLocale: 'de', cookieLocale: 'tr', pendingLocale: 'de', enabled })).toEqual(write);
  });

  it('ignores a pending value that is not an enabled language', () => {
    for (const pendingLocale of [undefined, null, '', 'ja', 'xx', 'en-XA']) {
      expect(localeSyncAction({ profileLocale: 'tr', cookieLocale: 'de', pendingLocale, enabled })).toEqual({
        type: 'write-cookie',
        locale: 'tr',
      });
    }
  });

  // Every combination of the four inputs, against the rules written out a second time.
  const profiles = [undefined, null, 'en', 'tr', 'de', 'ja', 'xx'] as const;
  const cookies: (AnyLocaleCode | undefined)[] = [undefined, 'en', 'tr', 'de', 'ja', 'en-XA'];
  const pendings = [undefined, 'en', 'tr', 'de', 'ja', 'xx', 'en-XA'] as const;
  const enabledLists = [['en'], ['en', 'de'], enabled, [...enabled, 'en-XA']];

  it('follows the rules and settles after one action, from every starting point', () => {
    let cases = 0;
    for (const list of enabledLists) {
      const offered = (code: unknown) => typeof code === 'string' && code !== 'xx' && code !== 'en-XA' && list.includes(code);
      for (const profileLocale of profiles) {
        for (const cookieLocale of cookies) {
          for (const pendingLocale of pendings) {
            const input = { profileLocale, cookieLocale, pendingLocale, enabled: list };
            const toCookie = (code: unknown) => (code === cookieLocale ? { type: 'none' } : { type: 'write-cookie', locale: code });
            let expected: { type: string; locale?: unknown } = { type: 'none' };
            if (list.length > 1) {
              if (offered(pendingLocale)) {
                expected =
                  profileLocale === undefined || profileLocale === pendingLocale
                    ? toCookie(pendingLocale)
                    : { type: 'save-profile', locale: pendingLocale };
              } else if (offered(profileLocale)) {
                expected = toCookie(profileLocale);
              } else if (profileLocale === null && cookieLocale !== undefined && cookieLocale !== 'en-XA') {
                expected = { type: 'save-profile', locale: cookieLocale };
              }
            }
            const action: LocaleSyncAction = localeSyncAction(input);
            expect(action, JSON.stringify(input)).toEqual(expected);

            // What the caller leaves behind: the cookie, the profile on a save, and no pending value.
            const after = {
              profileLocale: action.type === 'save-profile' ? action.locale : profileLocale,
              cookieLocale: action.type === 'none' ? cookieLocale : action.locale,
              enabled: list,
            };
            expect(localeSyncAction(after), JSON.stringify(input)).toEqual({ type: 'none' });

            // A save that fails leaves the old profile: the next load acts at most once, then rests.
            if (action.type === 'save-profile') {
              const next = localeSyncAction({ ...after, profileLocale });
              const rested = {
                profileLocale: next.type === 'save-profile' ? next.locale : profileLocale,
                cookieLocale: next.type === 'none' ? after.cookieLocale : next.locale,
                enabled: list,
              };
              expect(localeSyncAction(rested), JSON.stringify(input)).toEqual({ type: 'none' });
            }
            cases += 1;
          }
        }
      }
    }
    expect(cases).toBe(enabledLists.length * profiles.length * cookies.length * pendings.length);
  });
});

describe('signupLocale', () => {
  it('is the language of the page while there is more than one, never the pseudo-locale', () => {
    expect(signupLocale('tr', ['en', 'tr'])).toBe('tr');
    expect(signupLocale('en', ['en', 'tr'])).toBe('en');
    expect(signupLocale('en', ['en'])).toBeUndefined();
    expect(signupLocale('en-XA', ['en', 'en-XA'])).toBeUndefined();
  });
});

describe('the pending language marker', () => {
  afterEach(() => vi.unstubAllGlobals());

  function fakeStorage() {
    const values = new Map<string, string>();
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
  }

  it('is read once', () => {
    const storage = fakeStorage();
    vi.stubGlobal('sessionStorage', storage);
    rememberPendingLocale('de');
    expect(storage.values.get(PENDING_LOCALE_KEY)).toBe('de');
    expect(takePendingLocale()).toBe('de');
    expect(takePendingLocale()).toBeUndefined();
    rememberPendingLocale('tr');
    clearPendingLocale();
    expect(takePendingLocale()).toBeUndefined();
  });

  it('keeps the sign-up language for one profile load, and only for an account without one', () => {
    const storage = fakeStorage();
    vi.stubGlobal('sessionStorage', storage);
    rememberSignupLocale('tr');
    expect(storage.values.get(SIGNUP_LOCALE_KEY)).toBe('tr');
    expect(takeSignupLocale(null)).toBe('tr');
    expect(takeSignupLocale(null)).toBeUndefined();
    // A saved language stays, and an API without the field is never sent it.
    for (const saved of ['de', undefined]) {
      rememberSignupLocale('tr');
      expect(takeSignupLocale(saved)).toBeUndefined();
      expect(storage.values.size).toBe(0);
    }
    rememberSignupLocale(undefined);
    expect(storage.values.size).toBe(0);
  });

  it('never throws when storage is blocked or missing', () => {
    const refuse = () => {
      throw new Error('SecurityError');
    };
    for (const storage of [undefined, { getItem: refuse, setItem: refuse, removeItem: refuse }]) {
      vi.stubGlobal('sessionStorage', storage);
      expect(() => rememberPendingLocale('de')).not.toThrow();
      expect(() => clearPendingLocale()).not.toThrow();
      expect(() => rememberSignupLocale('de')).not.toThrow();
      expect(takeSignupLocale(null)).toBeUndefined();
      expect(takePendingLocale()).toBeUndefined();
    }
  });
});
