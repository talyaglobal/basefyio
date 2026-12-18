import { BadRequestException } from '@nestjs/common';
import { ProjectAuthConfigService, stripReadOnlyAndMasked } from './project-auth-config.service';
import { ProjectAuthController } from './project-auth.controller';

/**
 * SEC-1218-39: a field the client did not send reaches the service as `undefined`. It means "leave
 * as is" (Prisma skips it too), so it is dropped before the writable-fields check; it used to make
 * that check refuse the whole save (turning a provider off without a client id). Every value that
 * is sent still passes the check, so a nested write stays refused.
 */
function makeService() {
  const row: Record<string, any> = { googleEnabled: true, googleClientId: 'gid', googleClientSecret: 'enc' };
  const prisma: any = {
    projectAuthConfig: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...row, ...data })),
    },
  };
  return { svc: new ProjectAuthConfigService(prisma, { append: jest.fn() } as any), prisma };
}

describe('undefined auth settings are "not sent" (SEC-1218-39)', () => {
  it('stripReadOnlyAndMasked drops undefined values only', () => {
    expect(stripReadOnlyAndMasked({ a: undefined, b: null, c: false, d: '' })).toEqual({ b: null, c: false, d: '' });
  });

  it('update accepts a body with an undefined field and does not write it', async () => {
    const { svc, prisma } = makeService();
    await svc.update('p', { googleEnabled: false, googleClientId: undefined });
    const data = prisma.projectAuthConfig.update.mock.calls[0][0].data;
    expect(data).toEqual({ googleEnabled: false });
    expect('googleClientId' in data).toBe(false);
  });

  it('a nested write is still refused, with or without undefined neighbours', async () => {
    const { svc, prisma } = makeService();
    await expect(
      svc.update('p', { googleClientId: undefined, project: { update: { keycloakRealm: 'master' } } }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('p', { smtpHost: { set: 'x' } })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.projectAuthConfig.update).not.toHaveBeenCalled();
  });

  it('saveProvider with { enabled: false } only turns the provider off', async () => {
    const { svc, prisma } = makeService();
    const ctrl = Object.create(ProjectAuthController.prototype) as any;
    ctrl.projectsService = { findOne: jest.fn(async () => ({ id: 'p', keycloakRealm: 'realm-p' })) };
    ctrl.configService = { get: () => 'https://api.example.com' };
    ctrl.authConfigService = svc;
    ctrl.keycloak = { deleteIdentityProvider: jest.fn(async () => undefined), upsertIdentityProvider: jest.fn() };
    ctrl.activity = { append: jest.fn(async () => undefined) };

    await expect(ctrl.saveProvider('p', 'google', { enabled: false } as any, { sub: 'u1' } as any)).resolves.toMatchObject({
      googleEnabled: false,
    });
    expect(prisma.projectAuthConfig.update.mock.calls[0][0].data).toEqual({ googleEnabled: false });
    expect(ctrl.keycloak.deleteIdentityProvider).toHaveBeenCalledWith('realm-p', 'google');
    expect(ctrl.keycloak.upsertIdentityProvider).not.toHaveBeenCalled();
  });
});
