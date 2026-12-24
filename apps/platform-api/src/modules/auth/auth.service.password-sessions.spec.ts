/**
 * SEC-61: every dashboard password path ends the account's sessions (the CLI's offline
 * session included), and a failure to do so never fails the password change.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import 'reflect-metadata';
import { ServiceUnavailableException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { classifyHttpAudit } from '../../common/interceptors/http-audit-class';

const STRONG = 'Str0ng!Passw0rd';

function build() {
  const keycloak = {
    getPlatformUserSignInMethodsById: jest.fn().mockResolvedValue({ signOnMethod: 'local', authProvider: 'local' }),
    getPlatformUserForcePasswordChangeById: jest.fn().mockResolvedValue(true),
    resetPlatformUserPassword: jest.fn().mockResolvedValue(undefined),
    resetPlatformUserPasswordWithPolicy: jest.fn().mockResolvedValue(undefined),
    clearPlatformUserForcePasswordChange: jest.fn().mockResolvedValue(undefined),
    findPlatformUserByEmail: jest.fn().mockResolvedValue({ id: 'kc-1', email: 'a@example.test' }),
    findUserByEmailInRealm: jest.fn().mockResolvedValue({ id: 'realm-user-1' }),
    resetUserPasswordInRealm: jest.fn().mockResolvedValue(undefined),
    endPlatformUserSessions: jest.fn().mockResolvedValue({ keptCurrent: true, ended: [] }),
    endPlatformOfflineSession: jest.fn().mockResolvedValue(true),
  };
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ id: 'u-1', email: 'a@example.test' }) },
    passwordResetToken: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'r1',
        token: 't',
        email: 'a@example.test',
        realm: null,
        usedAt: null,
        expiresAt: new Date(8.64e15),
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    loginSecurityState: { upsert: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({}) },
    device: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const svc: AuthService = new (AuthService as any)({ get: () => undefined }, {}, keycloak, prisma, {}, {}, {}, {});
  const logError = jest.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
  jest.spyOn((svc as any).logger, 'log').mockImplementation(() => undefined);
  jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
  return { svc, keycloak, prisma, logError };
}

describe('password changes end the sessions (SEC-61)', () => {
  it('self-service change keeps the asking session and ends the others', async () => {
    const { svc, keycloak } = build();
    const res = await svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid-current');
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledWith('u-1', {
      email: 'a@example.test',
      keepSessionId: 'sid-current',
    });
    expect(keycloak.endPlatformUserSessions.mock.invocationCallOrder[0]).toBeGreaterThan(
      keycloak.resetPlatformUserPassword.mock.invocationCallOrder[0],
    );
    expect(res).toMatchObject({ sessionsRevoked: true, currentSessionEnded: false });
  });

  it('self-service change: when the asking session could not be kept, the page is told to sign out', async () => {
    const { svc, keycloak } = build();
    keycloak.endPlatformUserSessions.mockResolvedValueOnce({ keptCurrent: false, ended: [] });
    await expect(svc.changePassword('u-1', 'a@example.test', STRONG, false, undefined)).resolves.toMatchObject({
      sessionsRevoked: true,
      currentSessionEnded: true,
    });
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledWith('u-1', { email: 'a@example.test', keepSessionId: undefined });
  });

  it('forced change ends every session, this one too', async () => {
    const { svc, keycloak } = build();
    keycloak.endPlatformUserSessions.mockResolvedValueOnce({ keptCurrent: false, ended: [] });
    const res = await svc.completeForcedPasswordChange('u-1', STRONG);
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledWith('u-1', { email: 'a@example.test', keepSessionId: undefined });
    expect(res).toMatchObject({ sessionsRevoked: true, currentSessionEnded: true });
  });

  it('e-mail reset ends every session before the automatic sign-in', async () => {
    const { svc, keycloak } = build();
    const login = jest.spyOn(svc, 'login').mockResolvedValue({ accessToken: 'x' } as any);
    keycloak.endPlatformUserSessions.mockResolvedValueOnce({ keptCurrent: false, ended: [] });
    const res: any = await svc.resetPassword('t', STRONG);
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledWith('kc-1', { email: 'a@example.test', keepSessionId: undefined });
    expect(keycloak.endPlatformUserSessions.mock.invocationCallOrder[0]).toBeLessThan(login.mock.invocationCallOrder[0]);
    expect(res).toMatchObject({ autoSignedIn: true, sessionsRevoked: true });
  });

  it('a reset in a project realm is left as it was', async () => {
    const { svc, keycloak, prisma } = build();
    prisma.passwordResetToken.findUnique.mockResolvedValueOnce({
      id: 'r2',
      token: 't',
      email: 'a@example.test',
      realm: 'project-realm',
      usedAt: null,
      expiresAt: new Date(8.64e15),
    });
    const res: any = await svc.resetPassword('t', STRONG);
    expect(keycloak.resetUserPasswordInRealm).toHaveBeenCalled();
    expect(keycloak.endPlatformUserSessions).not.toHaveBeenCalled();
    expect(res.sessionsRevoked).toBeUndefined();
  });

  it('ROOT reset ends every session of the target account', async () => {
    const { svc, keycloak } = build();
    jest.spyOn(svc as any, 'assertManagementRank').mockResolvedValue(undefined);
    const res = await svc.resetManagementUserPasswordByRoot('root-1', 'u-1', STRONG, false);
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledWith('u-1', { email: 'a@example.test', keepSessionId: undefined });
    expect(res).toMatchObject({ id: 'u-1', sessionsRevoked: true });
  });

  it('a failed revocation is retried once, then reported without failing the change', async () => {
    const { svc, keycloak, logError } = build();
    keycloak.endPlatformUserSessions.mockRejectedValue(Object.assign(new Error('kc down sid-current'), { response: { status: 502 } }));
    const res = await svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid-current');
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledTimes(2);
    expect(res).toMatchObject({ message: 'Password changed successfully', sessionsRevoked: false, currentSessionEnded: false });
    expect(logError).toHaveBeenCalledTimes(1);
    const line = String(logError.mock.calls[0][0]);
    expect(line).toContain('status 502');
    expect(line).not.toContain('sid-current');
    expect(line).not.toContain(STRONG);
  });

  it("a refusal for the API's own account is reported like any failure, the password change stands", async () => {
    const { svc, keycloak } = build();
    keycloak.endPlatformUserSessions.mockRejectedValue(new Error("Refusing to end the sessions of the API's own Keycloak account"));
    await expect(svc.resetManagementUserPasswordByRoot.call(
      Object.assign(svc, { assertManagementRank: jest.fn().mockResolvedValue(undefined) }),
      'root-1', 'u-1', STRONG, false,
    )).resolves.toMatchObject({ sessionsRevoked: false });
    expect(keycloak.resetPlatformUserPasswordWithPolicy).toHaveBeenCalled();
  });

  it('one failure followed by a success counts as revoked', async () => {
    const { svc, keycloak, logError } = build();
    keycloak.endPlatformUserSessions.mockRejectedValueOnce(new Error('blip'));
    await expect(svc.completeForcedPasswordChange('u-1', STRONG)).resolves.toMatchObject({ sessionsRevoked: true });
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledTimes(2);
    expect(logError).not.toHaveBeenCalled();
  });
});

describe('sign out of all devices (SEC-61)', () => {
  it('ends every session, keeping none', async () => {
    const { svc, keycloak } = build();
    keycloak.endPlatformUserSessions.mockResolvedValueOnce({ keptCurrent: false, ended: [] });
    await expect(svc.signOutEverywhere('u-1', 'a@example.test')).resolves.toEqual({ message: 'Signed out of all devices' });
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledWith('u-1', { email: 'a@example.test', keepSessionId: undefined });
  });

  it('answers 503 when Keycloak refuses twice', async () => {
    const { svc, keycloak } = build();
    keycloak.endPlatformUserSessions.mockRejectedValue(new Error('down'));
    await expect(svc.signOutEverywhere('u-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledTimes(2);
  });

  it('the route needs a dashboard session and is audited', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, (AuthController.prototype as any).logoutAll);
    expect(guards).toContain(JwtAuthGuard);
    expect(classifyHttpAudit({ method: 'POST', path: '/api/auth/logout-all', success: true, statusCode: 200 })).toMatchObject({
      event: 'user.sessions.ended',
      severity: 'HIGH',
    });
  });

  it('the controller passes the token session id to the self-service change', async () => {
    const authService = { changePassword: jest.fn().mockResolvedValue({}) };
    const ctrl = new AuthController(authService as any, {} as any, {} as any, {} as any, {} as any);
    await ctrl.changePassword(
      { sub: 'u-1', email: 'a@example.test', sid: 'sid-current' } as any,
      { newPassword: STRONG } as any,
    );
    expect(authService.changePassword).toHaveBeenCalledWith('u-1', 'a@example.test', STRONG, false, 'sid-current', {
      currentPassword: undefined,
      totp: undefined,
    });
  });
});

describe('the phones of the account', () => {
  const phone = (id: string, keycloakUserId = 'u-1') => ({ id, keycloakUserId, sessionId: `sid-${id}` });
  const noPush = { pushToken: null, pushTokenHash: null, pushEnvironment: null };
  const where = (rest: object, userId = 'u-1') => ({ OR: [{ userId }, { keycloakUserId: userId }], revokedAt: null, ...rest });
  const updates = (prisma: any) => prisma.device.updateMany.mock.calls.map(([q]: any[]) => q);
  const retired = { revokedAt: expect.any(Date), ...noPush };

  it('leave the device list and get no more notifications after a password change, a reset and a sign-out everywhere', async () => {
    const { svc, keycloak, prisma } = build();
    jest.spyOn(svc, 'login').mockResolvedValue({ accessToken: 'x' } as any);
    prisma.device.findMany.mockResolvedValue([phone('a')]);
    keycloak.endPlatformUserSessions.mockResolvedValue({ keptCurrent: false, ended: ['browser', 'sid-a'] });
    await svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid-current');
    await svc.resetPassword('t', STRONG);
    await svc.signOutEverywhere('u-1', 'a@example.test');
    const byIds = { sessionId: { in: ['browser', 'sid-a'] } };
    expect(updates(prisma)).toEqual(['u-1', 'kc-1', 'u-1'].map((u) => ({ where: where(byIds, u), data: retired })));
    expect(keycloak.endPlatformOfflineSession).not.toHaveBeenCalled();
  });

  it('a phone that signs in while the sessions are being ended stays: only ended sessions are retired', async () => {
    const { svc, keycloak, prisma } = build();
    prisma.device.findMany.mockResolvedValue([phone('a')]);
    keycloak.endPlatformUserSessions.mockImplementation(async () => {
      expect(prisma.device.findMany).toHaveBeenCalledTimes(1); // read before, never again
      return { keptCurrent: false, ended: ['sid-a'] };
    });
    await svc.signOutEverywhere('u-1');
    expect(prisma.device.findMany).toHaveBeenCalledTimes(1);
    expect(updates(prisma)).toEqual([{ where: where({ sessionId: { in: ['sid-a'] } }), data: retired }]);
  });

  it('a phone under another Keycloak account of the same user is signed out by its own ids', async () => {
    const { svc, keycloak, prisma } = build();
    prisma.device.findMany.mockResolvedValue([phone('a'), phone('b', 'kc-google')]);
    keycloak.endPlatformUserSessions.mockResolvedValue({ keptCurrent: false, ended: ['sid-a'] });
    await svc.signOutEverywhere('u-1');
    expect(keycloak.endPlatformOfflineSession.mock.calls).toEqual([['kc-google', 'sid-b']]);
    expect(updates(prisma)[1]).toEqual({ where: where({ id: 'b', sessionId: 'sid-b' }), data: retired });
  });

  it('one whose session cannot be ended stays listed without its push token, and the caller is told', async () => {
    const { svc, keycloak, prisma } = build();
    prisma.device.findMany.mockResolvedValue([phone('b', 'kc-google'), phone('c', 'kc-google')]);
    keycloak.endPlatformUserSessions.mockResolvedValueOnce({ keptCurrent: false, ended: [] });
    keycloak.endPlatformOfflineSession.mockRejectedValueOnce(new Error('down'));
    // Not an error: the browser that asks is signed out already.
    await expect(svc.signOutEverywhere('u-1')).resolves.toMatchObject({ sessionsRevoked: false, currentSessionEnded: true });
    expect(updates(prisma)).toEqual([
      { where: where({ id: 'b', sessionId: 'sid-b' }), data: noPush },
      { where: where({ id: 'c', sessionId: 'sid-c' }), data: retired },
    ]);
    keycloak.endPlatformOfflineSession.mockRejectedValueOnce(new Error('down'));
    await expect(svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid-current')).resolves.toEqual({
      message: 'Password changed successfully',
      sessionsRevoked: false,
      currentSessionEnded: false,
    });
  });

  it('one whose session cannot be ended does not hide that the asking browser is signed out', async () => {
    const { svc, keycloak, prisma } = build();
    prisma.device.findMany.mockResolvedValue([phone('b', 'kc-google')]);
    keycloak.endPlatformUserSessions.mockResolvedValue({ keptCurrent: false, ended: [] });
    keycloak.endPlatformOfflineSession.mockRejectedValue(new Error('down'));
    const told = { sessionsRevoked: false, currentSessionEnded: true };
    await expect(svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid-current')).resolves.toMatchObject(told);
    await expect(svc.completeForcedPasswordChange('u-1', STRONG)).resolves.toMatchObject(told);
    expect(keycloak.endPlatformUserSessions).toHaveBeenCalledTimes(2); // they did not fail, so nothing is repeated
  });

  it('stay listed when the sessions of the account could not be ended', async () => {
    const { svc, keycloak, prisma } = build();
    prisma.device.findMany.mockResolvedValue([phone('a')]);
    keycloak.endPlatformUserSessions.mockRejectedValue(new Error('down'));
    await expect(svc.signOutEverywhere('u-1', 'a@example.test')).rejects.toThrow();
    await svc.changePassword('u-1', 'a@example.test', STRONG, false, 'sid-current');
    expect(prisma.device.updateMany).not.toHaveBeenCalled();
  });

  it('a database error does not fail the sign-out: the sessions are ended', async () => {
    const { svc, keycloak, prisma } = build();
    prisma.device.findMany.mockRejectedValue(new Error('db'));
    prisma.device.updateMany.mockRejectedValue(new Error('db'));
    keycloak.endPlatformUserSessions.mockResolvedValue({ keptCurrent: false, ended: ['sid-a'] });
    await expect(svc.signOutEverywhere('u-1', 'a@example.test')).resolves.toBeDefined();
  });
});
