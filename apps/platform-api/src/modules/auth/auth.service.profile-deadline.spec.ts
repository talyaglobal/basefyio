/** #338: GET /auth/profile waited ~20 s on a slow identity server; it is now bounded. */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import { AuthService, PROFILE_IDENTITY_DEADLINE_MS, withDeadline } from './auth.service';

const ROW = {
  id: 'u1', firstName: 'A', lastName: 'B', email: 'a@example.test', avatarUrl: null, githubUsername: null,
  notifySignIn: true, notifySignInNewDevice: false, notifyTeamInvite: true, notifyBrowserPush: false,
  role: 'USER', createdAt: new Date('2026-11-24T00:00:00Z'), toursAutoEnabled: true, toursSeen: [] as string[],
};

describe('getProfile with a slow identity server', () => {
  afterEach(() => jest.useRealTimers());

  it('answers with the defaults once the deadline passes', async () => {
    jest.useFakeTimers();
    const never = () => new Promise<never>(() => undefined);
    const keycloak = {
      getPlatformUserSignInMethodsById: jest.fn(never),
      getPlatformUserForcePasswordChangeById: jest.fn(never),
    };
    const prisma = { user: { findUnique: jest.fn(async () => ROW) } };
    const svc: AuthService = new (AuthService as any)({ get: () => undefined }, {}, keycloak, prisma, {}, {}, {}, {});
    const pending = svc.getProfile('u1');
    await jest.advanceTimersByTimeAsync(PROFILE_IDENTITY_DEADLINE_MS + 1);
    const profile = await pending;
    expect(profile).toMatchObject({ id: 'u1', authProvider: 'local', signOnMethod: 'local', forcePasswordChange: false });
    // Both lookups were started together, not one after the other.
    expect(keycloak.getPlatformUserSignInMethodsById).toHaveBeenCalled();
    expect(keycloak.getPlatformUserForcePasswordChangeById).toHaveBeenCalled();
  });

  it('keeps the answer when the identity server is in time', async () => {
    const keycloak = {
      getPlatformUserSignInMethodsById: jest.fn(async () => ({ authProvider: 'github', signOnMethod: 'github' })),
      getPlatformUserForcePasswordChangeById: jest.fn(async () => true),
    };
    const prisma = { user: { findUnique: jest.fn(async () => ROW) } };
    const svc: AuthService = new (AuthService as any)({ get: () => undefined }, {}, keycloak, prisma, {}, {}, {}, {});
    expect(await svc.getProfile('u1')).toMatchObject({ authProvider: 'github', forcePasswordChange: true });
  });

  it('withDeadline passes a fast value and rejects a slow one', async () => {
    await expect(withDeadline(Promise.resolve(1), 50)).resolves.toBe(1);
    await expect(withDeadline(new Promise(() => undefined), 10)).rejects.toThrow(/no answer within 10 ms/);
  });
});
