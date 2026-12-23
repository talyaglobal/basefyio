import { describe, expect, it } from 'vitest';
import {
  LOGIN_NOTICE,
  SESSIONS_NOT_ENDED_MESSAGE,
  loginNoticeMessage,
  loginUrlWithNotice,
  passwordChangeFollowUp,
} from './session-end';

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

  it('an older API answer without the fields changes nothing', () => {
    expect(passwordChangeFollowUp({})).toEqual({ signOut: false, warning: null });
    expect(passwordChangeFollowUp(undefined)).toEqual({ signOut: false, warning: null });
  });
});

describe('login notices', () => {
  it('maps the known notices and ignores anything else', () => {
    expect(loginNoticeMessage(LOGIN_NOTICE.passwordChanged)).toBe('Password changed. Sign in again.');
    expect(loginNoticeMessage(LOGIN_NOTICE.signedOutEverywhere)).toMatch(/signed out of all devices/);
    expect(loginNoticeMessage('<script>')).toBeNull();
    expect(loginNoticeMessage(null)).toBeNull();
  });

  it('builds the login address', () => {
    expect(loginUrlWithNotice(LOGIN_NOTICE.passwordChanged)).toBe('/login?notice=password-changed');
  });
});
