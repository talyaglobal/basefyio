/**
 * Self-service password change proves the current password (and the authenticator code when the
 * account has one) before anything changes. Wrong proof answers 400 with a code, never 401, so the
 * dashboard does not mistake it for an expired session; tries are capped per account.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import 'reflect-metadata';
import { BadRequestException, HttpException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { of, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { RateLimitGuard } from '../../common/guards/rate-limit.guard';

const STRONG = 'Str0ng!Passw0rd';

function build(opts: { hasPasswordAuth?: boolean; forced?: boolean; mfa?: boolean; grantOk?: boolean } = {}) {
  const keycloak = {
    getPlatformUserSignInMethodsById: jest.fn().mockResolvedValue({
      signOnMethod: 'local',
      authProvider: 'local',
      linkedProviders: [],
      hasPasswordAuth: opts.hasPasswordAuth ?? true,
    }),
    getPlatformUserForcePasswordChangeById: jest.fn().mockResolvedValue(opts.forced ?? false),
    resetPlatformUserPassword: jest.fn().mockResolvedValue(undefined),
    clearPlatformUserForcePasswordChange: jest.fn().mockResolvedValue(undefined),
    endPlatformUserSessions: jest.fn().mockResolvedValue({ keptCurrent: true }),
  };
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: 'u-1', email: 'a@example.test', mfaEnrolledAt: opts.mfa ? new Date() : null }),
    },
  };
  const counters = new Map<string, number>();
  const redis = {
    hit: jest.fn(async (k: string, _windowSeconds: number) => {
      const n = (counters.get(k) ?? 0) + 1;
      counters.set(k, n);
      return n;
    }),
    expire: jest.fn().mockResolvedValue(undefined),
  };
  const http = {
    post: jest.fn(() =>
      opts.grantOk === false
        ? throwError(() => Object.assign(new Error('401'), { response: { status: 401, data: { error: 'invalid_grant' } } }))
        : of({ data: { access_token: 'x' } }),
    ),
  };
  const config = { get: (k: string) => ({ 'keycloak.url': 'http://kc', 'keycloak.adminClientId': 'admin-cli' } as any)[k] };
  const svc: AuthService = new (AuthService as any)(config, http, keycloak, prisma, {}, {}, redis, {});
  jest.spyOn((svc as any).logger, 'log').mockImplementation(() => undefined);
  jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
  return { svc, keycloak, http, redis };
}

async function codeOf(p: Promise<unknown>): Promise<{ status: number; code: string }> {
  try {
    await p;
  } catch (err) {
    const e = err as HttpException;
    return { status: e.getStatus(), code: (e.getResponse() as any).code };
  }
  throw new Error('expected a rejection');
}

describe('change password: current password is verified', () => {
  it('refuses without the current password (400, no change)', async () => {
    const { svc, keycloak } = build();
    await expect(codeOf(svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid'))).resolves.toEqual({
      status: 400,
      code: 'CURRENT_PASSWORD_REQUIRED',
    });
    expect(keycloak.resetPlatformUserPassword).not.toHaveBeenCalled();
  });

  it('refuses a wrong current password with 400 CURRENT_PASSWORD_INVALID, not 401', async () => {
    const { svc, keycloak } = build({ grantOk: false });
    const res = await codeOf(
      svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid', { currentPassword: 'wrong' }),
    );
    expect(res).toEqual({ status: 400, code: 'CURRENT_PASSWORD_INVALID' });
    expect(keycloak.resetPlatformUserPassword).not.toHaveBeenCalled();
  });

  it('changes the password when the current one is right (password grant on the platform client)', async () => {
    const { svc, keycloak, http } = build();
    await expect(
      svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid', { currentPassword: 'Old!Passw0rd' }),
    ).resolves.toMatchObject({ message: 'Password changed successfully' });
    const body = new URLSearchParams((http.post.mock.calls[0] as any)[1]);
    expect(body.get('grant_type')).toBe('password');
    expect(body.get('username')).toBe('a@example.test');
    expect(body.get('password')).toBe('Old!Passw0rd');
    expect(keycloak.resetPlatformUserPassword).toHaveBeenCalledWith('u-1', STRONG, 'a@example.test');
  });

  it('asks for the authenticator code when the account has two-factor authentication', async () => {
    const { svc, http, keycloak } = build({ mfa: true });
    await expect(
      codeOf(svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid', { currentPassword: 'Old!Passw0rd' })),
    ).resolves.toEqual({ status: 400, code: 'TOTP_REQUIRED' });
    expect(http.post).not.toHaveBeenCalled();

    await svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid', { currentPassword: 'Old!Passw0rd', totp: '123456' });
    expect(new URLSearchParams((http.post.mock.calls[0] as any)[1]).get('totp')).toBe('123456');
    expect(keycloak.resetPlatformUserPassword).toHaveBeenCalled();
  });

  it('caps tries per account: the 11th in the window answers 429 without asking Keycloak', async () => {
    const { svc, http, redis } = build({ grantOk: false });
    for (let i = 0; i < 10; i++) {
      await expect(
        svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid', { currentPassword: 'wrong' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(redis.hit).toHaveBeenCalledWith('platform_pwchange_attempts:u-1', 900);
    await expect(
      codeOf(svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid', { currentPassword: 'right' })),
    ).resolves.toEqual({ status: 429, code: 'PASSWORD_CHANGE_RATE_LIMITED' });
    expect(http.post).toHaveBeenCalledTimes(10);
  });

  it('an account without a password (Google/GitHub sign-up) sets its first one on the session alone', async () => {
    const { svc, keycloak, http } = build({ hasPasswordAuth: false });
    await svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid');
    expect(http.post).not.toHaveBeenCalled();
    expect(keycloak.resetPlatformUserPassword).toHaveBeenCalled();
  });

  it('a password an administrator reset for change on next sign-in is replaced without the old one', async () => {
    const { svc, keycloak, http } = build({ forced: true });
    await svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid');
    expect(http.post).not.toHaveBeenCalled();
    expect(keycloak.resetPlatformUserPassword).toHaveBeenCalled();
  });

  it('when the sign-in methods cannot be read, the current password is still required', async () => {
    const { svc, keycloak } = build();
    keycloak.getPlatformUserSignInMethodsById.mockRejectedValueOnce(new Error('down'));
    await expect(codeOf(svc.changePassword('u-1', 'a@example.test', STRONG))).resolves.toMatchObject({
      code: 'CURRENT_PASSWORD_REQUIRED',
    });
  });

  it('the route is rate limited and passes the proof through', async () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, (AuthController.prototype as any).changePassword);
    expect(guards).toContain(RateLimitGuard);
    const authService = { changePassword: jest.fn().mockResolvedValue({}) };
    const ctrl = new AuthController(authService as any, {} as any, {} as any, {} as any, {} as any);
    await ctrl.changePassword(
      { sub: 'u-1', email: 'a@example.test', sid: 's' } as any,
      { newPassword: STRONG, currentPassword: 'Old!Passw0rd', totp: '654321' } as any,
    );
    expect(authService.changePassword).toHaveBeenCalledWith('u-1', 'a@example.test', STRONG, false, 's', {
      currentPassword: 'Old!Passw0rd',
      totp: '654321',
    });
  });
});
