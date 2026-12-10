import { ForbiddenException } from '@nestjs/common';
import { ProjectAuthController } from './project-auth.controller';
import { ProjectsService } from './projects.service';

function controller(role: 'OWNER' | 'ADMIN' | 'MEMBER') {
  const projects = Object.create(ProjectsService.prototype) as any;
  projects.prisma = { teamMember: { findUnique: jest.fn().mockResolvedValue({ role }) } };
  projects.findOne = jest.fn().mockResolvedValue({ id: 'p1', teamId: 't1' });
  const usersTable = {
    status: jest.fn().mockResolvedValue({ enabled: true }),
    setEnabled: jest.fn().mockResolvedValue({ enabled: true }),
    backfill: jest.fn().mockResolvedValue({ rows: 0 }),
  };
  const sut = new ProjectAuthController(
    projects, {} as any, {} as any, {} as any, {} as any, {} as any, undefined, usersTable as any,
  );
  return { sut, usersTable };
}

describe('auth.users table: who may change it', () => {
  const user = { sub: 'u1' } as any;

  it('refuses a plain member', async () => {
    const { sut, usersTable } = controller('MEMBER');
    await expect(sut.setUsersTable('p1', { enabled: true }, user)).rejects.toThrow(ForbiddenException);
    await expect(sut.backfillUsersTable('p1', user)).rejects.toThrow(ForbiddenException);
    expect(usersTable.setEnabled).not.toHaveBeenCalled();
    expect(usersTable.backfill).not.toHaveBeenCalled();
  });

  it.each(['OWNER', 'ADMIN'] as const)('lets an %s change it', async (role) => {
    const { sut, usersTable } = controller(role);
    await sut.setUsersTable('p1', { enabled: true }, user);
    await sut.backfillUsersTable('p1', user);
    expect(usersTable.setEnabled).toHaveBeenCalledWith('p1', true);
    expect(usersTable.backfill).toHaveBeenCalledWith('p1');
  });

  it('keeps a service key request working', async () => {
    const { sut, usersTable } = controller('MEMBER');
    await sut.setUsersTable('p1', { enabled: false });
    expect(usersTable.setEnabled).toHaveBeenCalledWith('p1', false);
  });

  it('lets a member still read the status', async () => {
    const { sut } = controller('MEMBER');
    await expect(sut.getUsersTable('p1', user)).resolves.toEqual({ enabled: true });
  });
});
