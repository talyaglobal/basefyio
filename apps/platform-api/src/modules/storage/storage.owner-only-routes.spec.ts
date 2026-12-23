// #8: an owner-only bucket answers the same on the projects/:id/storage routes as on storage/v1.
// The real StorageAccessService and the real list code of both routes run over one in-memory store.
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
// The store is a double: the spooled body is never streamed, so no read stream is opened on it.
jest.mock('fs', () => ({ ...jest.requireActual('fs'), createReadStream: jest.fn(() => ({ destroy: jest.fn() })) }));
jest.mock('./image-transform.service', () => ({ ImageTransformService: class {} }));
jest.mock('../projects/project-activity.service', () => ({
  ProjectActivityService: class {},
  ProjectActivityKind: { STORAGE_OBJECT_UPLOADED: 'storage.object_uploaded' },
}));
jest.mock('../../common/guards/jwt-or-apikey.guard', () => ({ JwtOrApiKeyGuard: class {} }));
const removeSpooled = jest.fn();
jest.mock('./upload-spool', () => ({
  ...jest.requireActual('./upload-spool'),
  removeSpooled: (...a: unknown[]) => removeSpooled(...a),
}));

import { ForbiddenException } from '@nestjs/common';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { StorageAccessService } from './storage-access.service';
import { StorageController } from './storage.controller';
import { StorageFacadeService } from '../storage-facade/storage-facade.service';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const reqOf = (sub: string) =>
  ({ apiKeyPayload: { projectId: 'p1', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub } } }) as any;
const serviceReq = { apiKeyPayload: { projectId: 'p1', role: 'service', dbRole: 'service_role' } } as any;

/** One physical bucket: key -> owner. Listing behaves like MinIO's listObjectsV2. */
function memoryStore(seed: Record<string, string>) {
  const objects = new Map<string, string>(Object.entries(seed));
  const listObjectsIn = jest.fn(async (_bucket: string, prefix = '', recursive = false) => {
    const out: Array<{ name: string; prefix?: string; size: number; lastModified: Date; etag: string }> = [];
    const folders = new Set<string>();
    for (const key of [...objects.keys()].sort()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (!recursive && slash >= 0) {
        const folder = prefix + rest.slice(0, slash + 1);
        if (!folders.has(folder)) {
          folders.add(folder);
          out.push({ name: '', prefix: folder, size: 0, lastModified: new Date(0), etag: '' });
        }
        continue;
      }
      out.push({ name: key, size: 1, lastModified: new Date(0), etag: 'e' });
    }
    return out;
  });
  return {
    objects,
    resolveBucket: jest.fn(async () => ({ project: { id: 'p1' }, minioBucket: 'bf-p1-private' })),
    bucketIsPublic: jest.fn(async () => false),
    listObjectsIn,
    statObjectIn: jest.fn(async (_bucket: string, key: string) =>
      objects.has(key) ? { size: 1, etag: 'e', lastModified: new Date(0), metaData: { owner: objects.get(key) } } : null,
    ),
    uploadObjectStream: jest.fn(async (_p: string, _u: unknown, _b: string, key: string, body: any, _n: number, _t: string, meta: any) => {
      objects.set(key, meta['x-amz-meta-owner']);
      return { name: key };
    }),
  };
}

function build() {
  const store = memoryStore({
    [`${A}/photo.png`]: A,
    'other/ok3.txt': A,
    [`${B}/doc.txt`]: B,
    'root-a.txt': A,
  });
  const prisma = {
    storagePolicy: { findMany: jest.fn().mockResolvedValue([{ bucket: 'private', pathPrefix: '', mode: 'owner-only' }]) },
    project: { findUnique: jest.fn().mockResolvedValue({ storageAuthz: 'presets' }) },
  };
  const access = new StorageAccessService(prisma as any);
  const limits = { assertUpload: jest.fn().mockResolvedValue(null) };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const controller = new StorageController(store as any, activity as any, {} as any, access, limits as any);
  const facade: any = Object.create(StorageFacadeService.prototype);
  facade.storage = store;
  facade.access = access;
  return { store, controller, facade };
}

const project = { id: 'p1', slug: 'p1', storagePrefix: null, teamId: 't1', status: 'ACTIVE', storageAuthz: 'presets' } as any;
const facadeCaller = (sub: string) => ({ caller: { kind: 'authenticated', sub }, role: 'authenticated' }) as any;

/** Folder and file names a projects/:id/storage listing shows. */
async function nativeRoot(controller: StorageController, req: any) {
  const out = (await controller.listObjects('p1', 'private', '', req, undefined)) as Array<{ name?: string; prefix?: string }>;
  return { folders: out.filter((o) => o.prefix).map((o) => o.prefix), files: out.filter((o) => !o.prefix).map((o) => o.name) };
}

/** The same through storage/v1. */
async function facadeRoot(facade: StorageFacadeService, sub: string) {
  const out = await facade.list(project, facadeCaller(sub), 'private', { prefix: '' });
  return {
    folders: out.filter((o) => o.id === null).map((o) => `${o.name}/`),
    files: out.filter((o) => o.id !== null).map((o) => o.name),
  };
}

describe('owner-only bucket on the projects/:id/storage routes (#8)', () => {
  let spoolDir: string;
  beforeAll(() => {
    spoolDir = mkdtempSync(join(tmpdir(), 'bf-owner-only-spec-'));
  });
  afterAll(() => rmSync(spoolDir, { recursive: true, force: true }));
  const spooled = (text: string) => {
    const path = join(spoolDir, `${Math.random().toString(36).slice(2)}.part`);
    writeFileSync(path, text);
    return { path, size: text.length, mimetype: 'text/plain', originalname: 'x.txt' } as any;
  };

  it("user B listing the bucket root sees none of A's folders or files", async () => {
    const { controller } = build();
    expect(await nativeRoot(controller, reqOf(B))).toEqual({ folders: [`${B}/`], files: [] });
  });

  it('the owner sees their own folders and files; the service key sees everything', async () => {
    const { controller } = build();
    expect(await nativeRoot(controller, reqOf(A))).toEqual({ folders: [`${A}/`, 'other/'], files: ['root-a.txt'] });
    expect(await nativeRoot(controller, serviceReq)).toEqual({
      folders: [`${A}/`, `${B}/`, 'other/'],
      files: ['root-a.txt'],
    });
  });

  it('answers exactly what storage/v1 answers for the same callers', async () => {
    const { controller, facade } = build();
    for (const sub of [A, B]) {
      expect(await nativeRoot(controller, reqOf(sub))).toEqual(await facadeRoot(facade, sub));
    }
  });

  it("inside A's folder, B sees nothing", async () => {
    const { controller } = build();
    expect(await controller.listObjects('p1', 'private', `${A}/`, reqOf(B), undefined)).toEqual([]);
  });

  it("A cannot write over B's file (in B's folder or anywhere else); B's file is untouched", async () => {
    const { controller, store } = build();
    await expect(
      controller.uploadObject('p1', 'private', `${B}/doc.txt`, spooled('x'), reqOf(A), undefined),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.uploadObject('p1', 'private', 'other/ok3.txt', spooled('x'), reqOf(B), undefined),
    ).rejects.toThrow(/Only the owner of "other\/ok3.txt" can overwrite it/);
    expect(store.uploadObjectStream).not.toHaveBeenCalled();
    expect(store.objects.get(`${B}/doc.txt`)).toBe(B);
  });

  it('a new key is created owned by its uploader and stays invisible to the other user', async () => {
    // Creating a new key at any path is allowed in owner-only, as on storage/v1 (documented, #424).
    const { controller } = build();
    await controller.uploadObject('p1', 'private', `${A}/new.txt`, spooled('hi'), reqOf(A), undefined);
    await controller.uploadObject('p1', 'private', 'shared/b.txt', spooled('hi'), reqOf(B), undefined);
    expect((await nativeRoot(controller, reqOf(A))).folders).not.toContain('shared/');
    expect((await nativeRoot(controller, reqOf(B))).folders).toEqual([`${B}/`, 'shared/']);
  });
});
