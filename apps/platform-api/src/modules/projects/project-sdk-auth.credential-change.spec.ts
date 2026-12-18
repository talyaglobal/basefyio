import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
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
    incr: jest.fn(async (k: string) => {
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

function buildSdk(env: Record<string, string> = {}) {
  const redis = fakeRedis();
  const registered = new Map<string, { id: string }>(); // address → holder
  const svc: any = Object.create(ProjectSdkAuthService.prototype);
  svc.redis = redis;
  svc.logger = { warn: jest.fn(), log: jest.fn() };
  svc.config = { get: (k: string) => env[k] };
  svc.authConfig = { getOrCreate: jest.fn(async () => ({ minPasswordLength: 8 })) };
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
});
