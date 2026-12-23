import { BucketNameInUseException, StorageService } from './storage.service';
import { BUCKET_NAME_RE, isSameBucketAs } from './bucket-names';

/** A bucket keeps the name it was created with (`user_files`), although the store only knows `bf-acme-user-files`. */

type Row = { physicalName: string; projectId: string; name: string | null };

function build(rows: Row[] = [], stored: string[] = rows.map((r) => r.physicalName)) {
  const owners = new Map(rows.map((r) => [r.physicalName, r]));
  const buckets = new Set(stored);
  const projects = [
    { id: 'p1', slug: 'acme', storagePrefix: null, status: 'ACTIVE', teamId: 't1' },
    { id: 'p2', slug: 'other', storagePrefix: null, status: 'ACTIVE', teamId: 't2' },
  ];
  const prisma: any = {
    project: {
      findFirst: jest.fn(async ({ where }: any) => projects.find((p) => p.id === where.id) ?? null),
      findMany: jest.fn(async () => projects),
      count: jest.fn().mockResolvedValue(0),
    },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ role: 'OWNER' }) },
    storageBucketOwner: {
      findUnique: jest.fn(async ({ where }: any) => owners.get(where.physicalName) ?? null),
      findMany: jest.fn(async ({ where }: any) => [...owners.values()].filter((r) => where.physicalName.in.includes(r.physicalName))),
      create: jest.fn(async ({ data }: any) => void owners.set(data.physicalName, data)),
      createMany: jest.fn(async ({ data }: any) => {
        for (const d of data) if (!owners.has(d.physicalName)) owners.set(d.physicalName, { name: null, ...d });
      }),
      updateMany: jest.fn(async ({ where, data }: any) => void Object.assign(owners.get(where.physicalName)!, data)),
      deleteMany: jest.fn(async ({ where }: any) => void owners.delete(where.physicalName)),
    },
  };
  const cfg: Record<string, unknown> = {
    'minio.endpoint': 'minio',
    'minio.port': 9000,
    'minio.publicEndpoint': 'files.example.com',
    'minio.publicPort': 443,
    'minio.publicSsl': 'true',
  };
  const config = { get: (k: string) => cfg[k], getOrThrow: (k: string) => cfg[k] ?? 'x' };
  const svc = new StorageService(prisma, config as any, { assertCanUploadStorage: jest.fn() } as any);
  const client = {
    bucketExists: jest.fn(async (b: string) => buckets.has(b)),
    makeBucket: jest.fn(async (b: string) => void buckets.add(b)),
    listBuckets: jest.fn(async () => [...buckets].map((name) => ({ name, creationDate: new Date(0) }))),
  };
  (svc as any).client = client;
  return { svc, client, owners };
}

const names = async (svc: StorageService) => (await svc.listBucketNames('p1')).map((b) => b.name).sort();

describe('bucket names', () => {
  it.each(['user_files', 'Customer Docs', 'assets.v2', 'ab', 'x', 'my-docs'])('creates "%s" and lists it under that name', async (name) => {
    const { svc } = build();
    await svc.createBucket('p1', undefined, name);
    expect(await names(svc)).toEqual([name]);
  });

  it.each(['', '-a', 'a-', '_a', 'a ', '../x', 'a/b', 'a\nb', `a${'b'.repeat(63)}`])('refuses %j', async (name) => {
    const { svc, client } = build();
    await expect(svc.createBucket('p1', undefined, name)).rejects.toThrow(/1-63 characters/);
    expect(client.makeBucket).not.toHaveBeenCalled();
  });

  it('refuses a name the store has no room for, and says how long it may be', async () => {
    const { svc } = build();
    await expect(svc.createBucket('p1', undefined, 'a'.repeat(60))).rejects.toThrow('use at most 55 characters');
    await expect(svc.createBucket('p1', undefined, 'a'.repeat(55))).resolves.toBeDefined();
  });

  it('never hands one bucket out for another that shares its storage name', async () => {
    const { svc } = build();
    await svc.createBucket('p1', undefined, 'user_files');
    const err = await svc.createBucket('p1', undefined, 'user-files').catch((e) => e);
    expect(err).toBeInstanceOf(BucketNameInUseException);
    expect(err.message).toContain('"user_files"');
    const again = await svc.createBucket('p1', undefined, 'user_files').catch((e) => e);
    expect(again).not.toBeInstanceOf(BucketNameInUseException);
    expect(again.message).toBe('Bucket "user_files" already exists');
  });

  it('treats a bucket made before names were kept as its lower-case name, recorded or not', async () => {
    for (const rows of [[{ physicalName: 'bf-acme-user-files', projectId: 'p1', name: null }], []]) {
      const { svc } = build(rows, ['bf-acme-user-files']);
      expect(await names(svc)).toEqual(['user-files']);
      expect(await svc.createBucket('p1', undefined, 'user_files').catch((e) => e)).toBeInstanceOf(BucketNameInUseException);
      const same = await svc.createBucket('p1', undefined, 'User-Files').catch((e) => e);
      expect(same.message).toBe('Bucket "User-Files" already exists');
      expect(same).not.toBeInstanceOf(BucketNameInUseException);
    }
  });

  it('gives a bucket that replaces a removed one its own name', async () => {
    const { svc } = build([{ physicalName: 'bf-acme-user-files', projectId: 'p1', name: 'user-files' }], []);
    await svc.createBucket('p1', undefined, 'user_files');
    expect(await names(svc)).toEqual(['user_files']);
  });

  it("does not name another project's bucket", async () => {
    const { svc } = build([{ physicalName: 'bf-acme-user-files', projectId: 'p2', name: 'secret_name' }]);
    const err = await svc.createBucket('p1', undefined, 'user_files').catch((e) => e);
    expect(err.message).toBe('Bucket "user_files" already exists');
  });

  it('compares a recorded name letter by letter', () => {
    expect(isSameBucketAs('Docs', 'docs', 'docs')).toBe(false);
    expect(isSameBucketAs('Docs', 'docs', null)).toBe(true);
    expect(BUCKET_NAME_RE.test('a..b')).toBe(true);
  });
});
