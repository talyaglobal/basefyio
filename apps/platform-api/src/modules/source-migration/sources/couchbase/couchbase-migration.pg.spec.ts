/**
 * A Couchbase migration end to end into a real PostgreSQL: the fake Query service (fake-couchbase.testing-spec.ts,
 * no Couchbase server is available here) answers validate, start and the copy; the documents land in the
 * project's nosql collections and are read back the way the SDK reads them (`db.<collection>.findOne(...)`).
 * Runs only with MIGRATION_PG_TEST_URL (a throwaway server), e.g.
 *   MIGRATION_PG_TEST_URL=postgresql://postgres@127.0.0.1:5432/postgres npx jest couchbase-migration.pg
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { SafeDialer } from '../../net/safe-dial';
import { collectionsOn, freshDatabase } from '../../targets/pg-test-db.testing-spec';
import { COUCHBASE_JOB_NAME, CouchbaseMigrationService, type CouchbaseBucketValidation, type CouchbaseJobData } from './couchbase-migration.service';
import { fakeCluster } from './fake-couchbase.testing-spec';

const pgUrl = process.env.MIGRATION_PG_TEST_URL;
const d = pgUrl ? describe : describe.skip;

d('Couchbase migration into PostgreSQL, read back through the SDK query', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;

  beforeAll(async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_COUCHBASE: 'on' }));
    db = await freshDatabase(pgUrl!, 'mig_couchbase_e2e_test');
  }, 60_000);

  afterAll(async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    await db?.drop();
  });

  it('documents arrive with their key as _id, and findOne / findMany filters find them', async () => {
    const u = new URL(db.url);
    const project = { id: 'p1', name: 'app', slug: 'app', teamId: 't1', dbHost: u.hostname, dbPort: Number(u.port || 5432), dbUser: decodeURIComponent(u.username), dbPassword: decodeURIComponent(u.password) || 'x', dbName: u.pathname.slice(1) };
    const queue = { add: jest.fn(async () => ({ id: '1' })), getJob: jest.fn(async () => null) };
    const bindings: string[] = [];
    const svc = new CouchbaseMigrationService(
      { create: jest.fn(async () => project) } as any,
      {
        teamMember: { findUnique: async () => ({}) },
        subscription: { findUnique: async () => null },
        plan: { findUnique: async () => ({ maxDbSizeBytes: null }) },
        project: { update: async () => undefined },
      } as any,
      { append: async () => undefined } as any,
      { setBinding: async (_p: string, kind: string, name: string) => bindings.push(`${kind}:${name}`) } as any,
      queue as any,
      { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }), getDurableClient: () => ({ exists: async () => 0 }) } as any,
    );
    const cluster = fakeCluster({
      bucket: 'travel-sample',
      password: 'pw-secret-1',
      collections: {
        '_default._default': { docs: [{ id: 'cfg::1', json: '{"theme":"dark"}' }] },
        'inventory.hotel': {
          docs: [
            { id: 'hotel_10025', json: '{"name":"Medway Youth Hostel","city":"Medway","stars":3,"reviews":[{"rating":5}],"geo":{"lat":51.35785,"lon":0.55818},"phone":null}' },
            { id: 'hotel_10026', json: '{"name":"The Balmoral Guesthouse","city":"Medway","stars":4,"ref":12345678901234567890}' },
            { id: 'hotel_10027', json: '{"name":"Bad","$where":1}' },
          ],
        },
      },
    });
    (svc as any).sourceOptions = { fetch: cluster.fetch };
    (svc as any).dialer = new SafeDialer({ warn: () => undefined });
    (svc as any).targetPool = () => ({ query: db.pool.query.bind(db.pool), connect: db.pool.connect.bind(db.pool), end: async () => undefined });

    const conn = { connectionString: 'couchbases://cb.example.com', bucket: 'travel-sample', username: 'reader', password: 'pw-secret-1' };
    const checked = (await svc.validate({ teamId: 't1', ...conn } as any, 'user-1')) as CouchbaseBucketValidation;
    expect(checked.proposal.units.map((x) => x.target)).toEqual(['travel_sample', 'inventory_hotel']);

    await svc.start({ teamId: 't1', ...conn, name: 'app', proposal: checked.proposal as any } as any, 'user-1');
    const data = (queue.add.mock.calls[0] as unknown as [string, CouchbaseJobData])[1];
    const job: any = { id: '1', name: COUCHBASE_JOB_NAME, data, updateProgress: async () => undefined, updateData: async (x: any) => (job.data = x) };
    const result = await svc.process(job, () => false);
    expect(result.database.rows).toBe(3);
    expect(result.notMigrated?.find((e) => e.kind === 'document')).toMatchObject({ ids: ['hotel_10027'] });
    expect(result.tables!.find((t) => t.table === 'travel_sample')).toMatchObject({ sourceRows: 1, destinationRows: 1, rowCountMismatch: false });

    const collections = collectionsOn(db.url);
    const one = await collections.findDocuments('p1', 'inventory_hotel', { filter: { _id: 'hotel_10025' }, limit: 1 });
    expect(one.data[0].data).toEqual({
      _id: 'hotel_10025',
      name: 'Medway Youth Hostel',
      city: 'Medway',
      stars: 3,
      reviews: [{ rating: 5 }],
      geo: { lat: 51.35785, lon: 0.55818 },
      phone: null,
    });
    const many = await collections.findDocuments('p1', 'inventory_hotel', { filter: { city: 'Medway' }, sort: { stars: 1 } });
    expect(many.data.map((r) => r.data._id)).toEqual(['hotel_10025', 'hotel_10026']);
    expect(many.data[1].data.ref).toBe('12345678901234567890');
    expect((await collections.findDocuments('p1', 'inventory_hotel', { filter: { stars: { $gte: 4 } } })).total).toBe(1);
    expect((await collections.findDocuments('p1', 'travel_sample', { filter: { _id: 'cfg::1' } })).data[0].data.theme).toBe('dark');
    expect(bindings.sort()).toEqual(['collection:inventory_hotel', 'collection:travel_sample']);

    // A second run leaves one row per document.
    await svc.start({ teamId: 't1', ...conn, name: 'app', proposal: checked.proposal as any } as any, 'user-1');
    const again: any = { id: '2', name: COUCHBASE_JOB_NAME, data: (queue.add.mock.calls[1] as unknown as [string, CouchbaseJobData])[1], updateProgress: async () => undefined, updateData: async () => undefined };
    await svc.process(again, () => false);
    expect((await collections.findDocuments('p1', 'inventory_hotel', {})).total).toBe(2);
    expect(job.data.source).toBe('');
  }, 60_000);
});
