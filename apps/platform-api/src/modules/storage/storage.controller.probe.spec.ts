jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('./storage.service', () => ({ StorageService: class {} }));
jest.mock('./image-transform.service', () => ({ ImageTransformService: class {} }));
jest.mock('../projects/project-activity.service', () => ({ ProjectActivityService: class {}, ProjectActivityKind: {} }));
jest.mock('../../common/guards/jwt-or-apikey.guard', () => ({ JwtOrApiKeyGuard: class JwtOrApiKeyGuard {} }));

import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { StorageController } from './storage.controller';
import { StorageAccessService } from './storage-access.service';

/**
 * Security tick 2026-12-19:
 *  - L3: `public-url` told an end user "private" for a private bucket and "not found" for a missing
 *    one, so private bucket names could be probed. Both now answer "not found" to an end user.
 *  - L4: `objects/exists` reported any path, also another user's file under an owner-only rule.
 */
const anon = { apiKeyPayload: { projectId: 'p1', role: 'anon', dbRole: 'anon' } } as any;
const alice = { apiKeyPayload: { projectId: 'p1', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub: 'alice' } } } as any;
const service = { apiKeyPayload: { projectId: 'p1', role: 'service', dbRole: 'service_role' } } as any;
const member = { user: { sub: 'team-member-1' } } as any;

function build(opts: { rules?: Array<{ bucket: string; pathPrefix: string; mode: string }> } = {}) {
  const prisma = {
    project: { findUnique: jest.fn().mockResolvedValue({ storageAuthz: 'presets' }) },
    storagePolicy: { findMany: jest.fn().mockResolvedValue(opts.rules ?? []) },
  };
  const access = new StorageAccessService(prisma as any);
  const owners: Record<string, string> = { 'alice.txt': 'alice', 'bob.txt': 'bob' };
  const storage = {
    getPublicUrl: jest.fn(async (_p: string, _u: string | undefined, bucket: string) => {
      if (bucket === 'missing') throw new NotFoundException(`Bucket "${bucket}" not found`);
      return bucket === 'assets' ? { public: true, url: 'https://files/assets/a' } : { public: false, url: null };
    }),
    findExistingObjects: jest.fn(async (_p: string, _u: string | undefined, _b: string, paths: string[]) => paths),
    resolveBucket: jest.fn().mockResolvedValue({ minioBucket: 'bf-p-docs' }),
    statObjectIn: jest.fn(async (_b: string, key: string) => (owners[key] ? { metaData: { owner: owners[key] } } : { metaData: {} })),
  };
  const controller = new StorageController(storage as any, {} as any, {} as any, access, {} as any);
  return { controller, storage };
}

describe('public-url does not tell a private bucket from a missing one (L3)', () => {
  it.each([
    ['the anon key', anon],
    ['an end user', alice],
  ])('%s gets the same "not found" for both', async (_label, req) => {
    const { controller } = build();
    const priv = await controller.getPublicUrl('p1', 'secret', 'a.txt', undefined, req).catch((e: unknown) => e);
    const missing = await controller.getPublicUrl('p1', 'missing', 'a.txt', undefined, req).catch((e: unknown) => e);
    expect(priv).toBeInstanceOf(NotFoundException);
    expect(missing).toBeInstanceOf(NotFoundException);
    expect((priv as Error).message).toBe('Bucket "secret" not found');
    expect((missing as Error).message).toBe('Bucket "missing" not found');
  });

  it('a public bucket still answers its URL to anyone', async () => {
    const { controller } = build();
    await expect(controller.getPublicUrl('p1', 'assets', 'a', undefined, anon)).resolves.toEqual({ public: true, url: 'https://files/assets/a' });
  });

  it('the service key and dashboard members still learn that a bucket is private', async () => {
    const { controller } = build();
    await expect(controller.getPublicUrl('p1', 'secret', 'a', undefined, service)).resolves.toEqual({ public: false, url: null });
    await expect(controller.getPublicUrl('p1', 'secret', 'a', { sub: 'team-member-1' } as any, member)).resolves.toEqual({ public: false, url: null });
  });
});

describe('objects/exists applies the owner-only rule (L4)', () => {
  const ownerOnly = [{ bucket: 'docs', pathPrefix: '', mode: 'owner-only' }];

  it('an end user learns only about their own files under owner-only', async () => {
    const { controller } = build({ rules: ownerOnly });
    await expect(controller.findExisting('p1', 'docs', { paths: ['alice.txt', 'bob.txt', 'untagged.txt'] }, undefined, alice)).resolves.toEqual({
      existing: ['alice.txt'],
    });
  });

  it('the service key and dashboard members see every existing path', async () => {
    const { controller } = build({ rules: ownerOnly });
    await expect(controller.findExisting('p1', 'docs', { paths: ['alice.txt', 'bob.txt'] }, undefined, service)).resolves.toEqual({
      existing: ['alice.txt', 'bob.txt'],
    });
    await expect(controller.findExisting('p1', 'docs', { paths: ['alice.txt', 'bob.txt'] }, { sub: 'team-member-1' } as any, member)).resolves.toEqual({
      existing: ['alice.txt', 'bob.txt'],
    });
  });

  it('resolves the bucket once for 1000 paths, not once per path', async () => {
    const { controller, storage } = build({ rules: ownerOnly });
    const paths = Array.from({ length: 1000 }, (_, i) => (i === 0 ? 'alice.txt' : `f${i}.txt`));
    await expect(controller.findExisting('p1', 'docs', { paths }, undefined, alice)).resolves.toEqual({ existing: ['alice.txt'] });
    expect(storage.resolveBucket).toHaveBeenCalledTimes(1);
    expect(storage.statObjectIn).toHaveBeenCalledTimes(1000);
  });

  it('a failed bucket lookup is not remembered as a success', async () => {
    const { controller, storage } = build({ rules: ownerOnly });
    storage.resolveBucket.mockRejectedValueOnce(new NotFoundException('Bucket "docs" not found'));
    await expect(controller.findExisting('p1', 'docs', { paths: ['alice.txt', 'bob.txt'] }, undefined, alice)).rejects.toThrow(NotFoundException);
    expect(storage.resolveBucket).toHaveBeenCalledTimes(1);
  });

  it('a bucket without a rule answers as before', async () => {
    const { controller } = build();
    await expect(controller.findExisting('p1', 'docs', { paths: ['alice.txt', 'bob.txt'] }, undefined, alice)).resolves.toEqual({
      existing: ['alice.txt', 'bob.txt'],
    });
  });
});
