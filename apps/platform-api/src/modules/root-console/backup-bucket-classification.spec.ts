jest.mock('../storage/storage.service', () => ({
  StorageService: class {},
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  PLATFORM_BUCKETS: require('../storage/bucket-names').PLATFORM_BUCKETS,
}));

import { splitBuckets } from './disk-usage.service';
import { categorize } from './root-console.service';
import { PLATFORM_BUCKETS } from '../storage/bucket-names';

/** The PITR archive bucket is platform-owned backup data, never "No owner" (#11). */
describe('basefyio-pg-backups classification', () => {
  afterEach(() => {
    delete process.env.PITR_ARCHIVE_BUCKET;
  });

  it('is a platform bucket', () => {
    expect(PLATFORM_BUCKETS).toContain('basefyio-pg-backups');
  });

  it('categorize() treats the archive bucket as platform, not orphan', () => {
    expect(categorize('basefyio-pg-backups', undefined)).toBe('platform');
    expect(categorize('bf-someone-files', undefined)).toBe('orphan');
  });

  it('categorize() follows a renamed PITR_ARCHIVE_BUCKET', () => {
    process.env.PITR_ARCHIVE_BUCKET = 'custom-archive';
    expect(categorize('custom-archive', undefined)).toBe('platform');
  });

  it('splitBuckets() counts the archive bucket under backups', () => {
    const out = splitBuckets(
      [
        { bucket: 'basefyio-pg-backups', sizeBytes: 139, projectId: null },
        { bucket: 'bf-platform-pitr', sizeBytes: 1, projectId: null },
        { bucket: 'bf-orphan-x', sizeBytes: 18, projectId: null },
      ] as never,
      new Map(),
    );
    expect(out.backups).toEqual({ bytes: 140, buckets: 2 });
    expect(out.orphan).toEqual({ bytes: 18, buckets: 1 });
  });

  it('splitBuckets() follows a renamed PITR_ARCHIVE_BUCKET', () => {
    process.env.PITR_ARCHIVE_BUCKET = 'custom-archive';
    const out = splitBuckets([{ bucket: 'custom-archive', sizeBytes: 5, projectId: null }] as never, new Map());
    expect(out.backups).toEqual({ bytes: 5, buckets: 1 });
  });
});
