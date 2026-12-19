import { TeamsService } from './teams.service';

/**
 * R4b: deleting a team purges its soft-deleted projects without the project teardown, so the Functions data of
 * those projects is removed first (rows, artefacts, sandbox). Best effort: a failure never blocks the team delete.
 */
function setup(cleanup?: { removeProjectData: jest.Mock }) {
  const order: string[] = [];
  const tx = {
    project: {
      deleteMany: jest.fn(async () => {
        order.push('purge');
        return { count: 2 };
      }),
      count: jest.fn(async (_args?: any) => 0),
    },
    user: { updateMany: jest.fn(async () => ({ count: 0 })) },
    team: { delete: jest.fn(async () => ({})) },
  };
  const prisma = {
    team: { findUnique: jest.fn(async () => ({ id: 't1', name: 'Team', personalForUserId: null })) },
    project: {
      count: jest.fn(async (_args?: any) => 0),
      findMany: jest.fn(async () => [{ id: 'p-trash-1' }, { id: 'p-trash-2' }]),
    },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  if (cleanup) cleanup.removeProjectData.mockImplementation(async (id: string) => void order.push(`cleanup:${id}`));
  const svc = new TeamsService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, cleanup as any);
  jest.spyOn(svc as any, 'assertOwner').mockResolvedValue(undefined);
  return { svc, prisma, tx, order };
}

describe('TeamsService.deleteTeam and Functions data', () => {
  it('removes the Functions data of every trashed project before the purge', async () => {
    const cleanup = { removeProjectData: jest.fn() };
    const { svc, prisma, order } = setup(cleanup);
    await expect(svc.deleteTeam('t1', 'u1')).resolves.toMatchObject({ deleted: true });
    expect(prisma.project.findMany).toHaveBeenCalledWith({ where: { teamId: 't1', status: 'DELETED' }, select: { id: true } });
    expect(order).toEqual(['cleanup:p-trash-1', 'cleanup:p-trash-2', 'purge']);
  });

  it('a cleanup failure does not block the team delete (the orphan sweep retries)', async () => {
    const cleanup = { removeProjectData: jest.fn() };
    const { svc, tx } = setup(cleanup);
    cleanup.removeProjectData.mockRejectedValue(new Error('storage down'));
    await expect(svc.deleteTeam('t1', 'u1')).resolves.toMatchObject({ deleted: true });
    expect(tx.team.delete).toHaveBeenCalled();
  });

  it('without the Functions module the team delete is unchanged', async () => {
    const { svc, prisma, tx } = setup(undefined);
    await expect(svc.deleteTeam('t1', 'u1')).resolves.toMatchObject({ deleted: true });
    expect(prisma.project.findMany).not.toHaveBeenCalled();
    expect(tx.team.delete).toHaveBeenCalled();
  });
});

describe('TeamsService.deleteTeam and reserved compute instances', () => {
  it('refuses while a trashed project has a reserved compute instance: nothing is purged', async () => {
    const { svc, tx } = setup(undefined);
    tx.project.count.mockImplementation(async (args: any) => (args?.where?.dbHost ? 1 : 0));
    await expect(svc.deleteTeam('t1', 'u1')).rejects.toThrow(
      'This team has a project in the trash whose database runs on a compute size reserved for it.',
    );
    expect(tx.project.count).toHaveBeenCalledWith({
      where: { teamId: 't1', status: 'DELETED', dbHost: { startsWith: 'p-', endsWith: '.svc' } },
    });
    expect(tx.project.deleteMany).not.toHaveBeenCalled();
    expect(tx.team.delete).not.toHaveBeenCalled();
  });

  it('review 2, item 3: a refused delete changes nothing, not even the Functions data of the trash', async () => {
    const cleanup = { removeProjectData: jest.fn() };
    const { svc, prisma, tx } = setup(cleanup);
    prisma.project.count.mockImplementation(async (args: any) => (args?.where?.dbHost ? 1 : 0));
    await expect(svc.deleteTeam('t1', 'u1')).rejects.toThrow(
      'This team has a project in the trash whose database runs on a compute size reserved for it.',
    );
    expect(prisma.project.count).toHaveBeenCalledWith({
      where: { teamId: 't1', status: 'DELETED', dbHost: { startsWith: 'p-', endsWith: '.svc' } },
    });
    expect(cleanup.removeProjectData).not.toHaveBeenCalled();
    expect(prisma.project.findMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.project.deleteMany).not.toHaveBeenCalled();
  });

  it('a team whose trash holds only shared-cluster projects is deleted as before', async () => {
    const { svc, tx } = setup(undefined);
    await expect(svc.deleteTeam('t1', 'u1')).resolves.toMatchObject({ deleted: true });
    expect(tx.project.deleteMany).toHaveBeenCalled();
  });
});
