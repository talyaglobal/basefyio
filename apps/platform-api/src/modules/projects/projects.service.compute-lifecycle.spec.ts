jest.mock('./compute-lifecycle', () => ({
  ...jest.requireActual('./compute-lifecycle'),
  takeFinalDump: jest.fn(),
}));

import { ServiceUnavailableException } from '@nestjs/common';
import { takeFinalDump } from './compute-lifecycle';
import { ProjectsService } from './projects.service';

/**
 * Trash, restore and purge of a project on a reserved compute instance (stage 1b). A project on
 * the shared cluster must go through exactly the old steps; one on an instance hibernates in the
 * trash, wakes on restore, and is dumped before the worker removes (or retains) the instance.
 */
const ID = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const HOST = 'p-0f1e2d3c4b5a-rw.basefyio-compute.svc';
const dump = takeFinalDump as jest.MockedFunction<typeof takeFinalDump>;

function build(over: Record<string, unknown> = {}) {
  const project: Record<string, any> = {
    id: ID,
    name: 'Shop',
    slug: 'shop',
    teamId: 't1',
    createdBy: 'u1',
    status: 'ACTIVE',
    parentProjectId: null,
    deletedAt: null,
    keycloakRealm: 'bf-shop',
    dbName: 'kb_shop',
    dbUser: 'kb_user_shop',
    dbPassword: 'pw',
    dbReadonlyUser: null,
    dbHost: HOST,
    dbPort: 5432,
    ...over,
  };
  const order: string[] = [];
  const prisma: any = {
    project: {
      findUnique: jest.fn(async () => project),
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => [project]),
      update: jest.fn(async ({ data }: any) => {
        order.push(`project.update:${data.status}`);
        return { ...project, ...data };
      }),
      delete: jest.fn(async () => {
        order.push('project.delete');
        return project;
      }),
    },
    teamMember: { findUnique: jest.fn(async () => ({ role: 'OWNER' })), findMany: jest.fn(async () => []) },
    user: { findUnique: jest.fn(async () => ({ firstName: 'A', lastName: 'B', email: 'a@example.test' })) },
    team: { findUnique: jest.fn(async () => ({ name: 'Team' })) },
    projectDeletionRecord: { create: jest.fn(async () => ({})) },
    projectActivityLog: { findFirst: jest.fn(async () => null) },
    projectInfrastructure: { findUnique: jest.fn(async () => ({ pgAdminUser: 'postgres', pgAdminPassword: 'adminpw' })) },
    computeJob: { findFirst: jest.fn(async () => null) },
  };
  const infra = {
    hibernateCompute: jest.fn(async () => {
      order.push('hibernate');
    }),
    wakeCompute: jest.fn(async () => {
      order.push('wake');
    }),
    purgeCompute: jest.fn(async () => {
      order.push('purge');
      return { retained: true };
    }),
  };
  const keycloak = {
    disableRealm: jest.fn(async () => undefined),
    enableRealm: jest.fn(async () => undefined),
    realmExists: jest.fn(async () => true),
    deleteRealm: jest.fn(async () => {
      order.push('realm.delete');
    }),
  };
  const pgbouncer = { regenerateConfig: jest.fn(async () => undefined) };
  const activity = { append: jest.fn(async () => undefined) };
  const quota = { assertCanCreateProject: jest.fn(async () => undefined) };
  const usage = { decrementProjectCount: jest.fn(async () => undefined), recalculateTeamUsage: jest.fn(async () => undefined) };
  const realtime = { publish: jest.fn(async () => undefined) };
  const storage = { uploadPlatformFileFromPath: jest.fn(), statObjectIn: jest.fn() };
  const config = { get: jest.fn(() => undefined) };
  const unused = {} as any;
  const svc = new ProjectsService(
    prisma,
    keycloak as any,
    config as any,
    pgbouncer as any,
    activity as any,
    quota as any,
    usage as any,
    infra as any,
    realtime as any,
    unused,
    unused,
    unused,
    unused,
    undefined,
    storage as any,
    undefined,
    { removeProjectData: jest.fn(async () => undefined) } as any,
  );
  const spies: Record<string, jest.SpyInstance> = {};
  for (const m of ['renameDatabase', 'getAdminPool', 'dropExtraRolesQuietly', 'dropDatabase', 'dropDatabaseUser', 'dropReadonlyRoleQuietly']) {
    spies[m] = jest.spyOn(svc as any, m).mockImplementation(() => {
      order.push(m);
      if (m === 'getAdminPool') return { connect: async () => ({ query: async () => undefined, release: () => undefined }), end: async () => undefined };
      return Promise.resolve(undefined);
    });
  }
  jest.spyOn(svc as any, 'findOne').mockResolvedValue(project);
  jest.spyOn(svc as any, 'uniqueDeletedName').mockResolvedValue('Shop (deleted)');
  jest.spyOn(svc as any, 'uniqueDeletedSlug').mockResolvedValue('shop-deleted');
  jest.spyOn(svc as any, 'assertCanManageDeleted').mockResolvedValue(undefined);
  jest.spyOn(svc as any, 'trashBranchesOf').mockResolvedValue(undefined);
  return { svc, prisma, infra, keycloak, order, spies, project, storage };
}

beforeEach(() => {
  dump.mockReset();
  dump.mockImplementation(async () => {
    return { bucket: 'bf-platform-final-dumps', key: 'k', size: 10, encrypted: false };
  });
});

describe('trash', () => {
  it('a project on the shared cluster is renamed exactly as before and nothing is hibernated', async () => {
    const { svc, infra, spies, prisma } = build({ dbHost: 'postgres' });
    await svc.remove(ID, 'u1');
    expect(spies.renameDatabase).toHaveBeenCalledWith('kb_shop', expect.stringMatching(/^kb_shop_del\d+$/), ID);
    expect(infra.hibernateCompute).not.toHaveBeenCalled();
    expect(prisma.project.update.mock.calls[0][0].data.dbName).toMatch(/^kb_shop_del\d+$/);
  });

  it('a project on a reserved instance keeps its names and its instance is hibernated', async () => {
    const { svc, infra, spies, prisma } = build();
    await svc.remove(ID, 'u1');
    expect(spies.renameDatabase).not.toHaveBeenCalled();
    expect(spies.getAdminPool).not.toHaveBeenCalled();
    expect(infra.hibernateCompute).toHaveBeenCalledWith(ID, 'p-0f1e2d3c4b5a');
    const data = prisma.project.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: 'DELETED', dbName: 'kb_shop', dbUser: 'kb_user_shop' });
  });

  it('a hibernation that cannot be queued does not stop the trash', async () => {
    const { svc, infra, prisma } = build();
    infra.hibernateCompute.mockRejectedValueOnce(new Error('queue down'));
    await expect(svc.remove(ID, 'u1')).resolves.toEqual({ message: 'Project deleted' });
    expect(prisma.project.update).toHaveBeenCalled();
  });
});

describe('restore', () => {
  it('wakes the instance before the project comes back, without renames', async () => {
    const { svc, order, spies } = build({ status: 'DELETED', name: 'Shop (deleted)', slug: 'shop-deleted' });
    await svc.restore(ID, 'u1');
    expect(order.indexOf('wake')).toBeLessThan(order.indexOf('project.update:ACTIVE'));
    expect(spies.renameDatabase).not.toHaveBeenCalled();
  });

  it('an instance that does not start leaves the project in the trash, unchanged', async () => {
    const { svc, infra, prisma } = build({ status: 'DELETED' });
    infra.wakeCompute.mockRejectedValueOnce(new Error('did not finish within 240 s'));
    await expect(svc.restore(ID, 'u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });
});

describe('purge', () => {
  const deleted = { status: 'DELETED', deletedAt: new Date(0) };

  it('wakes, takes the final dump with the instance admin login, then purges; no shared-cluster drops', async () => {
    const { svc, order, project } = build(deleted);
    await (svc as any).performPermanentTeardown(project, 'u1');
    expect(order).toEqual(['wake', 'purge', 'realm.delete', 'project.delete']);
    expect(dump).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        projectId: ID,
        dbName: 'kb_shop',
        login: { host: HOST, port: 5432, user: 'postgres', password: 'adminpw' },
      }),
    );
  });

  it('a failed final dump stops everything: no purge, realm kept, row kept', async () => {
    const { svc, order, project, prisma } = build(deleted);
    dump.mockRejectedValueOnce(new Error('final dump of kb_shop failed: timeout'));
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow(/final dump/);
    expect(order).toEqual(['wake']);
    expect(prisma.project.delete).not.toHaveBeenCalled();
  });

  it('no admin login recorded: refused before anything happens', async () => {
    const { svc, order, project, prisma } = build(deleted);
    prisma.projectInfrastructure.findUnique.mockResolvedValueOnce(null);
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow(/no admin login/);
    expect(order).toEqual([]);
  });

  it('a purge already done (row delete failed afterwards) is not repeated', async () => {
    const { svc, order, project, prisma } = build(deleted);
    prisma.computeJob.findFirst.mockResolvedValueOnce({ id: 'j' });
    await (svc as any).performPermanentTeardown(project, 'u1');
    expect(dump).not.toHaveBeenCalled();
    expect(order).toEqual(['realm.delete', 'project.delete']);
  });

  it('the hourly retention purge runs it; listing the trash leaves it to the hourly run', async () => {
    const hourly = build(deleted);
    await (hourly.svc as any).purgeDeletedProjectsPastRetention();
    expect(hourly.order).toEqual(['wake', 'purge', 'realm.delete', 'project.delete']);

    const listing = build(deleted);
    expect(await (listing.svc as any).purgeDeletedProjectsPastRetention({ withCompute: false })).toBe(0);
    expect(listing.order).toEqual([]);
  });

  it('force delete (cancelled import) goes through the same purge', async () => {
    const { svc, order } = build();
    await svc.forceDelete(ID);
    expect(order).toEqual(['project.update:DELETED', 'wake', 'purge', 'realm.delete', 'project.delete']);
  });

  it('a shared-cluster project is torn down exactly as before', async () => {
    const { svc, order, project, prisma } = build({ ...deleted, dbHost: 'postgres' });
    await (svc as any).performPermanentTeardown(project, 'u1');
    expect(order).toEqual([
      'realm.delete',
      'dropExtraRolesQuietly',
      'dropDatabase',
      'dropDatabaseUser',
      'dropReadonlyRoleQuietly',
      'project.delete',
    ]);
    expect(prisma.projectInfrastructure.findUnique).not.toHaveBeenCalled();
    expect(prisma.computeJob.findFirst).not.toHaveBeenCalled();
    expect(dump).not.toHaveBeenCalled();
  });
});
