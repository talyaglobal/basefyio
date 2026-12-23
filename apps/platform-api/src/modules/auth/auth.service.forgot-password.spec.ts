/** #311: "forgot password" on a Google/GitHub account sent nothing at all. */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import { createHash } from 'crypto';
import { AuthService } from './auth.service';

function build(signOnMethod: 'local' | 'google' | 'github') {
  const keycloak = {
    findPlatformUserByEmail: jest.fn().mockResolvedValue({ id: 'k1', email: 'a@example.test' }),
    getPlatformUserSignInMethodsById: jest.fn().mockResolvedValue({ signOnMethod, authProvider: signOnMethod }),
  };
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ firstName: 'Ana', lastName: 'B', email: 'a@example.test' }) },
    passwordResetToken: { updateMany: jest.fn().mockResolvedValue({}), create: jest.fn().mockResolvedValue({}) },
  };
  const email = {
    sendSocialAccountResetNotice: jest.fn().mockResolvedValue({ data: { id: 'm1' } }),
    sendPasswordResetLink: jest.fn().mockResolvedValue({ data: { id: 'm2' } }),
  };
  const svc: AuthService = new (AuthService as any)({ get: () => undefined }, {}, keycloak, prisma, email, {}, {}, {});
  return { svc, email, prisma };
}

describe('AuthService.forgotPassword', () => {
  it('a GitHub account gets a sign-in notice, no reset token, and the same generic answer', async () => {
    const { svc, email, prisma } = build('github');
    const res = await svc.forgotPassword('A@example.test');
    expect(res.message).toBe('If that email exists, a reset link has been sent.');
    expect(email.sendSocialAccountResetNotice).toHaveBeenCalledWith('a@example.test', expect.any(String), 'github', { userLocale: null });
    expect(email.sendPasswordResetLink).not.toHaveBeenCalled();
    expect(prisma.passwordResetToken.create).not.toHaveBeenCalled();
  });

  it('a password account still gets the reset link', async () => {
    const { svc, email, prisma } = build('local');
    await svc.forgotPassword('a@example.test');
    expect(email.sendPasswordResetLink).toHaveBeenCalled();
    // The mail carries the token, the table only its digest.
    const mailed = email.sendPasswordResetLink.mock.calls[0][2];
    const stored = prisma.passwordResetToken.create.mock.calls[0][0].data.token;
    expect(mailed).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).toBe('sha256:' + createHash('sha256').update(mailed).digest('hex'));
    expect(email.sendSocialAccountResetNotice).not.toHaveBeenCalled();
  });

  it('a failing notice never changes the answer', async () => {
    const { svc, email } = build('google');
    email.sendSocialAccountResetNotice.mockRejectedValueOnce(new Error('mail down'));
    await expect(svc.forgotPassword('a@example.test')).resolves.toMatchObject({
      message: 'If that email exists, a reset link has been sent.',
    });
  });
});
