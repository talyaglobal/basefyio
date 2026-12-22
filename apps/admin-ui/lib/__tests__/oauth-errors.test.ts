import { describe, expect, it } from 'vitest';
import { integrationErrorMessage, oauthLoginErrorMessage } from '../oauth-errors';

describe('oauth error messages (#309)', () => {
  it('turns Cancel on the provider screen into a calm note', () => {
    expect(oauthLoginErrorMessage('access_denied')).toEqual({
      message: 'Sign-in was cancelled. Choose a sign-in method to try again.',
      cancelled: true,
    });
    expect(integrationErrorMessage('GitHub', 'cancelled').cancelled).toBe(true);
  });

  it('maps known codes to fixed sentences and ignores arbitrary text from the URL', () => {
    const generic = 'Sign-in failed. Please try again or choose another sign-in method.';
    expect(oauthLoginErrorMessage('OAuth authentication failed')).toEqual({ message: generic, cancelled: false });
    expect(oauthLoginErrorMessage('The sign-in link expired. Please try again.').message).toBe('The sign-in link expired. Please try again.');
    expect(oauthLoginErrorMessage('login_required').message).toBe('Please sign in to continue.');
    expect(oauthLoginErrorMessage('Your account is locked, call 555-0100')).toEqual({ message: generic, cancelled: false });
    expect(oauthLoginErrorMessage('')).toEqual({ message: generic, cancelled: false });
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
