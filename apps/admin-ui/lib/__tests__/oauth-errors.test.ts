import { describe, expect, it } from 'vitest';
import { integrationErrorMessage, oauthLoginError } from '../oauth-errors';
import auth from '../../messages/en/auth.json';

/** What the login page shows: the message of the error's key. */
function shown(raw: string) {
  const { key, cancelled } = oauthLoginError(raw);
  return { message: auth.login.oauthError[key], cancelled };
}

describe('oauth error messages (#309)', () => {
  it('turns Cancel on the provider screen into a calm note', () => {
    expect(shown('access_denied')).toEqual({
      message: 'Sign-in was cancelled. Choose a sign-in method to try again.',
      cancelled: true,
    });
    expect(integrationErrorMessage('GitHub', 'cancelled').cancelled).toBe(true);
  });

  it('maps known codes to fixed sentences and ignores arbitrary text from the URL', () => {
    const generic = 'Sign-in failed. Please try again or choose another sign-in method.';
    expect(shown('OAuth authentication failed')).toEqual({ message: generic, cancelled: false });
    expect(shown('The sign-in link expired. Please try again.').message).toBe('The sign-in link expired. Please try again.');
    expect(shown('login_required').message).toBe('Please sign in to continue.');
    expect(shown('Your account is locked, call 555-0100')).toEqual({ message: generic, cancelled: false });
    expect(shown('')).toEqual({ message: generic, cancelled: false });
  });

  it('explains an expired or foreign connect link', () => {
    expect(integrationErrorMessage('GitHub', 'invalid_state').message).toMatch(/expired/);
    expect(integrationErrorMessage('Vercel', 'oauth_failed').message).toBe('Vercel connection failed: oauth failed');
  });

  it('covers the Buildfyio sign-in codes', () => {
    expect(integrationErrorMessage('Buildfyio', 'cancelled')).toEqual({ message: 'Buildfyio connection was cancelled.', cancelled: true });
    expect(integrationErrorMessage('Buildfyio', 'not_configured').message).toMatch(/API token instead/);
    expect(integrationErrorMessage('Buildfyio', 'forbidden').message).toMatch(/permission/);
  });

  it('explains a connection completed by another account than the one that started it', () => {
    const r = integrationErrorMessage('GitHub', 'wrong_user');
    expect(r.cancelled).toBe(false);
    expect(r.message).toMatch(/another account/);
  });
});
