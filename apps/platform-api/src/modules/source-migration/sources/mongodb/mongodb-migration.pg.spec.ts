/**
 * A MongoDB migration end to end, from a real MongoDB into a real PostgreSQL, read back the way the SDK reads it
 * (`db.users.findOne({ name: 'Batuhan' })`, `db.users.findMany({ company: 'technoplatz' })` → the REST collection
 * query). The source connection goes through the real dialer (loopback allowed, TLS off for the test server only).
 * Runs only with both MIGRATION_PG_TEST_URL and MONGO_TEST_URL (throwaway servers), e.g.
 *   MIGRATION_PG_TEST_URL=postgresql://postgres@127.0.0.1:55441/postgres MONGO_TEST_URL=mongodb://127.0.0.1:27017 \
 *     npx jest mongodb-migration.pg
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import * as os from 'os';
import { Decimal128, MongoClient, ObjectId, type Db } from 'mongodb';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { collectionsOn, freshDatabase } from '../../targets/pg-test-db.testing-spec';
import { LoopbackDialer } from '../postgres/loopback-dialer.testing-spec';
import { MONGODB_JOB_NAME, MongoMigrationService, type MongoJobData } from './mongodb-migration.service';
import { loopbackMongoString, noDns } from './fake-mongo.testing-spec';

const pgUrl = process.env.MIGRATION_PG_TEST_URL;
const mongoUrl = process.env.MONGO_TEST_URL;
const d = pgUrl && mongoUrl ? describe : describe.skip;

d('MongoDB migration into PostgreSQL, read back through the SDK query', () => {
  const SOURCE_DB = `mig_mongo_e2e_${Date.now().toString(36)}`;
  let client: MongoClient;
  let source: Db;
  let db: Awaited<ReturnType<typeof freshDatabase>>;

  beforeAll(async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_MONGODB: 'on' }));
    db = await freshDatabase(pgUrl!, 'mig_mongodb_e2e_test');
    client = new MongoClient(mongoUrl!, { serverSelectionTimeoutMS: 10_000, runtimeAdapters: { os } });
    await client.connect();
    source = client.db(SOURCE_DB);
    await source.collection<any>('users').insertMany([
      { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60701'), name: 'Batuhan', company: 'technoplatz', age: 30, joined: new Date('2024-01-02T03:04:05.500Z'), balance: Decimal128.fromString('10.25') },
      { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60702'), name: 'Ada', company: 'technoplatz', tags: ['a', 'b'] },
      { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60703'), name: 'Grace', company: 'navy', 'odd.key': 1 },
      { _id: 'custom-id', name: 'Linus', company: 'kernel', big: 9007199254740993n },
    ]);
    await source.collection('users').createIndex({ company: 1, name: 1 });
    await source.collection('users').createIndex({ name: 1 }, { unique: true });
    await source.collection('users').createIndex({ joined: 1 }, { expireAfterSeconds: 2_000_000_000 });
    await source.collection('orders').insertOne({ _id: 1 as any, total: 9.5, user: new ObjectId('64b7f0c2a1b2c3d4e5f60701') });
  }, 60_000);

  afterAll(async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    await source?.dropDatabase().catch(() => undefined);
    await client?.close();
    await db?.drop();
  });

  it('documents arrive in nosql collections and findOne / findMany filters find them', async () => {
    const u = new URL(db.url);
    const project = { id: 'p1', name: 'app', slug: 'app', teamId: 't1', dbHost: u.hostname, dbPort: Number(u.port), dbUser: decodeURIComponent(u.username), dbPassword: decodeURIComponent(u.password) || 'x', dbName: u.pathname.slice(1) };
    const queue = { add: jest.fn(async () => ({ id: '1' })), getJob: jest.fn(async () => null) };
    const svc = new MongoMigrationService(
      { create: jest.fn(async () => project) } as any,
      {
        teamMember: { findUnique: async () => ({}) },
        subscription: { findUnique: async () => null },
        plan: { findUnique: async () => ({ maxDbSizeBytes: null }) },
        project: { update: async () => undefined },
      } as any,
      { append: async () => undefined } as any,
      queue as any,
      // Rate-limit counters, the team lock and the cancel flag: a Redis that always allows.
      { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
    );
    (svc as any).dialer = new LoopbackDialer(true);
    (svc as any).sourceOptions = { plainForTests: true, dns: noDns };
    // The test server trusts local connections; the job's own password is not needed to reach it.
    (svc as any).targetPool = () => ({ query: db.pool.query.bind(db.pool), connect: db.pool.connect.bind(db.pool), end: async () => undefined });

    const connectionString = loopbackMongoString(mongoUrl!, SOURCE_DB);
    const checked = await svc.validate({ teamId: 't1', connectionString }, 'user-1');
    expect(checked.collections.map((c) => c.unit)).toEqual(['orders', 'users']);

    await svc.start({ teamId: 't1', connectionString, name: 'app', proposal: checked.proposal as any }, 'user-1');
    const data = (queue.add.mock.calls[0] as unknown as [string, MongoJobData])[1];
    const job: any = { id: '1', name: MONGODB_JOB_NAME, data, updateProgress: async () => undefined, updateData: async (x: any) => (job.data = x) };
    const result = await svc.process(job, () => false);
    expect(result.database.rows).toBe(4); // 3 users (one skipped for its "odd.key" field) + 1 order
    expect(result.notMigrated?.find((e) => e.kind === 'document')).toMatchObject({ ids: ['64b7f0c2a1b2c3d4e5f60703'] });
    expect(result.tables!.find((t) => t.table === 'orders')).toMatchObject({ sourceRows: 1, destinationRows: 1, rowCountMismatch: false });

    const collections = collectionsOn(db.url);
    // bf.db.users.findOne({ name: 'Batuhan' }) → GET /rest/v1/collections/users?filter={"name":"Batuhan"}&limit=1
    const one = await collections.findDocuments('p1', 'users', { filter: { name: 'Batuhan' }, limit: 1 });
    expect(one.data).toHaveLength(1);
    expect(one.data[0].data).toEqual({
      _id: '64b7f0c2a1b2c3d4e5f60701',
      name: 'Batuhan',
      company: 'technoplatz',
      age: 30,
      joined: '2024-01-02T03:04:05.500Z',
      balance: '10.25',
    });
    // bf.db.users.findMany({ company: 'technoplatz' })
    const many = await collections.findDocuments('p1', 'users', { filter: { company: 'technoplatz' }, sort: { name: 1 } });
    expect(many.data.map((r) => r.data.name)).toEqual(['Ada', 'Batuhan']);
    // The _id is queryable as text, and the SDK's operators work on migrated values.
    const byId = await collections.findDocuments('p1', 'users', { filter: { _id: '64b7f0c2a1b2c3d4e5f60702' } });
    expect(byId.data[0].data.name).toBe('Ada');
    expect((await collections.findDocuments('p1', 'users', { filter: { _id: 'custom-id' } })).data[0].data.big).toBe('9007199254740993');
    expect((await collections.findDocuments('p1', 'users', { filter: { age: { $gte: 18 } } })).total).toBe(1);
    expect((await collections.findDocuments('p1', 'users', { filter: { tags: { $contains: 'a' } } })).data.map((r) => r.data.name)).toEqual(['Ada']);
    expect((await collections.findDocuments('p1', 'orders', { filter: { user: '64b7f0c2a1b2c3d4e5f60701' } })).total).toBe(1);

    // Indexes: the compound and the (plain) unique one are collection field indexes; the TTL one is reported.
    const idx = await db.pool.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'nosql' AND tablename = 'users' ORDER BY indexname`);
    expect(idx.rows.map((r) => r.indexname)).toEqual(expect.arrayContaining(['idx_users_company$$name', 'idx_users_name']));
    expect(result.notMigrated?.some((e) => e.kind === 'index' && /TTL/.test(e.reason))).toBe(true);

    // A second run (a fresh job: the first one's sealed source was cleared) leaves one row per document.
    await svc.start({ teamId: 't1', connectionString, name: 'app', proposal: checked.proposal as any }, 'user-1');
    const again: any = { id: '2', name: MONGODB_JOB_NAME, data: (queue.add.mock.calls[1] as unknown as [string, MongoJobData])[1], updateProgress: async () => undefined, updateData: async () => undefined };
    await svc.process(again, () => false);
    expect((await collections.findDocuments('p1', 'users', {})).total).toBe(3);
    expect(job.data.source).toBe('');
  }, 120_000);
});
