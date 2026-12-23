import { StorageFacadeService } from './storage-facade.service';
import { StorageFacadeError } from './storage-facade.errors';

/**
 * Security audit 2026-12-08 (storage-v1-list-anon-skips-bucket-privacy): in presets mode the
 * storage/v1 list returned the object index of a private bucket with no access rule to the
 * bare anon key, while download, info and sign refused that key. The list now gives the same
 * answer, since 2026-12-19 the one a missing bucket gives (L3).
 */
const project = { id: 'p1', slug: 'proj', storagePrefix: null, teamId: 't1', status: 'ACTIVE', storageAuthz: 'presets' } as any;
const anon = { caller: { kind: 'anon' }, role: 'anon' } as any;
const user = { caller: { kind: 'authenticated', sub: 'u1' }, role: 'authenticated' } as any;
const service = { caller: { kind: 'service' }, role: 'service_role' } as any;

function build(opts: { bucketPublic: boolean; mode?: string | null }) {
  const svc: any = Object.create(StorageFacadeService.prototype);
  svc.storage = {
    resolveBucket: jest.fn(async () => ({ minioBucket: 'bf-proj-docs' })),
    bucketIsPublic: jest.fn(async () => opts.bucketPublic),
    listObjectsIn: jest.fn(async () => [
      { name: 'secret/contract.pdf', size: 10, lastModified: new Date(0), etag: 'e' },
    ]),
    statObjectIn: jest.fn(async () => null),
  };
  svc.access = {
    resolveMode: jest.fn(async () => opts.mode ?? null),
    assertCanRead: jest.fn(),
    filterListing: jest.fn(async (_c: unknown, _m: unknown, objects: unknown[]) => objects),
    listVisible: jest.fn(function (this: any, ...args: any[]) {
      return jest.requireActual('../storage/storage-access.service').StorageAccessService.prototype.listVisible.apply(this, args);
    }),
  };
  return svc as StorageFacadeService;
}

describe('storage/v1 list in presets mode', () => {
  it('refuses the bare anon key on a private bucket with no rule', async () => {
    const svc = build({ bucketPublic: false });
    await expect(svc.list(project, anon, 'docs', { prefix: '' })).rejects.toBeInstanceOf(StorageFacadeError);
    await expect(svc.list(project, anon, 'docs', { prefix: '' })).rejects.toMatchObject({
      message: 'Bucket not found',
    });
  });

  it('lists a private rule-less bucket for a signed-in user and the service key', async () => {
    const svc = build({ bucketPublic: false });
    await expect(svc.list(project, user, 'docs', { prefix: '' })).resolves.toHaveLength(1);
    await expect(svc.list(project, service, 'docs', { prefix: '' })).resolves.toHaveLength(1);
  });

  it('still lists a public bucket for the anon key', async () => {
    const svc = build({ bucketPublic: true });
    await expect(svc.list(project, anon, 'docs', { prefix: '' })).resolves.toHaveLength(1);
  });
});
