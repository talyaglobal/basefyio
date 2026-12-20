jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { ForbiddenException } from '@nestjs/common';
import {
  AUTHENTICATED_READ_OWNER_WRITE_ENV,
  StorageAccessService,
  decide,
  initialBucketMode,
  isPolicyMode,
  writeGate,
} from './storage-access.service';
import type { StorageCaller } from './storage-caller';

/** #606: "Signed-in users only" lets any signed-in user overwrite and delete another user's file. */
const alice: StorageCaller = { kind: 'authenticated', sub: 'alice' };
const bob: StorageCaller = { kind: 'authenticated', sub: 'bob' };
const anon: StorageCaller = { kind: 'anon' };
const service: StorageCaller = { kind: 'service' };
const aliceFile = { metaData: { owner: 'alice' } };

function build(mode: string) {
  const prisma = { storagePolicy: { findMany: jest.fn().mockResolvedValue([{ bucket: 'b', pathPrefix: '', mode }]) } };
  const access = new StorageAccessService(prisma as any);
  const warn = jest.spyOn((access as any).logger, 'warn').mockImplementation(() => undefined);
  return { access, warn };
}

const saved = process.env[AUTHENTICATED_READ_OWNER_WRITE_ENV];
afterEach(() => {
  if (saved === undefined) delete process.env[AUTHENTICATED_READ_OWNER_WRITE_ENV];
  else process.env[AUTHENTICATED_READ_OWNER_WRITE_ENV] = saved;
});

describe('owner-write: signed-in read, owner write', () => {
  it('is a valid rule, also when a bucket is created, and fits the stored column', () => {
    expect(isPolicyMode('owner-write')).toBe(true);
    expect(initialBucketMode(false, 'owner-write')).toBe('owner-write');
    expect('owner-write'.length).toBeLessThanOrEqual(24);
  });

  it('reads like authenticated-read', () => {
    expect(decide(bob, 'owner-write', 'alice')).toBe('allow');
    expect(decide(anon, 'owner-write', 'alice')).toBe('deny-anon');
  });

  it("refuses another user's overwrite, delete and move; the owner and the service key pass", async () => {
    const { access } = build('owner-write');
    const stat = jest.fn(async () => aliceFile);
    expect(() => access.assertCanOverwrite(bob, 'owner-write', aliceFile, 'a.txt')).toThrow(/Only the owner of "a.txt" can overwrite it/);
    access.assertCanOverwrite(alice, 'owner-write', aliceFile, 'a.txt');
    access.assertCanOverwrite(bob, 'owner-write', null, 'new.txt'); // a new key is free
    await expect(access.assertCanWriteOver(bob, 'p1', 'b', 'a.txt', stat, async () => true)).rejects.toThrow(ForbiddenException);
    await expect(access.assertCanModifyAll(bob, 'p1', 'b', ['a.txt'], stat, 'delete')).rejects.toThrow(/can delete it/);
    await expect(access.assertCanModifyAll(bob, 'p1', 'b', ['a.txt'], stat, 'move')).rejects.toThrow(/can move it/);
    await expect(access.assertCanModifyAll(bob, 'p1', 'b', ['dir/'], stat, 'delete')).rejects.toThrow(/folder/);
    await access.assertCanModifyAll(alice, 'p1', 'b', ['a.txt'], stat, 'delete');
    await access.assertCanModifyAll(service, 'p1', 'b', ['a.txt', 'dir/'], stat, 'delete');
  });
});

describe('authenticated-read writes (STORAGE_AUTHENTICATED_READ_OWNER_WRITE)', () => {
  it('off (default): writes pass as before and the would-be refusals are counted', async () => {
    delete process.env[AUTHENTICATED_READ_OWNER_WRITE_ENV];
    expect(writeGate('authenticated-read')).toBe('count');
    const { access, warn } = build('authenticated-read');
    const stat = jest.fn(async () => aliceFile);
    access.assertCanOverwrite(bob, 'authenticated-read', aliceFile, 'a.txt');
    await access.assertCanModifyAll(bob, 'p1', 'b', ['a.txt', 'dir/'], stat, 'delete');
    await access.assertCanModifyAll(alice, 'p1', 'b', ['a.txt'], stat, 'delete'); // own file: nothing to count
    expect((access as any).ownerWriteWouldDeny.total).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/^would-deny: STORAGE_AUTHENTICATED_READ_OWNER_WRITE=on/);
  });

  it('on: authenticated-read writes follow owner-write', async () => {
    process.env[AUTHENTICATED_READ_OWNER_WRITE_ENV] = 'on';
    expect(writeGate('authenticated-read')).toBe('owner');
    const { access } = build('authenticated-read');
    const stat = jest.fn(async () => aliceFile);
    expect(() => access.assertCanOverwrite(bob, 'authenticated-read', aliceFile, 'a.txt')).toThrow(/can overwrite it/);
    await expect(access.assertCanModifyAll(bob, 'p1', 'b', ['a.txt'], stat, 'delete')).rejects.toThrow(/can delete it/);
    await access.assertCanModifyAll(alice, 'p1', 'b', ['a.txt'], stat, 'delete');
    // Reads are unchanged.
    expect(decide(bob, 'authenticated-read', 'alice')).toBe('allow');
  });

  it('the other rules are untouched by the switch', () => {
    process.env[AUTHENTICATED_READ_OWNER_WRITE_ENV] = 'on';
    expect(writeGate('owner-only')).toBe('owner');
    expect(writeGate('public-read')).toBe('free');
    expect(writeGate(null)).toBe('free');
  });
});
