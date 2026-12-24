import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnyLocaleCode } from '@basefyio/i18n';
import {
  LOCALE_BASE_KEY,
  PENDING_LOCALE_KEY,
  applyLocaleSync,
  clearPendingLocale,
  forgetLocaleBase,
  localeSyncAction,
  readLocaleBase,
  rememberPendingLocale,
  SIGNUP_LOCALE_KEY,
  rememberSignupLocale,
  saveLocaleChoice,
  signupLocale,
  takePendingLocale,
  takeSignupLocale,
  type LocaleSyncAction,
  type LocaleSyncEffects,
} from '@/lib/i18n/profile-sync';

const enabled = ['en', 'tr', 'de'];

describe('localeSyncAction', () => {
  const none = { type: 'none' };
  const save = (locale: string) => ({ type: 'save-profile', locale });
  const write = (locale: string) => ({ type: 'write-cookie', locale });

  it.each([
    // base, cookie, account, pending, action
    ['chosen on the site since', 'tr', 'de', 'tr', undefined, save('de')],
    ['changed on another device since', 'tr', 'tr', 'de', undefined, write('de')],
    ['changed on both sides', 'tr', 'de', 'en', undefined, save('de')],
    ['changed on both sides to the same', 'tr', 'de', 'de', undefined, none],
    ['nothing changed', 'tr', 'tr', 'tr', undefined, none],
    ['the cookie is gone', 'tr', undefined, 'tr', undefined, write('tr')],
    ['no base (first load, storage blocked): the cookie wins', undefined, 'de', 'tr', undefined, save('de')],
    ['no base and no cookie', undefined, undefined, 'tr', undefined, write('tr')],
    ['a base that is no language is no base', 'xx', 'de', 'tr', undefined, save('de')],
    ['a cookie in a language that is off', 'tr', 'ja', 'tr', undefined, write('tr')],
    ['the account in a language that is off, chosen since', 'tr', 'de', 'ja', undefined, save('de')],
    ['the account in a language that is off, cookie dealt with', 'de', 'de', 'ja', undefined, none],
    ['an account without a language', 'tr', 'de', null, undefined, save('de')],
    ['an account without a language, cookie of somebody before', 'de', 'de', null, undefined, none],
    ['pending beats a cookie that is dealt with', 'de', 'de', 'tr', 'de', save('de')],
    ['pending beats a newer cookie and the account', 'tr', 'de', 'tr', 'en', save('en')],
  ] as const)('%s', (_name, baseLocale, cookieLocale, profileLocale, pendingLocale, expected) => {
    expect(localeSyncAction({ baseLocale, cookieLocale, profileLocale, pendingLocale, enabled })).toEqual(expected);
  });

  it('saves an explicit choice when the account has none', () => {
    expect(localeSyncAction({ profileLocale: null, cookieLocale: 'de', enabled })).toEqual({ type: 'save-profile', locale: 'de' });
  });

  it('does nothing without an explicit choice: a detected language is never saved', () => {
    expect(localeSyncAction({ profileLocale: null, cookieLocale: undefined, enabled })).toEqual({ type: 'none' });
  });

  it('leaves alone a saved language that is unknown or not enabled here, without a newer choice', () => {
    for (const profileLocale of ['ja', 'xx']) {
      expect(localeSyncAction({ profileLocale, cookieLocale: 'de', baseLocale: 'de', enabled })).toEqual(none);
      expect(localeSyncAction({ profileLocale, cookieLocale: undefined, enabled })).toEqual(none);
    }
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
      expect(localeSyncAction({ profileLocale: 'tr', cookieLocale: 'de', baseLocale: 'de', pendingLocale, enabled })).toEqual({
        type: 'write-cookie',
        locale: 'tr',
      });
    }
  });

  // Every combination of the five inputs, against the rules written out a second time.
  const profiles = [undefined, null, 'en', 'tr', 'de', 'ja', 'xx'] as const;
  const cookies: (AnyLocaleCode | undefined)[] = [undefined, 'en', 'tr', 'de', 'ja', 'en-XA'];
  const bases = [undefined, 'en', 'tr', 'de', 'ja', 'xx'] as const;
  const pendings = [undefined, 'en', 'tr', 'de', 'ja', 'xx', 'en-XA'] as const;
  const enabledLists = [['en'], ['en', 'de'], enabled, [...enabled, 'en-XA']];

  it('follows the rules and settles after one action, from every starting point', () => {
    let cases = 0;
    for (const list of enabledLists)
      for (const profileLocale of profiles)
        for (const cookieLocale of cookies)
          for (const baseLocale of bases)
            for (const pendingLocale of pendings) {
              const input = { profileLocale, cookieLocale, baseLocale, pendingLocale, enabled: list };
              const real = (code: unknown) => typeof code === 'string' && code !== 'xx' && code !== 'en-XA';
              const offered = (code: unknown) => real(code) && list.includes(code as string);
              const chosenSince = real(cookieLocale) && cookieLocale !== baseLocale;

              // The language that must win, and whether the account can and must be told.
              let winner: unknown;
              if (list.length < 2) winner = undefined;
              else if (offered(pendingLocale)) winner = pendingLocale;
              else if (profileLocale === undefined) winner = undefined;
              else if (chosenSince && (offered(cookieLocale) || profileLocale === null)) winner = cookieLocale;
              else if (offered(profileLocale)) winner = profileLocale;
              const tellAccount = profileLocale !== undefined && winner !== profileLocale;
              let expected: { type: string; locale?: unknown } = none;
              if (winner !== undefined && tellAccount) expected = { type: 'save-profile', locale: winner };
              else if (winner !== undefined && winner !== cookieLocale) expected = { type: 'write-cookie', locale: winner };

              const action: LocaleSyncAction = localeSyncAction(input);
              expect(action, JSON.stringify(input)).toEqual(expected);

              // What the caller leaves behind settles, whether the base could be stored or not.
              const cookieAfter = action.type === 'none' ? cookieLocale : action.locale;
              const profileAfter = action.type === 'save-profile' ? action.locale : profileLocale;
              const after = { profileLocale: profileAfter, cookieLocale: cookieAfter, enabled: list };
              if (action.type !== 'none') {
                for (const base of [undefined, baseLocale, cookieAfter]) {
                  expect(localeSyncAction({ ...after, baseLocale: base }), JSON.stringify(input)).toEqual(none);
                }
              }
              // A save that failed has dropped the base: the same choice is tried again, never undone.
              if (action.type === 'save-profile' && offered(action.locale)) {
                expect(localeSyncAction({ ...after, profileLocale, baseLocale: undefined }), JSON.stringify(input)).toEqual(action);
              }
              cases += 1;
            }
    expect(cases).toBe(enabledLists.length * profiles.length * cookies.length * bases.length * pendings.length);
  });
});

describe('the base, over page loads', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** One browser with the real storage code; accounts are plain objects shared between browsers. */
  function browser(options: { storage?: boolean } = {}) {
    const values = new Map<string, string>();
    const refuse = () => {
      throw new Error('SecurityError');
    };
    const store =
      options.storage === false
        ? { getItem: refuse, setItem: refuse, removeItem: refuse }
        : {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => void values.set(key, value),
            removeItem: (key: string) => void values.delete(key),
          };
    const state = { cookie: undefined as AnyLocaleCode | undefined, refuseCookie: false, failSave: false, saves: 0 };
    const effects = (account: { locale: string | null }): LocaleSyncEffects => ({
      readCookie: () => state.cookie,
      writeCookie: (code) => {
        if (!state.refuseCookie) state.cookie = code;
      },
      saveProfile: async (code) => {
        state.saves += 1;
        if (state.failSave) throw new Error('503');
        account.locale = code;
      },
    });
    return {
      state,
      base: () => values.get(LOCALE_BASE_KEY),
      /** A load of the dashboard, signed in. */
      async load(account: { locale: string | null }) {
        vi.stubGlobal('localStorage', store);
        const input = { profileLocale: account.locale, cookieLocale: state.cookie, baseLocale: readLocaleBase(), enabled };
        await applyLocaleSync(localeSyncAction(input), account.locale, effects(account));
      },
      /** The language menu of the dashboard, signed in. */
      choose(account: { locale: string | null }, code: 'en' | 'tr' | 'de') {
        vi.stubGlobal('localStorage', store);
        return saveLocaleChoice(code, effects(account));
      },
    };
  }

  it('follows the last choice between the site, the dashboard and a second device', async () => {
    const account = { locale: 'tr' as string | null };
    const laptop = browser();
    const phone = browser();
    laptop.state.cookie = 'de'; // chosen on the site before this rule existed
    await laptop.load(account);
    expect([account.locale, laptop.state.cookie, laptop.base()]).toEqual(['de', 'de', 'de']);
    await phone.load(account);
    expect(phone.state.cookie).toBe('de');
    await phone.choose(account, 'en');
    expect([account.locale, phone.base()]).toEqual(['en', 'en']);
    await laptop.load(account);
    expect([account.locale, laptop.state.cookie, laptop.base()]).toEqual(['en', 'en', 'en']);
    laptop.state.cookie = 'tr'; // the site again
    await laptop.load(account);
    await phone.load(account);
    expect([account.locale, laptop.state.cookie, phone.state.cookie]).toEqual(['tr', 'tr', 'tr']);
  });

  it('does not carry the language of one person into the account of the next', async () => {
    const shared = browser();
    const anna = { locale: 'de' as string | null };
    const berk = { locale: 'tr' as string | null };
    const cem = { locale: null as string | null };
    await shared.load(anna);
    await shared.load(berk);
    expect([anna.locale, berk.locale, shared.state.cookie]).toEqual(['de', 'tr', 'tr']);
    await shared.load(cem);
    expect(cem.locale).toBeNull();
    await shared.load(anna);
    expect([anna.locale, berk.locale, shared.state.cookie]).toEqual(['de', 'tr', 'de']);
    // A choice made in between, signed out, is a choice of whoever signs in next.
    shared.state.cookie = 'en';
    await shared.load(berk);
    expect([anna.locale, berk.locale]).toEqual(['de', 'en']);
  });

  it('tries a failed save again on the next load, once per load, and never brings the old language back', async () => {
    const account = { locale: 'tr' as string | null };
    const page = browser();
    await page.load(account);
    await page.choose(account, 'de');
    account.locale = 'tr'; // another device
    page.state.failSave = true;
    // The choice equals the old base, which must not make it look dealt with.
    await expect(page.choose(account, 'de')).rejects.toThrow('503');
    expect(page.base()).toBeUndefined();
    page.state.saves = 0;
    await page.load(account);
    expect([page.state.saves, page.state.cookie, account.locale]).toEqual([1, 'de', 'tr']);
    page.state.failSave = false;
    await page.load(account);
    expect([account.locale, page.base()]).toEqual(['de', 'de']);
  });

  it('does not take a cookie the browser refused to change for a choice', async () => {
    const account = { locale: 'de' as string | null };
    const page = browser();
    await page.load(account);
    account.locale = 'tr';
    page.state.refuseCookie = true;
    await page.load(account);
    await page.load(account);
    expect([account.locale, page.state.cookie, page.base(), page.state.saves]).toEqual(['tr', 'de', 'de', 0]);
  });

  it('works without storage: the cookie wins and nothing throws', async () => {
    const account = { locale: 'tr' as string | null };
    const page = browser({ storage: false });
    page.state.cookie = 'de';
    await page.load(account);
    await page.load(account);
    expect([account.locale, page.state.cookie, page.state.saves]).toEqual(['de', 'de', 1]);
    vi.stubGlobal('localStorage', undefined);
    expect(readLocaleBase()).toBeUndefined();
    expect(() => forgetLocaleBase()).not.toThrow();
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
