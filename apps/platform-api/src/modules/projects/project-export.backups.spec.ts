jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('./project-archive-import.service', () => ({ ProjectArchiveImportService: class {} }));
jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Readable } from 'stream';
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
});

describe('ProjectExportService restore (#412)', () => {
  it('refuses a second restore of the same backup while the first runs, and allows it after', async () => {
    let finish!: () => void;
    const importer = {
      importArchiveBuffer: jest.fn(
        () => new Promise((resolve) => (finish = () => resolve({ project: { id: 'p2', name: 'copy' } }))),
      ),
    };
    const storage = {
      getPlatformObject: jest.fn(async () => ({ stream: Readable.from([Buffer.from('zip')]), stat: { size: 3 } })),
    };
    const projects = { findOne: jest.fn(async () => ({ id: 'p1' })) };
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
