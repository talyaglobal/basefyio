jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));

import { objectStorePlacement } from './disk-usage.service';

/** "What fills the data volume" must not put files from another store on the volume (#305). */
describe('objectStorePlacement', () => {
  const items = [
    { key: 'project_databases', label: 'Project databases', bytes: 40, hint: '', measuredAt: null },
    { key: 'project_files', label: 'Project files', bytes: 110, hint: '', measuredAt: null, store: 'objects' as const },
    { key: 'orphan_files', label: 'Orphans', bytes: 156, hint: '', measuredAt: null, store: 'objects' as const },
  ];

  it('an S3 or R2 store is never on the volume', () => {
    expect(objectStorePlacement(items, 's3', 1_000)).toEqual({ bytes: 266, onVolume: false, driver: 's3' });
  });

  it('a local MinIO whose files are larger than the volume usage is elsewhere too', () => {
    expect(objectStorePlacement(items, 'minio', 85)).toMatchObject({ onVolume: false });
  });

  it('a local MinIO that fits counts against the volume', () => {
    expect(objectStorePlacement(items, 'minio', 400)).toMatchObject({ onVolume: true, bytes: 266 });
    expect(objectStorePlacement(items, 'minio', null)).toMatchObject({ onVolume: false });
  });
});
