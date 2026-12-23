import type { AppMessages } from '@/lib/i18n/messages';

/** A message of `auth.login.oauthError`. */
export type OAuthLoginErrorKey = keyof AppMessages['auth']['login']['oauthError'];

/**
 * Sign-in and connect errors that come back from a provider (GitHub, Google) in the URL, as
 * messages. Cancel on the provider's screen arrives as `access_denied` (#309), which is not an
 * error to the person who pressed it.
 */
export function oauthLoginError(raw: string): { key: OAuthLoginErrorKey; cancelled: boolean } {
  const v = raw.trim();
  if (/^access_denied$/i.test(v) || /access denied|cancel/i.test(v)) {
    return { key: 'cancelled', cancelled: true };
  }
  // `/login?error=` is a public URL: anyone can put text there. Only errors we know are shown;
  // anything else (a provider's own description, attacker-chosen text) becomes the generic one.
  return { key: KNOWN_LOGIN_ERRORS[v.toLowerCase()] ?? 'failed', cancelled: false };
}

const KNOWN_LOGIN_ERRORS: Record<string, OAuthLoginErrorKey> = {
  'oauth authentication failed': 'failed',
  'the sign-in link expired. please try again.': 'linkExpired',
  login_required: 'loginRequired',
  temporarily_unavailable: 'unavailable',
  server_error: 'unavailable',
};

/** A message of `team.integrationError`. */
export type IntegrationErrorKey = keyof AppMessages['team']['integrationError'];

/** `github_error=` / `vercel_error=` / `buildfyio_error=` codes from the team integrations callback. */
export function integrationErrorMessage(code: string): { key: IntegrationErrorKey; reason: string; cancelled: boolean } {
  const reason = code.replace(/_/g, ' ');
  const known = (key: IntegrationErrorKey) => ({ key, reason, cancelled: key === 'cancelled' });
  switch (code) {
    case 'wrong_user':
      return known('wrongUser');
    case 'forbidden':
      return known('forbidden');
    case 'not_configured':
      return known('notConfigured');
    case 'cancelled':
      return known('cancelled');
    case 'invalid_state':
      return known('invalidState');
    case 'no_code':
    case 'no_token':
      return known('noGrant');
    default:
      return known('failed');
  }
}
