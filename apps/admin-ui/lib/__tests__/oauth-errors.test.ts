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

  it('keeps any other message as it came', () => {
    expect(oauthLoginErrorMessage('OAuth authentication failed')).toEqual({ message: 'OAuth authentication failed', cancelled: false });
  });

  it('explains an expired or foreign connect link', () => {
    expect(integrationErrorMessage('GitHub', 'invalid_state').message).toMatch(/expired/);
    expect(integrationErrorMessage('Vercel', 'oauth_failed').message).toBe('Vercel connection failed: oauth failed');
  });
});
