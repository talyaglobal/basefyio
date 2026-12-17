import { classifyStorageBucket, RECLAIMABLE_CLASSES } from './bucket-class';

describe('classifyStorageBucket', () => {
  const noEnv = {} as NodeJS.ProcessEnv;

  it('treats a platform bucket as platform', () => {
    expect(classifyStorageBucket('bf-platform-feedback', undefined, noEnv)).toBe('platform');
    expect(classifyStorageBucket('kb-platform-exports', undefined, noEnv)).toBe('platform');
  });

  it('treats the PITR archive bucket as backups, not an orphan', () => {
    expect(classifyStorageBucket('basefyio-pg-backups', undefined, noEnv)).toBe('backups');
    expect(classifyStorageBucket('bf-platform-pitr', undefined, noEnv)).toBe('backups');
    expect(classifyStorageBucket('bf-platform-auto-backups', undefined, noEnv)).toBe('backups');
  });

  it('follows PITR_ARCHIVE_BUCKET when it is overridden', () => {
    const env = { PITR_ARCHIVE_BUCKET: 'custom-wal-archive' } as unknown as NodeJS.ProcessEnv;
    expect(classifyStorageBucket('custom-wal-archive', undefined, env)).toBe('backups');
  });

  it('treats a legacy kb- bucket with no owning project as an orphan', () => {
    expect(classifyStorageBucket('kb-acme-uploads', undefined, noEnv)).toBe('orphan');
  });

  it('treats the buckets of a deleted project as deleted_project', () => {
    expect(classifyStorageBucket('bf-gone-uploads', 'DELETED', noEnv)).toBe('deleted_project');
  });

  it('treats the buckets of a deactivated project as live', () => {
    expect(classifyStorageBucket('bf-sleepy-uploads', 'DEACTIVATED', noEnv)).toBe('project');
    expect(classifyStorageBucket('bf-sleepy-uploads', 'PAUSED', noEnv)).toBe('project');
  });

  it('treats the buckets of an active project as project', () => {
    expect(classifyStorageBucket('bf-live-uploads', 'ACTIVE', noEnv)).toBe('project');
  });

  it('counts only deleted-project and unowned buckets as reclaimable', () => {
    const reclaimable = (['project', 'deleted_project', 'backups', 'platform', 'orphan'] as const).filter((c) =>
      RECLAIMABLE_CLASSES.includes(c),
    );
    expect(reclaimable).toEqual(['deleted_project', 'orphan']);
  });
});
