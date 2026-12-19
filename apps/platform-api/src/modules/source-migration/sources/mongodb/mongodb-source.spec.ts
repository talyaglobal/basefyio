import { MaxKey, MinKey, ObjectId, Timestamp, UUID } from 'mongodb';
import { canWriteFrom, MongoSession, OVERSIZED_BSON_BYTES, type MongoPage } from './mongodb-source';
import { idKey } from './mongodb-values';
import { INDEX_REASONS } from './mongodb-indexes';
import { compareIds, fakeReader, type FakeCollection } from './fake-mongo.testing-spec';

function session(collections: Record<string, FakeCollection>, opts: Parameters<typeof fakeReader>[1] = {}, budget?: number) {
  const reader = fakeReader(collections, opts);
  return { reader, s: new MongoSession(reader, 'app', 'db.example.com:27017', opts.hello ?? { setName: 'rs0' }, 'pw', budget ? { sampleBudgetBytes: budget } : {}) };
}

async function allPages(s: MongoSession, unit: string, opts: { after?: string; limit?: number } = {}): Promise<MongoPage[]> {
  const out: MongoPage[] = [];
  for await (const p of s.pages(unit, opts)) out.push(p);
  return out;
}

const users: FakeCollection = {
  docs: [
    { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60701'), name: 'Batuhan', company: 'technoplatz', age: 30 },
    { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60702'), name: 'Ada', company: 'technoplatz', 'bad.key': 1 },
    { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60703'), name: 'Huge', blob: 'x'.repeat(1024 * 1024 + 10) },
  ],
  indexes: [
    { name: '_id_', key: { _id: 1 } },
    { name: 'company_1', key: { company: 1 } },
    { name: 'email_1', key: { email: 1 }, unique: true },
    { name: 'ttl_1', key: { createdAt: 1 }, expireAfterSeconds: 3600 },
  ],
};

describe('introspect', () => {
  it('lists plain collections with counts and reports views, time-series, file buckets and users by name', async () => {
    const { s } = session(
      {
        users,
        orders: { docs: [{ _id: 1 }] },
        active_users: { docs: [], type: 'view' },
        metrics: { docs: [], type: 'timeseries' },
        'fs.files': { docs: [{ _id: 1 }, { _id: 2 }] },
        'fs.chunks': { docs: [{ _id: 1 }] },
        'system.profile': { docs: [] },
        'only.files': { docs: [{ _id: 1 }] },
      },
      { users: [{ user: 'app' }, { user: 'reporter' }] },
    );
    const c = await s.introspect();
    expect(c.units.map((u) => [u.name, u.estimatedRows])).toEqual([
      ['only.files', 1],
      ['orders', 1],
      ['users', 3],
    ]);
    expect(c.units.every((u) => typeof u.estimatedBytes === 'number')).toBe(true);
    const by = Object.fromEntries(c.notMigrated.map((e) => [e.kind, e]));
    expect(by.view).toMatchObject({ count: 1, ids: ['active_users'] });
    expect(c.notMigrated.find((e) => e.reason.startsWith('Time-series'))).toMatchObject({ count: 1, ids: ['metrics'] });
    expect(by['file bucket']).toMatchObject({ name: 'fs', count: 2 });
    expect(by['database user']).toMatchObject({ count: 2, ids: ['app', 'reporter'] });
  });

  it('a login that cannot list users still reports that users are not migrated', async () => {
    const { s } = session({ users }, { users: null });
    const c = await s.introspect();
    expect(c.notMigrated.find((e) => e.kind === 'database user')).toMatchObject({ count: 0 });
  });

  it('sends read-only commands only', async () => {
    const { s, reader } = session({ users }, { users: [] });
    await s.summary();
    await s.propose();
    expect(new Set(reader.commands)).toEqual(new Set(['buildInfo', 'dbStats', 'connectionStatus', 'usersInfo', 'collStats']));
  });
});

describe('summary', () => {
  it('reports version, size, counts, kind and the write warning', async () => {
    const { s } = session({ users }, { dbStats: { dataSize: 1234 }, connectionStatus: { authInfo: { authenticatedUsers: [], authenticatedUserPrivileges: [] } } });
    const sum = await s.summary();
    expect(sum).toMatchObject({ version: 'MongoDB 7.0.14', bytes: 1234, counts: { units: 1, rows: 3 }, member: 'db.example.com:27017', database: 'app', kind: 'replica set member' });
    // No users and no privileges listed: a server without access control, anyone can write.
    expect(sum.canWrite).toBe(true);
  });
});

describe('canWriteFrom', () => {
  const st = (privs: unknown[]) => ({ authInfo: { authenticatedUsers: [{ user: 'u', db: 'admin' }], authenticatedUserPrivileges: privs } });
  it.each([
    ['read only on the database', [{ resource: { db: 'app', collection: '' }, actions: ['find', 'listCollections'] }], false],
    ['insert on the database', [{ resource: { db: 'app', collection: 'users' }, actions: ['find', 'insert'] }], true],
    ['readWrite on all databases', [{ resource: { db: '', collection: '' }, actions: ['update'] }], true],
    ['write on another database', [{ resource: { db: 'other', collection: '' }, actions: ['insert'] }], false],
    ['root (any resource)', [{ resource: { anyResource: true }, actions: ['dropDatabase'] }], true],
  ])('%s', (_w, privs, expected) => {
    expect(canWriteFrom(st(privs), 'app')).toBe(expected);
  });
  it('unknown reads as no warning', () => {
    expect(canWriteFrom(null, 'app')).toBe(false);
  });
});

describe('propose', () => {
  it('maps collections, lists fields, counts indexes and reports sample findings', async () => {
    const { s } = session({ users, orders: { docs: [{ _id: 1, total: 9.5, big: 9007199254740993n }] } }, { users: [] });
    const p = await s.propose({ sampleSize: 10 });
    expect(p.source).toBe('mongodb');
    expect(p.target).toBe('NOSQL');
    expect(p.units.map((u) => [u.source, u.target])).toEqual([
      ['orders', 'orders'],
      ['users', 'users'],
    ]);
    const fields = p.units.find((u) => u.source === 'users')!.fields.map((f) => f.path);
    expect(fields).toEqual(expect.arrayContaining(['_id', 'name', 'company']));
    expect(p.sampled).toEqual({ orders: 1, users: 3 });
    const reasons = p.notMigrated.map((e) => e.reason);
    expect(reasons.some((r) => /1 of 3 sampled documents in users break the document size/.test(r))).toBe(true);
    expect(reasons.some((r) => /1 of 3 sampled documents in users have field names/.test(r))).toBe(true);
    expect(reasons.some((r) => /integers beyond 2\^53/.test(r))).toBe(true);
    expect(p.notMigrated.find((e) => e.reason === INDEX_REASONS.ttl)).toMatchObject({ ids: ['ttl_1'] });
    expect(p.notMigrated.find((e) => e.reason === INDEX_REASONS.unique)).toMatchObject({ ids: ['email_1'] });
    expect(p.notes!.join(' ')).toContain('2 indexes will be created');
    expect(p.estimate.rows).toBe(4);
    expect(JSON.stringify(p)).not.toMatch(/fire(base|store)/i);
  });

  it('documents above the oversize mark are counted without being parsed', async () => {
    const big: FakeCollection = { docs: [{ _id: 1, a: 1 }], sizeOf: () => OVERSIZED_BSON_BYTES + 1 };
    const { s } = session({ big }, { users: [] });
    const p = await s.propose();
    expect(p.notMigrated.find((e) => e.kind === 'document')?.count).toBe(1);
    expect(p.units[0].fields).toEqual([]);
  });

  it('stops sampling at the byte budget and says so', async () => {
    const { s } = session({ a: { docs: [{ _id: 1, x: 'y'.repeat(200) }] }, b: { docs: [{ _id: 1, x: 1 }] } }, { users: [] }, 100);
    const p = await s.propose();
    expect(p.sampled).toEqual({ a: 1, b: 0 });
    expect(p.notes![0]).toMatch(/1 collection\(s\) are listed without their fields/);
  });
});

describe('pages by _id', () => {
  const mixed = [
    new MaxKey(),
    new Timestamp({ t: 2, i: 1 }),
    new Date('2020-01-01T00:00:00Z'),
    true,
    false,
    new ObjectId('64b7f0c2a1b2c3d4e5f60702'),
    new ObjectId('64b7f0c2a1b2c3d4e5f60701'),
    new UUID('0f8fad5b-d9cb-469f-a165-70867728950e'),
    { k: 1 },
    'b',
    'a',
    3,
    9007199254740993n,
    1.5,
    null,
    new MinKey(),
  ];
  const coll: FakeCollection = { docs: mixed.map((_id, i) => ({ _id, n: i })) };
  const sorted = [...mixed].sort(compareIds).map(idKey);

  it.each([[1], [2], [5], [500]])('reads every document once, in _id order, across type brackets (page size %i)', async (limit) => {
    const { s } = session({ c: coll });
    const pages = await allPages(s, 'c', { limit });
    const ids = pages.flatMap((p) => p.documents.map((d) => idKey(d.doc._id)));
    expect(ids).toEqual(sorted);
    expect(pages[pages.length - 1].cursor).toBe(sorted[sorted.length - 1]);
  });

  it('resumes after any cursor without gaps or repeats', async () => {
    const { s } = session({ c: coll });
    for (let i = 0; i < sorted.length; i++) {
      const pages = await allPages(s, 'c', { after: sorted[i], limit: 2 });
      expect(pages.flatMap((p) => p.documents.map((d) => idKey(d.doc._id)))).toEqual(sorted.slice(i + 1));
    }
  });

  it('pages by bytes as well as by count', async () => {
    const docs = Array.from({ length: 10 }, (_, i) => ({ _id: i, pad: 'x'.repeat(100) }));
    const { s, reader } = session({ c: { docs } });
    for await (const _ of s.pages('c', { maxBytes: 250 })) void _;
    expect(reader.finds.length).toBeGreaterThan(3);
  });

  it('an empty collection yields nothing', async () => {
    const { s } = session({ c: { docs: [] } });
    expect(await allPages(s, 'c')).toEqual([]);
  });

  it('rows() maps documents to JSON', async () => {
    const { s } = session({ c: { docs: [{ _id: new ObjectId('64b7f0c2a1b2c3d4e5f60701'), at: new Date('2024-01-01T00:00:00Z') }] } });
    const out = [];
    for await (const b of s.rows('c')) out.push(...b.records);
    expect(out).toEqual([{ _id: '64b7f0c2a1b2c3d4e5f60701', at: '2024-01-01T00:00:00.000Z' }]);
  });
});
