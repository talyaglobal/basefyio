import { HttpException } from '@nestjs/common';
import { ProjectSdkAuthService } from './project-sdk-auth.service';

/**
 * #580: with requireEmailVerify on, the SDK's sign-up answered with a session and sign-in handed
 * an unconfirmed account a full session. Sign-up, sign-in and refresh now give no session to an
 * unconfirmed address; EMAIL_VERIFIED_TOKEN_CHECK=log admits it and logs.
 */

const jwt = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

const unverified = { sub: 'u1', email: 'victim@example.com', email_verified: false };
const verified = { sub: 'u1', email: 'victim@example.com', email_verified: true };

function build(opts: { requireEmailVerify?: boolean; checkMode?: string; enforce?: string; userVerified?: boolean; claims?: Record<string, unknown> } = {}) {
  const claims = opts.claims ?? (opts.userVerified ? verified : unverified);
  const keycloak = {
    findUserInRealm: jest.fn().mockResolvedValue(null),
    createProjectUser: jest.fn().mockResolvedValue('u1'),
    setEmailVerified: jest.fn().mockResolvedValue(undefined),
  };
  const svc = Object.create(ProjectSdkAuthService.prototype) as any;
  Object.assign(svc, {
    keycloak,
    redis: { del: jest.fn().mockResolvedValue(undefined) },
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    config: {
      get: jest.fn((k: string) =>
        k === 'EMAIL_VERIFIED_TOKEN_CHECK' ? opts.checkMode : k === 'SDK_EMAIL_VERIFY_ENFORCE' ? (opts.enforce ?? 'on') : undefined,
      ),
    },
    authConfig: {
      getOrCreate: jest.fn().mockResolvedValue({
        allowSignup: true,
        minPasswordLength: 6,
        requireEmailVerify: opts.requireEmailVerify ?? true,
      }),
    },
    importedPasswords: { adoptOnSignIn: jest.fn(), settleForUser: jest.fn().mockResolvedValue(undefined) },
    mfa: { getState: jest.fn().mockResolvedValue(null), createChallenge: jest.fn() },
  });
  svc.getProject = jest.fn().mockResolvedValue({ id: 'p1', keycloakRealm: 'bf-p1' });
  svc.issueEmailVerification = jest.fn().mockResolvedValue(undefined);
  svc.authenticateInRealm = jest.fn().mockResolvedValue({ accessToken: jwt(claims), refreshToken: 'r1', expiresIn: 300, tokenType: 'Bearer' });
  svc.refreshInRealm = jest.fn().mockResolvedValue({ accessToken: jwt(claims), refreshToken: 'r2', expiresIn: 300 });
  svc.revokeRefreshToken = jest.fn().mockResolvedValue(true);
  return { svc: svc as any, keycloak };
}

describe('#580 sign-up with requireEmailVerify', () => {
  it('starts no session: no password grant, no tokens in the answer', async () => {
    const { svc, keycloak } = build();
    const r: any = await svc.signup('p1', { email: 'victim@example.com', password: 'Abcdefgh1!' });
    expect(r).toEqual({ userId: 'u1', emailVerified: false, verificationRequired: true });
    expect(svc.authenticateInRealm).not.toHaveBeenCalled();
    expect(svc.issueEmailVerification).toHaveBeenCalled();
    expect(keycloak.createProjectUser.mock.calls[0][2]).toBe(false);
  });

  it('a project without verification still signs the new user in', async () => {
    const { svc } = build({ requireEmailVerify: false, userVerified: true });
    const r: any = await svc.signup('p1', { email: 'a@example.com', password: 'Abcdefgh1!' });
    expect(r.accessToken).toBeDefined();
    expect(r.verificationRequired).toBe(false);
  });

  it('EMAIL_VERIFIED_TOKEN_CHECK=log keeps the earlier session and logs it', async () => {
    const { svc } = build({ checkMode: 'log' });
    const r: any = await svc.signup('p1', { email: 'victim@example.com', password: 'Abcdefgh1!' });
    expect(r.accessToken).toBeDefined();
    expect(svc.logger.warn).toHaveBeenCalledWith(expect.stringContaining('UNCONFIRMED EMAIL SESSION'));
  });
});

describe('#580 sign-in with requireEmailVerify', () => {
  it('an unconfirmed address gets 403 email_not_confirmed and the opened session ends', async () => {
    const { svc, keycloak } = build();
    keycloak.findUserInRealm.mockResolvedValue({ id: 'u1', email: 'victim@example.com', emailVerified: false });
    const err = await svc.signin('p1', 'victim@example.com', 'right').catch((e: any) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(403);
    expect(err.getResponse()).toMatchObject({ code: 'email_not_confirmed' });
    expect(svc.revokeRefreshToken).toHaveBeenCalledWith('bf-p1', 'bf-p1-anon', 'r1');
    expect(svc.mfa.createChallenge).not.toHaveBeenCalled();
  });

  it('refuses before the MFA step, so no tokens are parked under a challenge', async () => {
    const { svc, keycloak } = build();
    keycloak.findUserInRealm.mockResolvedValue({ id: 'u1', emailVerified: false });
    svc.mfa.getState.mockResolvedValue({ verifiedAt: new Date() });
    await expect(svc.signin('p1', 'victim@example.com', 'right')).rejects.toBeInstanceOf(HttpException);
    expect(svc.mfa.createChallenge).not.toHaveBeenCalled();
  });

  it('a confirmed address signs in as before', async () => {
    const { svc, keycloak } = build({ userVerified: true });
    keycloak.findUserInRealm.mockResolvedValue({ id: 'u1', emailVerified: true });
    const r: any = await svc.signin('p1', 'victim@example.com', 'right');
    expect(r.accessToken).toBeDefined();
    expect(r.emailVerified).toBe(true);
    expect(svc.revokeRefreshToken).not.toHaveBeenCalled();
  });

  it('a project without verification signs an unconfirmed address in', async () => {
    const { svc, keycloak } = build({ requireEmailVerify: false });
    keycloak.findUserInRealm.mockResolvedValue({ id: 'u1', emailVerified: false });
    const r: any = await svc.signin('p1', 'victim@example.com', 'right');
    expect(r.accessToken).toBeDefined();
  });

  it('a token without an address (nothing to impersonate) is not refused', async () => {
    const { svc, keycloak } = build({ claims: { sub: 'u1' } });
    keycloak.findUserInRealm.mockResolvedValue({ id: 'u1', emailVerified: false });
    const r: any = await svc.signin('p1', 'user', 'right');
    expect(r.accessToken).toBeDefined();
  });

  it('EMAIL_VERIFIED_TOKEN_CHECK=log admits and logs', async () => {
    const { svc, keycloak } = build({ checkMode: 'log' });
    keycloak.findUserInRealm.mockResolvedValue({ id: 'u1', emailVerified: false });
    const r: any = await svc.signin('p1', 'victim@example.com', 'right');
    expect(r.accessToken).toBeDefined();
    expect(svc.logger.warn).toHaveBeenCalledWith(expect.stringContaining('UNCONFIRMED EMAIL SESSION'));
  });
});

describe('#580 refresh with requireEmailVerify', () => {
  it('a session of an unconfirmed address is not refreshed (401, the new refresh token is revoked)', async () => {
    const { svc } = build();
    const err = await svc.refresh('p1', 'r1').catch((e: any) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(401);
    expect(err.getResponse()).toMatchObject({ code: 'email_not_confirmed' });
    expect(svc.revokeRefreshToken).toHaveBeenCalledWith('bf-p1', 'bf-p1-anon', 'r2');
  });

  it('once the address is confirmed the refreshed token says so and passes', async () => {
    const { svc } = build({ userVerified: true });
    const r = await svc.refresh('p1', 'r1');
    expect(r.refreshToken).toBe('r2');
    expect(svc.authConfig.getOrCreate).not.toHaveBeenCalled();
  });

  it('a project without verification refreshes as before', async () => {
    const { svc } = build({ requireEmailVerify: false });
    await expect(svc.refresh('p1', 'r1')).resolves.toMatchObject({ refreshToken: 'r2' });
  });

  it('an anonymous user (placeholder address) refreshes as before', async () => {
    const { svc } = build({ claims: { sub: 'u1', email: 'x@anonymous.invalid', email_verified: false } });
    await expect(svc.refresh('p1', 'r1')).resolves.toMatchObject({ refreshToken: 'r2' });
  });

  it('uses the client the caller names (the aal2 client of the GoTrue facade)', async () => {
    const { svc } = build();
    await svc.refresh('p1', 'r1', 'bf-p1-aal2').catch(() => undefined);
    expect(svc.revokeRefreshToken).toHaveBeenCalledWith('bf-p1', 'bf-p1-aal2', 'r2');
  });
});

describe('#580 rollout switch', () => {
  it('without SDK_EMAIL_VERIFY_ENFORCE=on an unconfirmed sign-in is admitted and logged', async () => {
    const { svc, keycloak } = build({ enforce: '' });
    keycloak.findUserInRealm.mockResolvedValue({ id: 'u1', email: 'victim@example.com', emailVerified: false });
    const r: any = await svc.signin('p1', 'victim@example.com', 'Abcdefgh1!');
    expect(r.accessToken).toBeDefined();
    expect(svc.logger.warn).toHaveBeenCalledWith(expect.stringContaining('UNCONFIRMED EMAIL SESSION'));
  });
});
