import { describe, expect, it, vi } from 'vitest';
import { AuthClient } from './auth';

/**
 * The second factor and anonymous sessions from the SDK's side.
 *
 * `signIn` keeps its `data`/`error` contract: a challenge shows up as a
 * sign-in that produced no session, with `mfa` carrying what the app needs to
 * finish it. Nothing here talks to the network; `http.json` is a stub that
 * records calls.
 */

interface Sent {
  path: string;
  method?: string;
  body?: Record<string, unknown>;
}

function fakeHttp(responses: Record<string, unknown>) {
  const sent: Sent[] = [];
  const json = vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    sent.push({ path, method: init?.method, body: init?.body ? JSON.parse(init.body) : undefined });
    if (!(path in responses)) throw { message: `no stub for ${path}`, status: 404 };
    const value = responses[path];
    if (value && typeof value === 'object' && 'throws' in (value as Record<string, unknown>)) {
      throw (value as { throws: unknown }).throws;
    }
    return value;
  });
  return { http: { json } as never, sent };
}

const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (claims: Record<string, unknown>) => `${b64url({ alg: 'RS256' })}.${b64url(claims)}.sig`;

const TOKENS = { accessToken: jwt({ sub: 'u1' }), refreshToken: 'r1', expiresIn: 1800, tokenType: 'Bearer', userId: 'u1' };
const CHALLENGE = { mfaRequired: true, challengeId: 'ch-1', methods: ['totp', 'recovery'], expiresIn: 300, enrollmentRequired: false };

describe('AuthClient.signIn', () => {
  it('still sets the session and returns tokens when no second factor is involved', async () => {
    const { http } = fakeHttp({ '/rest/v1/auth/signin': TOKENS, '/rest/v1/auth/me': { sub: 'u1' } });
    const auth = new AuthClient(http, false);
    const res = await auth.signIn({ email: 'a@b.c', password: 'pw' });
    expect(res.data).toEqual(TOKENS);
    expect(res.error).toBeNull();
    expect(res.mfa).toBeNull();
    expect(auth.getAccessToken()).toBe(TOKENS.accessToken);
  });

  it('returns the challenge in `mfa` and no session when the account has an authenticator', async () => {
    const { http } = fakeHttp({ '/rest/v1/auth/signin': CHALLENGE });
    const auth = new AuthClient(http, false);
    const res = await auth.signIn({ email: 'a@b.c', password: 'pw' });
    expect(res.data).toBeNull();
    expect(res.error).toEqual({ message: 'Multi-factor authentication required', code: 'mfa_required' });
    expect(res.mfa).toEqual({ challengeId: 'ch-1', methods: ['totp', 'recovery'], expiresIn: 300, enrollmentRequired: false });
    expect(auth.getSession()).toBeNull();
  });

  it('sends totp along with the credentials when given', async () => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/signin': TOKENS, '/rest/v1/auth/me': {} });
    await new AuthClient(http, false).signIn({ email: 'a@b.c', password: 'pw', totp: '123456' });
    expect(sent[0].body).toEqual({ email: 'a@b.c', password: 'pw', totp: '123456' });
  });

  it('passes the server\'s error code through', async () => {
    const { http } = fakeHttp({
      '/rest/v1/auth/signin': { throws: { message: 'needs code', status: 401, code: 'totp_required' } },
    });
    const res = await new AuthClient(http, false).signIn({ email: 'a@b.c', password: 'pw' });
    expect(res.error).toEqual({ message: 'needs code', status: 401, code: 'totp_required' });
    expect(res.mfa).toBeNull();
  });
});

describe('AuthClient — completing and managing MFA', () => {
  it('verifyMfa posts the challenge and code, then starts the session', async () => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/mfa/challenge': TOKENS, '/rest/v1/auth/me': {} });
    const auth = new AuthClient(http, false);
    const res = await auth.verifyMfa('ch-1', '654321');
    expect(sent[0]).toEqual({ path: '/rest/v1/auth/mfa/challenge', method: 'POST', body: { challengeId: 'ch-1', code: '654321' } });
    expect(res.data).toEqual(TOKENS);
    expect(auth.getAccessToken()).toBe(TOKENS.accessToken);
  });

  it('verifyMfa with { recovery: true } sends a recovery code instead', async () => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/mfa/challenge': TOKENS, '/rest/v1/auth/me': {} });
    await new AuthClient(http, false).verifyMfa('ch-1', 'ABCDE-FGHJK', { recovery: true });
    expect(sent[0].body).toEqual({ challengeId: 'ch-1', recoveryCode: 'ABCDE-FGHJK' });
  });

  it('enrollMfa includes the challenge id when enrollment is required at sign-in', async () => {
    const enrollment = { secret: 'S', otpauthUrl: 'otpauth://totp/x', issuer: 'Shop', account: 'a@b.c', algorithm: 'SHA1', digits: 6, period: 30 };
    const { http, sent } = fakeHttp({ '/rest/v1/auth/mfa/enroll': enrollment });
    const auth = new AuthClient(http, false);
    expect((await auth.enrollMfa()).data).toEqual(enrollment);
    expect(sent[0].body).toEqual({});
    await auth.enrollMfa({ challengeId: 'ch-enroll' });
    expect(sent[1].body).toEqual({ challengeId: 'ch-enroll' });
  });

  it('verifyMfaEnrollment returns the recovery codes and starts a session when tokens come back', async () => {
    const withTokens = { enabled: true, recoveryCodes: ['A', 'B'], ...TOKENS, emailVerified: true };
    const { http, sent } = fakeHttp({ '/rest/v1/auth/mfa/verify-enrollment': withTokens, '/rest/v1/auth/me': {} });
    const auth = new AuthClient(http, false);
    const res = await auth.verifyMfaEnrollment('123456', { challengeId: 'ch-enroll' });
    expect(sent[0].body).toEqual({ code: '123456', challengeId: 'ch-enroll' });
    expect(res.data?.recoveryCodes).toEqual(['A', 'B']);
    expect(auth.getAccessToken()).toBe(TOKENS.accessToken);
  });

  it('verifyMfaEnrollment for a signed-in user leaves the session alone', async () => {
    const { http } = fakeHttp({ '/rest/v1/auth/mfa/verify-enrollment': { enabled: true, recoveryCodes: ['A'] } });
    const auth = new AuthClient(http, false);
    auth.setAccessToken('existing');
    await auth.verifyMfaEnrollment('123456');
    expect(auth.getAccessToken()).toBe('existing');
  });

  it('disableMfa, regenerateRecoveryCodes and getMfaStatus hit their routes', async () => {
    const { http, sent } = fakeHttp({
      '/rest/v1/auth/mfa/disable': { enabled: false },
      '/rest/v1/auth/mfa/recovery-codes': { recoveryCodes: ['N'] },
      '/rest/v1/auth/mfa': { enrolled: true, enrollmentRequired: false, recoveryCodesLeft: 8, verifiedAt: null },
    });
    const auth = new AuthClient(http, false);
    expect((await auth.disableMfa('111111')).data).toEqual({ enabled: false });
    expect(sent[0].body).toEqual({ code: '111111' });
    await auth.disableMfa('ABCDE-FGHJK', { recovery: true });
    expect(sent[1].body).toEqual({ recoveryCode: 'ABCDE-FGHJK' });
    expect((await auth.regenerateRecoveryCodes('222222')).data).toEqual({ recoveryCodes: ['N'] });
    expect((await auth.getMfaStatus()).data?.enrolled).toBe(true);
    expect(sent[3]).toMatchObject({ path: '/rest/v1/auth/mfa', method: undefined });
  });
});

describe('AuthClient — anonymous sessions', () => {
  it('signInAnonymously starts a session and isAnonymous reads the claim from the token', async () => {
    const anonTokens = { ...TOKENS, accessToken: jwt({ sub: 'anon-1', is_anonymous: true }), userId: 'anon-1', isAnonymous: true };
    const { http, sent } = fakeHttp({ '/rest/v1/auth/signin/anonymous': anonTokens, '/rest/v1/auth/me': {} });
    const auth = new AuthClient(http, false);
    expect(auth.isAnonymous()).toBe(false);
    const res = await auth.signInAnonymously();
    expect(sent[0]).toMatchObject({ path: '/rest/v1/auth/signin/anonymous', method: 'POST' });
    expect(res.data?.isAnonymous).toBe(true);
    expect(auth.isAnonymous()).toBe(true);
  });

  it('upgradeAnonymous posts the credentials and replaces the session with a normal one', async () => {
    const upgraded = { ...TOKENS, accessToken: jwt({ sub: 'anon-1' }), userId: 'anon-1', isAnonymous: false };
    const { http, sent } = fakeHttp({
      '/rest/v1/auth/signin/anonymous': { ...TOKENS, accessToken: jwt({ sub: 'anon-1', is_anonymous: true }) },
      '/rest/v1/auth/anonymous/upgrade': upgraded,
      '/rest/v1/auth/me': {},
    });
    const auth = new AuthClient(http, false);
    await auth.signInAnonymously();
    const res = await auth.upgradeAnonymous({ email: 'a@b.c', password: 'secret12', firstName: 'Ada' });
    expect(sent.find((s) => s.path === '/rest/v1/auth/anonymous/upgrade')).toMatchObject({
      method: 'POST',
      body: { email: 'a@b.c', password: 'secret12', firstName: 'Ada' },
    });
    expect(res.data).toEqual(upgraded);
    expect(auth.isAnonymous()).toBe(false);
    expect(auth.getAccessToken()).toBe(upgraded.accessToken);
  });

  it('a refused anonymous sign-in comes back as an error, not a throw', async () => {
    const { http } = fakeHttp({
      '/rest/v1/auth/signin/anonymous': { throws: { message: 'Anonymous sign-in is disabled for this project', status: 403 } },
    });
    const res = await new AuthClient(http, false).signInAnonymously();
    expect(res.data).toBeNull();
    expect(res.error?.status).toBe(403);
  });
});

describe('a refresh that is still under way', () => {
  const NEXT = { ...TOKENS, accessToken: 'late', refreshToken: 'late-r' };
  /** Signed in, with a refresh the test answers itself. */
  async function refreshing() {
    let settle!: { ok: (v: unknown) => void; fail: (e: unknown) => void };
    const waiting = new Promise((ok, fail) => { settle = { ok, fail }; });
    const { http } = fakeHttp({ '/rest/v1/auth/signin': TOKENS, '/rest/v1/auth/me': {}, '/rest/v1/auth/signout': {} });
    const { json } = http as { json: (path: string, options?: unknown) => Promise<unknown> };
    const held = { json: (path: string, options?: unknown) => (path === '/rest/v1/auth/refresh' ? waiting : json(path, options)) };
    const auth = new AuthClient(held as never, false);
    await auth.signIn({ email: 'a@b.c', password: 'x' });
    return { auth, settle, pending: auth.refreshSession() };
  }

  it('does not sign the user back in after a sign-out', async () => {
    const { auth, settle, pending } = await refreshing();
    await auth.signOut();
    const events: string[] = [];
    auth.onAuthStateChange((e) => events.push(e));
    settle.ok(NEXT);
    const { data, error } = await pending;
    expect(data).toBeNull();
    expect(error?.message).toBe('The session has ended');
    expect(auth.getSession()).toBeNull();
    expect(events).toEqual([]);
  });

  it('does not replace or end the session of somebody who signed in meanwhile', async () => {
    for (const late of ['ok', 'refused'] as const) {
      const { auth, settle, pending } = await refreshing();
      await auth.signOut();
      auth.setAccessToken('other-user');
      if (late === 'ok') settle.ok(NEXT);
      else settle.fail({ message: 'Invalid refresh token', status: 401 });
      await pending;
      expect(auth.getSession()?.accessToken).toBe('other-user');
    }
  });
});

describe('AuthClient.refreshSession (#246)', () => {
  async function signedIn(responses: Record<string, unknown>) {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/signin': TOKENS, '/rest/v1/auth/me': { sub: 'u1' }, ...responses });
    const auth = new AuthClient(http, false);
    await auth.signIn({ email: 'a@b.c', password: 'pw' });
    return { auth, sent };
  }

  it('sends one refresh token once, even when called twice at the same time', async () => {
    const next = { ...TOKENS, refreshToken: 'r2' };
    const { auth, sent } = await signedIn({ '/rest/v1/auth/refresh': next });
    const [a, b] = await Promise.all([auth.refreshSession(), auth.refreshSession()]);
    expect(sent.filter((s) => s.path === '/rest/v1/auth/refresh')).toHaveLength(1);
    expect(a.data).toEqual(next);
    expect(b.data).toEqual(next);
    expect(auth.getSession()?.refreshToken).toBe('r2');
  });

  it('ends the session when the server refuses the refresh token', async () => {
    const { auth } = await signedIn({ '/rest/v1/auth/refresh': { throws: { message: 'Stale token', status: 400 } } });
    const res = await auth.refreshSession();
    expect(res.error?.status).toBe(400);
    expect(auth.getSession()).toBeNull();
  });

  it('keeps the session on a network error or 5xx', async () => {
    const { auth } = await signedIn({ '/rest/v1/auth/refresh': { throws: { message: 'Bad gateway', status: 502 } } });
    const res = await auth.refreshSession();
    expect(res.error?.status).toBe(502);
    expect(auth.getSession()?.refreshToken).toBe('r1');
  });
});

describe('AuthClient.signOut (#247)', () => {
  const signedIn = async (responses: Record<string, unknown>) => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/signin': TOKENS, '/rest/v1/auth/me': { id: 'u1' }, ...responses });
    const auth = new AuthClient(http, false);
    await auth.signIn({ email: 'a@b.c', password: 'x' });
    sent.length = 0;
    return { auth, sent };
  };

  it('revokes the refresh token on the server and clears the session', async () => {
    const { auth, sent } = await signedIn({ '/rest/v1/auth/signout': null });
    const events: string[] = [];
    auth.onAuthStateChange((e: string) => events.push(e));
    const res = await auth.signOut();
    expect(res.error).toBeNull();
    expect(sent).toEqual([{ path: '/rest/v1/auth/signout', method: 'POST', body: { refreshToken: 'r1' } }]);
    expect(auth.getSession()).toBeNull();
    expect(events).toContain('SIGNED_OUT');
  });

  it('clears the session even when the server cannot be reached, and says so', async () => {
    const { auth } = await signedIn({ '/rest/v1/auth/signout': { throws: { message: 'offline', status: 0 } } });
    const res = await auth.signOut();
    expect(res.error?.message).toBe('offline');
    expect(auth.getSession()).toBeNull();
  });

  it('keeps this session when signing out the other devices', async () => {
    const { auth, sent } = await signedIn({ '/rest/v1/auth/signout': null });
    await auth.signOut({ scope: 'others' });
    expect(sent[0].body).toEqual({ scope: 'others' });
    expect(auth.getSession()).not.toBeNull();
  });

  it('does nothing and fires no event without a session', async () => {
    const { http, sent } = fakeHttp({});
    const auth = new AuthClient(http, false);
    const events: string[] = [];
    auth.onAuthStateChange((e: string) => events.push(e));
    await expect(auth.signOut()).resolves.toEqual({ data: null, error: null });
    expect(sent).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe('AuthClient.getUser without a session (#169)', () => {
  it('answers 401 without a request', async () => {
    const { http, sent } = fakeHttp({});
    const auth = new AuthClient(http, false);
    const res = await auth.getUser();
    expect(res.error?.status).toBe(401);
    expect(sent).toEqual([]);
  });
});

describe('codes carry the address (2.6.0)', () => {
  it('sends the address with a reset code and a verification code when given', async () => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/reset-password': { message: 'ok' }, '/rest/v1/auth/verify-email': { message: 'ok' } });
    const auth = new AuthClient(http, false);
    await auth.resetPassword('123456', 'pw-long-enough', { email: 'ada@example.com' });
    await auth.verifyEmail('654321', { email: 'ada@example.com' });
    await auth.resetPassword('123456', 'pw-long-enough');
    expect(sent.map((s) => s.body)).toEqual([
      { otp: '123456', newPassword: 'pw-long-enough', email: 'ada@example.com' },
      { otp: '654321', email: 'ada@example.com' },
      { otp: '123456', newPassword: 'pw-long-enough' },
    ]);
  });
});

describe('verifyEmail refreshes the session (SEC-1218-7)', () => {
  it('swaps the token that still says email_verified: false for a fresh one', async () => {
    const fresh = { ...TOKENS, accessToken: jwt({ sub: 'u1', email_verified: true }), refreshToken: 'r2' };
    const { http, sent } = fakeHttp({
      '/rest/v1/auth/signin': TOKENS,
      '/rest/v1/auth/me': { sub: 'u1' },
      '/rest/v1/auth/verify-email': { message: 'Email verified successfully' },
      '/rest/v1/auth/refresh': fresh,
    });
    const auth = new AuthClient(http, false);
    await auth.signIn({ email: 'a@b.c', password: 'pw' });
    const res = await auth.verifyEmail('654321', { email: 'a@b.c' });
    expect(res.error).toBeNull();
    expect(sent.map((s) => s.path)).toContain('/rest/v1/auth/refresh');
    expect(auth.getAccessToken()).toBe(fresh.accessToken);
  });

  it('without a session it only verifies', async () => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/verify-email': { message: 'ok' } });
    const auth = new AuthClient(http, false);
    await expect(auth.verifyEmail('654321')).resolves.toMatchObject({ error: null });
    expect(sent.map((s) => s.path)).toEqual(['/rest/v1/auth/verify-email']);
  });
});

describe('social sign-in options and sign-out URL', () => {
  it('sends prompt and state with signInWithProvider', async () => {
    const { http, sent } = fakeHttp({
      '/rest/v1/auth/signin/github?redirect_to=https%3A%2F%2Fapp.example.com%2Fcb&prompt=select_account&state=s1': {
        url: 'https://kc/auth',
        provider: 'github',
      },
    });
    const auth = new AuthClient(http, false);
    const res = await auth.signInWithProvider('github', {
      redirectTo: 'https://app.example.com/cb',
      prompt: 'select_account',
      state: 's1',
    });
    expect(res.error).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it('signUp starts no session when the answer carries no tokens', async () => {
    const pending = { userId: 'u1', emailVerified: false, verificationRequired: true };
    const { http } = fakeHttp({ '/rest/v1/auth/signup': pending });
    const auth = new AuthClient(http, false);
    const res = await auth.signUp({ email: 'a@b.c', password: 'pw123456' });
    expect(res.data).toEqual(pending);
    expect(auth.getSession()).toBeNull();
  });

  it('resendVerification posts the address', async () => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/verify-email/resend': { message: 'ok' } });
    const auth = new AuthClient(http, false);
    await auth.resendVerification('a@b.c');
    expect(sent[0]).toEqual({ path: '/rest/v1/auth/verify-email/resend', method: 'POST', body: { email: 'a@b.c' } });
  });

  it('signOut({ redirectTo }) revokes the session, then asks for the logout URL with the id token', async () => {
    const { http, sent } = fakeHttp({
      '/rest/v1/auth/mfa/challenge': { ...TOKENS, idToken: 'idt-1' },
      '/rest/v1/auth/me': { id: 'u1' },
      '/rest/v1/auth/signout': null,
      '/rest/v1/auth/logout-url': { url: 'https://kc/logout?x=1' },
    });
    const auth = new AuthClient(http, false);
    await auth.verifyMfa('ch', '123456');
    expect(auth.getSession()?.idToken).toBe('idt-1');
    sent.length = 0;
    const res = await auth.signOut({ redirectTo: 'https://app.example.com/', state: 's1' });
    expect(res).toEqual({ data: { url: 'https://kc/logout?x=1' }, error: null });
    expect(sent.map((s) => s.path)).toEqual(['/rest/v1/auth/signout', '/rest/v1/auth/logout-url']);
    expect(sent[1].body).toEqual({ redirectTo: 'https://app.example.com/', idToken: 'idt-1', state: 's1' });
    expect(auth.getSession()).toBeNull();
  });
});


describe('captchaToken (project bot protection)', () => {
  it('signUp and signIn send it in the body', async () => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/signup': { userId: 'u1' }, '/rest/v1/auth/signin': TOKENS });
    const auth = new AuthClient(http, false);
    await auth.signUp({ email: 'a@b.co', password: 'pw secret', captchaToken: 'tok-1' });
    await auth.signIn({ email: 'a@b.co', password: 'pw secret', captchaToken: 'tok-2' });
    expect(sent[0].body).toMatchObject({ captchaToken: 'tok-1' });
    expect(sent[1].body).toMatchObject({ captchaToken: 'tok-2' });
  });

  it('the email-only calls take it as an option and leave it out when not given', async () => {
    const ok = { message: 'sent' };
    const { http, sent } = fakeHttp({
      '/rest/v1/auth/forgot-password': ok,
      '/rest/v1/auth/magic-link': ok,
      '/rest/v1/auth/verify-email/resend': ok,
      '/rest/v1/auth/signin/anonymous': { ...TOKENS, isAnonymous: true },
    });
    const auth = new AuthClient(http, false);
    await auth.forgotPassword('a@b.co', { captchaToken: 't1' });
    await auth.sendMagicLink('a@b.co', { captchaToken: 't2' });
    await auth.resendVerification('a@b.co', { captchaToken: 't3' });
    await auth.signInAnonymously({ captchaToken: 't4' });
    await auth.forgotPassword('a@b.co');
    expect(sent.filter((s) => s.method === 'POST' && s.path !== '/rest/v1/auth/signout').map((s) => s.body)).toEqual([
      { email: 'a@b.co', captchaToken: 't1' },
      { email: 'a@b.co', captchaToken: 't2' },
      { email: 'a@b.co', captchaToken: 't3' },
      { captchaToken: 't4' },
      { email: 'a@b.co' },
    ]);
  });
});

describe('passkeys (hosted login)', () => {
  const REDIRECT = { url: 'https://auth.example.com/realms/kb-p/protocol/openid-connect/auth?x=1', provider: 'passkey' };

  it('signInWithPasskey asks for the hosted-login URL with the same options as a provider', async () => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/signin/passkey?redirect_to=https%3A%2F%2Fapp.example.com%2Fcb&state=s1': REDIRECT });
    const auth = new AuthClient(http, false);
    const res = await auth.signInWithPasskey({ redirectTo: 'https://app.example.com/cb', state: 's1' });
    expect(res).toEqual({ data: REDIRECT, error: null });
    expect(sent[0].method).toBeUndefined();
  });

  it('registerPasskey posts the redirect and state; list and remove call the user routes', async () => {
    const { http, sent } = fakeHttp({
      '/rest/v1/auth/passkey/register': REDIRECT,
      '/rest/v1/auth/passkeys': [{ id: 'c1', label: 'MacBook', createdAt: '2026-11-01T00:00:00.000Z' }],
      '/rest/v1/auth/passkeys/c%2F1': { removed: true, id: 'c/1' },
    });
    const auth = new AuthClient(http, false);
    expect((await auth.registerPasskey({ redirectTo: 'https://app.example.com/cb', state: 's2' })).data).toEqual(REDIRECT);
    expect((await auth.listPasskeys()).data).toEqual([{ id: 'c1', label: 'MacBook', createdAt: '2026-11-01T00:00:00.000Z' }]);
    expect((await auth.removePasskey('c/1')).data).toEqual({ removed: true, id: 'c/1' });
    expect(sent.map((s) => [s.method, s.path, s.body])).toEqual([
      ['POST', '/rest/v1/auth/passkey/register', { redirectTo: 'https://app.example.com/cb', state: 's2' }],
      [undefined, '/rest/v1/auth/passkeys', undefined],
      ['DELETE', '/rest/v1/auth/passkeys/c%2F1', undefined],
    ]);
  });

  it('returns the server refusal as an error (passkeys off: 400)', async () => {
    const { http } = fakeHttp({ '/rest/v1/auth/passkey/register': { throws: { message: 'Passkeys are off for this project.', status: 400 } } });
    const auth = new AuthClient(http, false);
    const res = await auth.registerPasskey();
    expect(res.data).toBeNull();
    expect(res.error).toMatchObject({ message: 'Passkeys are off for this project.', status: 400 });
  });
});

describe('social sign-in held for a second factor (#561)', () => {
  function withHash(hash: string) {
    const replaceState = vi.fn();
    vi.stubGlobal('window', { location: { hash, pathname: '/cb', search: '' }, history: { replaceState } });
    return replaceState;
  }

  it('providerCallbackError carries the challenge, and verifyMfa finishes the sign-in', async () => {
    const replaceState = withHash(
      '#error=mfa_required&error_description=x&provider=google&state=s1&mfa_challenge_id=ch-9&mfa_methods=totp%2Crecovery&mfa_expires_in=300&mfa_enrollment_required=false',
    );
    try {
      const { http, sent } = fakeHttp({ '/rest/v1/auth/mfa/challenge': TOKENS, '/rest/v1/auth/me': {} });
      const auth = new AuthClient(http, false);
      expect(auth.handleProviderCallback()).toBeNull();
      const failed = auth.providerCallbackError();
      expect(failed).toEqual({
        error: 'mfa_required',
        description: 'x',
        state: 's1',
        mfa: { challengeId: 'ch-9', methods: ['totp', 'recovery'], expiresIn: 300, enrollmentRequired: false },
      });
      expect(replaceState).toHaveBeenCalled();
      await auth.verifyMfa(failed!.mfa!.challengeId, '123456');
      expect(sent[0].body).toEqual({ challengeId: 'ch-9', code: '123456' });
      expect(auth.getAccessToken()).toBe(TOKENS.accessToken);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('other errors carry no mfa', () => {
    withHash('#error=access_denied&mfa_challenge_id=ch-9');
    try {
      expect(new AuthClient(fakeHttp({}).http, false).providerCallbackError()).toEqual({ error: 'access_denied' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('verifyMfaEnrollment sends signOutOtherSessions only when it is false', async () => {
    const { http, sent } = fakeHttp({ '/rest/v1/auth/mfa/verify-enrollment': { enabled: true, recoveryCodes: ['A'] } });
    const auth = new AuthClient(http, false);
    await auth.verifyMfaEnrollment('123456');
    await auth.verifyMfaEnrollment('123456', { signOutOtherSessions: false });
    expect(sent[0].body).toEqual({ code: '123456' });
    expect(sent[1].body).toEqual({ code: '123456', signOutOtherSessions: false });
  });
});
