import type { AppMessages } from '@/lib/i18n/messages';

/**
 * What a page does after a password change or "Sign out of all devices" (SEC-61). The API ends
 * the account's other sessions, the CLI's included; these helpers turn its answer into the next
 * step. Pure, so they are tested without a browser.
 */

/** `?notice=` values the login page understands. */
export const LOGIN_NOTICE = {
  passwordChanged: 'password-changed',
  signedOutEverywhere: 'signed-out-everywhere',
  /** The same two, when a mobile device could not be signed out. */
  passwordChangedDevicesLeft: 'password-changed-devices-left',
  signedOutDevicesLeft: 'signed-out-devices-left',
} as const;

/** The dashboard's copy of `common.sessions.othersNotEnded`, until its pages read the catalog. */
export const SESSIONS_NOT_ENDED_MESSAGE =
  'We could not sign out your other devices. Use Sign out of all devices.';

export interface PasswordChangeSessions {
  /** false when the API could not end the other sessions, a mobile device's included (the password did change). */
  sessionsRevoked?: boolean;
  /** true when this tab's session was ended too, so the tab must sign in again. */
  currentSessionEnded?: boolean;
}

export function passwordChangeFollowUp(result: PasswordChangeSessions | null | undefined): {
  signOut: boolean;
  warning: string | null;
} {
  return {
    signOut: result?.currentSessionEnded === true,
    warning: result?.sessionsRevoked === false ? SESSIONS_NOT_ENDED_MESSAGE : null,
  };
}

/** The notice for a tab that signs out after a password change. */
export function passwordChangedNotice(result: { warning: string | null }): string {
  return result.warning ? LOGIN_NOTICE.passwordChangedDevicesLeft : LOGIN_NOTICE.passwordChanged;
}

/** The notice for the tab after "Sign out of all devices". An older API answers without the field. */
export function signedOutEverywhereNotice(result: PasswordChangeSessions | null | undefined): string {
  return result?.sessionsRevoked === false ? LOGIN_NOTICE.signedOutDevicesLeft : LOGIN_NOTICE.signedOutEverywhere;
}

/** Whether the login page also shows `common.sessions.othersNotEnded`. */
export function loginNoticeWarns(notice: string | null | undefined): boolean {
  return notice === LOGIN_NOTICE.passwordChangedDevicesLeft || notice === LOGIN_NOTICE.signedOutDevicesLeft;
}

/** The `/login` address that shows `notice` once. */
export function loginUrlWithNotice(notice: string): string {
  return `/login?notice=${encodeURIComponent(notice)}`;
}

/** The message of `auth.login.notice` for a login page `?notice=`, or null for an unknown or missing one. */
export function loginNoticeKey(notice: string | null | undefined): keyof AppMessages['auth']['login']['notice'] | null {
  switch (notice) {
    case LOGIN_NOTICE.passwordChanged:
    case LOGIN_NOTICE.passwordChangedDevicesLeft:
      return 'passwordChanged';
    case LOGIN_NOTICE.signedOutEverywhere:
      return 'signedOutEverywhere';
    default:
      return null;
  }
}
