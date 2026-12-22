/**
 * PUT /auth/profile no longer writes User.email: an unverified address could take another
 * person's invites (bound to User.email) or a later Google/GitHub sign-in of that address.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import { HttpException } from '@nestjs/common';
import { AuthService } from './auth.service';

const ROW = {
  id: 'u1', firstName: 'A', lastName: 'B', email: 'owner@example.test', avatarUrl: null, githubUsername: null,
  notifySignIn: true, notifySignInNewDevice: false, notifyTeamInvite: true, notifyBrowserPush: false,
  role: 'USER', createdAt: new Date('2026-11-24T00:00:00Z'), toursAutoEnabled: true, toursSeen: [] as string[],
  mfaEnrolledAt: null,
};

function build(provider: 'local' | 'google' = 'local') {
  const keycloak = {
    getPlatformUserSignInMethodsById: jest.fn(async () => ({ authProvider: provider, signOnMethod: provider, hasPasswordAuth: true })),
    getPlatformUserForcePasswordChangeById: jest.fn(async () => false),
  };
  const prisma = {
    user: {
      findUnique: jest.fn(async () => ROW),
      findFirst: jest.fn(async () => null),
      update: jest.fn(async ({ data }: any) => ({ ...ROW, ...data })),
    },
  };
  const svc: AuthService = new (AuthService as any)({ get: () => undefined }, {}, keycloak, prisma, {}, {}, {}, {});
  return { svc, prisma };
}

describe('profile update and the sign-in email', () => {
  it('refuses a different address with 400 EMAIL_CHANGE_NOT_AVAILABLE and writes nothing', async () => {
    const { svc, prisma } = build();
    const err = await svc.updateProfile('u1', { email: 'invited-person@example.test' }).catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(400);
    expect(((err as HttpException).getResponse() as any).code).toBe('EMAIL_CHANGE_NOT_AVAILABLE');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses it with allowIdentityEdit too', async () => {
    const { svc, prisma } = build('google');
    await expect(
      svc.updateProfile('u1', { email: 'other@example.test', allowIdentityEdit: true }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('accepts the unchanged address (any case) sent with other edits, and never writes email', async () => {
    const { svc, prisma } = build();
    const res = await svc.updateProfile('u1', { email: ' Owner@Example.test ', firstName: 'Ada' });
    expect(res.firstName).toBe('Ada');
    const data = (prisma.user.update.mock.calls[0] as any)[0].data;
    expect(data).toEqual({ firstName: 'Ada' });
    expect(data).not.toHaveProperty('email');
  });

  it('other edits still save', async () => {
    const { svc, prisma } = build();
    await svc.updateProfile('u1', { notifySignIn: false });
    expect((prisma.user.update.mock.calls[0] as any)[0].data).toEqual({ notifySignIn: false });
  });
});
