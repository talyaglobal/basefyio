// Per-bucket upload limits on each upload path outside the storage/v1 surface
// (that one is covered end to end in storage-v1.storage-js.spec.ts): the
// dashboard storage browser's upload route, bucket create/update bodies,
// resumable upload sessions, and server-side copy/move into another bucket.
jest.mock('minio', () => ({ Client: jest.fn() }));
// The store is a double: the spooled body is never streamed, so no read stream is opened on it.
jest.mock('fs', () => ({ ...jest.requireActual('fs'), createReadStream: jest.fn(() => ({ destroy: jest.fn() })) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../billing/quota.service', () => ({ QuotaService: class {} }));
jest.mock('./image-transform.service', () => ({ ImageTransformService: class {} }));
jest.mock('./storage-access.service', () => ({
  StorageAccessService: class {},
  initialBucketMode: jest.requireActual('./storage-access.service').initialBucketMode,
}));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('../projects/project-activity.service', () => ({
  ProjectActivityService: class {},
  ProjectActivityKind: {
    STORAGE_OBJECT_UPLOADED: 'storage.object_uploaded',
    STORAGE_BUCKET_CREATED: 'storage.bucket_created',
    STORAGE_BUCKET_UPDATED: 'storage.bucket_updated',
    STORAGE_BUCKET_DELETED: 'storage.bucket_deleted',
    STORAGE_OBJECT_DELETED: 'storage.object_deleted',
  },
}));
jest.mock('../../common/guards/jwt-or-apikey.guard', () => ({ JwtOrApiKeyGuard: class {} }));
const removeSpooled = jest.fn();
jest.mock('./upload-spool', () => ({
  ...jest.requireActual('./upload-spool'),
  removeSpooled: (...a: unknown[]) => removeSpooled(...a),
}));

import {
  BadRequestException,
  Logger,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import * as Minio from 'minio';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { BucketLimitsService } from './bucket-limits.service';
import { initialBucketMode } from './storage-access.service';
import { StorageController } from './storage.controller';
import { StorageService } from './storage.service';
import { UploadSessionService } from './upload-session.service';

type LimitRow = { projectId: string; bucket: string; fileSizeLimit: bigint | null; allowedMimeTypes: string[] };

/** The `storage_bucket_limits` table in memory. */
function limitsTable(seed: LimitRow[] = []) {
  const rows = new Map<string, any>(seed.map((r) => [`${r.projectId}/${r.bucket}`, r]));
  return {
    rows,
    storageBucketLimit: {
      findUnique: jest.fn(async ({ where }: any) => rows.get(`${where.projectId_bucket.projectId}/${where.projectId_bucket.bucket}`) ?? null),
      findMany: jest.fn(async ({ where }: any) => [...rows.values()].filter((r) => r.projectId === where.projectId)),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const key = `${where.projectId_bucket.projectId}/${where.projectId_bucket.bucket}`;
        const row = { ...(rows.get(key) ?? create), ...update };
        rows.set(key, row);
        return row;
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        rows.delete(`${where.projectId}/${where.bucket}`);
        return { count: 1 };
      }),
    },
  };
}

const LIMITED: LimitRow = { projectId: 'p1', bucket: 'avatars', fileSizeLimit: BigInt(1024), allowedMimeTypes: ['image/*'] };

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('BucketLimitsService', () => {
  it('reads the platform row, converting the byte count and treating an empty list as any type', async () => {
    const table = limitsTable([LIMITED, { projectId: 'p1', bucket: 'open', fileSizeLimit: null, allowedMimeTypes: [] }]);
    const svc = new BucketLimitsService(table as any);
    expect(await svc.get('p1', 'avatars')).toEqual({ fileSizeLimit: 1024, allowedMimeTypes: ['image/*'] });
    expect(await svc.get('p1', 'open')).toEqual({ fileSizeLimit: null, allowedMimeTypes: null });
    expect(await svc.get('p1', 'none')).toBeNull();
  });

  it('falls back to the project catalog only when the Supabase switch is on', async () => {
    const catalog = {
      getBucketIfAvailable: jest.fn().mockResolvedValue({ file_size_limit: '2048', allowed_mime_types: ['text/plain'] }),
      updateBucket: jest.fn(),
    };
    const on = { supabaseCompatEnabled: jest.fn().mockResolvedValue(true) };
    const off = { supabaseCompatEnabled: jest.fn().mockResolvedValue(false) };
    expect(await new BucketLimitsService(limitsTable() as any, catalog as any, on as any).get('p1', 'imp')).toEqual({
      fileSizeLimit: 2048,
      allowedMimeTypes: ['text/plain'],
    });
    catalog.getBucketIfAvailable.mockClear();
    expect(await new BucketLimitsService(limitsTable() as any, catalog as any, off as any).get('p1', 'imp')).toBeNull();
    expect(catalog.getBucketIfAvailable).not.toHaveBeenCalled();
  });

  it('a patch changes only the fields it names and is mirrored to the catalog', async () => {
    const table = limitsTable([LIMITED]);
    const catalog = { updateBucket: jest.fn().mockResolvedValue(undefined), getBucketIfAvailable: jest.fn() };
    const svc = new BucketLimitsService(table as any, catalog as any);
    expect(await svc.set('p1', 'avatars', { fileSizeLimit: 4096 }, 'u1')).toEqual({ fileSizeLimit: 4096, allowedMimeTypes: ['image/*'] });
    expect(table.rows.get('p1/avatars')).toMatchObject({ fileSizeLimit: BigInt(4096), allowedMimeTypes: ['image/*'], updatedBy: 'u1' });
    expect(catalog.updateBucket).toHaveBeenCalledWith('p1', 'avatars', { fileSizeLimit: 4096, allowedMimeTypes: ['image/*'] });
    // An empty patch writes nothing.
    table.storageBucketLimit.upsert.mockClear();
    await svc.set('p1', 'avatars', {});
    expect(table.storageBucketLimit.upsert).not.toHaveBeenCalled();
  });

  it('assertUpload throws 413 / 415 with the limit in the message', async () => {
    const svc = new BucketLimitsService(limitsTable([LIMITED]) as any);
    await expect(svc.assertUpload('p1', 'avatars', { size: 2048, contentType: 'image/png' })).rejects.toThrow(PayloadTooLargeException);
    await expect(svc.assertUpload('p1', 'avatars', { size: 2048, contentType: 'image/png' })).rejects.toThrow(/up to 1 KB \(1024 bytes\)/);
    await expect(svc.assertUpload('p1', 'avatars', { size: 10, contentType: 'text/plain' })).rejects.toThrow(UnsupportedMediaTypeException);
    await expect(svc.assertUpload('p1', 'avatars', { size: 10, contentType: 'image/png' })).resolves.toEqual({
      fileSizeLimit: 1024,
      allowedMimeTypes: ['image/*'],
    });
    // Limits are per project: another project's bucket of the same name is unaffected.
    await expect(svc.assertUpload('p2', 'avatars', { size: 10 ** 9, contentType: 'text/plain' })).resolves.toBeNull();
  });
});

describe('StorageController (dashboard storage browser and REST API)', () => {
  function build(seed: LimitRow[] = [LIMITED]) {
    const table = limitsTable(seed);
    const limits = new BucketLimitsService(table as any);
    const storage = {
      createBucket: jest.fn().mockResolvedValue({ id: 'bf-p-avatars', name: 'avatars', public: false }),
      toggleBucketPublic: jest.fn().mockImplementation(async (_p, _u, _b, pub: boolean) => ({ public: pub })),
      resolveBucket: jest.fn().mockResolvedValue({ project: { id: 'p1' }, minioBucket: 'bf-p-avatars' }),
      uploadObjectStream: jest.fn().mockResolvedValue({ name: 'a.png', size: 10 }),
      statObjectIn: jest.fn().mockResolvedValue(null),
    };
    const activity = { append: jest.fn().mockResolvedValue(undefined) };
    const access = {
      resolveMode: jest.fn().mockResolvedValue(null),
      assertCanWriteOver: jest.fn().mockResolvedValue(undefined),
      assertPresetAuthz: jest.fn().mockResolvedValue(undefined),
      initialMode: jest.fn((isPublic: boolean, requested: unknown) => initialBucketMode(isPublic, requested)),
      applyInitialRule: jest.fn(async (_p: string, _b: string, isPublic: boolean, requested: unknown) =>
        initialBucketMode(isPublic, requested),
      ),
    };
    const controller = new StorageController(storage as any, activity as any, {} as any, access as any, limits);
    return { table, storage, activity, controller, access };
  }
  const user = { sub: 'u1' } as any;
  const dashboardReq = { user: { sub: 'u1' } } as any;
  // A real spool file: the route reads the first bytes of the upload for the type sniff (#8).
  const spoolDir = mkdtempSync(join(tmpdir(), 'bf-limits-spec-'));
  afterAll(() => rmSync(spoolDir, { recursive: true, force: true }));
  const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const file = (size: number, mimetype: string, head: Buffer = PNG_HEAD) => {
    const path = join(spoolDir, 'x.part');
    writeFileSync(path, head);
    return { path, size, mimetype, originalname: 'x' } as any;
  };

  it('an upload over the size limit is a 413 naming the limit; nothing reaches the store and the spool is removed', async () => {
    const { storage, controller } = build();
    removeSpooled.mockClear();
    await expect(controller.uploadObject('p1', 'avatars', 'a.png', file(4096, 'image/png'), dashboardReq, user)).rejects.toThrow(
      /bucket "avatars" accepts files up to 1 KB/,
    );
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
    expect(removeSpooled).toHaveBeenCalledWith(join(spoolDir, 'x.part'));
  });

  it('an upload of a type the bucket does not accept is a 415', async () => {
    const { storage, controller } = build();
    await expect(controller.uploadObject('p1', 'avatars', 'a.pdf', file(10, 'application/pdf'), dashboardReq, user)).rejects.toBeInstanceOf(
      UnsupportedMediaTypeException,
    );
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
  });

  it('an upload within the limits goes through', async () => {
    const { storage, controller } = build();
    await controller.uploadObject('p1', 'avatars', 'a.png', file(1024, 'image/png'), dashboardReq, user);
    expect(storage.uploadObjectStream).toHaveBeenCalled();
  });

  // #8: the route the dashboard and the REST API use checks the bytes like storage/v1 does.
  it('a PNG declared as text/plain to a text/plain-only bucket is a 415; nothing reaches the store', async () => {
    const { storage, controller } = build([{ projectId: 'p1', bucket: 'notes', fileSizeLimit: null, allowedMimeTypes: ['text/plain'] }]);
    const err = await controller
      .uploadObject('p1', 'notes', 'a.txt', file(12, 'text/plain', PNG_HEAD), dashboardReq, user)
      .catch((e) => e);
    expect(err).toBeInstanceOf(UnsupportedMediaTypeException);
    expect(err.message).toMatch(/content is image\/png \(declared as text\/plain\)/);
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
  });

  it('plain text bytes declared as text/plain, and any bytes in a bucket with no type list, go through', async () => {
    const { storage, controller } = build([
      { projectId: 'p1', bucket: 'notes', fileSizeLimit: null, allowedMimeTypes: ['text/plain'] },
      { projectId: 'p1', bucket: 'open', fileSizeLimit: null, allowedMimeTypes: [] },
    ]);
    await controller.uploadObject('p1', 'notes', 'a.txt', file(5, 'text/plain', Buffer.from('hello')), dashboardReq, user);
    await controller.uploadObject('p1', 'open', 'a.txt', file(12, 'text/plain', PNG_HEAD), dashboardReq, user);
    expect(storage.uploadObjectStream).toHaveBeenCalledTimes(2);
  });

  it('createBucket stores the limits and answers with them', async () => {
    const { table, controller, activity } = build([]);
    const out = await controller.createBucket('p1', { name: 'avatars', fileSizeLimit: '5MB', allowedMimeTypes: ['image/*'] }, user);
    expect(out).toMatchObject({ name: 'avatars', fileSizeLimit: 5 * 1024 * 1024, allowedMimeTypes: ['image/*'] });
    expect(table.rows.get('p1/avatars')?.fileSizeLimit).toBe(BigInt(5 * 1024 * 1024));
    expect(activity.append.mock.calls[0][1].detail).toBe('Private bucket; access rule owner-only; max 5 MB; image/*');
  });

  it('createBucket: a new private bucket starts owner-only, a public one and accessRule "default" get no rule (#320)', async () => {
    const { controller, access } = build([]);
    expect(await controller.createBucket('p1', { name: 'docs' }, user)).toMatchObject({ accessRule: 'owner-only' });
    expect(access.applyInitialRule).toHaveBeenLastCalledWith('p1', 'docs', false, undefined, 'u1');
    expect(await controller.createBucket('p1', { name: 'pub', public: true }, user)).toMatchObject({ accessRule: 'default' });
    expect(await controller.createBucket('p1', { name: 'legacy', accessRule: 'default' }, user)).toMatchObject({ accessRule: 'default' });
    expect(await controller.createBucket('p1', { name: 'auth', accessRule: 'authenticated-read' }, user)).toMatchObject({
      accessRule: 'authenticated-read',
    });
  });

  it('createBucket refuses an unknown accessRule before the bucket exists (#320)', async () => {
    const { storage, controller } = build([]);
    await expect(controller.createBucket('p1', { name: 'x-y', accessRule: 'everyone' }, user)).rejects.toThrow(/accessRule must be one of/);
    expect(storage.createBucket).not.toHaveBeenCalled();
  });

  it('createBucket refuses an unknown field or a bad limit before the bucket exists', async () => {
    const { storage, controller } = build([]);
    await expect(controller.createBucket('p1', { name: 'x-y', sizeLimit: 5 } as any, user)).rejects.toThrow(/Unknown field: sizeLimit/);
    await expect(controller.createBucket('p1', { name: 'x-y', fileSizeLimit: 'huge' }, user)).rejects.toThrow(BadRequestException);
    await expect(controller.createBucket('p1', { name: 'x-y', allowedMimeTypes: ['png'] }, user)).rejects.toThrow(/not a media type/);
    expect(storage.createBucket).not.toHaveBeenCalled();
  });

  it('PATCH with only limits leaves visibility alone and answers with the new limits', async () => {
    const { storage, controller, activity } = build();
    const out = await controller.updateBucket('p1', 'avatars', { allowedMimeTypes: ['image/png', 'image/jpeg'] }, user);
    expect(out).toEqual({ fileSizeLimit: 1024, allowedMimeTypes: ['image/png', 'image/jpeg'] });
    expect(storage.toggleBucketPublic).not.toHaveBeenCalled();
    expect(activity.append.mock.calls.map(([, a]) => a.title)).toEqual(['Storage bucket limits updated: avatars']);
  });

  it('PATCH can clear a limit with null', async () => {
    const { controller } = build();
    expect(await controller.updateBucket('p1', 'avatars', { fileSizeLimit: null, allowedMimeTypes: null }, user)).toEqual({
      fileSizeLimit: null,
      allowedMimeTypes: null,
    });
  });

  it('PATCH with an unknown field is a 400, not a silent 200 (QA report on #32)', async () => {
    const { storage, controller, table } = build([]);
    await expect(controller.updateBucket('p1', 'avatars', { public: true, maxSize: 1 } as any, user)).rejects.toThrow(
      /Unknown field: maxSize/,
    );
    expect(storage.toggleBucketPublic).not.toHaveBeenCalled();
    expect(table.storageBucketLimit.upsert).not.toHaveBeenCalled();
  });

  it('PATCH checks bucket ownership before writing limits', async () => {
    const { storage, controller, table } = build([]);
    storage.resolveBucket.mockRejectedValue(new BadRequestException('Bucket "nope" not found'));
    await expect(controller.updateBucket('p1', 'nope', { fileSizeLimit: 10 }, user)).rejects.toThrow(/not found/);
    expect(table.storageBucketLimit.upsert).not.toHaveBeenCalled();
  });
});

describe('UploadSessionService (resumable uploads)', () => {
  function build() {
    const prisma = {
      ...limitsTable([LIMITED]),
      storageUploadSession: { create: jest.fn() },
    };
    const storage = {
      resolveBucket: jest.fn().mockResolvedValue({ project: { id: 'p1', teamId: 't1' }, minioBucket: 'bf-p-avatars' }),
      beginMultipart: jest.fn().mockResolvedValue('mp-1'),
    };
    const quota = { assertCanUploadStorage: jest.fn().mockResolvedValue(undefined) };
    const access = { resolveMode: jest.fn().mockResolvedValue(null), assertCanWriteOver: jest.fn().mockResolvedValue(undefined) };
    const sessions = new UploadSessionService(
      prisma as any,
      { get: () => undefined } as any,
      {} as any,
      quota as any,
      storage as any,
      access as any,
      undefined,
      new BucketLimitsService(prisma as any),
    );
    return { storage, quota, sessions };
  }
  const service = { kind: 'service' } as any;

  it('refuses a session whose declared size is over the limit, before any multipart upload starts', async () => {
    const { storage, sessions } = build();
    await expect(
      sessions.createUploadSession('p1', service, undefined, 'avatars', { path: 'big.png', size: 10 * 1024 * 1024, contentType: 'image/png' }),
    ).rejects.toThrow(PayloadTooLargeException);
    expect(storage.beginMultipart).not.toHaveBeenCalled();
  });

  it('refuses a session of a type the bucket does not accept', async () => {
    const { storage, sessions } = build();
    await expect(
      sessions.createUploadSession('p1', service, undefined, 'avatars', { path: 'a.zip', size: 100, contentType: 'application/zip' }),
    ).rejects.toThrow(UnsupportedMediaTypeException);
    expect(storage.beginMultipart).not.toHaveBeenCalled();
  });
});

describe('StorageService copy / move into another bucket', () => {
  function build() {
    const client = {
      bucketExists: jest.fn().mockResolvedValue(true),
      statObject: jest.fn().mockResolvedValue({ size: 4096, etag: 'e', lastModified: new Date(0), metaData: { 'content-type': 'text/plain' } }),
      copyObject: jest.fn().mockResolvedValue(undefined),
      removeObject: jest.fn().mockResolvedValue(undefined),
    };
    (Minio.Client as unknown as jest.Mock).mockReset().mockImplementationOnce(() => client).mockImplementationOnce(() => ({}));
    const project = { id: 'p1', slug: 'acme', storagePrefix: null, teamId: 't1', status: 'ACTIVE' };
    const prisma = {
      ...limitsTable([{ ...LIMITED, bucket: 'images' }]),
      project: { findFirst: jest.fn().mockResolvedValue(project), findMany: jest.fn().mockResolvedValue([project]) },
      storageBucketOwner: {
        findUnique: jest.fn(async ({ where }: any) => ({ physicalName: where.physicalName, projectId: 'p1' })),
      },
    };
    const quota = { assertCanUploadStorage: jest.fn().mockResolvedValue(undefined) };
    const cfg: Record<string, unknown> = { 'minio.endpoint': 'minio', 'minio.port': 9000 };
    const svc = new StorageService(prisma as any, { get: (k: string) => cfg[k] } as any, quota as any, undefined, new BucketLimitsService(prisma as any));
    return { svc, client };
  }

  it('a copy into a bucket that does not accept the file is refused before anything is copied', async () => {
    const { svc, client } = build();
    await expect(svc.copyObject('p1', undefined, 'docs', 'a.txt', 'a.txt', 'images')).rejects.toThrow(PayloadTooLargeException);
    expect(client.copyObject).not.toHaveBeenCalled();
  });

  it('a move into such a bucket is refused and the source stays', async () => {
    const { svc, client } = build();
    await expect(svc.moveObject('p1', undefined, 'docs', 'a.txt', 'a.txt', 'images')).rejects.toThrow(PayloadTooLargeException);
    expect(client.copyObject).not.toHaveBeenCalled();
    expect(client.removeObject).not.toHaveBeenCalled();
  });

  it('a rename inside a bucket is not re-checked (limits never apply to existing files)', async () => {
    const { svc, client } = build();
    await svc.moveObject('p1', undefined, 'images', 'old.txt', 'new.txt');
    expect(client.copyObject).toHaveBeenCalled();
  });
});

describe('Saved limits come back on the bucket list and refuse the QA uploads (#357)', () => {
  function build() {
    (Minio.Client as unknown as jest.Mock).mockReset().mockImplementation(() => ({}));
    const project = { id: 'p1', slug: 'acme', storagePrefix: null, teamId: 't1', status: 'ACTIVE' };
    const prisma = { ...limitsTable(), project: { findFirst: jest.fn().mockResolvedValue(project) } };
    const cfg: Record<string, unknown> = { 'minio.endpoint': 'minio', 'minio.port': 9000 };
    const limits = new BucketLimitsService(prisma as any);
    const svc = new StorageService(prisma as any, { get: (k: string) => cfg[k] } as any, {} as any, undefined, limits);
    jest.spyOn(svc as any, 'assertProjectAccess').mockResolvedValue(project);
    jest
      .spyOn(svc as any, 'ownedPhysicalBuckets')
      .mockResolvedValue([{ name: 'qa-img', physical: 'acme-qa-img', creationDate: new Date(0) }]);
    jest.spyOn(svc as any, 'bucketStats').mockResolvedValue({ objectCount: 0, totalSize: 0 });
    jest.spyOn(svc as any, 'isBucketPublic').mockResolvedValue(true);
    return { svc, limits };
  }

  it('a PATCH of 1 MB + image/png is what the list shows when the page is opened again', async () => {
    const { svc, limits } = build();
    await limits.set('p1', 'qa-img', { fileSizeLimit: 1024 * 1024, allowedMimeTypes: ['image/png'] });
    const [bucket] = await svc.listBuckets('p1', 'u1');
    expect(bucket).toMatchObject({ name: 'qa-img', fileSizeLimit: 1048576, allowedMimeTypes: ['image/png'] });
  });

  it('a decimal MB limit (0.01 MB) is stored as whole bytes and listed', async () => {
    const { svc, limits } = build();
    await limits.set('p1', 'qa-img', { fileSizeLimit: Math.round(0.01 * 1024 * 1024) });
    const [bucket] = await svc.listBuckets('p1', 'u1');
    expect(bucket.fileSizeLimit).toBe(10486);
  });

  it('a 1.9 MB png is a 413 and a text/plain file is a 415; a small png passes', async () => {
    const { limits } = build();
    await limits.set('p1', 'qa-img', { fileSizeLimit: 1024 * 1024, allowedMimeTypes: ['image/png'] });
    await expect(limits.assertUpload('p1', 'qa-img', { size: 1_992_294, contentType: 'image/png' })).rejects.toBeInstanceOf(
      PayloadTooLargeException,
    );
    await expect(limits.assertUpload('p1', 'qa-img', { size: 120, contentType: 'text/plain' })).rejects.toBeInstanceOf(
      UnsupportedMediaTypeException,
    );
    await expect(limits.assertUpload('p1', 'qa-img', { size: 459, contentType: 'image/png' })).resolves.toBeTruthy();
  });
});
