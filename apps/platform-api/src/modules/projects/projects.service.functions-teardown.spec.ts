import { ProjectsService } from './projects.service';

/**
 * Functions rows (secrets, functions, versions) have no foreign key to the project and their
 * artefacts sit in a platform bucket, so every path that deletes a project row must remove them
 * first through EdgeFunctionsCleanupService (T4, T10).
 */
function build(opts: { cleanupFails?: boolean } = {}) {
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
  const order: string[] = [];
  const prisma = {
    projectActivityLog: { findFirst: jest.fn().mockResolvedValue(null) },
    project: {
      findUnique: jest.fn().mockResolvedValue(project),
      findMany: jest.fn().mockResolvedValue([project]),
      update: jest.fn().mockResolvedValue(project),
      delete: jest.fn(async () => {
        order.push('project.delete');
        return project;
      }),
    },
    team: { findUnique: jest.fn().mockResolvedValue({ name: 'Team' }) },
    projectDeletionRecord: { create: jest.fn().mockResolvedValue({}) },
  };
  const cleanup = {
    removeProjectData: jest.fn(async () => {
      order.push('functions.cleanup');
      if (opts.cleanupFails) throw new Error('minio down');
      return { secrets: 1, versions: 1, functions: 1, objects: 1 };
    }),
  };
  const keycloak = { deleteRealm: jest.fn().mockResolvedValue(undefined) };
  const pgbouncer = { regenerateConfig: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const unused = {} as any;
  const svc = new ProjectsService(
    prisma as any,
    keycloak as any,
    config as any,
    pgbouncer as any,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    undefined, // BootTaskService
    undefined, // StorageService
    undefined, // S3KeysService
    cleanup as any,
  );
  // The database side is covered elsewhere; here only the order against the row delete matters.
  for (const m of ['dropExtraRolesQuietly', 'dropDatabase', 'dropDatabaseUser', 'dropReadonlyRoleQuietly']) {
    jest.spyOn(svc as any, m).mockResolvedValue(undefined);
  }
  return { svc, prisma, cleanup, order, project };
}

describe('ProjectsService: a deleted project takes its Functions data with it', () => {
  it('permanent teardown removes the Functions data before the project row', async () => {
    const { svc, cleanup, order, project } = build();
    await (svc as any).performPermanentTeardown(project, 'u1');
    expect(cleanup.removeProjectData).toHaveBeenCalledWith('p1');
    expect(order).toEqual(['functions.cleanup', 'project.delete']);
  });

  it('the trash purge removes the Functions data before the project row', async () => {
    const { svc, cleanup, order } = build();
    await (svc as any).purgeDeletedProjectsPastRetention();
    expect(cleanup.removeProjectData).toHaveBeenCalledWith('p1');
    expect(order).toEqual(['functions.cleanup', 'project.delete']);
  });

  it('force delete removes the Functions data before the project row', async () => {
    const { svc, cleanup, order } = build();
    await svc.forceDelete('p1');
    expect(cleanup.removeProjectData).toHaveBeenCalledWith('p1');
    expect(order).toEqual(['functions.cleanup', 'project.delete']);
  });

  it('when the cleanup fails the project row stays in the trash for the hourly retry', async () => {
    const { svc, prisma, project } = build({ cleanupFails: true });
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow('minio down');
    expect(prisma.project.delete).not.toHaveBeenCalled();

    const purge = build({ cleanupFails: true });
    await (purge.svc as any).purgeDeletedProjectsPastRetention();
    expect(purge.prisma.project.delete).not.toHaveBeenCalled();
  });
});
