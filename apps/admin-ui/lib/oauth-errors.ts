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

/** `github_error=` / `vercel_error=` / `buildfyio_error=` codes from the team integrations callback. */
export function integrationErrorMessage(
  provider: 'GitHub' | 'Vercel' | 'Buildfyio',
  code: string,
): { message: string; cancelled: boolean } {
  switch (code) {
    case 'wrong_user':
      return { message: `This ${provider} connection was started by another account. Sign in as that account, or press Connect again.`, cancelled: false };
    case 'forbidden':
      return { message: `You no longer have permission to manage this team's integrations, so ${provider} was not connected.`, cancelled: false };
    case 'not_configured':
      return { message: `${provider} sign-in is not available on this server. Use an API token instead.`, cancelled: false };
    case 'cancelled':
      return { message: `${provider} connection was cancelled.`, cancelled: true };
    case 'invalid_state':
      return { message: `The ${provider} connect link expired or was not started here. Press Connect again.`, cancelled: false };
    case 'no_code':
    case 'no_token':
      return { message: `${provider} did not return an access grant. Press Connect again.`, cancelled: false };
    default:
      return { message: `${provider} connection failed: ${code.replace(/_/g, ' ')}`, cancelled: false };
  }
}
