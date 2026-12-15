/**
 * Dashboard sign-in while the master realm's admin circuit is not closed: the optional admin
 * lookups (account pre-check, forced-password-change flag) are skipped, the sign-in itself goes on,
 * and an unknown forced-password-change flag is left out of the answer instead of sent as false.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import { Logger } from '@nestjs/common';
import { of } from 'rxjs';
import { AuthService } from './auth.service';
import { PlatformMfaService } from './platform-mfa.service';
import { keycloakBreaker, resetKeycloakResilienceForTests } from '../../common/auth/keycloak-resilience';

const payload = Buffer.from(JSON.stringify({ sub: 'u1' })).toString('base64url');
const TOKENS = { access_token: `h.${payload}.s`, refresh_token: 'r1', id_token: 'i1', expires_in: 300, token_type: 'Bearer' };
const config = {
  get: (k: string) => ({ 'keycloak.url': 'http://kc', 'keycloak.adminClientId': 'admin-cli' } as Record<string, string>)[k],
};

function build(force: () => Promise<boolean>) {
  const prisma = {
    user: {
      findUnique: jest.fn(async (args: any) =>
        args.select ? { id: 'u1', mfaEnrolledAt: null, teamMembers: [] } : { id: 'u1', email: args.where.email, firstName: 'A', lastName: 'B', notifySignIn: false, notifySignInNewDevice: false, lastLoginFingerprint: null },
      ),
      update: jest.fn(async () => ({})),
    },
    loginSecurityState: {
      upsert: jest.fn(async () => ({ consecutiveFailed: 0, lockedUntil: null })),
      update: jest.fn(async () => ({})),
      findUnique: jest.fn(async () => ({ failedAttempts: 0, consecutiveFailed: 0 })),
    },
  };
  const keycloak = {
    getPlatformUserEnabledById: jest.fn(async () => true),
    getPlatformUserSignInMethodsById: jest.fn(async () => ({ authProvider: 'local', signOnMethod: 'local', linkedProviders: [], hasPasswordAuth: true })),
    getPlatformUserForcePasswordChangeById: jest.fn(force),
    getUserCredentials: jest.fn(async () => []),
    setUserRequiredAction: jest.fn(async () => undefined),
  };
  const http = { post: jest.fn(() => of({ data: TOKENS })) };
  const email = { sendSignInNotification: jest.fn(() => Promise.resolve()) };
  const mfa = new PlatformMfaService(config as any, http as any, keycloak as any, prisma as any, email as any);
  const svc: AuthService = new (AuthService as any)(config, http, keycloak, prisma, email, {}, {}, {}, mfa);
  return { svc, keycloak, http };
}

describe('AuthService.login and the master admin circuit', () => {
  beforeEach(() => {
    resetKeycloakResilienceForTests();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    resetKeycloakResilienceForTests();
  });

  it('skips the pre-check and the flag lookup while the admin circuit is open; the sign-in still succeeds', async () => {
    for (let i = 0; i < 5; i++) keycloakBreaker('admin', 'master').acquire().failure();
    expect(keycloakBreaker('admin', 'master').state).toBe('open');
    const { svc, keycloak, http } = build(async () => true);

    const result = await svc.login('user@example.com', 'pw');

    expect(keycloak.getPlatformUserEnabledById).not.toHaveBeenCalled();
    expect(keycloak.getPlatformUserSignInMethodsById).not.toHaveBeenCalled();
    expect(keycloak.getPlatformUserForcePasswordChangeById).not.toHaveBeenCalled();
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ accessToken: TOKENS.access_token, refreshToken: 'r1' });
    expect(result).not.toHaveProperty('forcePasswordChange');
  });

  it('a failed flag lookup leaves the flag out (unknown), never false', async () => {
    const { svc } = build(async () => {
      throw new Error('lookup failed');
    });
    expect(await svc.login('user@example.com', 'pw')).not.toHaveProperty('forcePasswordChange');
  });

  it('a working lookup answers exactly as before', async () => {
    expect(await build(async () => true).svc.login('user@example.com', 'pw')).toMatchObject({ forcePasswordChange: true });
    expect(await build(async () => false).svc.login('user@example.com', 'pw')).toMatchObject({ forcePasswordChange: false });
  });
});
