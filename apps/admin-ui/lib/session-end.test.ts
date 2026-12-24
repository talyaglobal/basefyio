import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LOGIN_NOTICE,
  SESSIONS_NOT_ENDED_MESSAGE,
  loginNoticeKey,
  loginNoticeWarns,
  loginUrlWithNotice,
  passwordChangeFollowUp,
  passwordChangedNotice,
  signedOutEverywhereNotice,
} from './session-end';
import auth from '../messages/en/auth.json';
import common from '../messages/en/common.json';

describe('passwordChangeFollowUp (SEC-61)', () => {
  it('stays signed in when only the other sessions ended', () => {
    expect(passwordChangeFollowUp({ sessionsRevoked: true, currentSessionEnded: false })).toEqual({
      signOut: false,
      warning: null,
    });
  });

  it('signs the tab out when its own session ended too', () => {
    expect(passwordChangeFollowUp({ sessionsRevoked: true, currentSessionEnded: true }).signOut).toBe(true);
  });

  it('points to Sign out of all devices when the API could not end the sessions', () => {
    expect(passwordChangeFollowUp({ sessionsRevoked: false, currentSessionEnded: false })).toEqual({
      signOut: false,
      warning: SESSIONS_NOT_ENDED_MESSAGE,
    });
  });

  it('says the same on the sign-in pages, which read the catalog', () => {
    expect(common.sessions.othersNotEnded).toBe(SESSIONS_NOT_ENDED_MESSAGE);
  });

  it('an older API answer without the fields changes nothing', () => {
    expect(passwordChangeFollowUp({})).toEqual({ signOut: false, warning: null });
    expect(passwordChangeFollowUp(undefined)).toEqual({ signOut: false, warning: null });
  });
});

describe('login notices', () => {
  const loginNoticeMessage = (notice: string | null) => {
    const key = loginNoticeKey(notice);
    return key && auth.login.notice[key];
  };

  it('maps the known notices and ignores anything else', () => {
    expect(loginNoticeMessage(LOGIN_NOTICE.passwordChanged)).toBe('Password changed. Sign in again.');
    expect(loginNoticeMessage(LOGIN_NOTICE.signedOutEverywhere)).toMatch(/signed out of all devices/);
    expect(loginNoticeMessage('<script>')).toBeNull();
    expect(loginNoticeMessage(null)).toBeNull();
  });

  it('a phone that is still signed in is not hidden by the sign-out of the tab', () => {
    const changed = passwordChangeFollowUp({ sessionsRevoked: false, currentSessionEnded: true });
    expect(changed.signOut).toBe(true);
    expect(loginNoticeMessage(passwordChangedNotice(changed))).toBe('Password changed. Sign in again.');
    expect(loginNoticeWarns(passwordChangedNotice(changed))).toBe(true);

    const everywhere = signedOutEverywhereNotice({ sessionsRevoked: false, currentSessionEnded: true });
    expect(loginNoticeMessage(everywhere)).toBeNull(); // not "signed out of all devices"
    expect(loginNoticeWarns(everywhere)).toBe(true);
  });

  it('the pages use it', () => {
    const page = (path: string) => readFileSync(join(__dirname, '../app', path), 'utf8');
    for (const path of ['set-new-password/page.tsx', 'dashboard/profile/page.tsx', 'dashboard/account/page.tsx']) {
      expect(page(path), path).toContain('signOutThisTab(passwordChangedNotice(next))');
    }
    expect(page('dashboard/account/page.tsx')).toContain('signOutThisTab(signedOutEverywhereNotice(await api.auth.logoutAll()))');
    expect(page('login/page.tsx')).toMatch(/loginNoticeWarns\(searchParams\.get\('notice'\)\)[\s\S]*?toast\.warning\(tSessions\('othersNotEnded'\)\)/);
  });

  it('without such a phone, or from an older API, the notices are the ones from before', () => {
    expect(passwordChangedNotice(passwordChangeFollowUp({ sessionsRevoked: true, currentSessionEnded: true }))).toBe('password-changed');
    expect(signedOutEverywhereNotice({})).toBe('signed-out-everywhere');
    expect(signedOutEverywhereNotice(undefined)).toBe('signed-out-everywhere');
    for (const notice of ['password-changed', 'signed-out-everywhere', 'other', null]) expect(loginNoticeWarns(notice)).toBe(false);
  });

  it('builds the login address', () => {
    expect(loginUrlWithNotice(LOGIN_NOTICE.passwordChanged)).toBe('/login?notice=password-changed');
  });
});
