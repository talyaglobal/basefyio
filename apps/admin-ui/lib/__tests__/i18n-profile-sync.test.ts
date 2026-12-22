import { describe, expect, it } from 'vitest';
import type { AnyLocaleCode } from '@basefyio/i18n';
import { localeSyncAction } from '@/lib/i18n/profile-sync';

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

  it('settles after one action, from every starting point', () => {
    const codes = [undefined, null, 'en', 'tr', 'de', 'ja', 'xx'] as const;
    const cookies: (AnyLocaleCode | undefined)[] = [undefined, 'en', 'tr', 'de', 'ja', 'en-XA'];
    for (const profileLocale of codes) {
      for (const cookieLocale of cookies) {
        const action = localeSyncAction({ profileLocale, cookieLocale, enabled });
        const after = {
          profileLocale: action.type === 'save-profile' ? action.locale : profileLocale,
          cookieLocale: action.type === 'write-cookie' ? action.locale : cookieLocale,
          enabled,
        };
        expect(localeSyncAction(after)).toEqual({ type: 'none' });
      }
    }
  });
});
