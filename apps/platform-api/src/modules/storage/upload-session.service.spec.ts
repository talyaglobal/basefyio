jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('../billing/quota.service', () => ({ QuotaService: class {} }));
jest.mock('./storage.service', () => ({ StorageService: class {} }));
jest.mock('./storage-access.service', () => ({ StorageAccessService: class {} }));

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Readable } from 'stream';
import {
  MAX_CHUNK_BYTES,
  MIN_CHUNK_BYTES,
  UploadOffsetMismatchException,
  UploadSessionService,
  readRawBody,
} from './upload-session.service';
import type { StorageCaller } from './storage-caller';

const MiB = 1024 * 1024;
const alice: StorageCaller = { kind: 'authenticated', sub: 'alice' };
const bob: StorageCaller = { kind: 'authenticated', sub: 'bob' };
const service: StorageCaller = { kind: 'service' };
const dashboard: StorageCaller = { kind: 'dashboard', sub: 'member-1' };

const project = { id: 'p1', teamId: 't1', slug: 'proj', storagePrefix: null };

function row(overrides: Partial<any> = {}) {
  return {
    id: 's1',
    projectId: 'p1',
    bucket: 'docs',
    objectKey: 'big/video.mp4',
    contentType: 'video/mp4',
    totalSize: BigInt(20 * MiB),
    uploadedSize: BigInt(0),
    chunkSize: 8 * MiB,
    uploadId: 'mp-1',
    parts: [],
    ownerSub: 'alice',
    callerKind: 'authenticated',
    status: 'active',
    expiresAt: new Date(Date.now() + 3600_000),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function build(config: Record<string, unknown> = {}, limits?: unknown) {
  const prisma = {
    storageUploadSession: {
      create: jest.fn().mockImplementation(async ({ data }) => row({ ...data, id: 'new' })),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue(undefined),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      count: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn().mockResolvedValue({ _sum: { totalSize: null } }),
    },
    project: {
      findUnique: jest.fn().mockResolvedValue({ slug: 'proj', storagePrefix: null }),
      findMany: jest.fn().mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]),
    },
  };
  const redisClient = { set: jest.fn().mockResolvedValue('OK'), del: jest.fn().mockResolvedValue(1), eval: jest.fn().mockResolvedValue(1) };
  const redis = { getClient: () => redisClient };
  const quota = { assertCanUploadStorage: jest.fn().mockResolvedValue(undefined) };
  const storage = {
    resolveBucket: jest.fn().mockResolvedValue({ project, minioBucket: 'bf-proj-docs' }),
    assertWithinBucketLimits: jest.fn().mockResolvedValue(undefined),
    resolveProject: jest.fn().mockResolvedValue(project),
    resolveProjectBucket: jest.fn().mockResolvedValue('bf-proj-docs'),
    statObjectIn: jest.fn().mockResolvedValue(null),
    beginMultipart: jest.fn().mockResolvedValue('mp-1'),
    putPart: jest.fn().mockImplementation(async (_b, _k, _u, part) => `etag-${part}`),
    finishMultipart: jest.fn().mockResolvedValue(undefined),
    abortMultipart: jest.fn().mockResolvedValue(undefined),
    bucketIsPublic: jest.fn().mockResolvedValue(false),
    recordGrowth: jest.fn().mockResolvedValue(undefined),
  };
  const access = {
    resolveMode: jest.fn().mockResolvedValue(null),
    assertCanOverwrite: jest.fn(),
    assertRuleless: jest.fn(),
    assertCanWriteOver: jest.fn(function (this: any, ...args: any[]) {
      // The real rule, run against this double's resolveMode / assertCanOverwrite / assertRuleless.
      return jest.requireActual('./storage-access.service').StorageAccessService.prototype.assertCanWriteOver.apply(this, args);
    }),
  };
  const sessions = new UploadSessionService(
    prisma as any,
    { get: (k: string) => config[k] } as any,
    redis as any,
    quota as any,
    storage as any,
    access as any,
    undefined,
    limits as any,
  );
  return { prisma, redisClient, quota, storage, access, sessions };
}

describe('chunk sizing', () => {
  it('defaults to 8 MiB and clamps requests to the store\'s bounds', () => {
    const { sessions } = build();
    expect(sessions.defaultChunkBytes).toBe(8 * MiB);
    expect(sessions.chunkSizeFor(100 * MiB)).toBe(8 * MiB);
    expect(sessions.chunkSizeFor(100 * MiB, 1 * MiB)).toBe(MIN_CHUNK_BYTES);
    expect(sessions.chunkSizeFor(1024 * MiB, 500 * MiB)).toBe(MAX_CHUNK_BYTES);
    expect(sessions.chunkSizeFor(100 * MiB, 16 * MiB)).toBe(16 * MiB);
  });

  it('uploads a small file as one chunk and never exceeds the file size', () => {
    const { sessions } = build();
    expect(sessions.chunkSizeFor(2 * MiB)).toBe(2 * MiB);
    expect(sessions.chunkSizeFor(6 * MiB, 64 * MiB)).toBe(6 * MiB);
  });

  it('reads STORAGE_RESUMABLE_* overrides', () => {
    const { sessions } = build({ 'storage.resumable.chunkMb': 16, 'storage.resumable.maxMb': 100, 'storage.resumable.ttlHours': 1 });
    expect(sessions.defaultChunkBytes).toBe(16 * MiB);
    expect(sessions.maxTotalBytes).toBe(100 * MiB);
    expect(sessions.ttlMs).toBe(3600_000);
  });
});

describe('createUploadSession', () => {
  it('checks quota, opens a multipart upload with content type and owner, and stores the row', async () => {
    const { prisma, quota, storage, sessions } = build();

    const view = await sessions.createUploadSession('p1', alice, undefined, 'docs', {
      path: '/big/video.mp4',
      size: 20 * MiB,
      contentType: 'video/mp4',
    });

    expect(storage.resolveBucket).toHaveBeenCalledWith('p1', undefined, 'docs');
    expect(quota.assertCanUploadStorage).toHaveBeenCalledWith('t1', 20 * MiB);
    expect(storage.beginMultipart).toHaveBeenCalledWith('bf-proj-docs', 'big/video.mp4', {
      'Content-Type': 'video/mp4',
      'x-amz-meta-owner': 'alice',
    });
    expect(prisma.storageUploadSession.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: 'p1',
        bucket: 'docs',
        objectKey: 'big/video.mp4',
        totalSize: BigInt(20 * MiB),
        chunkSize: 8 * MiB,
        uploadId: 'mp-1',
        ownerSub: 'alice',
        callerKind: 'authenticated',
      }),
    });
    expect(view).toMatchObject({ id: 'new', offset: 0, size: 20 * MiB, chunkSize: 8 * MiB, status: 'active' });
  });

  it('records no owner for the service key', async () => {
    const { storage, sessions } = build();
    await sessions.createUploadSession('p1', service, undefined, 'docs', { path: 'a.bin', size: 10 });
    expect(storage.beginMultipart.mock.calls[0][2]).toEqual({ 'Content-Type': 'application/octet-stream' });
  });

  it('validates path and size', async () => {
    const { sessions } = build();
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: '', size: 10 })).rejects.toThrow(BadRequestException);
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'dir/', size: 10 })).rejects.toThrow(/name a file/);
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: '../x', size: 10 })).rejects.toThrow(/Invalid path/);
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a/./x', size: 10 })).rejects.toThrow(/Invalid path/);
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a\0b', size: 10 })).rejects.toThrow(/Invalid path/);
    // #552: what the store refuses is a 400 here too, not a 500 at the first chunk.
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: '..\\qa\\x', size: 10 })).rejects.toThrow(/Invalid path/);
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a\\b.bin', size: 10 })).rejects.toThrow(/Invalid path/);
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a'.repeat(1025), size: 10 })).rejects.toThrow(/1024 bytes/);
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a', size: 0 })).rejects.toThrow(/positive integer/);
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a', size: 1.5 })).rejects.toThrow(BadRequestException);
    await expect(
      sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a', size: 6 * 1024 * MiB }),
    ).rejects.toThrow(PayloadTooLargeException);
  });

  it('allows ".." inside a file name, like the other upload paths', async () => {
    const { storage, sessions } = build();
    await sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'v1..v2.diff', size: 10 });
    expect(storage.beginMultipart.mock.calls[0][1]).toBe('v1..v2.diff');
  });

  it('aborts the multipart upload when the session row cannot be stored', async () => {
    const { prisma, storage, sessions } = build();
    prisma.storageUploadSession.create.mockRejectedValueOnce(new Error('db down'));
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a.bin', size: 10 })).rejects.toThrow(/db down/);
    expect(storage.abortMultipart).toHaveBeenCalledWith('bf-proj-docs', 'a.bin', 'mp-1');
  });

  it('by default neither reserves open sessions\' bytes nor caps open sessions', async () => {
    const { prisma, quota, sessions } = build();
    prisma.storageUploadSession.count.mockResolvedValue(10_000);
    prisma.storageUploadSession.aggregate.mockResolvedValue({ _sum: { totalSize: BigInt(900 * MiB) } });
    await sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a.bin', size: 10 });
    expect(quota.assertCanUploadStorage).toHaveBeenCalledWith('t1', 10);
    expect(prisma.storageUploadSession.count).not.toHaveBeenCalled();
    expect(prisma.storageUploadSession.aggregate).not.toHaveBeenCalled();
  });

  it('STORAGE_RESUMABLE_RESERVE counts the team\'s open sessions against the quota', async () => {
    const { prisma, quota, sessions } = build({ 'storage.resumable.reserveQuota': true });
    prisma.storageUploadSession.aggregate.mockResolvedValue({ _sum: { totalSize: BigInt(30 * MiB) } });
    await sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a.bin', size: 10 });
    expect(prisma.project.findMany).toHaveBeenCalledWith({ where: { teamId: 't1' }, select: { id: true } });
    expect(prisma.storageUploadSession.aggregate).toHaveBeenCalledWith({
      where: { projectId: { in: ['p1', 'p2'] }, status: 'active', expiresAt: { gt: expect.any(Date) } },
      _sum: { totalSize: true },
    });
    expect(quota.assertCanUploadStorage).toHaveBeenCalledWith('t1', 30 * MiB + 10);
  });

  it('STORAGE_RESUMABLE_MAX_OPEN refuses a new session with 429 once the project is at the cap', async () => {
    const { prisma, storage, sessions } = build({ 'storage.resumable.maxOpenPerProject': 3 });
    prisma.storageUploadSession.count.mockResolvedValue(2);
    await expect(sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'a.bin', size: 10 })).resolves.toBeTruthy();
    prisma.storageUploadSession.count.mockResolvedValue(3);
    const err = await sessions.createUploadSession('p1', alice, undefined, 'docs', { path: 'b.bin', size: 10 }).catch((e) => e);
    expect(err.getStatus()).toBe(429);
    expect(err.message).toMatch(/limit 3/);
    expect(storage.beginMultipart).toHaveBeenCalledTimes(1);
    expect(prisma.storageUploadSession.count).toHaveBeenCalledWith({
      where: { projectId: 'p1', status: 'active', expiresAt: { gt: expect.any(Date) } },
    });
  });

  it('refuses to overwrite another user\'s object under an owner-only rule', async () => {
    const { storage, access, sessions } = build();
    access.resolveMode.mockResolvedValue('owner-only');
    storage.statObjectIn.mockResolvedValue({ metaData: { owner: 'alice' } });
    access.assertCanOverwrite.mockImplementation(() => {
      throw new ForbiddenException('nope');
    });
    await expect(sessions.createUploadSession('p1', bob, undefined, 'docs', { path: 'a', size: 10 })).rejects.toThrow(ForbiddenException);
    expect(storage.beginMultipart).not.toHaveBeenCalled();
  });
});

describe('appendChunk', () => {
  it('uploads the part, advances the offset and releases the lock', async () => {
    const { prisma, redisClient, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row());

    const view = await sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB));

    expect(redisClient.set).toHaveBeenCalledWith('storage:upsess:s1', '1', 'EX', 60, 'NX');
    expect(storage.putPart).toHaveBeenCalledWith('bf-proj-docs', 'big/video.mp4', 'mp-1', 1, expect.any(Buffer));
    expect(prisma.storageUploadSession.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', uploadedSize: BigInt(0), status: 'active' },
      data: { uploadedSize: BigInt(8 * MiB), parts: [{ part: 1, etag: 'etag-1', size: 8 * MiB }] },
    });
    expect(view.offset).toBe(8 * MiB);
    expect(redisClient.del).toHaveBeenCalledWith('storage:upsess:s1');
  });

  it('numbers parts from the offset and accepts a short final chunk', async () => {
    const { prisma, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(
      row({ uploadedSize: BigInt(16 * MiB), parts: [{ part: 1, etag: 'e1', size: 8 * MiB }, { part: 2, etag: 'e2', size: 8 * MiB }] }),
    );
    const view = await sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 16 * MiB, Buffer.alloc(4 * MiB));
    expect(storage.putPart.mock.calls[0][3]).toBe(3);
    expect(view.offset).toBe(20 * MiB);
  });

  it('answers 409 with the server offset when the client is out of step', async () => {
    const { prisma, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row({ uploadedSize: BigInt(8 * MiB) }));
    const err = await sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB)).catch((e) => e);
    expect(err).toBeInstanceOf(UploadOffsetMismatchException);
    expect(err.offset).toBe(8 * MiB);
    expect(storage.putPart).not.toHaveBeenCalled();
  });

  it('refuses a middle chunk that is not exactly chunkSize, an oversized chunk, an empty chunk and an overrun', async () => {
    const { prisma, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row());
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(4 * MiB))).rejects.toThrow(/exactly 8388608 bytes/);
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(9 * MiB))).rejects.toThrow(PayloadTooLargeException);
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(0))).rejects.toThrow(/Empty chunk/);
    prisma.storageUploadSession.findUnique.mockResolvedValue(row({ uploadedSize: BigInt(16 * MiB) }));
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 16 * MiB, Buffer.alloc(8 * MiB))).rejects.toThrow(/runs past/);
  });

  it('rejects a lost race on the row as a 409', async () => {
    const { prisma, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row());
    prisma.storageUploadSession.updateMany.mockResolvedValue({ count: 0 });
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB))).rejects.toThrow(UploadOffsetMismatchException);
  });

  it('refuses when another chunk holds the lock, and when Redis is unreachable', async () => {
    const { prisma, redisClient, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row());
    redisClient.set.mockResolvedValueOnce(null);
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB))).rejects.toThrow(ConflictException);
    redisClient.set.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB))).rejects.toThrow(ServiceUnavailableException);
  });

  it('refuses expired or finished sessions with 410 and foreign sessions with 403/404', async () => {
    const { prisma, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row({ expiresAt: new Date(Date.now() - 1000) }));
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB))).rejects.toThrow(GoneException);
    prisma.storageUploadSession.findUnique.mockResolvedValue(row({ status: 'completed' }));
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB))).rejects.toThrow(GoneException);
    prisma.storageUploadSession.findUnique.mockResolvedValue(row());
    await expect(sessions.appendChunk('p1', bob, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB))).rejects.toThrow(ForbiddenException);
    await expect(sessions.appendChunk('p1', alice, undefined, 'other', 's1', 0, Buffer.alloc(8 * MiB))).rejects.toThrow(NotFoundException);
    prisma.storageUploadSession.findUnique.mockResolvedValue(null);
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 'nope', 0, Buffer.alloc(8 * MiB))).rejects.toThrow(NotFoundException);
  });

  // #8: the declared type passed the session open; the first chunk's own bytes are checked too.
  it('refuses a first chunk whose bytes are a type the bucket does not accept (415), later chunks are not sniffed', async () => {
    const limits = { get: jest.fn().mockResolvedValue({ fileSizeLimit: null, allowedMimeTypes: ['text/plain'] }) };
    const { prisma, storage, sessions } = build({}, limits);
    prisma.storageUploadSession.findUnique.mockResolvedValue(row({ contentType: 'text/plain' }));
    const png = Buffer.alloc(8 * MiB);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, png)).rejects.toThrow(UnsupportedMediaTypeException);
    expect(storage.putPart).not.toHaveBeenCalled();
    expect(limits.get).toHaveBeenCalledWith('p1', 'docs');

    // Text bytes in the first chunk pass; a later chunk is never sniffed.
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB, 0x61))).resolves.toBeTruthy();
    limits.get.mockClear();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row({ contentType: 'text/plain', uploadedSize: BigInt(8 * MiB), parts: [{ part: 1, etag: 'e1', size: 8 * MiB }] }));
    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 8 * MiB, png)).resolves.toBeTruthy();
    expect(limits.get).not.toHaveBeenCalled();
  });

  it('lets the service key and team members drive any session of the project', async () => {
    const { prisma, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row());
    await expect(sessions.appendChunk('p1', service, undefined, 'docs', 's1', 0, Buffer.alloc(8 * MiB))).resolves.toBeTruthy();
    await expect(sessions.appendChunk('p1', dashboard, 'member-1', 'docs', 's1', 0, Buffer.alloc(8 * MiB))).resolves.toBeTruthy();
  });
});

describe('complete / abort', () => {
  const full = row({
    uploadedSize: BigInt(20 * MiB),
    parts: [
      { part: 3, etag: 'e3', size: 4 * MiB },
      { part: 1, etag: 'e1', size: 8 * MiB },
      { part: 2, etag: 'e2', size: 8 * MiB },
    ],
  });

  it('assembles the parts in order, verifies the size and marks the session completed', async () => {
    const { prisma, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(full);
    storage.statObjectIn.mockResolvedValue({ size: 20 * MiB, etag: 'final', lastModified: new Date(0), metaData: { 'content-type': 'video/mp4' } });

    const result = await sessions.complete('p1', alice, undefined, 'docs', 's1');

    expect(storage.finishMultipart).toHaveBeenCalledWith('bf-proj-docs', 'big/video.mp4', 'mp-1', [
      { part: 1, etag: 'e1' },
      { part: 2, etag: 'e2' },
      { part: 3, etag: 'e3' },
    ]);
    expect(prisma.storageUploadSession.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { status: 'completed' } });
    // #322: the assembled object counts toward the quota at once (the stat before it is the replaced size).
    expect(storage.recordGrowth).toHaveBeenCalledWith(expect.anything(), 20 * MiB, 20 * MiB);
    expect(result).toEqual({
      name: 'big/video.mp4',
      size: 20 * MiB,
      contentType: 'video/mp4',
      lastModified: new Date(0),
      etag: 'final',
      sessionId: 's1',
    });
  });

  it('answers a repeated complete with the file, after a finished one and after one that was cut off', async () => {
    const { prisma, storage, sessions } = build();
    const lastModified = new Date(Date.now() + 1000);
    storage.statObjectIn.mockResolvedValue({ size: 20 * MiB, etag: 'final', lastModified, metaData: {} });

    prisma.storageUploadSession.findUnique.mockResolvedValue({ ...full, status: 'completed' });
    expect(await sessions.complete('p1', alice, undefined, 'docs', 's1')).toMatchObject({ etag: 'final', size: 20 * MiB });
    expect(storage.finishMultipart).not.toHaveBeenCalled();

    prisma.storageUploadSession.findUnique.mockResolvedValue(full);
    storage.finishMultipart.mockRejectedValue(Object.assign(new Error('gone'), { code: 'NoSuchUpload' }));
    expect(await sessions.complete('p1', alice, undefined, 'docs', 's1')).toMatchObject({ etag: 'final' });
    expect(prisma.storageUploadSession.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { status: 'completed' } });
    expect(storage.recordGrowth).not.toHaveBeenCalled();
  });

  it('does not take an older file of the same name for the upload', async () => {
    const { prisma, storage, sessions } = build();
    storage.statObjectIn.mockResolvedValue({ size: 20 * MiB, etag: 'old', lastModified: new Date(0), metaData: {} });
    prisma.storageUploadSession.findUnique.mockResolvedValue({ ...full, status: 'completed' });
    await expect(sessions.complete('p1', alice, undefined, 'docs', 's1')).rejects.toMatchObject({ status: 410 });
    prisma.storageUploadSession.findUnique.mockResolvedValue(full);
    storage.finishMultipart.mockRejectedValue(Object.assign(new Error('gone'), { code: 'NoSuchUpload' }));
    await expect(sessions.complete('p1', alice, undefined, 'docs', 's1')).rejects.toThrow('gone');
  });

  it('checks the plan quota again before assembling, and leaves the session open when it is full', async () => {
    const { prisma, quota, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(full);
    quota.assertCanUploadStorage.mockRejectedValueOnce(new Error('Storage limit exceeded'));
    await expect(sessions.complete('p1', alice, undefined, 'docs', 's1')).rejects.toThrow(/Storage limit exceeded/);
    expect(quota.assertCanUploadStorage).toHaveBeenCalledWith('t1', 20 * MiB);
    expect(storage.finishMultipart).not.toHaveBeenCalled();
    expect(storage.abortMultipart).not.toHaveBeenCalled();
    expect(storage.recordGrowth).not.toHaveBeenCalled();
    expect(prisma.storageUploadSession.update).not.toHaveBeenCalled();
  });

  it('refuses to complete before every byte arrived', async () => {
    const { prisma, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row({ uploadedSize: BigInt(8 * MiB) }));
    await expect(sessions.complete('p1', alice, undefined, 'docs', 's1')).rejects.toThrow(/Upload incomplete: 8388608 of 20971520/);
    expect(storage.finishMultipart).not.toHaveBeenCalled();
  });

  it('reports a size mismatch after assembly instead of claiming success', async () => {
    const { prisma, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(full);
    storage.statObjectIn.mockResolvedValue({ size: 1, metaData: {} });
    await expect(sessions.complete('p1', alice, undefined, 'docs', 's1')).rejects.toThrow(/Assembled object is 1 bytes/);
    expect(prisma.storageUploadSession.update).not.toHaveBeenCalled();
  });

  it('abort tears down the multipart upload once and is a no-op on a finished session', async () => {
    const { prisma, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row());
    await sessions.abort('p1', alice, undefined, 'docs', 's1');
    expect(storage.abortMultipart).toHaveBeenCalledWith('bf-proj-docs', 'big/video.mp4', 'mp-1');
    expect(prisma.storageUploadSession.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { status: 'aborted' } });

    prisma.storageUploadSession.findUnique.mockResolvedValue(row({ status: 'completed' }));
    await sessions.abort('p1', alice, undefined, 'docs', 's1');
    expect(storage.abortMultipart).toHaveBeenCalledTimes(1);
  });
});

describe('parallel completes and the plan quota (#451)', () => {
  /** A Redis double with real SET NX / compare-and-delete semantics. */
  function lockingRedis(client: any) {
    const held = new Map<string, string>();
    client.set.mockImplementation(async (k: string, v: string, ..._rest: unknown[]) => {
      if (held.has(k)) return null;
      held.set(k, v);
      return 'OK';
    });
    client.eval.mockImplementation(async (_lua: string, _n: number, k: string, token: string) => {
      if (held.get(k) !== token) return 0;
      held.delete(k);
      return 1;
    });
    return held;
  }
  const session = (id: string) =>
    row({ id, objectKey: `big/${id}.mp4`, uploadedSize: BigInt(20 * MiB), parts: [{ part: 1, etag: 'e1', size: 20 * MiB }] });

  it('two completes that together exceed the quota: exactly one succeeds', async () => {
    const { prisma, redisClient, quota, storage, sessions } = build();
    const held = lockingRedis(redisClient);
    const limit = 30 * MiB;
    let used = 0;
    quota.assertCanUploadStorage.mockImplementation(async (_team: string, bytes: number) => {
      if (used + bytes > limit) throw new Error('Storage limit exceeded');
    });
    storage.recordGrowth.mockImplementation(async (_p: unknown, size: number) => {
      used += size;
    });
    const assembled = new Set<string>();
    storage.finishMultipart.mockImplementation(async (_b: string, key: string) => {
      await new Promise((r) => setTimeout(r, 20));
      assembled.add(key);
    });
    storage.statObjectIn.mockImplementation(async (_b: string, key: string) =>
      assembled.has(key) ? { size: 20 * MiB, etag: 'x', lastModified: new Date(0), metaData: {} } : null,
    );
    prisma.storageUploadSession.findUnique.mockImplementation(async ({ where }: any) => session(where.id));

    const results = await Promise.allSettled([
      sessions.complete('p1', alice, undefined, 'docs', 'a'),
      sessions.complete('p1', alice, undefined, 'docs', 'b'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(refused.reason?.message)).toMatch(/Storage limit exceeded/);
    expect(used).toBe(20 * MiB);
    expect(storage.finishMultipart).toHaveBeenCalledTimes(1);
    expect(held.size).toBe(0);
  });

  it('a lock held past the wait: the complete goes on without it, still under the quota check (SEC-60)', async () => {
    jest.useFakeTimers();
    try {
      const { prisma, redisClient, quota, storage, sessions } = build();
      // Another holder keeps the team's lock for the whole test.
      const held = lockingRedis(redisClient);
      held.set('storage:upcomplete:t1', 'other-holder');
      prisma.storageUploadSession.findUnique.mockResolvedValue(session('a'));
      storage.statObjectIn.mockResolvedValueOnce(null).mockResolvedValue({ size: 20 * MiB, etag: 'x', lastModified: new Date(0), metaData: {} });
      const warn = jest.spyOn((sessions as any).logger, 'warn').mockImplementation(() => undefined);

      // Under the quota: completes once the wait is over.
      const ok = sessions.complete('p1', alice, undefined, 'docs', 'a').catch((e) => e);
      await jest.advanceTimersByTimeAsync(4_000);
      expect(storage.finishMultipart).not.toHaveBeenCalled(); // still waiting for the lock
      await jest.advanceTimersByTimeAsync(2_000);
      expect(await ok).toMatchObject({ size: 20 * MiB });
      expect(quota.assertCanUploadStorage).toHaveBeenCalledWith('t1', 20 * MiB);
      expect(storage.finishMultipart).toHaveBeenCalledTimes(1);

      // Over the quota: still refused, nothing assembled.
      quota.assertCanUploadStorage.mockRejectedValueOnce(new Error('Storage limit exceeded'));
      const refused = sessions.complete('p1', alice, undefined, 'docs', 'a').catch((e) => e);
      await jest.advanceTimersByTimeAsync(6_000);
      expect(String((await refused)?.message)).toMatch(/Storage limit exceeded/);
      expect(storage.finishMultipart).toHaveBeenCalledTimes(1);

      // The other holder's lock is never deleted, and the warning names the team once per minute.
      expect(held.get('storage:upcomplete:t1')).toBe('other-holder');
      const busy = warn.mock.calls.filter(([m]) => /complete lock of team t1 still held/.test(String(m)));
      expect(busy).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a free lock is taken and released by its holder only', async () => {
    const { prisma, redisClient, storage, sessions } = build();
    const held = lockingRedis(redisClient);
    prisma.storageUploadSession.findUnique.mockResolvedValue(session('a'));
    storage.statObjectIn.mockResolvedValue({ size: 20 * MiB, etag: 'x', lastModified: new Date(0), metaData: {} });
    let heldWhileAssembling = false;
    storage.finishMultipart.mockImplementationOnce(async () => {
      heldWhileAssembling = held.has('storage:upcomplete:t1');
    });
    await expect(sessions.complete('p1', alice, undefined, 'docs', 'a')).resolves.toMatchObject({ size: 20 * MiB });
    expect(heldWhileAssembling).toBe(true);
    expect(held.size).toBe(0);

    // A lock that expired and was taken by someone else is not deleted by the late release.
    let token = '';
    redisClient.set.mockImplementationOnce(async (k: string, v: string) => {
      token = v;
      held.set(k, v);
      return 'OK';
    });
    storage.finishMultipart.mockImplementationOnce(async () => {
      held.set('storage:upcomplete:t1', 'next-holder'); // TTL ran out, another complete took it
    });
    await sessions.complete('p1', alice, undefined, 'docs', 'a');
    expect(token).not.toBe('next-holder');
    expect(held.get('storage:upcomplete:t1')).toBe('next-holder');
  });

  it('completes as before when Redis is down, and releases the lock after a failure', async () => {
    const { prisma, redisClient, quota, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(session('a'));
    storage.statObjectIn.mockResolvedValueOnce(null).mockResolvedValue({ size: 20 * MiB, etag: 'x', lastModified: new Date(0), metaData: {} });
    redisClient.set.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(sessions.complete('p1', alice, undefined, 'docs', 'a')).resolves.toMatchObject({ size: 20 * MiB });

    quota.assertCanUploadStorage.mockRejectedValueOnce(new Error('Storage limit exceeded'));
    await expect(sessions.complete('p1', alice, undefined, 'docs', 'a')).rejects.toThrow(/Storage limit/);
    expect(redisClient.eval).toHaveBeenCalledWith(expect.any(String), 1, 'storage:upcomplete:t1', expect.any(String));
  });
});

describe('bucket ownership (cross-project)', () => {
  it('a chunk, a complete and an abort stop when the bucket is not this project\'s (no store call)', async () => {
    const { prisma, storage, sessions } = build();
    prisma.storageUploadSession.findUnique.mockResolvedValue(row({ uploadedSize: BigInt(20 * MiB) }));
    storage.resolveProjectBucket.mockRejectedValue(new NotFoundException('Bucket "docs" not found'));

    await expect(sessions.appendChunk('p1', alice, undefined, 'docs', 's1', 20 * MiB - 8 * MiB, Buffer.alloc(8 * MiB))).rejects.toBeDefined();
    await expect(sessions.complete('p1', alice, undefined, 'docs', 's1')).rejects.toBeInstanceOf(NotFoundException);
    prisma.storageUploadSession.findUnique.mockResolvedValue(row());
    await expect(sessions.abort('p1', alice, undefined, 'docs', 's1')).rejects.toBeInstanceOf(NotFoundException);
    expect(storage.putPart).not.toHaveBeenCalled();
    expect(storage.finishMultipart).not.toHaveBeenCalled();
    expect(storage.abortMultipart).not.toHaveBeenCalled();
    expect(storage.resolveProjectBucket).toHaveBeenCalledWith(project, 'docs');
  });

  it('creating a session goes through the checked resolveBucket', async () => {
    const { storage, sessions } = build();
    storage.resolveBucket.mockRejectedValue(new NotFoundException('Bucket "b-x" not found'));
    await expect(
      sessions.createUploadSession('p1', alice, undefined, 'b-x', { path: 'a.bin', size: 10, contentType: 'application/octet-stream' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(storage.beginMultipart).not.toHaveBeenCalled();
  });
});

describe('expireStaleSessions', () => {
  it('aborts and marks stale active sessions, purges old finished rows, and survives store errors', async () => {
    const { prisma, storage, sessions } = build();
    const now = new Date('2026-10-20T12:00:00Z');
    prisma.storageUploadSession.findMany.mockResolvedValue([row({ id: 'a' }), row({ id: 'b', projectId: 'gone' })]);
    prisma.project.findUnique.mockImplementation(async ({ where }) => (where.id === 'gone' ? null : { slug: 'proj', storagePrefix: null }));
    storage.abortMultipart.mockRejectedValueOnce(new Error('store down'));
    prisma.storageUploadSession.deleteMany.mockResolvedValue({ count: 4 });

    const result = await sessions.expireStaleSessions(now);

    expect(prisma.storageUploadSession.findMany).toHaveBeenCalledWith({
      where: { status: 'active', expiresAt: { lt: now } },
      take: 200,
    });
    expect(storage.abortMultipart).toHaveBeenCalledTimes(1);
    expect(prisma.storageUploadSession.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.storageUploadSession.deleteMany).toHaveBeenCalledWith({
      where: { status: { not: 'active' }, updatedAt: { lt: new Date(now.getTime() - 7 * 24 * 3600_000) } },
    });
    expect(result).toEqual({ expired: 2, purged: 4 });
  });

  it('never throws out of the cron', async () => {
    const { prisma, sessions } = build();
    prisma.storageUploadSession.findMany.mockRejectedValue(new Error('db down'));
    await expect(sessions.expireStaleSessions()).resolves.toEqual({ expired: 0, purged: 0 });
  });
});

describe('readRawBody', () => {
  function fakeReq(chunks: Buffer[]) {
    const req: any = Readable.from(chunks);
    req.destroy = jest.fn();
    return req;
  }

  it('concatenates the body', async () => {
    const body = await readRawBody(fakeReq([Buffer.from('ab'), Buffer.from('cd')]), 10);
    expect(body.toString()).toBe('abcd');
  });

  it('stops at the cap with 413 and destroys the request', async () => {
    const req = fakeReq([Buffer.alloc(6), Buffer.alloc(6)]);
    await expect(readRawBody(req, 10)).rejects.toThrow(PayloadTooLargeException);
    expect(req.destroy).toHaveBeenCalled();
  });

  it('refuses a stream that was already consumed', async () => {
    const req: any = { readableEnded: true, on: jest.fn() };
    await expect(readRawBody(req, 10)).rejects.toThrow(/already consumed/);
  });
});
