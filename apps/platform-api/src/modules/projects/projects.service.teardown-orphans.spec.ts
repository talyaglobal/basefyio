import { ProjectsService } from './projects.service';

/**
 * The project row is the only record of which database a project owns. When removing the database
 * fails, the row must stay (in the trash, for the hourly purge) instead of being deleted, which would
 * leave an orphan database nobody can find.
 */
function build(opts: { dropFails?: boolean } = {}) {
  const project = {
    id: 'p1',
    name: 'Shop',
    slug: 'shop',
    teamId: 't1',
    status: 'DELETED',
    deletedAt: new Date(0),
    keycloakRealm: 'bf-shop',
    dbName: 'db_shop',
    dbUser: 'u_shop',
    dbReadonlyUser: null,
  };
  const prisma = {
    projectActivityLog: { findFirst: jest.fn().mockResolvedValue(null) },
    project: {
      findUnique: jest.fn().mockResolvedValue(project),
      findMany: jest.fn().mockResolvedValue([project]),
      update: jest.fn().mockResolvedValue(project),
      delete: jest.fn().mockResolvedValue(project),
    },
    team: { findUnique: jest.fn().mockResolvedValue({ name: 'Team' }) },
    projectDeletionRecord: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(),
  };
  const cleanup = { removeProjectData: jest.fn().mockResolvedValue({}) };
  const keycloak = { deleteRealm: jest.fn().mockResolvedValue(undefined) };
  const pgbouncer = { regenerateConfig: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const unused = {} as any;
  const svc = new ProjectsService(
    prisma as any, keycloak as any, config as any, pgbouncer as any,
    unused, unused, unused, unused, unused, unused, unused, unused, unused,
    undefined, undefined, undefined, cleanup as any,
  );
  for (const m of ['dropExtraRolesQuietly', 'dropDatabaseUser', 'dropReadonlyRoleQuietly']) {
    jest.spyOn(svc as any, m).mockResolvedValue(undefined);
  }
  const drop = jest
    .spyOn(svc as any, 'dropDatabase')
    .mockImplementation(async () => {
      if (opts.dropFails) throw new Error('connection refused');
    });
  const dropUser = (svc as any).dropDatabaseUser as jest.Mock;
  jest.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
  jest.spyOn((svc as any).logger, 'log').mockImplementation(() => undefined);
  return { svc, prisma, project, drop, dropUser };
}

describe('ProjectsService teardown: a failed database removal keeps the project row', () => {
  it('permanent teardown rejects and keeps the row (the hourly purge retries)', async () => {
    const { svc, prisma, project, dropUser } = build({ dropFails: true });
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow(/could not remove database "db_shop".*connection refused/);
    expect(prisma.project.delete).not.toHaveBeenCalled();
    expect(prisma.projectDeletionRecord.create).not.toHaveBeenCalled();
    expect(dropUser).not.toHaveBeenCalled();
  });

  it('the trash purge keeps the row and carries on', async () => {
    const { svc, prisma } = build({ dropFails: true });
    await (svc as any).purgeDeletedProjectsPastRetention();
    expect(prisma.project.delete).not.toHaveBeenCalled();
  });

  it('force delete marks the project DELETED first and keeps the row when the removal fails', async () => {
    const { svc, prisma } = build({ dropFails: true });
    await expect(svc.forceDelete('p1')).rejects.toThrow(/could not remove database/);
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: expect.objectContaining({ status: 'DELETED' }) });
    expect(prisma.project.delete).not.toHaveBeenCalled();
  });

  it('a database that is already gone does not block deletion on any path', async () => {
    // dropDatabase is IF EXISTS: a missing database resolves.
    const a = build();
    await (a.svc as any).performPermanentTeardown(a.project, 'u1');
    expect(a.prisma.project.delete).toHaveBeenCalledTimes(1);
    const b = build();
    await (b.svc as any).purgeDeletedProjectsPastRetention();
    expect(b.prisma.project.delete).toHaveBeenCalledTimes(1);
    const c = build();
    await c.svc.forceDelete('p1');
    expect(c.prisma.project.delete).toHaveBeenCalledTimes(1);
  });
});
