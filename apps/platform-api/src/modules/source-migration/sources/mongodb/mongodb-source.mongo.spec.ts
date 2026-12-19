/**
 * The MongoDB source against a real server: introspection (views, time-series, GridFS, users, indexes), the
 * proposal, and paging by `_id` across every type bracket, compared with the server's own `_id` order. Runs only
 * with MONGO_TEST_URL (a throwaway server without TLS, such as the CI service container), e.g.
 *   MONGO_TEST_URL=mongodb://127.0.0.1:27017 npx jest mongodb-source.mongo
 * The connection goes through the real dialer (loopback allowed) with TLS off for the test server only.
 */
import * as os from 'os';
import { Binary, Decimal128, Int32, Long, MaxKey, MinKey, MongoClient, ObjectId, Timestamp, UUID, type Db } from 'mongodb';
import { LoopbackDialer } from '../postgres/loopback-dialer.testing-spec';
import { mongoCredentialsFromInput } from './mongodb-credentials';
import { MongoSource, type MongoSession } from './mongodb-source';
import { idKey } from './mongodb-values';
import { loopbackMongoString, noDns } from './fake-mongo.testing-spec';
import { INDEX_REASONS } from './mongodb-indexes';

const URL_ = process.env.MONGO_TEST_URL;
const d = URL_ ? describe : describe.skip;

d('MongoDB source against a real server', () => {
  const DB = `mig_src_${Date.now().toString(36)}`;
  let client: MongoClient;
  let db: Db;
  let session: MongoSession;

  const mixedIds: unknown[] = [
    new MinKey(),
    null,
    -5,
    new Int32(3),
    Long.fromString('9007199254740993'),
    2.5,
    Decimal128.fromString('4.25'),
    '',
    'a',
    'b',
    { k: 1 },
    { k: 2, z: 'x' },
    new Binary(Buffer.from('bin')),
    new UUID('0f8fad5b-d9cb-469f-a165-70867728950e'),
    new ObjectId('64b7f0c2a1b2c3d4e5f60701'),
    new ObjectId('64b7f0c2a1b2c3d4e5f60702'),
    false,
    true,
    new Date('2020-01-01T00:00:00Z'),
    new Timestamp({ t: 5, i: 1 }),
    new MaxKey(),
  ];

  beforeAll(async () => {
    client = new MongoClient(URL_!, { serverSelectionTimeoutMS: 10_000, runtimeAdapters: { os } });
    await client.connect();
    db = client.db(DB);
    await db.collection('mixed').insertMany(mixedIds.map((_id, n) => ({ _id, n })) as any[]);
    await db.collection('users').insertMany([
      { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60711'), name: 'Batuhan', company: 'technoplatz', email: 'b@example.com', at: new Date() },
      { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60712'), name: 'Ada', company: 'technoplatz', email: 'a@example.com', loc: { type: 'Point', coordinates: [29, 41] } },
    ]);
    await db.collection('users').createIndex({ company: 1, name: -1 });
    await db.collection('users').createIndex({ email: 1 }, { unique: true });
    await db.collection('users').createIndex({ at: 1 }, { expireAfterSeconds: 3600 });
    await db.collection('users').createIndex({ name: 'text' });
    await db.collection('users').createIndex({ loc: '2dsphere' });
    await db.createCollection('active', { viewOn: 'users', pipeline: [{ $match: { company: 'technoplatz' } }] });
    await db.createCollection('metrics', { timeseries: { timeField: 't' } });
    await db.collection('fs.files').insertOne({ filename: 'a.txt', length: 1 });
    await db.collection('fs.chunks').insertOne({ n: 0, data: new Binary(Buffer.from('x')) });
    await db.command({ createUser: 'mig_reader', pwd: 'x-Pa55-unused', roles: [{ role: 'read', db: DB }] }).catch(() => undefined);

    const dialer = new LoopbackDialer(true);
    session = await new MongoSource({ plainForTests: true, dns: noDns }).open(
      mongoCredentialsFromInput({ connectionString: loopbackMongoString(URL_!, DB), database: DB }),
      dialer,
    );
    expect(dialer.checks).toBeGreaterThan(0);
  }, 60_000);

  afterAll(async () => {
    await session?.close();
    await db?.command({ dropUser: 'mig_reader' }).catch(() => undefined);
    await db?.dropDatabase().catch(() => undefined);
    await client?.close();
  });

  it('summary: version, size, counts, member', async () => {
    const s = await session.summary();
    expect(s.version).toMatch(/^MongoDB \d+\.\d+/);
    expect(s.bytes).toBeGreaterThan(0);
    expect(s.counts.units).toBe(2);
    expect(s.member).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(s.database).toBe(DB);
    // The test server has no access control: anyone can write.
    expect(s.canWrite).toBe(true);
  });

  it('introspect: plain collections only, the rest reported by name', async () => {
    const c = await session.introspect();
    expect(c.units.map((u) => u.name)).toEqual(['mixed', 'users']);
    expect(c.units.find((u) => u.name === 'mixed')!.estimatedRows).toBe(mixedIds.length);
    const kinds = c.notMigrated.map((e) => `${e.kind}:${e.name ?? ''}:${(e.ids ?? []).join(',')}`);
    expect(kinds).toEqual(expect.arrayContaining(['view::active', 'collection::metrics', 'file bucket:fs:']));
    expect(c.notMigrated.find((e) => e.kind === 'database user')?.ids ?? []).toContain('mig_reader');
  });

  it('proposal: fields, indexes created and reported', async () => {
    const p = await session.propose({ sampleSize: 50 });
    const users = p.units.find((u) => u.source === 'users')!;
    expect(users.fields.map((f) => f.path)).toEqual(expect.arrayContaining(['_id', 'name', 'company', 'email']));
    const plan = await session.indexPlan('users', 'users');
    expect(plan.create.map((i) => i.paths)).toEqual(expect.arrayContaining([['company', 'name'], ['email']]));
    const reported = plan.notMigrated.map((e) => e.reason);
    expect(reported).toEqual(expect.arrayContaining([INDEX_REASONS.unique, INDEX_REASONS.ttl, INDEX_REASONS.text, INDEX_REASONS.geo]));
  });

  it.each([[1], [3], [500]])('pages read every _id once, in the server order, across type brackets (page size %i)', async (limit) => {
    const expected = (await db.collection('mixed').find({}, { sort: { _id: 1 } }).toArray()).map((x) => idKey(x._id));
    const got: string[] = [];
    for await (const page of session.pages('mixed', { limit })) got.push(...page.documents.map((x) => idKey(x.doc._id)));
    expect(got).toEqual(expected);
  });

  it('resumes after every cursor without gaps or repeats', async () => {
    const expected = (await db.collection('mixed').find({}, { sort: { _id: 1 } }).toArray()).map((x) => idKey(x._id));
    for (let i = 0; i < expected.length; i++) {
      const got: string[] = [];
      for await (const page of session.pages('mixed', { after: expected[i], limit: 2 })) got.push(...page.documents.map((x) => idKey(x.doc._id)));
      expect(got).toEqual(expected.slice(i + 1));
    }
  });
});
