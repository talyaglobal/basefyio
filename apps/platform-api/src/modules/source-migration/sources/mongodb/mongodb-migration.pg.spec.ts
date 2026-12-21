/**
 * A MongoDB migration end to end, from a real MongoDB into a real PostgreSQL, read back the way the SDK reads it
 * (`db.users.findOne({ name: 'Batuhan' })`, `db.users.findMany({ company: 'technoplatz' })` → the REST collection
 * query), and with realtime on for each migrated collection (`bf.db.users.on(...)` receives the next change).
 * The source connection goes through the driver's child process (mongodb-child.ts) with the real dialer (loopback
 * allowed, TLS off for the test server only), as production runs it.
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
import { LOOPBACK_CHILD } from './mongodb-child-loopback.testing-spec';
import { RealtimeDataService } from '../../../realtime-data/realtime-data.service';
import { RealtimeFanoutService } from '../../../realtime-data/realtime-fanout.service';
import { CollectionService } from '../../../projects/collection.service';
import { MONGODB_JOB_NAME, MongoMigrationService, type MongoJobData } from './mongodb-migration.service';
import { loopbackMongoString } from './fake-mongo.testing-spec';

const pgUrl = process.env.MIGRATION_PG_TEST_URL;
const mongoUrl = process.env.MONGO_TEST_URL;
const d = pgUrl && mongoUrl ? describe : describe.skip;

/**
 * The realtime service as one api pod runs it: bindings in memory (the platform table), the fan-out local only (no
 * Redis), every subscriber allowed by policy. The migration switches the bindings on through `setBinding`; a write
 * through the collection API then reaches a subscriber of `collection:<name>`, the channel `bf.db.<name>.on(...)`
 * opens.
 */
function liveRealtime() {
  const bindings: Array<{ projectId: string; kind: string; entity: string }> = [];
  const prisma = {
    realtimeBinding: {
      upsert: async ({ create }: any) => {
        if (!bindings.some((b) => b.projectId === create.projectId && b.kind === create.kind && b.entity === create.entity)) bindings.push(create);
        return create;
      },
      deleteMany: async () => ({ count: 0 }),
      findMany: async ({ where }: any) => bindings.filter((b) => b.projectId === where.projectId),
    },
  };
  const fanout = new RealtimeFanoutService({ isReady: () => false } as any, { get: () => 'off' } as any);
  const policy = { filterByPolicy: async (_p: string, event: unknown, candidates: unknown[]) => ({ deliverTo: candidates, event }) };
  const presence = { join: async () => undefined, heartbeat: async () => undefined, leave: async () => undefined };
  const realtime = new RealtimeDataService(prisma as any, fanout, policy as any, presence as any);
  return { realtime, bindings };
}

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
    const live = liveRealtime();
    const svc = new MongoMigrationService(
      { create: jest.fn(async () => project) } as any,
      {
        teamMember: { findUnique: async () => ({}) },
        subscription: { findUnique: async () => null },
        plan: { findUnique: async () => ({ maxDbSizeBytes: null }) },
        project: { update: async () => undefined },
      } as any,
      { append: async () => undefined } as any,
      live.realtime,
      queue as any,
      // Rate-limit counters, the team lock and the shared cancel flag: a Redis that always allows.
      {
        getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }),
        getDurableClient: () => ({ exists: async () => 0 }),
      } as any,
    );
    (svc as any).childEntry = LOOPBACK_CHILD;
    (svc as any).sourceOptions = { plainForTests: true };
    // The test server trusts local connections; the job's own password is not needed to reach it.
    (svc as any).targetPool = () => ({ query: db.pool.query.bind(db.pool), connect: db.pool.connect.bind(db.pool), end: async () => undefined });

    const connectionString = loopbackMongoString(mongoUrl!, SOURCE_DB);
    const checked: any = await svc.validate({ teamId: 't1', connectionString }, 'user-1');
    expect(checked.collections.map((c: { unit: string }) => c.unit)).toEqual(['orders', 'users']);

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

    // Realtime is on for each migrated collection: bf.db.users.on(...) receives the next change to a migrated document.
    expect(live.bindings.map((b) => `${b.kind}:${b.entity}`).sort()).toEqual(['collection:orders', 'collection:users']);
    expect(await live.realtime.isEnabled('p1', 'collection', 'users')).toBe(true);
    const frames: string[] = [];
    const subscription = live.realtime.subscribe('p1', ['collection:users'], { write: (f: string) => frames.push(f) } as any, { role: 'service_role' });
    const u2 = new URL(db.url);
    const liveCollections = new CollectionService(
      { project: { findFirst: async () => ({ id: 'p1', teamId: 't1', dbHost: u2.hostname, dbPort: Number(u2.port || 5432), dbUser: decodeURIComponent(u2.username), dbPassword: decodeURIComponent(u2.password), dbName: u2.pathname.slice(1) }) } } as any,
      {} as any,
      live.realtime,
    );
    await liveCollections.updateDocument('p1', 'users', one.data[0].id, { age: 31 });
    let change: any;
    for (let i = 0; i < 100 && !change; i++) {
      await new Promise((r) => setTimeout(r, 20));
      const frame = frames.find((f) => f.includes('event: data_change'));
      if (frame) change = JSON.parse(frame.split('data: ')[1]);
    }
    live.realtime.unsubscribe(subscription);
    expect(change).toMatchObject({ type: 'UPDATE', kind: 'collection', entity: 'users' });
    expect(change.new.data).toMatchObject({ _id: '64b7f0c2a1b2c3d4e5f60701', name: 'Batuhan', age: 31 });

    // A second run (a fresh job: the first one's sealed source was cleared) leaves one row per document.
    await svc.start({ teamId: 't1', connectionString, name: 'app', proposal: checked.proposal as any }, 'user-1');
    const again: any = { id: '2', name: MONGODB_JOB_NAME, data: (queue.add.mock.calls[1] as unknown as [string, MongoJobData])[1], updateProgress: async () => undefined, updateData: async () => undefined };
    await svc.process(again, () => false);
    expect((await collections.findDocuments('p1', 'users', {})).total).toBe(3);
    expect(job.data.source).toBe('');
  }, 120_000);

  /** A service reading through the loopback child, writing into `p<n>`. */
  function childService(projectId: string, opts: { maxDbSizeBytes?: bigint | null } = {}) {
    const u = new URL(db.url);
    const project = { id: projectId, name: 'app', slug: 'app', teamId: 't1', dbHost: u.hostname, dbPort: Number(u.port), dbUser: decodeURIComponent(u.username), dbPassword: decodeURIComponent(u.password) || 'x', dbName: u.pathname.slice(1) };
    const queue = { add: jest.fn(async () => ({ id: '9' })), getJob: jest.fn(async () => null) };
    const svc = new MongoMigrationService(
      { create: jest.fn(async () => project) } as any,
      {
        teamMember: { findUnique: async () => ({}) },
        subscription: { findUnique: async () => (opts.maxDbSizeBytes === undefined ? null : { plan: { maxDbSizeBytes: opts.maxDbSizeBytes } }) },
        plan: { findUnique: async () => ({ maxDbSizeBytes: null }) },
        project: { update: async () => undefined },
      } as any,
      { append: async () => undefined } as any,
      { setBinding: async () => undefined } as any,
      queue as any,
      {
        getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }),
        getDurableClient: () => ({ exists: async () => 0 }),
      } as any,
    );
    (svc as any).childEntry = LOOPBACK_CHILD;
    (svc as any).sourceOptions = { plainForTests: true };
    (svc as any).targetPool = () => ({ query: db.pool.query.bind(db.pool), connect: db.pool.connect.bind(db.pool), end: async () => undefined });
    (svc as any).logger = { log: () => undefined, warn: () => undefined, error: () => undefined };
    const progress: any[] = [];
    const jobFor = (data: MongoJobData): any => {
      const job: any = { id: '9', name: MONGODB_JOB_NAME, data, updateProgress: async (p: any) => progress.push(p), updateData: async (x: any) => (job.data = x) };
      return job;
    };
    return { svc, queue, jobFor, progress };
  }

  /** Sessions the service opened, so a spec can reach the child of the one in use. */
  function trackSessions(svc: MongoMigrationService) {
    const sessions: any[] = [];
    const open = (svc as any).openSession.bind(svc);
    (svc as any).openSession = async (creds: unknown) => {
      const s = await open(creds);
      sessions.push(s);
      return s;
    };
    return sessions;
  }

  async function bulkSource(name: string, n: number) {
    const docs = Array.from({ length: n }, (_, i) => ({ _id: i + 1, label: `row ${i + 1}`, pad: 'x'.repeat(200) }));
    await source.collection<any>(name).insertMany(docs);
  }

  it('through the child: a read that fails mid-copy (the child process dies) resumes from the last _id on a new child', async () => {
    await bulkSource('bulk_resume', 1600);
    const { svc, queue, jobFor } = childService('p-resume');
    const saved = MongoMigrationService.RETRY_BASE_MS;
    MongoMigrationService.RETRY_BASE_MS = 10;
    try {
      const connectionString = loopbackMongoString(mongoUrl!, SOURCE_DB);
      const checked: any = await svc.validate({ teamId: 't1', connectionString }, 'user-r');
      const proposal = { ...checked.proposal, units: checked.proposal.units.filter((u: any) => u.source === 'bulk_resume') };
      await svc.start({ teamId: 't1', connectionString, name: 'app', proposal }, 'user-r');
      const job = jobFor((queue.add.mock.calls[0] as unknown as [string, MongoJobData])[1]);
      const sessions = trackSessions(svc);
      // Kill the first child as soon as the first page has been read: the next read fails, a new child resumes.
      const pids: number[] = [];
      let killed = false;
      job.updateProgress = async (p: any) => {
        const reader = sessions[sessions.length - 1]?.reader;
        if (reader?.pid && !pids.includes(reader.pid)) pids.push(reader.pid);
        if (!killed && /bulk_resume: [1-9]/.test(String(p?.detail))) {
          killed = true;
          process.kill(reader.pid, 'SIGKILL');
        }
      };
      const result = await svc.process(job, () => false);
      expect(killed).toBe(true);
      expect(sessions.length).toBeGreaterThanOrEqual(2);
      expect(new Set(pids).size).toBeGreaterThanOrEqual(2);
      expect(result.tables!.find((t) => t.table === 'bulk_resume')).toMatchObject({ destinationRows: 1600 });
      // Every child is gone once the run ends.
      for (const s of sessions) expect(s.reader.child.exitCode !== null || s.reader.child.signalCode !== null).toBe(true);
    } finally {
      MongoMigrationService.RETRY_BASE_MS = saved;
    }
  }, 120_000);

  it('through the child: a cancel stops the run and its child', async () => {
    await bulkSource('bulk_cancel', 1200);
    const { svc, queue, jobFor } = childService('p-cancel');
    const connectionString = loopbackMongoString(mongoUrl!, SOURCE_DB);
    const checked: any = await svc.validate({ teamId: 't1', connectionString }, 'user-c');
    const proposal = { ...checked.proposal, units: checked.proposal.units.filter((u: any) => u.source === 'bulk_cancel') };
    await svc.start({ teamId: 't1', connectionString, name: 'app', proposal }, 'user-c');
    const job = jobFor((queue.add.mock.calls[0] as unknown as [string, MongoJobData])[1]);
    const sessions = trackSessions(svc);
    let cancel = false;
    job.updateProgress = async (p: any) => {
      if (/bulk_cancel: [1-9]/.test(String(p?.detail))) cancel = true;
    };
    const err: any = await svc.process(job, () => cancel).catch((e) => e);
    expect(err?.message).toBe('Migration cancelled by user');
    expect(sessions).toHaveLength(1);
    const child = sessions[0].reader.child;
    for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await new Promise((r) => setTimeout(r, 20));
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  }, 120_000);

  it('through the child: the size cap stops a copy that reads more than the team may migrate', async () => {
    await bulkSource('bulk_cap', 1500);
    const { svc, queue, jobFor } = childService('p-cap');
    const connectionString = loopbackMongoString(mongoUrl!, SOURCE_DB);
    const checked: any = await svc.validate({ teamId: 't1', connectionString }, 'user-s');
    const proposal = { ...checked.proposal, units: checked.proposal.units.filter((u: any) => u.source === 'bulk_cap') };
    await svc.start({ teamId: 't1', connectionString, name: 'app', proposal }, 'user-s');
    const data = { ...(queue.add.mock.calls[0] as unknown as [string, MongoJobData])[1], maxSourceBytes: 1000 };
    const job = jobFor(data);
    const sessions = trackSessions(svc);
    // The server's size estimate says nothing (0 bytes), so only what the child actually streams can stop the copy.
    const open = (svc as any).openSession;
    (svc as any).openSession = async (creds: unknown) => {
      const session = await open(creds);
      const introspect = session.introspect.bind(session);
      session.introspect = async () => {
        const catalog = await introspect();
        return { ...catalog, units: catalog.units.map((u: any) => ({ ...u, estimatedBytes: 0 })) };
      };
      return session;
    };
    const err: any = await svc.process(job, () => false).catch((e) => e);
    expect(String(err?.message)).toMatch(/^The copy passed the size this team can migrate \(1000 bytes\) and was stopped\./);
    for (const s of sessions) {
      const child = s.reader.child;
      for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await new Promise((r) => setTimeout(r, 20));
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    }
  }, 120_000);
});
