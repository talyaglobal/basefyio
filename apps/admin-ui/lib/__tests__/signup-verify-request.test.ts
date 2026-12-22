import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';

describe('sign-up code check', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the password typed on the form with the code', async () => {
    const fn = vi.fn(async () => Response.json({ accessToken: 'a', refreshToken: 'r' }));
    vi.stubGlobal('fetch', fn);
    await api.auth.verifySignupOtp('owner@example.test', '123456', 'Owner!Passw0rd');
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/auth\/signup\/verify-otp$/);
    expect(JSON.parse(String(init.body))).toEqual({ email: 'owner@example.test', otp: '123456', password: 'Owner!Passw0rd' });
  });
});
