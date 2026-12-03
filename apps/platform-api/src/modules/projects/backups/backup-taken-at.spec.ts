import { backupTakenAt, stampFromKey } from './backup-taken-at';

/** #289: a backup's age comes from its key, not from when storage received the file. */
describe('backup taken-at', () => {
  const copiedAt = new Date('2026-11-26T18:34:00Z');

  it('reads the stamp of a nightly archive, an encrypted one and a PITR base', () => {
    expect(stampFromKey('p1/42-auto-backup-shop-2026-11-22T03-00-12-345Z.zip')?.toISOString()).toBe(
      '2026-11-22T03:00:12.345Z',
    );
    expect(stampFromKey('p1/42-auto-backup-shop-2026-11-22T03-00-12-345Z.zip.enc')?.toISOString()).toBe(
      '2026-11-22T03:00:12.345Z',
    );
    expect(stampFromKey('p1/base/2026-11-23T02-00-03-120Z.dump')?.toISOString()).toBe('2026-11-23T02:00:03.120Z');
    expect(stampFromKey('_cluster/base/2026-11-24T02-00-01-004Z/base.tar.gz')?.toISOString()).toBe(
      '2026-11-24T02:00:01.004Z',
    );
  });

  it('takes the last stamp when a slug looks like a date', () => {
    expect(
      stampFromKey('p1/7-auto-backup-2020-01-01T00-00-00-000Z-2026-11-22T03-00-00-000Z.zip')?.toISOString(),
    ).toBe('2026-11-22T03:00:00.000Z');
  });

  it('returns null for a key without a stamp', () => {
    expect(stampFromKey('p1/nightly/2026-11-23.zip')).toBeNull();
  });

  it('a bucket copy does not move the taken-at time', () => {
    const at = backupTakenAt({ name: 'p1/1-auto-backup-x-2026-11-22T03-00-00-000Z.zip', lastModified: copiedAt });
    expect(at.toISOString()).toBe('2026-11-22T03:00:00.000Z');
  });

  it('falls back to lastModified without a stamp or with one from the future', () => {
    expect(backupTakenAt({ name: 'p1/export.zip', lastModified: copiedAt })).toBe(copiedAt);
    expect(backupTakenAt({ name: 'p1/1-auto-backup-2030-01-01T00-00-00-000Z.zip', lastModified: copiedAt })).toBe(
      copiedAt,
    );
  });
});
