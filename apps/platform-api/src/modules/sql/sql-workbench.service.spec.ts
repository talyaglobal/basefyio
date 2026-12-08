import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SqlWorkbenchService, SQL_HISTORY_LIMIT, SQL_SAVED_QUERIES_MAX } from './sql-workbench.service';

function harness() {
  const prisma = {
    project: { findFirst: jest.fn().mockResolvedValue({ id: 'p1', teamId: 't1' }) },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
    sqlAuditLog: { findMany: jest.fn().mockResolvedValue([]) },
    sqlSavedQuery: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ id: 's1', projectId: 'p1' }),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockImplementation(async ({ data }) => ({ id: 's1', ...data })),
      update: jest.fn().mockImplementation(async ({ data }) => ({ id: 's1', ...data })),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  return { svc: new SqlWorkbenchService(prisma as any), prisma };
}

describe('SqlWorkbenchService.history', () => {
  it("returns only the caller's own runs on this project, newest first", async () => {
    const { svc, prisma } = harness();
    await svc.history('p1', 'u1');
    const arg = prisma.sqlAuditLog.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ projectId: 'p1', userId: 'u1' });
    expect(arg.orderBy).toEqual({ createdAt: 'desc' });
    expect(arg.take).toBe(SQL_HISTORY_LIMIT);
  });

  it('is a 404 for someone outside the team', async () => {
    const { svc, prisma } = harness();
    prisma.teamMember.findUnique.mockResolvedValueOnce(null);
    await expect(svc.history('p1', 'x')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.sqlAuditLog.findMany).not.toHaveBeenCalled();
  });
});

describe('SqlWorkbenchService saved queries', () => {
  it('saves a query for the project, with a trimmed name and its author', async () => {
    const { svc, prisma } = harness();
    await svc.createSaved('p1', 'u1', '  Active users  ', 'SELECT 1');
    expect(prisma.sqlSavedQuery.create).toHaveBeenCalledWith({
      data: { projectId: 'p1', createdBy: 'u1', name: 'Active users', query: 'SELECT 1' },
    });
  });

  it('refuses a blank name or blank SQL', async () => {
    const { svc } = harness();
    await expect(svc.createSaved('p1', 'u1', '   ', 'SELECT 1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.createSaved('p1', 'u1', 'x', '  ')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stops at the per-project limit', async () => {
    const { svc, prisma } = harness();
    prisma.sqlSavedQuery.count.mockResolvedValueOnce(SQL_SAVED_QUERIES_MAX);
    await expect(svc.createSaved('p1', 'u1', 'x', 'SELECT 1')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.sqlSavedQuery.create).not.toHaveBeenCalled();
  });

  it('lists only this project', async () => {
    const { svc, prisma } = harness();
    await svc.listSaved('p1', 'u1');
    expect(prisma.sqlSavedQuery.findMany.mock.calls[0][0].where).toEqual({ projectId: 'p1' });
  });

  it('will not update or delete a saved query of another project', async () => {
    const { svc, prisma } = harness();
    prisma.sqlSavedQuery.findFirst.mockResolvedValue(null);
    await expect(svc.updateSaved('p1', 'u1', 's9', 'n', 'SELECT 1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.deleteSaved('p1', 'u1', 's9')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.sqlSavedQuery.findFirst).toHaveBeenCalledWith({ where: { id: 's9', projectId: 'p1' } });
    expect(prisma.sqlSavedQuery.update).not.toHaveBeenCalled();
    expect(prisma.sqlSavedQuery.delete).not.toHaveBeenCalled();
  });

  it('updates and deletes within the project', async () => {
    const { svc, prisma } = harness();
    await svc.updateSaved('p1', 'u1', 's1', 'New', 'SELECT 2');
    expect(prisma.sqlSavedQuery.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { name: 'New', query: 'SELECT 2' } });
    await expect(svc.deleteSaved('p1', 'u1', 's1')).resolves.toEqual({ deleted: true });
  });

  it('refuses a non-member before reading anything', async () => {
    const { svc, prisma } = harness();
    prisma.teamMember.findUnique.mockResolvedValue(null);
    await expect(svc.listSaved('p1', 'x')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.createSaved('p1', 'x', 'n', 'SELECT 1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.sqlSavedQuery.findMany).not.toHaveBeenCalled();
    expect(prisma.sqlSavedQuery.create).not.toHaveBeenCalled();
  });
});
