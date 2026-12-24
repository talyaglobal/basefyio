import { BadRequestException, ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { SupabaseAuthCompatService } from './supabase-auth-compat.service';

/**
 * SEC-1218-42..45: change-email codes bound to the user and the new address, sessions after a
 * credential change, an aal2 step-up for MFA users, a typed phone number is not a confirmed one,
 * and a password set before the address was proven.
 */

function fakeRedis() {
  const store = new Map<string, string>();
  const durableStore = new Map<string, string>();
  return {
    store,
    durableStore,
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
    hit: jest.fn(async (k: string, _windowSeconds: number) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    }),
    expire: jest.fn(async () => undefined),
    durable: () => ({
      set: async (k: string, v: string) => void durableStore.set(k, v),
      mget: async (...keys: string[]) => keys.map((k) => durableStore.get(k) ?? null),
    }),
  };
}

const USERS: Record<string, { id: string; email: string }> = {
  'token-ada': { id: 'u-ada', email: 'ada@example.com' },
  'token-eve': { id: 'u-eve', email: 'eve@example.com' },
};

function buildSdk(env: Record<string, string> = {}, mfaVerified = false) {
  const redis = fakeRedis();
  const registered = new Map<string, { id: string }>(); // address → holder
  const svc: any = Object.create(ProjectSdkAuthService.prototype);
  svc.redis = redis;
  svc.logger = { warn: jest.fn(), log: jest.fn() };
  svc.config = { get: (k: string) => env[k] };
  svc.authConfig = { getOrCreate: jest.fn(async () => ({ minPasswordLength: 8 })) };
  svc.mfa = {
    getState: jest.fn(async () => (mfaVerified ? { id: 'f1', verifiedAt: new Date() } : null)),
    verifyFactor: jest.fn(async (_p: string, _u: string, input: { code?: string; recoveryCode?: string }) => {
      if (input.code !== '654321' && input.recoveryCode !== 'rc-good') {
        throw new UnauthorizedException({ message: 'Invalid code', code: 'invalid_code' });
      }
    }),
  };
  svc.keycloak = {
    findUserInRealm: jest.fn(async (_r: string, email: string) => registered.get(email.toLowerCase()) ?? null),
    updateRealmUserEmail: jest.fn(async () => undefined),
    resetRealmUserPassword: jest.fn(async () => undefined),
    getRealmUserById: jest.fn(async () => ({ email: 'ada@example.com', emailVerified: false })),
    setEmailVerified: jest.fn(async () => undefined),
    listUserSessions: jest.fn(async () => [{ id: 'sid-here' }, { id: 'sid-other' }]),
    revokeUserSession: jest.fn(async () => undefined),
    logoutAllUserSessions: jest.fn(async () => undefined),
    getUserCredentials: jest.fn(async () => [] as Array<{ id: string; type: string }>),
    removeUserCredential: jest.fn(async () => undefined),
  };
  svc.getProject = jest.fn(async () => ({ id: 'p1', name: 'P', keycloakRealm: 'r', anonKey: 'anon' }));
  svc.getUserFromToken = jest.fn(async (_p: unknown, token: string) => {
    const u = USERS[token];
    if (!u) throw new UnauthorizedException('Invalid or expired access token');
    return u;
  });
  svc.getPublicApiBase = () => 'https://api.example.test/api';
  const mails: Array<{ to: string; vars: Record<string, string> }> = [];
  svc.sendEmail = jest.fn(async (_p: string, to: string, _n: string, _t: string, vars: Record<string, string>) => {
    mails.push({ to, vars });
  });
  const lastMail = () => mails[mails.length - 1];
  const linkToken = () => new URL(lastMail().vars.confirm_url).searchParams.get('token')!;
  return { svc, redis, registered, mails, lastMail, linkToken };
}

const ada = { sub: 'u-ada', sid: 'sid-here' };
const eve = { sub: 'u-eve', sid: 'sid-eve' };

describe('change-email codes (SEC-1218-42)', () => {
  it('confirms with the code and the same user\'s token, and ends the user\'s other sessions', async () => {
    const { svc, lastMail, redis } = buildSdk();
    await svc.requestChangeEmail('p1', 'token-ada', 'new@example.com');
    expect(lastMail().to).toBe('new@example.com');
    const { otp } = lastMail().vars;

    await expect(svc.confirmChangeEmail('p1', otp, ada)).resolves.toMatchObject({ newEmail: 'new@example.com' });
    expect(svc.keycloak.updateRealmUserEmail).toHaveBeenCalledWith('r', 'u-ada', 'new@example.com');
    expect(svc.keycloak.revokeUserSession).toHaveBeenCalledWith('r', 'sid-other');
    expect(svc.keycloak.revokeUserSession).not.toHaveBeenCalledWith('r', 'sid-here');
    expect(redis.durableStore.has('bf:revoked:sid:r:sid-other')).toBe(true);
    // Used once.
    await expect(svc.confirmChangeEmail('p1', otp, ada)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not take the code without a user token, nor from another user', async () => {
    const { svc, lastMail } = buildSdk();
    await svc.requestChangeEmail('p1', 'token-ada', 'new@example.com');
    const { otp } = lastMail().vars;
    await expect(svc.confirmChangeEmail('p1', otp)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(svc.confirmChangeEmail('p1', otp, eve)).rejects.toBeInstanceOf(BadRequestException);
    expect(svc.keycloak.updateRealmUserEmail).not.toHaveBeenCalled();
  });

  it('ends the pending change after five wrong codes, even if the sixth is right', async () => {
    const { svc, lastMail } = buildSdk();
    await svc.requestChangeEmail('p1', 'token-ada', 'new@example.com');
    const { otp } = lastMail().vars;
    const wrong = otp === '100000' ? '100001' : '100000';
    for (let i = 0; i < 5; i++) {
      await expect(svc.confirmChangeEmail('p1', wrong, ada)).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(svc.confirmChangeEmail('p1', otp, ada)).rejects.toMatchObject({ status: 429 });
    expect(svc.keycloak.updateRealmUserEmail).not.toHaveBeenCalled();
  });

  it('counts wrong codes per new address across requesters', async () => {
    const { svc, lastMail } = buildSdk();
    await svc.requestChangeEmail('p1', 'token-eve', 'target@example.com');
    for (let i = 0; i < 5; i++) await svc.confirmChangeEmail('p1', '1', eve).catch(() => undefined);
    await svc.requestChangeEmail('p1', 'token-ada', 'target@example.com');
    const { otp } = lastMail().vars;
    await expect(svc.confirmChangeEmail('p1', otp, ada)).rejects.toMatchObject({ status: 429 });
  });

  it('a new request replaces the earlier code and link', async () => {
    const { svc, lastMail, linkToken } = buildSdk();
    await svc.requestChangeEmail('p1', 'token-ada', 'first@example.com');
    const firstOtp = lastMail().vars.otp;
    const firstLink = linkToken();
    await svc.requestChangeEmail('p1', 'token-ada', 'second@example.com');
    const secondOtp = lastMail().vars.otp;
    await expect(svc.confirmChangeEmailLink('p1', firstLink)).rejects.toBeInstanceOf(BadRequestException);
    if (firstOtp !== secondOtp) {
      await expect(svc.confirmChangeEmail('p1', firstOtp, ada)).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(svc.confirmChangeEmail('p1', secondOtp, ada)).resolves.toMatchObject({ newEmail: 'second@example.com' });
  });

  it('the mailed link carries a long token, works without a session and ends every session', async () => {
    const { svc, linkToken, lastMail } = buildSdk();
    await svc.requestChangeEmail('p1', 'token-ada', 'new@example.com');
    const url = new URL(lastMail().vars.confirm_url);
    expect(url.searchParams.get('otp')).toBeNull();
    expect(linkToken().length).toBeGreaterThanOrEqual(40);
    // The six-digit code is not a link.
    await expect(svc.confirmChangeEmailLink('p1', undefined, lastMail().vars.otp)).rejects.toBeInstanceOf(BadRequestException);

    await expect(svc.confirmChangeEmailLink('p1', linkToken())).resolves.toMatchObject({ newEmail: 'new@example.com' });
    expect(svc.keycloak.logoutAllUserSessions).toHaveBeenCalledWith('r', 'u-ada');
    await expect(svc.confirmChangeEmailLink('p1', linkToken())).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses at confirmation when another account took the address meanwhile', async () => {
    const { svc, lastMail, registered } = buildSdk();
    await svc.requestChangeEmail('p1', 'token-ada', 'new@example.com');
    registered.set('new@example.com', { id: 'u-someone' });
    await expect(svc.confirmChangeEmail('p1', lastMail().vars.otp, ada)).rejects.toBeInstanceOf(ConflictException);
    expect(svc.keycloak.updateRealmUserEmail).not.toHaveBeenCalled();
  });

  it('CHANGE_EMAIL_CODE_BINDING=off accepts the code alone again', async () => {
    const { svc, lastMail } = buildSdk({ CHANGE_EMAIL_CODE_BINDING: 'off' });
    await svc.requestChangeEmail('p1', 'token-ada', 'new@example.com');
    await expect(svc.confirmChangeEmail('p1', lastMail().vars.otp)).resolves.toMatchObject({ newEmail: 'new@example.com' });
    expect(svc.keycloak.updateRealmUserEmail).toHaveBeenCalledWith('r', 'u-ada', 'new@example.com');
  });
});

describe('change-email step-up for MFA users (SEC-47)', () => {
  const aal1 = { sub: 'u-ada', sid: 'sid-here', aal: 'aal1' };

  it('an aal1 session alone cannot start a change', async () => {
    const { svc, mails } = buildSdk({}, true);
    await expect(svc.requestChangeEmail('p1', 'token-ada', 'evil@example.com', { claims: aal1 })).rejects.toMatchObject({
      response: { code: 'insufficient_aal' },
    });
    // A session without any aal claim (the native sign-in) is no better.
    await expect(svc.requestChangeEmail('p1', 'token-ada', 'evil@example.com', { claims: { sub: 'u-ada' } })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(svc.requestChangeEmail('p1', 'token-ada', 'evil@example.com')).rejects.toBeInstanceOf(ForbiddenException);
    expect(mails).toHaveLength(0);
  });

  it('a wrong second factor is refused', async () => {
    const { svc, mails } = buildSdk({}, true);
    await expect(
      svc.requestChangeEmail('p1', 'token-ada', 'evil@example.com', { claims: aal1, factor: { mfaCode: '000000' } }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(mails).toHaveLength(0);
  });

  it('an aal2 session of the same user, an authenticator code or a recovery code is enough', async () => {
    const { svc, lastMail } = buildSdk({}, true);
    await svc.requestChangeEmail('p1', 'token-ada', 'a@example.com', { claims: { ...aal1, aal: 'aal2' } });
    expect(lastMail().to).toBe('a@example.com');
    await svc.requestChangeEmail('p1', 'token-ada', 'b@example.com', { claims: aal1, factor: { mfaCode: ' 654321 ' } });
    expect(svc.mfa.verifyFactor).toHaveBeenLastCalledWith('p1', 'u-ada', { code: '654321' });
    await svc.requestChangeEmail('p1', 'token-ada', 'c@example.com', { factor: { recoveryCode: 'rc-good' } });
    expect(svc.mfa.verifyFactor).toHaveBeenLastCalledWith('p1', 'u-ada', { recoveryCode: 'rc-good' });
    // The confirmation of a change that passed the step-up needs only the mailed code.
    await expect(svc.confirmChangeEmail('p1', lastMail().vars.otp, aal1)).resolves.toMatchObject({ newEmail: 'c@example.com' });
  });

  it('an aal2 claim of another user does not count', async () => {
    const { svc } = buildSdk({}, true);
    await expect(
      svc.requestChangeEmail('p1', 'token-ada', 'evil@example.com', { claims: { sub: 'u-eve', aal: 'aal2' } }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a change pending from before the step-up must pass it at confirmation, and its link is refused', async () => {
    const { svc, redis } = buildSdk({}, true);
    const codeHash = require('crypto').createHash('sha256').update('123456').digest('hex');
    const linkToken = 'l'.repeat(43);
    const linkHash = require('crypto').createHash('sha256').update(linkToken).digest('hex');
    const pending = { userId: 'u-ada', realmName: 'r', projectId: 'p1', newEmail: 'evil@example.com', codeHash, linkHash };
    redis.store.set('change_email_pending:p1:u-ada', JSON.stringify(pending));
    redis.store.set(`change_email_link:p1:${linkHash}`, JSON.stringify({ userId: 'u-ada' }));

    await expect(svc.confirmChangeEmail('p1', '123456', aal1)).rejects.toMatchObject({ response: { code: 'insufficient_aal' } });
    await expect(svc.confirmChangeEmailLink('p1', linkToken)).rejects.toBeInstanceOf(BadRequestException);
    expect(svc.keycloak.updateRealmUserEmail).not.toHaveBeenCalled();

    redis.store.set('change_email_pending:p1:u-ada', JSON.stringify(pending));
    await expect(svc.confirmChangeEmail('p1', '123456', aal1, { mfaCode: '654321' })).resolves.toMatchObject({
      newEmail: 'evil@example.com',
    });
  });

  it('users without a verified factor are not affected', async () => {
    const { svc, lastMail } = buildSdk();
    await svc.requestChangeEmail('p1', 'token-ada', 'new@example.com', { claims: aal1 });
    await expect(svc.confirmChangeEmail('p1', lastMail().vars.otp, aal1)).resolves.toMatchObject({ newEmail: 'new@example.com' });
    expect(svc.mfa.verifyFactor).not.toHaveBeenCalled();
  });

  it('MFA_STEP_UP_FOR_CREDENTIAL_CHANGE=off lets an aal1 session change it', async () => {
    const { svc, lastMail } = buildSdk({ MFA_STEP_UP_FOR_CREDENTIAL_CHANGE: 'off' }, true);
    await svc.requestChangeEmail('p1', 'token-ada', 'new@example.com', { claims: aal1 });
    await expect(svc.confirmChangeEmail('p1', lastMail().vars.otp, aal1)).resolves.toMatchObject({ newEmail: 'new@example.com' });
  });
});

describe('sessions after a password reset (SEC-1218-43)', () => {
  const CODE = { userId: 'u-ada', realmName: 'r', projectId: 'p1' };

  it('ends every session of the account', async () => {
    const { svc, redis } = buildSdk();
    redis.store.set('reset_password:p1:123456', JSON.stringify(CODE));
    svc.keycloak.getRealmUserById = jest.fn(async () => ({ email: 'ada@example.com' }));
    await svc.resetPassword('p1', '123456', 'new-password-1', 'ada@example.com');
    expect(svc.keycloak.logoutAllUserSessions).toHaveBeenCalledWith('r', 'u-ada');
    const cutoff = Number(redis.durableStore.get('bf:revoked:sub:r:u-ada'));
    // Up to the start of this second: a sign-in right after the reset keeps its tokens.
    expect(cutoff % 1000).toBe(999);
    expect(cutoff).toBeLessThan(Date.now());
  });

  it('SESSION_REVOKE_ON_CREDENTIAL_CHANGE=off leaves them', async () => {
    const { svc, redis } = buildSdk({ SESSION_REVOKE_ON_CREDENTIAL_CHANGE: 'off' });
    redis.store.set('reset_password:p1:123456', JSON.stringify(CODE));
    svc.keycloak.getRealmUserById = jest.fn(async () => ({ email: 'ada@example.com' }));
    await svc.resetPassword('p1', '123456', 'new-password-1', 'ada@example.com');
    expect(svc.keycloak.logoutAllUserSessions).not.toHaveBeenCalled();
  });
});

describe('a password set before the address was proven (SEC-1218-44)', () => {
  const LINK = { userId: 'u-ada', realmName: 'r', projectId: 'p1' };

  function withPassword(env: Record<string, string> = {}, emailVerified = false) {
    const b = buildSdk(env);
    b.redis.store.set('magic_link:p1:222222', JSON.stringify(LINK));
    b.svc.keycloak.getRealmUserById = jest.fn(async () => ({ email: 'ada@example.com', emailVerified }));
    b.svc.keycloak.getUserCredentials = jest.fn(async () => [{ id: 'cred-pw', type: 'password' }]);
    return b;
  }

  it('is removed, with the account\'s sessions, when a magic link is the first proof', async () => {
    const { svc } = withPassword();
    await svc.verifyMagicLink('p1', '222222', 'ada@example.com');
    expect(svc.keycloak.removeUserCredential).toHaveBeenCalledWith('r', 'u-ada', 'cred-pw');
    expect(svc.keycloak.logoutAllUserSessions).toHaveBeenCalledWith('r', 'u-ada');
    expect(svc.keycloak.setEmailVerified).toHaveBeenCalledWith('r', 'u-ada');
  });

  it('stays on an account whose address was already confirmed', async () => {
    const { svc } = withPassword({}, true);
    await svc.verifyMagicLink('p1', '222222', 'ada@example.com');
    expect(svc.keycloak.removeUserCredential).not.toHaveBeenCalled();
  });

  it('a passwordless account signs in unchanged', async () => {
    const { svc } = withPassword();
    svc.keycloak.getUserCredentials = jest.fn(async () => []);
    await svc.verifyMagicLink('p1', '222222', 'ada@example.com');
    expect(svc.keycloak.removeUserCredential).not.toHaveBeenCalled();
    expect(svc.keycloak.logoutAllUserSessions).not.toHaveBeenCalled();
    expect(svc.keycloak.setEmailVerified).toHaveBeenCalled();
  });

  it('UNPROVEN_PASSWORD_DROP=off keeps it', async () => {
    const { svc } = withPassword({ UNPROVEN_PASSWORD_DROP: 'off' });
    await svc.verifyMagicLink('p1', '222222', 'ada@example.com');
    expect(svc.keycloak.removeUserCredential).not.toHaveBeenCalled();
  });
});

describe('a password the realm refuses, and what a reset proves', () => {
  const refused = Object.assign(new Error('Request failed'), {
    response: { status: 400, data: { error: 'invalidPasswordMinDigitsMessage', error_description: 'must contain at least 2 numerical digits.' } },
  });
  function withCode(emailHashOf = 'ada@example.com') {
    const built = buildSdk();
    const { svc, redis } = built;
    svc.keycloak.getRealmPolicies = jest.fn(async () => ({ passwordPolicy: 'digits(2)' }));
    return { ...built, ready: redis.set('reset_password:p1:123456', JSON.stringify({ userId: 'u-ada', realmName: 'r', emailHash: svc.emailHash(emailHashOf) })) };
  }

  it('names the missed rule and keeps the code for another try', async () => {
    const { svc, ready } = withCode();
    await ready;
    svc.keycloak.resetRealmUserPassword.mockRejectedValueOnce(refused);
    await expect(svc.resetPassword('p1', '123456', 'no-digits-here', 'ada@example.com')).rejects.toMatchObject({
      status: 400,
      response: { code: 'weak_password', message: 'Password must contain at least 2 digits' },
    });
    expect(svc.keycloak.setEmailVerified).not.toHaveBeenCalled();
    await expect(svc.resetPassword('p1', '123456', 'digits-22', 'ada@example.com')).resolves.toBeDefined();
  });

  it('confirms the address the code was mailed to, and no other', async () => {
    const same = withCode();
    await same.ready;
    await same.svc.resetPassword('p1', '123456', 'new-password-1');
    expect(same.svc.keycloak.setEmailVerified).toHaveBeenCalledWith('r', 'u-ada');

    const changed = withCode('old@example.com');
    await changed.ready;
    await changed.svc.resetPassword('p1', '123456', 'new-password-1');
    expect(changed.svc.keycloak.setEmailVerified).not.toHaveBeenCalled();
  });

  it('a failure that is not about the password stays what it is', async () => {
    const { svc, ready } = withCode();
    await ready;
    const down = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    svc.keycloak.resetRealmUserPassword.mockRejectedValueOnce(down);
    await expect(svc.resetPassword('p1', '123456', 'new-password-1')).rejects.toBe(down);
  });

  it('never gives two users the same code', async () => {
    const { svc, redis } = buildSdk();
    await redis.set('verify_email:p1:111111', '{}');
    svc.generateOtp = jest.fn().mockReturnValueOnce('111111').mockReturnValueOnce('222222');
    expect(await svc.freshCode('verify_email', 'p1')).toBe('222222');
  });
});

describe('PUT /user (GoTrue)', () => {
  function buildCompat(opts: { env?: Record<string, string>; mfaVerified?: boolean; attributes?: Record<string, string[]> } = {}) {
    const env = opts.env ?? {};
    const sdk = buildSdk(env);
    const svc: any = Object.create(SupabaseAuthCompatService.prototype);
    svc.sdkAuth = sdk.svc;
    svc.keycloak = {
      ...sdk.svc.keycloak,
      getRealmUserRepresentation: jest.fn(async () => ({
        id: 'u-ada', email: 'ada@example.com', emailVerified: true, attributes: opts.attributes ?? {},
      })),
      setRealmUserAttributes: jest.fn(async () => undefined),
      setRealmUserMetadata: jest.fn(async () => undefined),
    };
    svc.config = { get: (k: string) => env[k] };
    svc.authConfig = { getOrCreate: jest.fn(async () => ({ minPasswordLength: 8 })) };
    svc.mfa = { getState: jest.fn(async () => (opts.mfaVerified ? { id: 'f1', verifiedAt: new Date() } : null)) };
    svc.getProject = jest.fn(async () => ({ id: 'p1', name: 'P', keycloakRealm: 'r', anonKey: 'anon' }));
    svc.userById = jest.fn(async () => ({ id: 'u-ada' }));
    svc.resolveRedirect = jest.fn(async () => 'https://app.example.test/');
    svc.issueLink = jest.fn(async () => ({ hashed_token: 'h', email_otp: '123456', action_link: 'x', redirect_to: 'y', verification_type: 'email_change' }));
    svc.sendLinkMail = jest.fn();
    return { svc, sdk };
  }

  it('a password change keeps the caller\'s session and ends the others', async () => {
    const { svc } = buildCompat();
    await svc.updateUser('p1', 'u-ada', { password: 'new passphrase' }, undefined, { sub: 'u-ada', sid: 'sid-here', aal: 'aal1' });
    expect(svc.keycloak.resetRealmUserPassword).toHaveBeenCalledWith('r', 'u-ada', 'new passphrase');
    expect(svc.keycloak.revokeUserSession).toHaveBeenCalledWith('r', 'sid-other');
    expect(svc.keycloak.revokeUserSession).not.toHaveBeenCalledWith('r', 'sid-here');
  });

  it('a user with a verified factor changes the password or the address only at aal2', async () => {
    const { svc } = buildCompat({ mfaVerified: true });
    const aal1 = { sub: 'u-ada', sid: 'sid-here', aal: 'aal1' };
    await expect(svc.updateUser('p1', 'u-ada', { password: 'new passphrase' }, undefined, aal1)).rejects.toMatchObject({
      code: 'insufficient_aal',
    });
    await expect(svc.updateUser('p1', 'u-ada', { email: 'new@example.com' }, undefined, aal1)).rejects.toMatchObject({
      code: 'insufficient_aal',
    });
    expect(svc.keycloak.resetRealmUserPassword).not.toHaveBeenCalled();
    expect(svc.issueLink).not.toHaveBeenCalled();
    // Other fields, and the unchanged address, need no step-up.
    await svc.updateUser('p1', 'u-ada', { data: { theme: 'dark' }, email: 'ADA@example.com' }, undefined, aal1);

    await svc.updateUser('p1', 'u-ada', { password: 'new passphrase' }, undefined, { ...aal1, aal: 'aal2' });
    expect(svc.keycloak.resetRealmUserPassword).toHaveBeenCalledTimes(1);
  });

  it('MFA_STEP_UP_FOR_CREDENTIAL_CHANGE=off lets aal1 change it', async () => {
    const { svc } = buildCompat({ mfaVerified: true, env: { MFA_STEP_UP_FOR_CREDENTIAL_CHANGE: 'off' } });
    await svc.updateUser('p1', 'u-ada', { password: 'new passphrase' }, undefined, { sub: 'u-ada', sid: 's', aal: 'aal1' });
    expect(svc.keycloak.resetRealmUserPassword).toHaveBeenCalled();
  });

  it('a user with a verified factor changes the phone number only at aal2 (SEC-47)', async () => {
    const { svc } = buildCompat({ mfaVerified: true, attributes: { phoneNumber: ['+15550001'] } });
    const aal1 = { sub: 'u-ada', sid: 'sid-here', aal: 'aal1' };
    await expect(svc.updateUser('p1', 'u-ada', { phone: '+15550002' }, undefined, aal1)).rejects.toMatchObject({
      code: 'insufficient_aal',
    });
    await expect(svc.updateUser('p1', 'u-ada', { phone: '' }, undefined, aal1)).rejects.toMatchObject({ code: 'insufficient_aal' });
    expect(svc.keycloak.setRealmUserAttributes).not.toHaveBeenCalled();
    // The same number needs no step-up.
    await svc.updateUser('p1', 'u-ada', { phone: '+15550001' }, undefined, aal1);
    await svc.updateUser('p1', 'u-ada', { phone: '+15550002' }, undefined, { ...aal1, aal: 'aal2' });
    expect(svc.keycloak.setRealmUserAttributes).toHaveBeenCalledWith('r', 'u-ada', { phoneNumber: ['+15550002'], phoneVerified: [] });
  });

  it('a new phone number is not reported confirmed (SEC-1218-45)', async () => {
    const { svc } = buildCompat({ attributes: { phoneNumber: ['+15550001'], phoneVerified: ['true'] } });
    await svc.updateUser('p1', 'u-ada', { phone: '+15550002' }, undefined, { sub: 'u-ada' });
    expect(svc.keycloak.setRealmUserAttributes).toHaveBeenCalledWith('r', 'u-ada', { phoneNumber: ['+15550002'], phoneVerified: [] });
  });

  it('sending the same phone number keeps its confirmation', async () => {
    const { svc } = buildCompat({ attributes: { phoneNumber: ['+15550001'], phoneVerified: ['true'] } });
    await svc.updateUser('p1', 'u-ada', { phone: '+15550001' }, undefined, { sub: 'u-ada' });
    expect(svc.keycloak.setRealmUserAttributes).not.toHaveBeenCalled();
  });

  it('an email-change link is refused when another account took the address meanwhile', async () => {
    const { svc, sdk } = buildCompat();
    sdk.registered.set('new@example.com', { id: 'u-someone' });
    const link = { type: 'email_change', userId: 'u-ada', newEmail: 'new@example.com' };
    await expect(svc.applyLink({ id: 'p1', keycloakRealm: 'r' }, link)).rejects.toMatchObject({ code: 'email_exists' });
    expect(svc.keycloak.updateRealmUserEmail).not.toHaveBeenCalled();

    sdk.registered.clear();
    await svc.applyLink({ id: 'p1', keycloakRealm: 'r' }, link);
    expect(svc.keycloak.updateRealmUserEmail).toHaveBeenCalledWith('r', 'u-ada', 'new@example.com');
    expect(svc.keycloak.logoutAllUserSessions).toHaveBeenCalledWith('r', 'u-ada');
  });

  it('a password the realm refuses is weak_password with the rule', async () => {
    const { svc } = buildCompat();
    svc.keycloak.getRealmPolicies = jest.fn(async () => ({ passwordPolicy: 'upperCase(1)' }));
    svc.keycloak.resetRealmUserPassword = jest.fn(async () => {
      throw Object.assign(new Error('x'), { response: { status: 400, data: { error: 'invalidPasswordMinUpperCaseCharsMessage' } } });
    });
    await expect(svc.updateUser('p1', 'u-ada', { password: 'lower case only' }, undefined, { sub: 'u-ada' })).rejects.toMatchObject({
      code: 'weak_password', status: 422,
    });
  });

  it('a recovery link confirms the address it was mailed to', async () => {
    const { svc, sdk } = buildCompat();
    sdk.svc.dropUnprovenPassword = jest.fn(async () => undefined);
    svc.keycloak.getRealmUserRepresentation = jest.fn(async () => ({ id: 'u-ada', email: 'Ada@example.com', emailVerified: false }));
    await svc.applyLink({ id: 'p1', keycloakRealm: 'r' }, { type: 'recovery', userId: 'u-ada', email: 'ada@example.com' });
    expect(sdk.svc.dropUnprovenPassword).toHaveBeenCalledWith('r', 'u-ada');
    expect(svc.keycloak.setEmailVerified).toHaveBeenCalledWith('r', 'u-ada');
    svc.keycloak.setEmailVerified.mockClear();
    await svc.applyLink({ id: 'p1', keycloakRealm: 'r' }, { type: 'recovery', userId: 'u-ada', email: 'old@example.com' });
    expect(svc.keycloak.setEmailVerified).not.toHaveBeenCalled();
  });

  describe('the mailed code of an address change', () => {
    function withStore() {
      const { svc } = buildCompat();
      const store = new Map<string, string>();
      const hits = new Map<string, number>();
      svc.redis = {
        set: async (k: string, v: string) => void store.set(k, v),
        get: async (k: string) => store.get(k) ?? null,
        getdel: async (k: string) => { const v = store.get(k) ?? null; store.delete(k); return v; },
        del: async (k: string) => void store.delete(k),
        hit: async (k: string) => { hits.set(k, (hits.get(k) ?? 0) + 1); return hits.get(k); },
      };
      svc.sdkAuth.redis = svc.redis;
      svc.sdkAuth.getPublicApiBase = () => 'https://api.example.test';
      delete svc.issueLink;
      svc.applyLink = jest.fn(async () => undefined);
      svc.mintSession = jest.fn(async () => ({}));
      svc.sessionFromTokens = jest.fn(async () => ({ access_token: 'a' }));
      const code = () => svc.sendLinkMail.mock.calls.at(-1)![1].email_otp as string;
      return { svc, store, code };
    }

    it.each(['new@example.com', 'ada@example.com'])('is accepted with %s, once', async (address) => {
      const { svc, store, code } = withStore();
      await svc.updateUser('p1', 'u-ada', { email: 'new@example.com' }, undefined, { sub: 'u-ada' });
      expect(svc.sendLinkMail.mock.calls[0][3]).toBe('new@example.com');
      const body = { type: 'email_change', email: address, token: code() };
      await expect(svc.verify('p1', body)).resolves.toEqual({ access_token: 'a' });
      expect(svc.applyLink.mock.calls[0][1]).toMatchObject({ userId: 'u-ada', newEmail: 'new@example.com' });
      expect([...store.keys()]).toEqual([]);
      await expect(svc.verify('p1', body)).rejects.toMatchObject({ code: 'otp_expired' });
    });

    it('is no sign-in code for the new address', async () => {
      const { svc, code } = withStore();
      await svc.updateUser('p1', 'u-ada', { email: 'new@example.com' }, undefined, { sub: 'u-ada' });
      await expect(svc.verify('p1', { type: 'email', email: 'new@example.com', token: code() })).rejects.toMatchObject({ code: 'otp_expired' });
    });

    it('is not mailed to one address without end', async () => {
      const { svc } = withStore();
      await svc.updateUser('p1', 'u-ada', { email: 'new@example.com' }, undefined, { sub: 'u-ada' });
      await svc.resend('p1', { type: 'email_change', email: 'ada@example.com' });
      await svc.resend('p1', { type: 'email_change', email: 'ada@example.com' });
      await expect(svc.resend('p1', { type: 'email_change', email: 'ada@example.com' })).rejects.toMatchObject({ code: 'over_email_send_rate_limit' });
      await expect(svc.updateUser('p1', 'u-ada', { email: 'new@example.com' }, undefined, { sub: 'u-ada' })).rejects.toMatchObject({
        code: 'over_email_send_rate_limit',
      });
      expect(svc.sendLinkMail).toHaveBeenCalledTimes(3);
    });
  });
});
