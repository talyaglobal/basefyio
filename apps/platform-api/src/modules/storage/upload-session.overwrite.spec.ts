jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('../billing/quota.service', () => ({ QuotaService: class {} }));
jest.mock('./storage.service', () => ({ StorageService: class {} }));

import { ForbiddenException } from '@nestjs/common';
import { UploadSessionService } from './upload-session.service';
import { StorageAccessService } from './storage-access.service';
import type { StorageCaller } from './storage-caller';

/**
 * Security audit 2026-12-08 (upload-session-overwrite-guard-missing): a resumable upload could
 * replace another end user's file that the single-request upload refuses to overwrite: in a
 * private bucket with no access rule, and in an owner-only location when the victim's file
 * appeared after the session was opened. The same rule now runs when the session opens and
 * again, against the object present at that moment, when it completes.
 */
const MiB = 1024 * 1024;
const alice: StorageCaller = { kind: 'authenticated', sub: 'alice' };
const bob: StorageCaller = { kind: 'authenticated', sub: 'bob' };
const service: StorageCaller = { kind: 'service' };
const project = { id: 'p1', teamId: 't1', slug: 'proj', storagePrefix: null };

function sessionRow(overrides: Partial<any> = {}) {
  return {
    id: 's1',
    projectId: 'p1',
    bucket: 'docs',
    objectKey: 'shared/report.pdf',
    contentType: 'application/pdf',
    totalSize: BigInt(8 * MiB),
    uploadedSize: BigInt(8 * MiB),
    chunkSize: 8 * MiB,
    uploadId: 'mp-1',
    parts: [{ part: 1, etag: 'e1', size: 8 * MiB }],
    ownerSub: 'bob',
    callerKind: 'authenticated',
    status: 'active',
    expiresAt: new Date(Date.now() + 3600_000),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function build(opts: { policies?: any[]; bucketPublic?: boolean; existing?: () => any }) {
  const prisma = {
    storageUploadSession: {
      create: jest.fn(async ({ data }: any) => sessionRow({ ...data, id: 'new', uploadedSize: BigInt(0), parts: [] })),
      findUnique: jest.fn(async () => sessionRow()),
      update: jest.fn(async () => undefined),
    },
    storagePolicy: { findMany: jest.fn(async () => opts.policies ?? []) },
  };
  const existing = opts.existing ?? (() => null);
  const storage = {
    resolveBucket: jest.fn(async () => ({ project, minioBucket: 'bf-proj-docs' })),
    resolveProject: jest.fn(async () => project),
    resolveProjectBucket: jest.fn(async () => 'bf-proj-docs'),
    bucketIsPublic: jest.fn(async () => opts.bucketPublic ?? false),
    statObjectIn: jest.fn(async () => existing()),
    beginMultipart: jest.fn(async () => 'mp-1'),
    finishMultipart: jest.fn(async () => undefined),
    abortMultipart: jest.fn(async () => undefined),
    recordGrowth: jest.fn(async () => undefined),
  };
  const access = new StorageAccessService(prisma as any);
  const sessions = new UploadSessionService(
    prisma as any,
    { get: () => undefined } as any,
    { getClient: () => ({ set: async () => 'OK', del: async () => 1 }) } as any,
    { assertCanUploadStorage: jest.fn(async () => undefined) } as any,
    storage as any,
    access,
  );
  return { sessions, storage, prisma };
}

const aliceFile = { size: 10, metaData: { owner: 'alice' } };
const create = (s: UploadSessionService, caller: StorageCaller) =>
  s.createUploadSession('p1', caller, undefined, 'docs', { path: 'shared/report.pdf', size: 8 * MiB } as any);

describe('resumable upload overwrite protection', () => {
  it("refuses to open a session over another user's file in a rule-less private bucket", async () => {
    const { sessions, storage } = build({ existing: () => aliceFile });
    await expect(create(sessions, bob)).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.beginMultipart).not.toHaveBeenCalled();
  });

  it("refuses to complete over another user's owner-only file that appeared after the session opened", async () => {
    const policies = [{ projectId: 'p1', bucket: 'docs', pathPrefix: '', mode: 'owner-only' }];
    const { sessions, storage, prisma } = build({ policies, existing: () => aliceFile });
    await expect(sessions.complete('p1', bob, undefined, 'docs', 's1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.finishMultipart).not.toHaveBeenCalled();
    expect(storage.abortMultipart).toHaveBeenCalledWith('bf-proj-docs', 'shared/report.pdf', 'mp-1');
    expect(prisma.storageUploadSession.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { status: 'aborted' } });
  });

  it("refuses to complete over another user's file in a rule-less private bucket", async () => {
    const { sessions, storage } = build({ existing: () => aliceFile });
    await expect(sessions.complete('p1', bob, undefined, 'docs', 's1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.finishMultipart).not.toHaveBeenCalled();
  });

  // Legitimate paths
  it('opens and completes over the caller\'s own file and over a new key', async () => {
    let current: any = { size: 10, metaData: { owner: 'bob' } };
    const { sessions, storage } = build({ existing: () => current });
    await expect(create(sessions, bob)).resolves.toBeDefined();
    current = null;
    await expect(create(sessions, bob)).resolves.toBeDefined();
    storage.statObjectIn.mockImplementation(async () => ({ size: 8 * MiB, metaData: { owner: 'bob' } }));
    await expect(sessions.complete('p1', bob, undefined, 'docs', 's1')).resolves.toMatchObject({ size: 8 * MiB });
    expect(storage.finishMultipart).toHaveBeenCalled();
  });

  it('lets anyone overwrite in a public rule-less bucket, as the single-request upload does', async () => {
    const { sessions } = build({ bucketPublic: true, existing: () => aliceFile });
    await expect(create(sessions, bob)).resolves.toBeDefined();
  });

  it('never restricts the service key', async () => {
    const policies = [{ projectId: 'p1', bucket: 'docs', pathPrefix: '', mode: 'owner-only' }];
    const { sessions, storage } = build({ policies, existing: () => aliceFile });
    await expect(create(sessions, service)).resolves.toBeDefined();
    storage.statObjectIn.mockImplementation(async () => ({ size: 8 * MiB, metaData: { owner: 'alice' } }));
    await expect(
      sessions.complete('p1', service, undefined, 'docs', 's1'),
    ).resolves.toBeDefined();
  });
});
