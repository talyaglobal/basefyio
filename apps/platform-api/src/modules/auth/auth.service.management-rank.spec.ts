import { ForbiddenException, Logger } from '@nestjs/common';
import { AuthService } from './auth.service';

/**
 * Security audit 2026-12-08 (auth.management.canmanageusers-root-escalation): a delegated
 * manager (ADMIN with canManageUsers) could promote itself to ROOT and act on ROOT accounts.
 * Only ROOT may grant ROOT or act on a ROOT account; nobody below ROOT changes their own role.
 */
const USERS: Record<string, { id: string; email: string; role: 'USER' | 'ADMIN' | 'ROOT' }> = {
  root: { id: 'root', email: 'root@x.test', role: 'ROOT' },
  root2: { id: 'root2', email: 'root2@x.test', role: 'ROOT' },
  admin: { id: 'admin', email: 'admin@x.test', role: 'ADMIN' },
  admin2: { id: 'admin2', email: 'admin2@x.test', role: 'ADMIN' },
  user: { id: 'user', email: 'user@x.test', role: 'USER' },
};

function build() {
  const svc: any = Object.create(AuthService.prototype);
  svc.logger = new Logger('test');
  svc.prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: any) => USERS[where.id] ?? null),
      update: jest.fn(async ({ where, data }: any) => ({ ...USERS[where.id], ...data })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    loginSecurityState: { updateMany: jest.fn(async () => ({ count: 1 })) },
    device: { findMany: jest.fn(async () => []), updateMany: jest.fn(async () => ({ count: 0 })) },
  };
  svc.keycloak = {
    setPlatformUserEnabledById: jest.fn(async () => undefined),
    endPlatformUserSessions: jest.fn(async () => ({ keptCurrent: false, ended: [] })),
    endPlatformOfflineSession: jest.fn(async () => true),
    setPlatformUserAuthProviderOverrideById: jest.fn(async () => undefined),
    getPlatformUserSignInMethodsById: jest.fn(async () => ({ signOnMethod: 'local' })),
    resetPlatformUserPasswordWithPolicy: jest.fn(async () => undefined),
    clearBruteForceLock: jest.fn(async () => undefined),
  };
  svc.ensureStrongPassword = jest.fn();
  return svc;
}

describe('AuthService management actions respect rank', () => {
  it('refuses an ADMIN promoting itself to ROOT', async () => {
    const svc = build();
    await expect(svc.updateUserRoleByRoot('admin', 'admin', 'ROOT')).rejects.toBeInstanceOf(ForbiddenException);
    expect(svc.prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses an ADMIN granting ROOT to someone else', async () => {
    const svc = build();
    await expect(svc.updateUserRoleByRoot('admin', 'user', 'ROOT')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses an ADMIN demoting a ROOT', async () => {
    const svc = build();
    await expect(svc.updateUserRoleByRoot('admin', 'root', 'USER')).rejects.toBeInstanceOf(ForbiddenException);
    expect(svc.prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses an ADMIN changing its own role at all', async () => {
    const svc = build();
    await expect(svc.updateUserRoleByRoot('admin', 'admin', 'USER')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses an ADMIN deactivating, resetting the password of, unlocking or re-routing a ROOT', async () => {
    const svc = build();
    await expect(svc.setManagementUserActiveByRoot('admin', 'root', false)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.resetManagementUserPasswordByRoot('admin', 'root', 'Str0ng!Passw0rd', false),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.unlockManagementUserAccount('root', 'admin')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.setManagementUserSignInMethodByRoot('root', 'google', 'admin')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(svc.keycloak.setPlatformUserEnabledById).not.toHaveBeenCalled();
    expect(svc.keycloak.resetPlatformUserPasswordWithPolicy).not.toHaveBeenCalled();
    expect(svc.keycloak.setPlatformUserAuthProviderOverrideById).not.toHaveBeenCalled();
    expect(svc.keycloak.clearBruteForceLock).not.toHaveBeenCalled();
  });

  // Legitimate paths
  it('lets an ADMIN manage a USER (role, active, password, unlock, sign-in method)', async () => {
    const svc = build();
    await expect(svc.updateUserRoleByRoot('admin', 'user', 'ADMIN')).resolves.toMatchObject({ role: 'ADMIN' });
    await expect(svc.setManagementUserActiveByRoot('admin', 'user', false)).resolves.toMatchObject({ isActive: false });
    await expect(
      svc.resetManagementUserPasswordByRoot('admin', 'user', 'Str0ng!Passw0rd', false),
    ).resolves.toBeDefined();
    await expect(svc.unlockManagementUserAccount('user', 'admin')).resolves.toEqual({ unlocked: true });
    await expect(svc.setManagementUserSignInMethodByRoot('user', 'google', 'admin')).resolves.toMatchObject({
      authProvider: 'google',
    });
  });

  it('lets an ADMIN manage another ADMIN, but not raise it to ROOT', async () => {
    const svc = build();
    await expect(svc.updateUserRoleByRoot('admin', 'admin2', 'USER')).resolves.toMatchObject({ role: 'USER' });
    await expect(svc.updateUserRoleByRoot('admin', 'admin2', 'ROOT')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets a ROOT grant and remove ROOT on others and act on another ROOT', async () => {
    const svc = build();
    await expect(svc.updateUserRoleByRoot('root', 'admin', 'ROOT')).resolves.toMatchObject({ role: 'ROOT' });
    await expect(svc.updateUserRoleByRoot('root', 'root2', 'ADMIN')).resolves.toMatchObject({ role: 'ADMIN' });
    await expect(svc.setManagementUserActiveByRoot('root', 'root2', false)).resolves.toMatchObject({
      isActive: false,
    });
  });
});

describe('Deactivating an account stops its API tokens (audit 2026-12-21)', () => {
  it('records disabledAt before disabling in Keycloak and ends the sessions', async () => {
    const svc = build();
    await svc.setManagementUserActiveByRoot('root', 'user', false);
    expect(svc.prisma.user.update).toHaveBeenCalledWith({ where: { id: 'user' }, data: { disabledAt: expect.any(Date) } });
    expect(svc.prisma.user.update.mock.invocationCallOrder[0]).toBeLessThan(
      svc.keycloak.setPlatformUserEnabledById.mock.invocationCallOrder[0],
    );
    expect(svc.keycloak.endPlatformUserSessions).toHaveBeenCalledWith('user', { email: 'user@x.test' });
  });

  it('keeps the account refused when the Keycloak call fails', async () => {
    const svc = build();
    svc.keycloak.setPlatformUserEnabledById.mockRejectedValueOnce(new Error('keycloak down'));
    await expect(svc.setManagementUserActiveByRoot('root', 'user', false)).rejects.toThrow('keycloak down');
    expect(svc.prisma.user.update).toHaveBeenCalledWith({ where: { id: 'user' }, data: { disabledAt: expect.any(Date) } });
  });

  it('deactivation signs every phone out also when ending the sessions of the account fails', async () => {
    const svc = build();
    svc.prisma.device.findMany.mockResolvedValue([{ id: 'd1', keycloakUserId: 'user', sessionId: 's1' }]);
    svc.keycloak.endPlatformUserSessions.mockRejectedValueOnce(new Error('no sessions'));
    await svc.setManagementUserActiveByRoot('root', 'user', false);
    expect(svc.keycloak.endPlatformOfflineSession).toHaveBeenCalledWith('user', 's1');
    expect(svc.prisma.device.updateMany.mock.calls).toEqual([
      [{ where: expect.objectContaining({ id: 'd1', sessionId: 's1' }), data: expect.objectContaining({ revokedAt: expect.any(Date), pushToken: null }) }],
    ]);
  });

  it('clears disabledAt only after Keycloak enabled the account again; a session-end failure does not fail the deactivation', async () => {
    const svc = build();
    svc.keycloak.endPlatformUserSessions.mockRejectedValueOnce(new Error('no sessions'));
    await expect(svc.setManagementUserActiveByRoot('root', 'user', false)).resolves.toMatchObject({ isActive: false });
    svc.prisma.user.update.mockClear();
    await svc.setManagementUserActiveByRoot('root', 'user', true);
    expect(svc.prisma.user.update).toHaveBeenCalledWith({ where: { id: 'user' }, data: { disabledAt: null } });
    expect(svc.prisma.user.update.mock.invocationCallOrder[0]).toBeGreaterThan(
      svc.keycloak.setPlatformUserEnabledById.mock.invocationCallOrder.at(-1),
    );
  });
});
