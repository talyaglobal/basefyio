import { Logger } from '@nestjs/common';
import { AuthService } from './auth.service';

/** #383: the management user list pages in Postgres and never fails on Keycloak. */
function build(snapshots: (users: Array<{ id: string }>) => Promise<unknown>) {
  const svc: any = Object.create(AuthService.prototype);
  svc.logger = new Logger('test');
  const rows = Array.from({ length: 3 }, (_, i) => ({
    id: `u${i}`,
    email: `u${i}@x.co`,
    firstName: null,
    lastName: null,
    role: 'USER',
    createdAt: new Date(0),
    _count: { teamMembers: 1 },
  }));
  svc.prisma = {
    user: {
      findMany: jest.fn(async () => rows),
      count: jest.fn(async () => 42),
    },
    loginSecurityState: { findMany: jest.fn(async () => []) },
  };
  svc.keycloak = { getPlatformUserManagementSnapshots: jest.fn(snapshots) };
  return svc;
}

describe('AuthService.listManagementUsersPage (#383)', () => {
  it('pages and searches in Postgres', async () => {
    const svc = build(async (users) => ({ snapshots: users.map(() => null), unavailable: users.length }));
    await svc.listManagementUsersPage({ page: 3, pageSize: 20, q: 'ann_' });
    const args = svc.prisma.user.findMany.mock.calls[0][0];
    expect(args).toMatchObject({ skip: 40, take: 20, orderBy: { createdAt: 'desc' } });
    expect(args.where.OR[0]).toEqual({ email: { contains: 'ann\\_', mode: 'insensitive' } });
    expect(svc.prisma.user.count).toHaveBeenCalledWith({ where: args.where });
  });

  it('marks the rows Keycloak did not answer for instead of failing', async () => {
    const svc = build(async () => ({
      snapshots: [{ isActive: false, authProvider: 'google', signOnMethod: 'google', linkedProviders: ['google'] }, null, null],
      unavailable: 2,
    }));
    const res = await svc.listManagementUsersPage({ page: 1, pageSize: 20 });
    expect(res.total).toBe(42);
    expect(res.signInStateUnavailable).toBe(2);
    expect(res.users[0]).toMatchObject({ isActive: false, signOnMethod: 'google', signInStateUnavailable: false });
    expect(res.users[1]).toMatchObject({ isActive: true, signOnMethod: 'local', signInStateUnavailable: true });
  });

  it('still answers when the Keycloak read throws', async () => {
    const svc = build(async () => {
      throw new Error('boom');
    });
    const res = await svc.listManagementUsersPage({ page: 1, pageSize: 20 });
    expect(res.users).toHaveLength(3);
    expect(res.signInStateUnavailable).toBe(3);
  });
});
