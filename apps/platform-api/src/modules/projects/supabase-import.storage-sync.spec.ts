jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

import { Logger } from '@nestjs/common';
import { of } from 'rxjs';
import { BucketNameInUseException } from '../storage/storage.service';
import { SupabaseImportService } from './supabase-import.service';

/** The file half of a repeat import: only missing files, and one bad bucket or a full plan never hides the rest. */
function setup(opts: { files: Record<string, string[]>; here?: Record<string, string[]>; fail?: (name: string) => Error | null }) {
  const svc: any = new SupabaseImportService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  Object.defineProperty(svc, 'safeHttp', { value: { get: () => of({ data: Object.keys(opts.files).map((name) => ({ id: name, name, public: false })) }) } });
  svc.storage = {
    createBucket: jest.fn(async () => { throw new Error('already exists'); }),
    listObjects: jest.fn(async (_p: string, _u: unknown, bucket: string) => (opts.here?.[bucket] ?? []).map((name) => ({ name }))),
  };
  svc.loadSourceStorageCatalog = jest.fn(async () => null);
  svc.applySourceStorageCatalog = jest.fn(async () => undefined);
  svc.storageBudget = jest.fn(async () => ({}));
  svc.listSupabaseObjects = jest.fn(async (_b: string, _h: unknown, bucket: string) => {
    if (bucket === 'broken') throw new Error('timeout');
    return opts.files[bucket].map((name) => ({ name }));
  });
  const copied: string[] = [];
  svc.copySourceObject = jest.fn(async (_b: string, _h: unknown, _p: unknown, _s: string, bucket: string, obj: { name: string }) => {
    const err = opts.fail?.(obj.name);
    if (err) throw err;
    copied.push(`${bucket}/${obj.name}`);
  });
  const progress: any = { warnings: [], storage: { buckets: 0, objects: 0 } };
  return { svc, copied, progress, run: (onProgress?: any) => svc.runStorageSync('https://x', {}, { id: 'p1' }, progress, 'j1', onProgress) };
}

beforeEach(() => {
  for (const level of ['log', 'warn'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('runStorageSync', () => {
  it('copies only what is missing', async () => {
    const t = setup({ files: { a: ['1', '2', '3'] }, here: { a: ['2'] } });
    await t.run();
    expect(t.copied.sort()).toEqual(['a/1', 'a/3']);
    expect(t.progress.storage).toMatchObject({ objects: 2, expectedObjects: 3 });
    expect(t.progress.warnings).toEqual([]);
  });

  it('a bucket that cannot be listed is reported and the next one is still copied', async () => {
    const t = setup({ files: { broken: [], ok: ['1'] } });
    await t.run();
    expect(t.copied).toEqual(['ok/1']);
    expect(t.progress.warnings).toEqual(['Bucket "broken" could not be compared: timeout']);
    expect(t.svc.applySourceStorageCatalog).toHaveBeenCalled();
  });

  it('says once that the plan is full instead of once per file', async () => {
    const t = setup({ files: { a: Array.from({ length: 200 }, (_, i) => `f${i}`) }, fail: () => Object.assign(new Error('Storage limit exceeded.'), { status: 402 }) });
    await t.run();
    expect(t.progress.warnings).toEqual(['Bucket "a": not every missing file was copied: Storage limit exceeded.']);
    expect(t.svc.copySourceObject.mock.calls.length).toBeLessThan(50);
  });

  it('never copies files into a bucket of another name that shares the storage name', async () => {
    const t = setup({ files: { user_files: ['1'], ok: ['2'] } });
    t.svc.storage.createBucket.mockRejectedValueOnce(new BucketNameInUseException('user_files', 'user-files'));
    await t.run();
    expect(t.copied).toEqual(['ok/2']);
    expect(t.progress.warnings).toEqual([expect.stringContaining('already used by the bucket "user-files"')]);
  });

  it('one bad file does not stop the others', async () => {
    const t = setup({ files: { a: ['1', '2'] }, fail: (n) => (n === '1' ? new Error('gone') : null) });
    await t.run();
    expect(t.copied).toEqual(['a/2']);
    expect(t.progress.warnings).toEqual(['Storage object "a/1" failed: gone']);
  });

  it('reports while a long copy runs, so the queue does not take it for a stuck job', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => (now += 2_000));
    const t = setup({ files: { a: Array.from({ length: 60 }, (_, i) => `f${i}`) } });
    const onProgress = jest.fn(async () => undefined);
    await t.run(onProgress);
    expect(onProgress.mock.calls.length).toBeGreaterThan(10);
  });
});
