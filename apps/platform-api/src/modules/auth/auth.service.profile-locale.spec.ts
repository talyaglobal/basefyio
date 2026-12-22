/** The interface language (User.locale) is saved by PUT /auth/profile and returned by both profile routes. */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import { AuthService } from './auth.service';

const ROW = {
  id: 'u1', firstName: 'A', lastName: 'B', email: 'owner@example.test', avatarUrl: null, githubUsername: null,
  notifySignIn: true, notifySignInNewDevice: false, notifyTeamInvite: true, notifyBrowserPush: false,
  role: 'USER', createdAt: new Date('2026-11-24T00:00:00Z'), toursAutoEnabled: true, toursSeen: [] as string[],
  mfaEnrolledAt: null,
};

function build(stored: string | null = null) {
  const keycloak = {
    getPlatformUserSignInMethodsById: jest.fn(async () => ({ authProvider: 'local', signOnMethod: 'local', hasPasswordAuth: true })),
    getPlatformUserForcePasswordChangeById: jest.fn(async () => false),
  };
  const row = { ...ROW, locale: stored };
  const prisma = {
    user: {
      findUnique: jest.fn(async () => row),
      findFirst: jest.fn(async () => null),
      update: jest.fn(async ({ data }: any) => ({ ...row, ...data })),
    },
  };
  const svc: AuthService = new (AuthService as any)({ get: () => undefined }, {}, keycloak, prisma, {}, {}, {}, {});
  return { svc, prisma };
}

describe('profile language', () => {
  it('saves the language and returns it', async () => {
    const { svc, prisma } = build();
    const res = await svc.updateProfile('u1', { locale: 'pt-BR' });
    expect((prisma.user.update.mock.calls[0] as any)[0].data).toEqual({ locale: 'pt-BR' });
    expect(res.locale).toBe('pt-BR');
  });

  it('null clears the choice', async () => {
    const { svc, prisma } = build('tr');
    const res = await svc.updateProfile('u1', { locale: null });
    expect((prisma.user.update.mock.calls[0] as any)[0].data).toEqual({ locale: null });
    expect(res.locale).toBeNull();
  });

  it('other edits leave it alone and still return it', async () => {
    const { svc, prisma } = build('tr');
    const res = await svc.updateProfile('u1', { firstName: 'Ada' });
    expect((prisma.user.update.mock.calls[0] as any)[0].data).toEqual({ firstName: 'Ada' });
    expect(res.locale).toBe('tr');
  });

  it('GET /auth/profile returns it, null without a choice', async () => {
    expect((await build('ja').svc.getProfile('u1')).locale).toBe('ja');
    expect((await build().svc.getProfile('u1')).locale).toBeNull();
  });
});
