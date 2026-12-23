import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { authRefusal } from '../i18n/auth-refusal';

/** What the API sends with an error code reaches the sign-in pages (lib/i18n/auth-refusal.ts), without a refresh. */
describe('a refused sign-in keeps the details of its code', () => {
  afterEach(() => vi.unstubAllGlobals());

  function refuse(body: unknown) {
    const fetch = vi.fn(async (_url: string) => Response.json(body, { status: 401 }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }
  const failure = (call: Promise<unknown>) => call.then(() => { throw new Error('not refused'); }, (e: unknown) => e);

  it('sign-in: setup of two-factor names the page and the teams', async () => {
    const details = { enrollUrl: 'https://auth.test/enroll', requiredBy: ['Acme'] };
    const fetch = refuse({ code: 'MFA_ENROLLMENT_REQUIRED', message: 'Set up an authenticator app.', details });
    const err = await failure(api.auth.login('ada@example.test', 'x'));
    expect(err).toMatchObject({ status: 401, code: 'MFA_ENROLLMENT_REQUIRED', details });
    expect(authRefusal(err).details).toEqual(details);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sign-in: an answer without details or code is what it was', async () => {
    const fetch = refuse({ message: 'Invalid credentials' });
    const err = await failure(api.auth.login('ada@example.test', 'x'));
    expect(err).toMatchObject({ status: 401, code: 'Invalid credentials', message: 'Invalid credentials', details: undefined });
    expect(authRefusal(err)).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials', status: 401 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('change password: the same', async () => {
    const fetch = refuse({ code: 'PASSWORD_TOO_WEAK', message: 'Too short', details: { rule: 'min_length', minLength: 8 } });
    expect(await failure(api.auth.changePassword('x'))).toMatchObject({ code: 'PASSWORD_TOO_WEAK', details: { rule: 'min_length', minLength: 8 } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
