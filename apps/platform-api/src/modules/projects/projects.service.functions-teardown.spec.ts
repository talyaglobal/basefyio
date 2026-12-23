import { EdgeFunctionsCleanupService } from '../edge-functions/edge-functions-cleanup.service';
import { ProjectsService } from './projects.service';

/**
 * Functions rows (secrets, functions, versions) have no foreign key to the project and their
 * artefacts sit in a platform bucket, so every path that deletes a project row must remove them
 * first through EdgeFunctionsCleanupService (T4, T10).
 */
function build(opts: { cleanupFails?: boolean; realCleanup?: { storage: any } } = {}) {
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
    flow: {
      deleteMany: jest.fn(async () => {
        order.push('flows.delete');
        return { count: 1 };
      }),
    },
    team: { findUnique: jest.fn().mockResolvedValue({ name: 'Team' }) },
    projectDeletionRecord: { create: jest.fn().mockResolvedValue({}) },
    // No Functions rows: what every project looks like while the gates are off.
    edgeFunction: { count: jest.fn().mockResolvedValue(0), deleteMany: jest.fn() },
    edgeFunctionVersion: { count: jest.fn().mockResolvedValue(0), deleteMany: jest.fn() },
    projectFunctionSecret: { count: jest.fn().mockResolvedValue(0), deleteMany: jest.fn() },
    $transaction: jest.fn(),
  };
  const cleanup = opts.realCleanup
    ? new EdgeFunctionsCleanupService(prisma as any, opts.realCleanup.storage)
    : {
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
    expect(order).toEqual(['functions.cleanup', 'project.delete', 'flows.delete']);
  });

  it('the trash purge removes the Functions data before the project row', async () => {
    const { svc, cleanup, order } = build();
    await (svc as any).purgeDeletedProjectsPastRetention();
    expect(cleanup.removeProjectData).toHaveBeenCalledWith('p1');
    expect(order).toEqual(['functions.cleanup', 'project.delete', 'flows.delete']);
  });

  it('force delete removes the Functions data before the project row', async () => {
    const { svc, cleanup, order } = build();
    await svc.forceDelete('p1');
    expect(cleanup.removeProjectData).toHaveBeenCalledWith('p1');
    expect(order).toEqual(['functions.cleanup', 'project.delete', 'flows.delete']);
  });

  it('flows that cannot be removed do not fail a deletion that already happened', async () => {
    const { svc, prisma, project } = build();
    prisma.flow.deleteMany.mockRejectedValue(new Error('db down'));
    await expect((svc as any).performPermanentTeardown(project, 'u1')).resolves.toBeUndefined();
    expect(prisma.projectDeletionRecord.create).toHaveBeenCalled();
  });

  it('when the cleanup fails the project row stays in the trash for the hourly retry', async () => {
    const { svc, prisma, project } = build({ cleanupFails: true });
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow('minio down');
    expect(prisma.project.delete).not.toHaveBeenCalled();

    const purge = build({ cleanupFails: true });
    await (purge.svc as any).purgeDeletedProjectsPastRetention();
    expect(purge.prisma.project.delete).not.toHaveBeenCalled();
  });

  it('a project without Functions data is deleted on every path without any object-storage call', async () => {
    // Storage that fails every call: a project that never used Functions must not notice.
    const down = () => jest.fn().mockRejectedValue(new Error('minio down'));
    const storage = { listPlatformObjects: down(), removePlatformObject: down(), ensurePlatformBucket: down(), putPlatformObjectStream: down() };
    const storageCalls = () => Object.values(storage).reduce((n, m) => n + m.mock.calls.length, 0);

    const teardown = build({ realCleanup: { storage } });
    await (teardown.svc as any).performPermanentTeardown(teardown.project, 'u1');
    expect(teardown.prisma.project.delete).toHaveBeenCalledTimes(1);

    const purge = build({ realCleanup: { storage } });
    await (purge.svc as any).purgeDeletedProjectsPastRetention();
    expect(purge.prisma.project.delete).toHaveBeenCalledTimes(1);

    const force = build({ realCleanup: { storage } });
    await force.svc.forceDelete('p1');
    expect(force.prisma.project.delete).toHaveBeenCalledTimes(1);

    expect(storageCalls()).toBe(0);
    for (const b of [teardown, purge, force]) expect(b.prisma.$transaction).not.toHaveBeenCalled();
  });
});
