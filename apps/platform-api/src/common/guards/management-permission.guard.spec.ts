import { ManagementPermissionGuard } from './management-permission.guard';

function check(o: { required?: string; sub?: string; role?: string | null; permission?: Record<string, unknown> | null }) {
  const prisma: any = {
    user: { findUnique: jest.fn(async () => (o.role ? { role: o.role } : null)) },
    rolePermission: { findUnique: jest.fn(async () => o.permission ?? null) },
  };
  const guard = new ManagementPermissionGuard({ getAllAndOverride: () => o.required } as any, prisma);
  const context: any = {
    getHandler: () => null, getClass: () => null,
    switchToHttp: () => ({ getRequest: () => ({ user: o.sub ? { sub: o.sub } : undefined }) }),
  };
  return guard.canActivate(context);
}

describe('ManagementPermissionGuard', () => {
  const required = 'canManageUsers';
  it('refuses everyone on a route that names no permission', async () => {
    await expect(check({ sub: 'u', role: 'USER' })).rejects.toMatchObject({ status: 403 });
    await expect(check({ sub: 'u', role: 'ROOT' })).rejects.toMatchObject({ status: 403 });
  });
  it('lets ROOT and a role with exactly this permission through', async () => {
    await expect(check({ required, sub: 'u', role: 'ROOT' })).resolves.toBe(true);
    await expect(check({ required, sub: 'u', role: 'ADMIN', permission: { canManageUsers: true } })).resolves.toBe(true);
  });
  it.each([
    ['no user on the request', { required }],
    ['a user that no longer exists', { required, sub: 'u', role: null }],
    ['a role without a permission row', { required, sub: 'u', role: 'USER' }],
    ['another permission only', { required, sub: 'u', role: 'ADMIN', permission: { canManageTeams: true, canManageUsers: false } }],
    ['a truthy value that is not true', { required, sub: 'u', role: 'ADMIN', permission: { canManageUsers: 'yes' } }],
  ])('refuses %s', async (_n, o) => {
    await expect(check(o as any)).rejects.toMatchObject({ status: 403 });
  });
});
