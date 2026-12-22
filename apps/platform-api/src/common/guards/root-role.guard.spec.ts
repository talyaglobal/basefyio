import { ForbiddenException } from '@nestjs/common';
import { RootRoleGuard } from './root-role.guard';

describe('RootRoleGuard', () => {
  const findUnique = jest.fn();
  const guard = new RootRoleGuard({ user: { findUnique } } as any);
  const ctx = (user?: unknown) => ({ switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as any;
  beforeEach(() => findUnique.mockReset());

  it('lets a ROOT user through, on the role stored in the database', async () => {
    findUnique.mockResolvedValue({ role: 'ROOT' });
    await expect(guard.canActivate(ctx({ sub: 'u1' }))).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledWith({ where: { id: 'u1' }, select: { role: true } });
  });

  it('ignores a role claimed by the token', async () => {
    findUnique.mockResolvedValue({ role: 'USER' });
    await expect(guard.canActivate(ctx({ sub: 'u1', role: 'ROOT', realm_access: { roles: ['ROOT'] } }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses an unknown user, and a request without one before reading the database', async () => {
    findUnique.mockResolvedValue(null);
    await expect(guard.canActivate(ctx({ sub: 'gone' }))).rejects.toBeInstanceOf(ForbiddenException);
    findUnique.mockClear();
    await expect(guard.canActivate(ctx())).rejects.toBeInstanceOf(ForbiddenException);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('does not open when the database fails', async () => {
    findUnique.mockRejectedValue(new Error('db down'));
    await expect(guard.canActivate(ctx({ sub: 'u1' }))).rejects.toThrow('db down');
  });
});
