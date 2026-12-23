jest.mock('./compute-lifecycle', () => ({
  ...jest.requireActual('./compute-lifecycle'),
  takeFinalDump: jest.fn(),
}));

import { ServiceUnavailableException } from '@nestjs/common';
import { EventEmitter } from 'events';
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

/** Advisory locks of the shared cluster, shared by every "replica" built in one test. */
/** The lock connections built in the current test, newest last (to make one drop). */
const lockClients: EventEmitter[] = [];

function fakeLockClient(locks: Set<string>) {
  const ee = new EventEmitter();
  lockClients.push(ee);
  return Object.assign(ee, {
    connect: jest.fn(async () => undefined),
    end: jest.fn(async () => undefined),
    query: jest.fn(async (sql: string, params: any[]) => {
      const key = params.join(':');
      if (sql.includes('pg_try_advisory_lock')) {
        if (locks.has(key)) return { rows: [{ ok: false }] };
        locks.add(key);
        return { rows: [{ ok: true }] };
      }
      locks.delete(key);
      return { rows: [{}] };
    }),
  });
}

function build(over: Record<string, unknown> = {}, locks: Set<string> = new Set()) {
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
  const activityRows: any[] = [];
  const prisma: any = {
    project: {
      findUnique: jest.fn(async () => project),
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => [project]),
      update: jest.fn(async ({ data }: any) => {
        order.push(`project.update:${data.status}`);
        Object.assign(project, data);
        return { ...project };
      }),
      delete: jest.fn(async () => {
        order.push('project.delete');
        return project;
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const hit = where.id === project.id && (!where.status || where.status === project.status);
        order.push(`project.deleteMany:${hit ? 1 : 0}`);
        return { count: hit ? 1 : 0 };
      }),
    },
    teamMember: { findUnique: jest.fn(async () => ({ role: 'OWNER' })), findMany: jest.fn(async () => []) },
    user: { findUnique: jest.fn(async () => ({ firstName: 'A', lastName: 'B', email: 'a@example.test' })) },
    team: { findUnique: jest.fn(async () => ({ name: 'Team' })) },
    projectDeletionRecord: { create: jest.fn(async () => ({})) },
    projectActivityLog: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => {
        activityRows.push(data);
        return data;
      }),
      count: jest.fn(async ({ where }: any) => activityRows.filter((r) => r.kind === where.kind && r.projectId === where.projectId).length),
    },
    projectInfrastructure: { findUnique: jest.fn(async () => ({ pgAdminUser: 'postgres', pgAdminPassword: 'adminpw' })) },
    computeJob: { findFirst: jest.fn(async () => null), findMany: jest.fn(async (): Promise<any[]> => []) },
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
  for (const m of ['renameDatabase', 'renameDatabaseUser', 'getAdminPool', 'dropExtraRolesQuietly', 'dropDatabase', 'dropDatabaseUser', 'dropReadonlyRoleQuietly']) {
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
  jest.spyOn(svc as any, 'computeLockClient').mockImplementation(() => fakeLockClient(locks));
  const alerts = { raise: jest.fn(async () => 'created') };
  (svc as any).alerts = alerts;
  return { svc, prisma, infra, keycloak, order, spies, project, storage, locks, alerts, activityRows };
}

beforeEach(() => {
  lockClients.length = 0;
  dump.mockReset();
  dump.mockImplementation(async () => {
    return { bucket: 'bf-platform-final-dumps', key: 'k', size: 10, encrypted: false };
  });
});

describe('trash', () => {
  it('a project on the shared cluster is renamed exactly as before and nothing is hibernated', async () => {
    const { svc, infra, spies, prisma } = build({ dbHost: 'postgres' });
    spies.renameDatabase.mockImplementation(async (_old: string, wanted: string) => wanted);
    await svc.remove(ID, 'u1');
    expect(spies.renameDatabase).toHaveBeenCalledWith('kb_shop', expect.stringMatching(/^kb_shop_del\d+$/), ID);
    expect(infra.hibernateCompute).not.toHaveBeenCalled();
    expect(prisma.project.update.mock.calls[0][0].data.dbName).toMatch(/^kb_shop_del\d+$/);
  });

  it('a refused rename leaves the row on the names the server has, in the trash and after a restore', async () => {
    const { svc, spies, project } = build({ dbHost: 'postgres' });
    const kept = async (old: string) => old;
    spies.renameDatabase.mockImplementation(kept);
    spies.renameDatabaseUser.mockImplementation(kept);
    await svc.remove(ID, 'u1');
    expect(project).toMatchObject({ status: 'DELETED', dbName: 'kb_shop', dbUser: 'kb_user_shop' });

    Object.assign(project, { dbName: 'kb_shop_del1', dbUser: 'kb_user_shop_del1' });
    await svc.restore(ID, 'u1');
    expect(project).toMatchObject({ status: 'ACTIVE', dbName: 'kb_shop_del1', dbUser: 'kb_user_shop_del1' });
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
    expect(order).toEqual(['wake', 'purge', 'realm.delete', 'project.deleteMany:1']);
    expect(dump).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        projectId: ID,
        dbName: 'kb_shop',
        login: { host: HOST, port: 5432, user: 'postgres', password: 'adminpw' },
      }),
      undefined,
      undefined,
      expect.any(Function), // the log for an unverified dump that could not be removed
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

  it('a purge already done for this trash (row delete failed afterwards) is not repeated', async () => {
    const { svc, order, project, prisma } = build(deleted);
    prisma.computeJob.findFirst.mockResolvedValueOnce({ id: 'j' });
    await (svc as any).performPermanentTeardown(project, 'u1');
    expect(dump).not.toHaveBeenCalled();
    expect(order).toEqual(['realm.delete', 'project.deleteMany:1']);
    // Only a purge newer than this trash counts (item 4).
    expect(prisma.computeJob.findFirst.mock.calls[0][0].where.createdAt).toEqual({ gt: new Date(0) });
  });

  it('a row without deletedAt never takes the shortcut: the dump is taken again', async () => {
    const { svc, project, prisma } = build({ status: 'DELETED', deletedAt: null });
    prisma.computeJob.findFirst.mockResolvedValue({ id: 'old' });
    await (svc as any).performPermanentTeardown(project, 'u1');
    expect(prisma.computeJob.findFirst).not.toHaveBeenCalled();
    expect(dump).toHaveBeenCalledTimes(1);
  });

  it('the hourly retention purge runs it; listing the trash leaves it to the hourly run', async () => {
    const hourly = build(deleted);
    await (hourly.svc as any).purgeDeletedProjectsPastRetention();
    expect(hourly.order).toEqual(['wake', 'purge', 'realm.delete', 'project.deleteMany:1']);

    const listing = build(deleted);
    expect(await (listing.svc as any).purgeDeletedProjectsPastRetention({ withCompute: false })).toBe(0);
    expect(listing.order).toEqual([]);
  });

  it('force delete (cancelled import) goes through the same purge', async () => {
    const { svc, order } = build();
    await svc.forceDelete(ID);
    expect(order).toEqual(['project.update:DELETED', 'wake', 'purge', 'realm.delete', 'project.deleteMany:1']);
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

describe('purge and restore never interleave (review items 2, 3, 5)', () => {
  const deleted = { status: 'DELETED', deletedAt: new Date(0), name: 'Shop (deleted)', slug: 'shop-deleted' };

  it('restore while a purge holds the project is refused, and nothing is changed', async () => {
    const locks = new Set<string>();
    const purging = build(deleted, locks);
    const restoring = build(deleted, locks);
    let release!: () => void;
    dump.mockImplementationOnce(
      () => new Promise((r) => (release = () => r({ bucket: 'b', key: 'k', size: 1, encrypted: false }))),
    );
    const purge = (purging.svc as any).performPermanentTeardown(purging.project, 'u1');
    await new Promise((r) => setImmediate(r));
    await expect(restoring.svc.restore(ID, 'u1')).rejects.toThrow(/being removed permanently right now/);
    expect(restoring.infra.wakeCompute).not.toHaveBeenCalled();
    expect(restoring.prisma.project.update).not.toHaveBeenCalled();
    release();
    await purge;
    expect(purging.order).toEqual(['wake', 'purge', 'realm.delete', 'project.deleteMany:1']);
  });

  it('two replicas purging the same project: only one dumps', async () => {
    const locks = new Set<string>();
    const a = build(deleted, locks);
    const b = build(deleted, locks);
    let release!: () => void;
    dump.mockImplementationOnce(() => new Promise((r) => (release = () => r({ bucket: 'b', key: 'k', size: 1, encrypted: false }))));
    const first = (a.svc as any).purgeDeletedProjectsPastRetention();
    await new Promise((r) => setImmediate(r));
    await (b.svc as any).purgeDeletedProjectsPastRetention();
    release();
    await first;
    expect(dump).toHaveBeenCalledTimes(1);
    expect(b.order).toEqual([]);
    expect(a.order).toEqual(['wake', 'purge', 'realm.delete', 'project.deleteMany:1']);
  });

  it('a project restored before the purge got the lock: no dump, no realm delete, row kept', async () => {
    const { svc, order, project, prisma, keycloak } = build(deleted);
    const stale = { ...project };
    project.status = 'ACTIVE';
    await (svc as any).performPermanentTeardown(stale, 'u1');
    expect(order).toEqual([]);
    expect(dump).not.toHaveBeenCalled();
    expect(keycloak.deleteRealm).not.toHaveBeenCalled();
    expect(prisma.project.deleteMany).not.toHaveBeenCalled();
  });

  it('the row delete only takes a row still in the trash, and records nothing otherwise', async () => {
    const { svc, project, prisma, order } = build(deleted);
    // Restored between the worker's purge and the row delete (cannot happen under the lock; the delete still checks).
    prisma.computeJob.findFirst.mockImplementationOnce(async () => {
      project.status = 'ACTIVE';
      return { id: 'done' };
    });
    await (svc as any).performPermanentTeardown(project, 'u1');
    expect(order).toEqual(['realm.delete', 'project.deleteMany:0']);
    expect(prisma.projectDeletionRecord.create).not.toHaveBeenCalled();
  });

  it('restore refuses while a purge job of the instance is queued or running', async () => {
    const { svc, prisma, infra } = build(deleted);
    prisma.computeJob.findMany.mockResolvedValueOnce([{ status: 'running', result: null }]);
    await expect(svc.restore(ID, 'u1')).rejects.toThrow(/being removed permanently right now/);
    expect(infra.wakeCompute).not.toHaveBeenCalled();
    expect(prisma.computeJob.findMany.mock.calls[0][0].where).toMatchObject({
      clusterName: 'p-0f1e2d3c4b5a',
      kind: 'delete',
      createdAt: { gt: new Date(0) },
    });
  });

  it('restore after a purge that removed the instance says so, and the project stays in the trash', async () => {
    const { svc, prisma, infra } = build(deleted);
    prisma.computeJob.findMany.mockResolvedValueOnce([{ status: 'succeeded', result: { retained: false } }]);
    await expect(svc.restore(ID, 'u1')).rejects.toThrow(
      'The database of this project was already removed permanently, so it cannot be restored. A final backup of it was kept: contact support to recover the data.',
    );
    expect(infra.wakeCompute).not.toHaveBeenCalled();
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('restore after a purge that only retained the instance wakes it and brings the project back', async () => {
    const { svc, prisma, order } = build(deleted);
    prisma.computeJob.findMany.mockResolvedValueOnce([{ status: 'succeeded', result: { retained: true } }]);
    await svc.restore(ID, 'u1');
    expect(order).toEqual(['wake', 'project.update:ACTIVE']);
  });
});

describe('the lock connection drops (review 2, item 1)', () => {
  const deleted = { status: 'DELETED', deletedAt: new Date(0), name: 'Shop (deleted)', slug: 'shop-deleted' };
  // Emitted from the event loop, as a socket error is: with no listener it would crash the process.
  const drop = () =>
    new Promise<void>((resolve) =>
      setImmediate(() => {
        lockClients[lockClients.length - 1].emit('error', new Error('terminating connection due to administrator command'));
        resolve();
      }),
    );

  it('mid-purge: the process does not crash, the purge aborts retryably, nothing is purged or deleted', async () => {
    const { svc, project, order, prisma, keycloak, infra } = build(deleted);
    dump.mockImplementationOnce(async () => {
      await drop();
      return { bucket: 'b', key: 'k', size: 1, encrypted: false };
    });
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow(/lock .* lost/);
    expect(infra.purgeCompute).not.toHaveBeenCalled();
    expect(keycloak.deleteRealm).not.toHaveBeenCalled();
    expect(prisma.project.deleteMany).not.toHaveBeenCalled();
    expect(order).toEqual(['wake']);
  });

  it('after the worker purge, before the row delete: realm and row are left alone', async () => {
    const { svc, project, prisma, keycloak, infra } = build(deleted);
    infra.purgeCompute.mockImplementationOnce(async () => {
      await drop();
      return { retained: true };
    });
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow(/lock .* lost/);
    expect(keycloak.deleteRealm).not.toHaveBeenCalled();
    expect(prisma.project.deleteMany).not.toHaveBeenCalled();
  });

  it('mid-restore: the process does not crash, restore answers a retryable 503 and the project stays in the trash', async () => {
    const { svc, prisma, infra } = build(deleted);
    infra.wakeCompute.mockImplementationOnce(async () => {
      await drop();
    });
    await expect(svc.restore(ID, 'u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });
});

describe('a purge that keeps failing raises compute_purge_failing (review 2, item 4)', () => {
  const deleted = { status: 'DELETED', deletedAt: new Date(0) };

  it('records each failed attempt and raises a warning from the third one, once per project per day', async () => {
    const { svc, project, alerts, activityRows } = build(deleted);
    dump.mockRejectedValue(new Error('final dump of kb_shop failed: timeout'));
    for (let i = 1; i <= 2; i++) await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow(/final dump/);
    expect(activityRows).toHaveLength(2);
    expect(alerts.raise).not.toHaveBeenCalled();
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow(/final dump/);
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow(/final dump/);
    const day = new Date().toISOString().slice(0, 10);
    expect(alerts.raise).toHaveBeenCalledTimes(2);
    for (const [a] of alerts.raise.mock.calls as any[]) {
      expect(a).toMatchObject({ kind: 'compute_purge_failing', severity: 'warning', eventId: `compute_purge_failing:${ID}:${day}` });
    }
    expect((alerts.raise.mock.calls[1] as any[])[0].metadata).toMatchObject({ projectId: ID, attempts: 4 });
  });

  it('only attempts of this trash count, and a busy lock is not a failure', async () => {
    const { svc, project, prisma, alerts, locks } = build(deleted);
    dump.mockRejectedValue(new Error('final dump of kb_shop failed: timeout'));
    await expect((svc as any).performPermanentTeardown(project, 'u1')).rejects.toThrow();
    expect(prisma.projectActivityLog.count.mock.calls[0][0].where).toMatchObject({
      projectId: ID,
      kind: 'compute.purge_failed',
      createdAt: { gt: new Date(0) },
    });
    locks.add(`257257102:${ID}`);
    await (svc as any).performPermanentTeardown(project, 'u1');
    expect(prisma.projectActivityLog.create).toHaveBeenCalledTimes(1);
    expect(alerts.raise).not.toHaveBeenCalled();
  });
});
