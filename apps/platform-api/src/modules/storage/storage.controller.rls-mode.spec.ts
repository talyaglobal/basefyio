jest.mock('fs', () => ({ ...jest.requireActual('fs'), createReadStream: jest.fn(() => ({ pipe: jest.fn() })) }));
const removeSpooled = jest.fn();
jest.mock('./upload-spool', () => ({
  ...jest.requireActual('./upload-spool'),
  removeSpooled: (...a: unknown[]) => removeSpooled(...a),
}));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('./storage.service', () => ({ StorageService: class {} }));
jest.mock('./image-transform.service', () => ({ ImageTransformService: class {} }));
jest.mock('./upload-session.service', () => ({
  ...jest.requireActual('./upload-session.service'),
  UploadSessionService: class {},
  readRawBody: jest.fn().mockResolvedValue(Buffer.from('x')),
}));
jest.mock('../projects/project-activity.service', () => ({
  ProjectActivityService: class {},
  ProjectActivityKind: {
    STORAGE_OBJECT_UPLOADED: 'storage.object_uploaded',
    STORAGE_OBJECT_DELETED: 'storage.object_deleted',
  },
}));
jest.mock('../../common/guards/jwt-or-apikey.guard', () => ({ JwtOrApiKeyGuard: class JwtOrApiKeyGuard {} }));

import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { StorageController } from './storage.controller';
import { UploadSessionController } from './upload-session.controller';
import { RLS_MODE_REFUSAL, StorageAccessService } from './storage-access.service';

/**
 * A project with storageAuthz 'rls' is authorised by its own storage.objects
 * policies, which only storage/v1 evaluates. The projects/:id/storage routes run
 * the preset engine, so for an anon or end-user caller they must refuse instead
 * of falling back to the rule-less default. The real StorageAccessService runs
 * here; only Prisma and the object store are doubles.
 */

const endUser = { apiKeyPayload: { projectId: 'p1', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub: 'end-user-2' } } } as any;
const anon = { apiKeyPayload: { projectId: 'p1', role: 'anon', dbRole: 'anon' } } as any;
const service = { apiKeyPayload: { projectId: 'p1', role: 'service', dbRole: 'service_role' } } as any;
const member = { user: { sub: 'team-member-1' } } as any;
const memberUser = { sub: 'team-member-1' } as any;

function build(storageAuthz: 'rls' | 'presets', opts: { publicBucket?: boolean } = {}) {
  const prisma = {
    project: { findUnique: jest.fn().mockResolvedValue({ storageAuthz }) },
    storagePolicy: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const access = new StorageAccessService(prisma as any);
  const stream = { destroy: jest.fn(), on: jest.fn(), pipe: jest.fn() };
  const stat = { size: 3, etag: 'e1', metaData: { 'content-type': 'text/plain', owner: 'end-user-1' } };
  const storage = {
    listBuckets: jest.fn().mockResolvedValue([]),
    createFolder: jest.fn().mockResolvedValue({ name: 'f/' }),
    findExistingObjects: jest.fn().mockResolvedValue([]),
    listObjects: jest.fn().mockResolvedValue([{ name: 'a.txt', size: 3 }]),
    listObjectsIn: jest.fn().mockResolvedValue([{ name: 'a.txt', size: 3 }]),
    getObject: jest.fn().mockResolvedValue({ stream, stat }),
    getPresignedUrl: jest.fn().mockResolvedValue({ url: 'signed', expiresIn: 3600 }),
    deleteObjects: jest.fn().mockResolvedValue({ message: 'ok' }),
    moveObjects: jest.fn().mockResolvedValue({ moved: 1 }),
    moveObject: jest.fn().mockResolvedValue({ name: 'b.txt' }),
    copyObject: jest.fn().mockResolvedValue({ name: 'b.txt', size: 3 }),
    uploadObjectStream: jest.fn().mockResolvedValue({ name: 'a.txt' }),
    resolveBucket: jest.fn().mockResolvedValue({ project: { id: 'p1' }, minioBucket: 'bf-p-docs' }),
    bucketIsPublic: jest.fn().mockResolvedValue(opts.publicBucket === true),
    statObjectIn: jest.fn(async (_b: string, key: string) => (key === 'b.txt' ? null : stat)),
  };
  const transforms = {
    limits: { cacheSeconds: 60, maxSourceBytes: 1 << 20 },
    available: () => true,
    parseTransformQuery: () => ({ width: 10 }),
    etagFor: () => 'W/"x"',
    isTransformableSource: () => ({ ok: true }),
    tryAcquire: () => () => undefined,
    transform: () => ({ stream: { pipe: jest.fn(), once: jest.fn(), destroy: jest.fn() }, contentType: 'image/png', format: 'png' }),
  };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const limits = { set: jest.fn(), assertUpload: jest.fn().mockResolvedValue(null) };
  const controller = new StorageController(storage as any, activity as any, transforms as any, access, limits as any);
  const sessions = {
    createUploadSession: jest.fn().mockResolvedValue({ id: 's1', offset: 0, size: 3 }),
    listSessions: jest.fn().mockResolvedValue([]),
    getSession: jest.fn().mockResolvedValue({ id: 's1', offset: 0, size: 3 }),
    appendChunk: jest.fn().mockResolvedValue({ id: 's1', offset: 1, size: 3 }),
    complete: jest.fn().mockResolvedValue({ name: 'a.txt', size: 3 }),
    abort: jest.fn().mockResolvedValue(undefined),
  };
  const uploads = new UploadSessionController(sessions as any, activity as any, access);
  return { storage, sessions, controller, uploads, prisma };
}

const res = () => {
  const r: any = { set: jest.fn(() => r), status: jest.fn(() => r), end: jest.fn(), once: jest.fn(), removeHeader: jest.fn() };
  return r;
};
const file = () => ({ path: '/tmp/spool-x', size: 3, mimetype: 'text/plain', originalname: 'a.txt' }) as any;

/** Every object route of the dashboard family, called as `req` would reach it. */
function storageRoutes(c: StorageController, req: any, user?: any): Array<[string, () => Promise<unknown>]> {
  return [
    ['listBuckets', () => c.listBuckets('p1', user, req)],
    ['createFolder', () => c.createFolder('p1', 'docs', { path: 'f/' }, user, req)],
    ['findExisting', () => c.findExisting('p1', 'docs', { paths: ['a.txt'] }, user, req)],
    ['listObjects', () => c.listObjects('p1', 'docs', '', req, user)],
    ['getPresignedUrl', () => c.getPresignedUrl('p1', 'docs', 'a.txt', '604800', req, user)],
    ['downloadObject', () => c.downloadObject('p1', 'docs', 'a.txt', req, user, res())],
    ['renderObject', () => c.renderObject('p1', 'docs', 'a.txt', {}, undefined, req, user, res())],
    ['deleteObjects', () => c.deleteObjects('p1', 'docs', { paths: ['a.txt'] }, req, user)],
    ['moveObjects', () => c.moveObjects('p1', 'docs', { sources: ['a.txt'], destFolder: 'x/' }, req, user)],
    ['renameObject', () => c.renameObject('p1', 'docs', { source: 'a.txt', destination: 'b.txt' }, req, user)],
    ['copyObject', () => c.copyObject('p1', 'docs', { source: 'a.txt', destination: 'b.txt' }, req, user)],
    ['uploadObject', () => c.uploadObject('p1', 'docs', 'a.txt', file(), req, user)],
  ];
}

function sessionRoutes(u: UploadSessionController, req: any): Array<[string, () => Promise<unknown>]> {
  const r = { ...req, headers: {} };
  return [
    ['create', () => u.create('p1', 'docs', { path: 'a.txt', size: 3 } as any, r, res())],
    ['list', () => u.list('p1', 'docs', r)],
    ['get', () => u.get('p1', 'docs', 's1', r, res())],
    ['head', () => u.head('p1', 'docs', 's1', r, res())],
    ['append', () => u.append('p1', 'docs', 's1', '0', 'application/offset+octet-stream', r, res())],
    ['complete', () => u.complete('p1', 'docs', 's1', r)],
    ['abort', () => u.abort('p1', 'docs', 's1', r)],
  ];
}

const STORE_CALLS = [
  'listBuckets', 'createFolder', 'findExistingObjects', 'listObjects', 'getObject', 'getPresignedUrl',
  'deleteObjects', 'moveObjects', 'moveObject', 'copyObject', 'uploadObjectStream',
] as const;

describe("storageAuthz 'rls': projects/:id/storage refuses callers the project's policies would judge", () => {
  beforeEach(() => removeSpooled.mockReset());

  describe.each([
    ['an end user', endUser],
    ['the anon key', anon],
  ])('%s, private bucket, no preset row', (_label, req) => {
    const { controller, storage } = build('rls');
    it.each(storageRoutes(controller, req))('%s answers 403 and never reaches the store', async (_name, call) => {
      await expect(call()).rejects.toBeInstanceOf(ForbiddenException);
      for (const fn of STORE_CALLS) expect(storage[fn]).not.toHaveBeenCalled();
    });
  });

  it('the refusal points to storage/v1 and the upload spool is still removed', async () => {
    const { controller } = build('rls');
    await expect(controller.uploadObject('p1', 'docs', 'a.txt', file(), endUser)).rejects.toThrow(RLS_MODE_REFUSAL);
    expect(removeSpooled).toHaveBeenCalledWith('/tmp/spool-x');
    await expect(controller.getPresignedUrl('p1', 'docs', 'a.txt', '', endUser)).rejects.toThrow(RLS_MODE_REFUSAL);
  });

  it.each(sessionRoutes(build('rls').uploads, endUser).map(([n]) => n))(
    'resumable upload %s answers 403 for an end user and never reaches the session store',
    async (name) => {
      const { uploads, sessions } = build('rls');
      const call = sessionRoutes(uploads, endUser).find(([n]) => n === name)![1];
      await expect(call()).rejects.toThrow(RLS_MODE_REFUSAL);
      for (const fn of Object.values(sessions)) expect(fn).not.toHaveBeenCalled();
    },
  );

  it('a public bucket stays readable through download, as storage/v1 serves public objects', async () => {
    const { controller, storage } = build('rls', { publicBucket: true });
    const r = res();
    await controller.downloadObject('p1', 'docs', 'a.txt', anon, undefined, r);
    expect(storage.getObject).toHaveBeenCalled();
    expect(r.set).toHaveBeenCalledWith(expect.objectContaining({ 'Cache-Control': expect.stringMatching(/^public/) }));
    // Writes stay refused even on a public bucket.
    await expect(controller.deleteObjects('p1', 'docs', { paths: ['a.txt'] }, endUser)).rejects.toThrow(RLS_MODE_REFUSAL);
  });

  describe.each([
    ['the service key', service, undefined],
    ['a dashboard member', member, memberUser],
  ])('%s keeps every route', (_label, req, user) => {
    it.each(storageRoutes(build('rls').controller, req, user).map(([n]) => n))('%s', async (name) => {
      const { controller } = build('rls');
      const call = storageRoutes(controller, req, user).find(([n]) => n === name)![1];
      await expect(call()).resolves.not.toThrow();
    });
    it.each(sessionRoutes(build('rls').uploads, req).map(([n]) => n))('upload session %s', async (name) => {
      const { uploads } = build('rls');
      const call = sessionRoutes(uploads, req).find(([n]) => n === name)![1];
      await expect(call()).resolves.not.toThrow();
    });
  });

  it("a 'presets' project is unchanged: an end user still reads a private bucket with no rule", async () => {
    const { controller, storage } = build('presets');
    await controller.downloadObject('p1', 'docs', 'a.txt', endUser, undefined, res());
    expect(storage.getObject).toHaveBeenCalled();
    await expect(controller.getPresignedUrl('p1', 'docs', 'a.txt', '', endUser)).resolves.toEqual(
      expect.objectContaining({ url: 'signed' }),
    );
  });
});
