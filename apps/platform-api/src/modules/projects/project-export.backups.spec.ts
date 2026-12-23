jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('./project-archive-import.service', () => ({ ProjectArchiveImportService: class {} }));
jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));
import { ConflictException, ForbiddenException, GoneException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Readable } from 'stream';
import { QuotaExceededException } from '../billing/quota.service';
import { AUTO_BACKUP_RETENTION_DAYS, ProjectExportService } from './project-export.service';

/** #34: cloud backups can be downloaded, and manual exports deleted by members who may delete projects. */
function build(role: string, objects: string[] = ['p1/export-1.zip']) {
  const prisma = {
    teamMember: { findUnique: jest.fn(async () => (role ? { role } : null)) },
    teamRolePermission: { findUnique: jest.fn(async () => null), findFirst: jest.fn(async () => null) },
  };
  const storage = {
    listPlatformObjects: jest.fn(async () => objects.map((name) => ({ name, size: 1, lastModified: new Date() }))),
    removePlatformObject: jest.fn(async () => undefined),
    getPlatformObject: jest.fn(async () => ({ stream: Readable.from([Buffer.from('zip')]), stat: { size: 3 } })),
  };
  const projects = { findOne: jest.fn(async () => ({ id: 'p1', teamId: 't1' })) };
  const activity = { append: jest.fn(async () => undefined) };
  const svc = new ProjectExportService(prisma as any, storage as any, projects as any, {} as any, {} as any, activity as any);
  return { svc, storage, activity };
}

describe('ProjectExportService cloud backups', () => {
  it('an owner deletes a manual export, and it is logged', async () => {
    const { svc, storage, activity } = build('OWNER');
    await expect(svc.deleteCloudBackup('p1', 'u1', 'p1/export-1.zip')).resolves.toEqual({ deleted: true });
    expect(storage.removePlatformObject).toHaveBeenCalledWith(expect.any(String), 'p1/export-1.zip');
    expect(activity.append).toHaveBeenCalled();
  });

  it('a member without the delete right cannot delete', async () => {
    const { svc, storage } = build('MEMBER');
    await expect(svc.deleteCloudBackup('p1', 'u1', 'p1/export-1.zip')).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.removePlatformObject).not.toHaveBeenCalled();
  });

  it('refuses a key of another project and a missing object', async () => {
    const { svc } = build('OWNER', []);
    await expect(svc.deleteCloudBackup('p1', 'u1', 'p2/export.zip')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.deleteCloudBackup('p1', 'u1', 'p1/../p2/x.zip')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.deleteCloudBackup('p1', 'u1', 'p1/gone.zip')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('downloads a plain backup with its file name', async () => {
    const { svc } = build('MEMBER');
    const f = await svc.getCloudBackupFile('p1', 'u1', 'p1/nightly/2026-11-23.zip', 'auto');
    expect(f.filename).toBe('2026-11-23.zip');
    expect(f.size).toBe(3);
  });

  it('lists backups by when they were taken, not when storage received them (#289)', async () => {
    const copiedAt = new Date('2026-11-26T18:34:00Z');
    const { svc, storage } = build('MEMBER');
    (storage as any).ensurePlatformBucket = jest.fn(async () => undefined);
    storage.listPlatformObjects.mockImplementation((async (bucket: string) =>
      bucket === 'bf-platform-auto-backups'
        ? [
            { name: 'p1/1-auto-backup-a-2026-11-22T03-00-00-000Z.zip', size: 1, lastModified: copiedAt },
            { name: 'p1/2-auto-backup-a-2026-11-24T03-00-00-000Z.zip', size: 1, lastModified: copiedAt },
          ]
        : []) as any);
    const list = await svc.listCloudBackups('p1', 'u1');
    expect(list.map((b) => b.takenAt)).toEqual(['2026-11-24T03:00:00.000Z', '2026-11-22T03:00:00.000Z']);
    expect(list[0].lastModified).toBe(copiedAt.toISOString());
  });

  it('retention ages a copied backup from when it was taken (#289)', async () => {
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString().replace(/[:.]/g, '-');
    const old = `p1/1-auto-backup-a-${iso(now - (AUTO_BACKUP_RETENTION_DAYS + 2) * 86_400_000)}.zip`;
    const fresh = `p1/2-auto-backup-a-${iso(now - 2 * 86_400_000)}.zip`;
    // Older than the former 7-day window, inside the 14-day one: must be kept.
    const middle = `p1/3-auto-backup-a-${iso(now - 10 * 86_400_000)}.zip`;
    const { svc, storage } = build('MEMBER');
    (storage as any).ensurePlatformBucket = jest.fn(async () => undefined);
    // Both copied an hour ago: lastModified alone would keep the old one.
    storage.listPlatformObjects.mockImplementation((async () =>
      [old, middle, fresh].map((name) => ({ name, size: 1, lastModified: new Date(now - 3_600_000) }))) as any);
    await svc.cleanupOldAutoBackups();
    expect(storage.removePlatformObject).toHaveBeenCalledTimes(1);
    expect(storage.removePlatformObject).toHaveBeenCalledWith('bf-platform-auto-backups', old);
  });

  it('retention never drops the last backup of a project that still exists', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().replace(/[:.]/g, '-');
    const names = [
      `failing/1-auto-backup-a-${day(20)}.zip`,
      `failing/2-auto-backup-a-${day(18)}.zip`,
      `deleted/3-auto-backup-b-${day(18)}.zip`,
      `healthy/4-auto-backup-c-${day(18)}.zip`,
      `healthy/5-auto-backup-c-${day(1)}.zip`,
    ];
    const { svc, storage } = build('MEMBER');
    (storage as any).ensurePlatformBucket = jest.fn(async () => undefined);
    storage.listPlatformObjects.mockImplementation((async () =>
      names.map((name) => ({ name, size: 1, lastModified: new Date() }))) as any);
    const findMany = jest.fn(async () => [{ id: 'failing' }]);
    (svc as any).prisma.project = { findMany };
    await svc.cleanupOldAutoBackups();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: ['failing', 'deleted'] } }) }),
    );
    const removed = (storage.removePlatformObject.mock.calls as any[]).map((c) => c[1]);
    expect(removed.sort()).toEqual([names[2], names[0], names[3]].sort());
  });

  it('retention removes nothing when it cannot tell which projects still exist', async () => {
    const { svc, storage } = build('MEMBER');
    (storage as any).ensurePlatformBucket = jest.fn(async () => undefined);
    storage.listPlatformObjects.mockImplementation((async () => [
      { name: 'p1/1-auto-backup-a-2026-01-01T03-00-00-000Z.zip', size: 1, lastModified: new Date() },
    ]) as any);
    (svc as any).prisma.project = { findMany: jest.fn().mockRejectedValue(new Error('db down')) };
    await expect(svc.cleanupOldAutoBackups()).rejects.toThrow('db down');
    expect(storage.removePlatformObject).not.toHaveBeenCalled();
  });
});

describe('ProjectExportService restore (#412)', () => {
  it('refuses a second restore of the same backup while the first runs, and allows it after', async () => {
    let finish!: () => void;
    const importer = {
      importArchiveStream: jest.fn(
        () => new Promise((resolve) => (finish = () => resolve({ project: { id: 'p2', name: 'copy' } }))),
      ),
    };
    const storage = {
      getPlatformObject: jest.fn(async () => ({ stream: Readable.from([Buffer.from('zip')]), stat: { size: 3 } })),
    };
    const projects = { findOne: jest.fn(async () => ({ id: 'p1' })), assertCanCreateProjectInTeam: jest.fn(async () => undefined) };
    const svc = new ProjectExportService({} as any, storage as any, projects as any, importer as any, {} as any, {} as any);
    const body = { objectKey: 'p1/auto-1.zip', teamId: 't1', nameMode: 'new' as const, kind: 'auto' as const };
    const first = svc.restoreCloudBackup('p1', 'u1', body);
    await new Promise((r) => setImmediate(r));
    await expect(svc.restoreCloudBackup('p1', 'u1', body)).rejects.toBeInstanceOf(ConflictException);
    finish();
    await expect(first).resolves.toEqual({ project: { id: 'p2', name: 'copy' } });
    const again = svc.restoreCloudBackup('p1', 'u1', body);
    await new Promise((r) => setImmediate(r));
    finish();
    await expect(again).resolves.toBeDefined();
  });
});

describe('ProjectExportService restore as a new project into a full team (#9)', () => {
  it('answers 402 with the plan message before it reads the archive, and never starts the import', async () => {
    const message = 'You have reached the maximum of 2 projects on the Free plan. Please upgrade to create more projects.';
    const storage = { getPlatformObject: jest.fn() };
    const importer = { importArchiveStream: jest.fn() };
    const projects = {
      findOne: jest.fn(async () => ({ id: 'p1' })),
      assertCanCreateProjectInTeam: jest.fn(async () => {
        throw new QuotaExceededException(message, 'projects');
      }),
    };
    const svc = new ProjectExportService({} as any, storage as any, projects as any, importer as any, {} as any, {} as any);
    const err = await svc
      .restoreCloudBackup('p1', 'u1', { objectKey: 'p1/export-1.zip', teamId: 'full-team', nameMode: 'new', newProjectName: 'Copy' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(QuotaExceededException);
    expect(err.getStatus()).toBe(402);
    expect(err.getResponse()).toMatchObject({ message });
    expect(projects.assertCanCreateProjectInTeam).toHaveBeenCalledWith('full-team', 'u1');
    expect(storage.getPlatformObject).not.toHaveBeenCalled();
    expect(importer.importArchiveStream).not.toHaveBeenCalled();
  });

  it('an overwrite of an existing project does not take a plan slot, so no limit check', async () => {
    const storage = { getPlatformObject: jest.fn(async () => ({ stream: Readable.from([Buffer.from('zip')]), stat: { size: 3 } })) };
    const importer = { importArchiveStream: jest.fn(async () => ({ ok: true })) };
    const projects = {
      findOne: jest.fn(async () => ({ id: 'p1' })),
      getProjectForSupabaseImport: jest.fn(async (id: string) => ({ id, teamId: 't1' })),
      assertCanCreateProjectInTeam: jest.fn(),
    };
    const svc = new ProjectExportService({} as any, storage as any, projects as any, importer as any, {} as any, {} as any);
    await svc.restoreCloudBackup('p1', 'u1', { objectKey: 'p1/x.zip', teamId: 't1', nameMode: 'existing', existingProjectId: 'p1' });
    expect(projects.assertCanCreateProjectInTeam).not.toHaveBeenCalled();
  });
});

/** A tiny in-memory stand-in for the durable Redis both replicas share. */
function sharedRedis() {
  const keys = new Map<string, string>();
  const client = {
    keys,
    set: jest.fn(async (key: string, value: string, _px: string, _ttl: number, _nx: string) => {
      if (keys.has(key)) return null;
      keys.set(key, value);
      return 'OK';
    }),
    eval: jest.fn(async (script: string, _n: number, key: string, token: string) => {
      if (keys.get(key) !== token) return 0;
      if (script.includes('DEL')) keys.delete(key);
      return 1;
    }),
  };
  return { client, service: { getDurableClient: () => client } };
}

describe('ProjectExportService restore across replicas (#529)', () => {
  function replica(redis: unknown) {
    const gate: { finish?: () => void } = {};
    const importer = {
      importArchiveStream: jest.fn(
        () => new Promise((resolve) => (gate.finish = () => resolve({ project: { id: 'p1', name: 'p' } }))),
      ),
    };
    const storage = {
      getPlatformObject: jest.fn(async () => ({ stream: Readable.from([Buffer.from('zip')]), stat: { size: 3 } })),
    };
    const projects = {
      findOne: jest.fn(async () => ({ id: 'p1' })),
      getProjectForSupabaseImport: jest.fn(async (id: string) => ({ id, teamId: 't1' })),
    };
    const svc = new ProjectExportService({} as any, storage as any, projects as any, importer as any, {} as any, {} as any, redis as any);
    return { svc, importer, gate, projects };
  }
  const overwrite = (objectKey: string) => ({ objectKey, teamId: 't1', nameMode: 'existing' as const, existingProjectId: 'p1' });

  it('a second restore into the same project on another replica is refused while the first runs', async () => {
    const redis = sharedRedis();
    const a = replica(redis.service);
    const b = replica(redis.service);
    const first = a.svc.restoreCloudBackup('p1', 'u1', overwrite('p1/export-1511.zip'));
    await new Promise((r) => setImmediate(r));
    await expect(b.svc.restoreCloudBackup('p1', 'u1', overwrite('p1/export-1511.zip'))).rejects.toBeInstanceOf(ConflictException);
    // Another backup into the same project waits its turn too: one restore writes into a project at a time.
    await expect(b.svc.restoreCloudBackup('p1', 'u1', overwrite('p1/export-9.zip'))).rejects.toBeInstanceOf(ConflictException);
    expect(b.importer.importArchiveStream).not.toHaveBeenCalled();
    a.gate.finish!();
    await first;
    expect(redis.client.keys.size).toBe(0);
    const again = b.svc.restoreCloudBackup('p1', 'u1', overwrite('p1/export-1511.zip'));
    await new Promise((r) => setImmediate(r));
    b.gate.finish!();
    await expect(again).resolves.toBeDefined();
  });

  it('authorises the target project before its restore lock is taken (SEC-57)', async () => {
    const redis = sharedRedis();
    const a = replica(redis.service);
    a.projects.getProjectForSupabaseImport.mockImplementationOnce(async () => {
      throw new ForbiddenException('Not a member of this team');
    });
    await expect(
      a.svc.restoreCloudBackup('p1', 'u1', { ...overwrite('p1/x.zip'), existingProjectId: 'p-other' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    a.projects.getProjectForSupabaseImport.mockImplementationOnce(async () => {
      throw new NotFoundException('Project not found');
    });
    await expect(
      a.svc.restoreCloudBackup('p1', 'u1', { ...overwrite('p1/x.zip'), existingProjectId: 'p-gone' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(redis.client.set).not.toHaveBeenCalled();
    expect(redis.client.keys.size).toBe(0);
    expect(a.importer.importArchiveStream).not.toHaveBeenCalled();

    // The owner of that project is not locked out by the refused attempts.
    const b = replica(redis.service);
    const run = b.svc.restoreCloudBackup('p1', 'u2', { ...overwrite('p1/x.zip'), existingProjectId: 'p-other' });
    await new Promise((r) => setImmediate(r));
    expect(b.projects.getProjectForSupabaseImport).toHaveBeenCalledWith('p-other', 'u2');
    expect([...redis.client.keys.keys()]).toEqual(['bf:restore-lock:project:p-other']);
    b.gate.finish!();
    await expect(run).resolves.toBeDefined();
    expect(redis.client.keys.size).toBe(0);
  });

  it('frees the lease when the restore fails', async () => {
    const redis = sharedRedis();
    const a = replica(redis.service);
    a.importer.importArchiveStream.mockImplementationOnce(() => Promise.reject(new Error('boom')));
    await expect(a.svc.restoreCloudBackup('p1', 'u1', overwrite('p1/x.zip'))).rejects.toThrow('boom');
    expect(redis.client.keys.size).toBe(0);
  });

  it('restores on the local guard alone when Redis is down', async () => {
    const down = {
      getDurableClient: () => ({
        set: jest.fn(async () => {
          throw new Error('ECONNREFUSED');
        }),
        eval: jest.fn(),
      }),
    };
    const a = replica(down);
    const run = a.svc.restoreCloudBackup('p1', 'u1', overwrite('p1/x.zip'));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    a.gate.finish!();
    await expect(run).resolves.toBeDefined();
  });
});

/** #624: downloading an export job whose file the hourly sweep already removed must not answer 500. */
describe('ProjectExportService export job download', () => {
  const job = (over: Record<string, unknown> = {}) => ({
    id: '1687',
    data: { projectId: 'p1' },
    getState: async () => 'completed',
    returnvalue: { bucket: 'bf-platform-exports', objectKey: 'p1/1687-project-export.zip', filename: 'project-export.zip', size: 3 },
    progress: 100,
    ...over,
  });
  function make(getJob: any, storage: any) {
    const projects = { findOne: jest.fn(async () => ({ id: 'p1', teamId: 't1' })) };
    return new ProjectExportService({} as any, storage, projects as any, {} as any, { getJob } as any, {} as any);
  }

  it('answers 410 with an explanation when the stored file is gone but the job record remains', async () => {
    const err = Object.assign(new Error('Not Found'), { code: 'NotFound' });
    const svc = make(async () => job(), { getPlatformObject: jest.fn(async () => { throw err; }) });
    await expect(svc.getExportFile('p1', '1687', 'u1')).rejects.toBeInstanceOf(GoneException);
    await expect(svc.getExportFile('p1', '1687', 'u1')).rejects.toThrow(/24 hours/);
  });

  it('answers 503, not 500, when the object store fails for another reason', async () => {
    const svc = make(async () => job(), { getPlatformObject: jest.fn(async () => { throw new Error('connect ECONNREFUSED'); }) });
    await expect(svc.getExportFile('p1', '1687', 'u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('answers 404 with an explanation when the job record is gone', async () => {
    const svc = make(async () => null, {});
    await expect(svc.getExportFile('p1', '1687', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.getExportFile('p1', '1687', 'u1')).rejects.toThrow(/24 hours/);
  });

  it('serves the file while it is there', async () => {
    const svc = make(async () => job(), {
      getPlatformObject: jest.fn(async () => ({ stream: Readable.from([Buffer.from('zip')]), stat: { size: 3 } })),
    });
    const f = await svc.getExportFile('p1', '1687', 'u1');
    expect(f.filename).toBe('project-export.zip');
  });

  it('status says whether the file is still available', async () => {
    const present = make(async () => job(), {
      listPlatformObjects: jest.fn(async () => [{ name: 'p1/1687-project-export.zip' }]),
    });
    await expect(present.getJobStatus('p1', '1687', 'u1')).resolves.toMatchObject({ state: 'completed', fileAvailable: true });
    const gone = make(async () => job(), { listPlatformObjects: jest.fn(async () => []) });
    await expect(gone.getJobStatus('p1', '1687', 'u1')).resolves.toMatchObject({ state: 'completed', fileAvailable: false });
    const queued = make(async () => job({ getState: async () => 'active', returnvalue: undefined }), {});
    await expect(queued.getJobStatus('p1', '1687', 'u1')).resolves.toMatchObject({ state: 'active', fileAvailable: false });
  });
});
