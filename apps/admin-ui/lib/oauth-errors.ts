/**
 * Sign-in and connect errors that come back from a provider (GitHub, Google) in the URL, as
 * sentences. Cancel on the provider's screen arrives as `access_denied` (#309), which is not an
 * error to the person who pressed it.
 */
export function oauthLoginErrorMessage(raw: string): { message: string; cancelled: boolean } {
  const v = raw.trim();
  if (/^access_denied$/i.test(v) || /access denied|cancel/i.test(v)) {
    return { message: 'Sign-in was cancelled. Choose a sign-in method to try again.', cancelled: true };
  }
  // `/login?error=` is a public URL: anyone can put text there. Only sentences we know are shown;
  // anything else (a provider's own description, attacker-chosen text) becomes the generic one.
  const known = KNOWN_LOGIN_ERRORS[v.toLowerCase()];
  return { message: known ?? GENERIC_LOGIN_ERROR, cancelled: false };
}

const GENERIC_LOGIN_ERROR = 'Sign-in failed. Please try again or choose another sign-in method.';

const KNOWN_LOGIN_ERRORS: Record<string, string> = {
  'oauth authentication failed': GENERIC_LOGIN_ERROR,
  'the sign-in link expired. please try again.': 'The sign-in link expired. Please try again.',
  login_required: 'Please sign in to continue.',
  temporarily_unavailable: 'Sign-in is temporarily unavailable. Please try again in a moment.',
  server_error: 'Sign-in is temporarily unavailable. Please try again in a moment.',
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
