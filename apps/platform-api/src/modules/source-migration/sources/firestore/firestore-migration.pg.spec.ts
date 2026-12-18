/**
 * A Firestore migration end to end into a real PostgreSQL, read back the way the SDK reads it
 * (`db.users.findOne({ name: 'Batuhan' })`, `db.users.findMany({ company: 'technoplatz' })` → the REST collection
 * query). Runs only with MIGRATION_PG_TEST_URL (a throwaway database server), e.g.
 *   MIGRATION_PG_TEST_URL=postgresql://postgres@127.0.0.1:55441/postgres npx jest firestore-migration.pg
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { collectionsOn, freshDatabase } from '../../targets/pg-test-db.testing-spec';
import { FIRESTORE_JOB_NAME, FirestoreMigrationService, type FirestoreJobData } from './firestore-migration.service';
import { fv, startFakeFirestore, testServiceAccount, transportTo, type FakeFirestore } from './fake-firestore.testing-spec';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;
const P = 'demo-project-1';
const SA = testServiceAccount(P);

d('Firestore migration into PostgreSQL, read back through the SDK query', () => {
  let fake: FakeFirestore;
  let db: Awaited<ReturnType<typeof freshDatabase>>;

  beforeAll(async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_FIRESTORE: 'on' }));
    db = await freshDatabase(url!, 'mig_firestore_e2e_test');
    fake = await startFakeFirestore({
      publicKeyPem: SA.publicKeyPem,
      docs: {
        'users/u1': { fields: { name: fv.s('Batuhan'), company: fv.s('technoplatz'), age: fv.i(30), at: fv.t('2024-01-02T03:04:05.5Z'), home: fv.g(41.0, 29.0) } },
        'users/u2': { fields: { name: fv.s('Ada'), company: fv.s('technoplatz'), tags: fv.a(fv.s('a'), fv.s('b')) } },
        'users/u3': { fields: { name: fv.s('Grace'), company: fv.s('navy'), boss: fv.r(P, 'users/u1') } },
        'users/u1/posts/p1': { fields: { title: fv.s('Hello') } },
      },
    });
  });
  afterAll(async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    await fake?.close();
    await db?.drop();
  });

  it('documents arrive in nosql collections and findOne / findMany filters find them', async () => {
    const u = new URL(db.url);
    const project = { id: 'p1', name: 'app', slug: 'app', teamId: 't1', dbHost: u.hostname, dbPort: Number(u.port), dbUser: decodeURIComponent(u.username), dbPassword: decodeURIComponent(u.password) || 'x', dbName: u.pathname.slice(1) };
    const queue = { add: jest.fn(async () => ({ id: '1' })), getJobs: jest.fn(async () => []) };
    const svc = new FirestoreMigrationService(
      { create: jest.fn(async () => project) } as any,
      { teamMember: { findUnique: async () => ({}), findMany: async () => [] }, project: { update: async () => undefined } } as any,
      { append: async () => undefined } as any,
      { setBinding: jest.fn(async () => undefined) } as any,
      queue as any,
      // Rate-limit counters, the team lock and the cancel flag: a Redis that always allows.
      { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
      transportTo(fake).fetch,
    );
    // The test server trusts local connections; the job's own password is not needed to reach it.
    (svc as any).targetPool = () => ({ query: db.pool.query.bind(db.pool), connect: db.pool.connect.bind(db.pool), end: async () => undefined });

    await svc.start(
      {
        serviceAccount: JSON.stringify(SA.json),
        teamId: 't1',
        name: 'app',
        proposal: { version: 1, source: 'firestore', target: 'NOSQL', units: [{ source: 'users', target: 'users' }, { source: 'users/{}/posts', target: 'users_posts' }] },
      },
      'user-1',
    );
    const data = (queue.add.mock.calls[0] as unknown as [string, FirestoreJobData])[1];
    const job: any = { id: '1', name: FIRESTORE_JOB_NAME, data, updateProgress: async () => undefined, updateData: async (x: any) => (job.data = x) };
    const result = await svc.process(job, () => false);
    expect(result.database.rows).toBe(4);
    expect(result.tables!.every((t) => !t.rowCountMismatch)).toBe(true);

    const collections = collectionsOn(db.url);
    // bf.db.users.findOne({ name: 'Batuhan' }) → GET /rest/v1/collections/users?filter={"name":"Batuhan"}&limit=1
    const one = await collections.findDocuments('p1', 'users', { filter: { name: 'Batuhan' }, limit: 1 });
    expect(one.data).toHaveLength(1);
    expect(one.data[0].data).toEqual({
      name: 'Batuhan',
      company: 'technoplatz',
      age: 30,
      at: '2024-01-02T03:04:05.5Z',
      home: { lat: 41, lng: 29 },
      _firestoreId: 'u1',
    });
    // bf.db.users.findMany({ company: 'technoplatz' })
    const many = await collections.findDocuments('p1', 'users', { filter: { company: 'technoplatz' }, sort: { name: 1 } });
    expect(many.data.map((r) => r.data.name)).toEqual(['Ada', 'Batuhan']);
    // Operators the SDK documents work on migrated values too.
    const older = await collections.findDocuments('p1', 'users', { filter: { age: { $gte: 18 } } });
    expect(older.total).toBe(1);
    const ref = await collections.findDocuments('p1', 'users', { filter: { boss: 'users/u1' } });
    expect(ref.data[0].data.name).toBe('Grace');
    const tagged = await collections.findDocuments('p1', 'users', { filter: { tags: { $contains: 'a' } } });
    expect(tagged.data.map((r) => r.data._firestoreId)).toEqual(['u2']);
    const posts = await collections.findDocuments('p1', 'users_posts', { filter: { _parent: 'users/u1' } });
    expect(posts.data[0].data).toEqual({ title: 'Hello', _firestoreId: 'p1', _parent: 'users/u1' });

    // A second run (a fresh job: the first one's key was cleared) leaves one row per document.
    await svc.start(
      {
        serviceAccount: JSON.stringify(SA.json),
        teamId: 't1',
        name: 'app',
        proposal: { version: 1, source: 'firestore', target: 'NOSQL', units: [{ source: 'users', target: 'users' }] },
      },
      'user-1',
    );
    const again: any = { id: '2', name: FIRESTORE_JOB_NAME, data: (queue.add.mock.calls[1] as unknown as [string, FirestoreJobData])[1], updateProgress: async () => undefined, updateData: async () => undefined };
    await svc.process(again, () => false);
    const all = await collections.findDocuments('p1', 'users', {});
    expect(all.total).toBe(3);
  });
});
