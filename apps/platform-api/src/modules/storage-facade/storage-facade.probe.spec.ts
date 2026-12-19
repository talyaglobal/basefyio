import { NotFoundException } from '@nestjs/common';
import { StorageFacadeService } from './storage-facade.service';
import { toStorageError } from './storage-facade.errors';

/**
 * Security tick 2026-12-19:
 *  - L3: storage/v1 answered the bare anon key "Bucket is private" (403) for a private bucket and
 *    "Bucket not found" for a missing one, so private bucket names could be probed through object
 *    get, info, sign and list. Both now give the missing bucket's answer.
 *  - L5: signMany signed paths without the shared object-key rule (normaliseKey).
 */
const project = { id: 'p1', slug: 'proj', storagePrefix: null, teamId: 't1', status: 'ACTIVE', storageAuthz: 'presets' } as any;
const anon = { caller: { kind: 'anon' }, role: 'anon' } as any;
const user = { caller: { kind: 'authenticated', sub: 'u1' }, role: 'authenticated' } as any;

function build(opts: { bucketPublic: boolean; mode?: string | null }) {
  const svc: any = Object.create(StorageFacadeService.prototype);
  svc.storage = {
    resolveBucket: jest.fn(async (_p: string, _u: unknown, bucket: string) => {
      if (bucket === 'missing') throw new NotFoundException(`Bucket "${bucket}" not found`);
      return { minioBucket: `bf-proj-${bucket}` };
    }),
    bucketIsPublic: jest.fn(async () => opts.bucketPublic),
    listObjectsIn: jest.fn(async () => [{ name: 'u2/contract.pdf', size: 10, lastModified: new Date(0), etag: 'e' }]),
    statObjectIn: jest.fn(async () => ({ size: 10, etag: 'e', lastModified: new Date(0), metaData: { owner: 'u2' } })),
    getObjectIn: jest.fn(async () => ({ stream: {} })),
  };
  // The real rule engine's verdicts, without Prisma.
  const { StorageAccessService } = jest.requireActual('../storage/storage-access.service');
  const access = new StorageAccessService({} as any);
  access.resolveMode = jest.fn(async () => opts.mode ?? null);
  svc.access = access;
  svc.signing = { signDownload: jest.fn(() => 'tok') };
  return svc as StorageFacadeService;
}

const errorOf = async (p: Promise<unknown>) => toStorageError(await p.then(() => undefined, (e: unknown) => e));

describe.each([
  ['a private bucket with no rule', null],
  ['an owner-only private bucket', 'owner-only'],
  ['an authenticated-read private bucket', 'authenticated-read'],
])('storage/v1, anon key, %s (L3)', (_label, mode) => {
  const routes: Array<[string, (s: StorageFacadeService, bucket: string) => Promise<unknown>]> = [
    ['object get', (s, b) => s.open(project, anon, b, 'u2/contract.pdf')],
    ['object info', (s, b) => s.info(project, anon, b, 'u2/contract.pdf')],
    ['object sign', (s, b) => s.sign(project, anon, b, 'u2/contract.pdf', 60)],
    ['object list', (s, b) => s.list(project, anon, b, { prefix: '' })],
  ];

  it.each(routes)('%s answers exactly as for a missing bucket', async (_route, call) => {
    const svc = build({ bucketPublic: false, mode });
    const priv = await errorOf(call(svc, 'secret'));
    const missing = await errorOf(call(svc, 'missing'));
    expect(missing.body).toEqual({ statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' });
    expect(priv).toEqual(missing);
  });
});

describe('storage/v1 reads that stay open (L3)', () => {
  it('a signed-in user still reads a private bucket with no rule (#320)', async () => {
    const svc = build({ bucketPublic: false });
    await expect(svc.list(project, user, 'docs', { prefix: '' })).resolves.toHaveLength(1);
  });

  it('the anon key still reads a public bucket', async () => {
    const svc = build({ bucketPublic: true });
    await expect(svc.list(project, anon, 'docs', { prefix: '' })).resolves.toHaveLength(1);
  });
});

describe('storage/v1 signMany applies the object-key rule (L5)', () => {
  it('refuses traversal, NULs and folder paths per entry and signs nothing for them', async () => {
    const svc = build({ bucketPublic: true });
    const sign = jest.spyOn(svc, 'sign');
    const out = await svc.signMany(project, user, 'docs', 60, ['../other/x', 'a/./b', 'a\0b', 'dir/', 'ok.txt']);
    expect(out.map((o) => o.error)).toEqual(['Invalid object key', 'Invalid object key', 'Invalid object key', 'Invalid object key', null]);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(sign).toHaveBeenCalledWith(project, user, 'docs', 'ok.txt', 60);
  });

  it('signs the normalised key (duplicate slashes collapsed), as single sign does', async () => {
    const svc = build({ bucketPublic: true });
    const sign = jest.spyOn(svc, 'sign');
    await svc.signMany(project, user, 'docs', 60, ['/a//b.txt']);
    expect(sign).toHaveBeenCalledWith(project, user, 'docs', 'a/b.txt', 60);
  });
});
