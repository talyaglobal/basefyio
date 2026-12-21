/**
 * An Appwrite migration end to end into a real PostgreSQL database: validate, start and run through the service, the
 * source the fake Appwrite (fake-appwrite.testing-spec.ts) over real HTTPS through the safe dialer, the target a
 * throwaway database. Checks the generated schema (types, keys, indexes, foreign keys) and every copied value. Runs
 * only with MIGRATION_PG_TEST_URL:
 *   MIGRATION_PG_TEST_URL=postgresql://127.0.0.1/postgres npx jest appwrite-migration.pg
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { freshDatabase } from '../../targets/pg-test-db.testing-spec';
import { AppwriteMigrationService, type AppwriteJobData } from './appwrite-migration.service';
import { APPWRITE_JOB_NAME } from './appwrite-run-keys';
import { attr, awCollection, awIndex, FAKE_KEY, FAKE_PROJECT, fakeAppwrite, loopbackDialer, serveHttps, testCertificate, type FakeHttpsServer, type TestCert } from './fake-appwrite.testing-spec';

const url = process.env.MIGRATION_PG_TEST_URL;
const cert = testCertificate(['appwrite.example.com']);
const d = url && cert ? describe : describe.skip;

const T0 = '2024-05-06T07:08:09.123+00:00';
const AUTHORS = awCollection(
  'authors',
  'authors',
  [
    attr('name', 'string', { size: 100, required: true }),
    attr('mail', 'string', { size: 254, format: 'email' }),
    attr('mood', 'string', { size: 5, format: 'enum', elements: ['sad', 'happy'] }),
    attr('big', 'integer'),
    attr('ratio', 'double'),
    attr('active', 'boolean'),
    attr('born', 'datetime'),
    attr('tags', 'string', { size: 16, array: true }),
    attr('scores', 'integer', { array: true }),
    attr('spot', 'point'),
    attr('wip', 'string', { size: 10, status: 'processing' }),
  ],
  [awIndex('by_name', 'unique', ['name']), awIndex('recent', 'key', ['$createdAt', 'big'], ['DESC', 'ASC']), awIndex('ft', 'fulltext', ['name'])],
);
const POSTS = awCollection('posts', 'posts', [
  attr('title', 'string', { size: 200 }),
  attr('author', 'relationship', { relatedCollection: 'authors', relationType: 'oneToMany', side: 'child', onDelete: 'cascade', twoWay: true, twoWayKey: 'posts' }),
  attr('readers', 'relationship', { relatedCollection: 'authors', relationType: 'manyToMany', side: 'parent', onDelete: 'setNull' }),
]);
const authorDocs = [
  {
    $id: 'ada', $createdAt: T0, $updatedAt: T0, name: 'Ada "q" \\ tab\there ü', mail: 'ada@example.com', mood: 'happy',
    big: '__BIG__', ratio: 1.5e300, active: true, born: '1815-12-10T00:00:00.000+00:00', tags: ['a', 'b"c'], scores: [1, -2], spot: [12.5, -3.25], wip: 'x',
  },
  { $id: 'lin', $createdAt: T0, $updatedAt: T0, name: 'Linus', mail: null, mood: null, big: null, ratio: -2.5, active: false, born: null, tags: [], scores: [], spot: null },
  ...Array.from({ length: 30 }, (_, i) => ({ $id: `bulk${String(i).padStart(3, '0')}`, $createdAt: T0, $updatedAt: T0, name: `Bulk ${i}`, big: i, tags: [String(i)] })),
];
const postDocs = [
  { $id: 'p1', $createdAt: T0, $updatedAt: T0, title: 'Hello', author: 'ada', readers: ['lin', 'bulk001'] },
  { $id: 'p2', $createdAt: T0, $updatedAt: T0, title: 'Orphan-free', author: null, readers: [] },
];

d('Appwrite migration into PostgreSQL (fake Appwrite over HTTPS)', () => {
  let target: Awaited<ReturnType<typeof freshDatabase>>;
  let server: FakeHttpsServer;
  let c: TestCert;

  beforeAll(async () => {
    for (const level of ['warn', 'log', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_APPWRITE: 'on' }));
    target = await freshDatabase(url!, 'mig_appwrite_target_test');
    c = cert!;
    const handler = fakeAppwrite({ databases: [{ id: 'main', name: 'main', collections: [{ def: AUTHORS, documents: authorDocs }, { def: POSTS, documents: postDocs }] }] });
    // A 64-bit integer beyond 2^53, written into the JSON text as Appwrite sends it.
    server = await serveHttps(c, (req) => {
      const a = handler(req);
      return { ...a, body: a.body?.replace('"__BIG__"', '9223372036854775807') };
    });
  }, 60_000);

  afterAll(async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    await server?.close();
    await target?.drop();
  });

  function service() {
    const t = new URL(target.url);
    const project = {
      id: 'p1', name: 'app', slug: 'app', teamId: 't1', dbHost: t.hostname, dbPort: Number(t.port || 5432),
      dbUser: decodeURIComponent(t.username) || 'x', dbPassword: decodeURIComponent(t.password) || 'x', dbName: t.pathname.slice(1),
    };
    const queue = { add: jest.fn(async () => ({ id: '1', remove: async () => undefined })), getJob: jest.fn(async () => null) };
    const svc = new AppwriteMigrationService(
      { create: jest.fn(async () => project), forceDelete: jest.fn() } as any,
      {
        teamMember: { findUnique: async () => ({}) },
        subscription: { findUnique: async () => ({ plan: { maxDbSizeBytes: BigInt(1024 * 1024 * 1024) } }) },
        project: { update: jest.fn(async () => undefined) },
      } as any,
      { append: jest.fn(async () => undefined) } as any,
      queue as any,
      { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
    );
    (svc as any).dialer = loopbackDialer();
    (svc as any).sourceOptions = { pageSize: 7 };
    (svc as any).targetPool = () => {
      const p = new Pool({ connectionString: target.url, max: 2 });
      p.on('error', () => undefined);
      return p;
    };
    return { svc, queue };
  }

  it('validates, then copies schema and documents with every value intact', async () => {
    const { svc, queue } = service();
    const input = { teamId: 't1', endpoint: `https://appwrite.example.com:${server.port}/v1`, projectId: FAKE_PROJECT, apiKey: FAKE_KEY, caCertificate: c.cert };

    const v = await svc.validate(input as any, 'u1');
    expect(v).toMatchObject({ version: 'Appwrite 1.6.1', database: 'main', tableCount: 2, estimatedRows: 34, tls: { verified: true } });
    expect(v.tables.find((t) => t.name === 'posts')!.references).toEqual(['public.authors']);

    await svc.start({ ...input, name: 'app' } as any, 'u1');
    const data = (queue.add.mock.calls[0] as unknown as [string, AppwriteJobData])[1];
    expect(JSON.stringify(data)).not.toContain(FAKE_KEY);
    const job: any = {
      id: '1', name: APPWRITE_JOB_NAME, data,
      updateProgress: jest.fn(async () => undefined),
      updateData: async (x: any) => (job.data = x),
      getState: async () => 'active',
    };
    const result = await svc.process(job, () => false);
    if (result.database.failedTables.length) console.log(result.warnings, result.tables);
    expect(result.database).toMatchObject({ tables: 2, rows: 34, failedTables: [] });
    expect(result.tables!.every((t) => !t.rowCountMismatch)).toBe(true);
    const nm = (result.notMigrated ?? []).map((e) => `${e.kind}:${e.name ?? ''}`);
    expect(nm).toEqual(expect.arrayContaining(['attribute:authors.wip', 'index:authors.ft', 'foreign key:posts.readers', 'feature:']));
    expect(server.requests.every((r) => r.method === 'GET')).toBe(true);

    const cols = await target.pool.query(
      `select table_name as t, column_name as c, format_type(a.atttypid, a.atttypmod) as ty
         from information_schema.columns ic join pg_attribute a on a.attrelid = ('public.' || quote_ident(ic.table_name))::regclass and a.attname = ic.column_name
        where table_schema = 'public' order by table_name, ordinal_position`,
    );
    const types = Object.fromEntries(cols.rows.map((r) => [`${r.t}.${r.c}`, r.ty]));
    expect(types).toEqual({
      'authors.id': 'text', 'authors.created_at': 'timestamp with time zone', 'authors.updated_at': 'timestamp with time zone',
      'authors.name': 'character varying(100)', 'authors.mail': 'character varying(254)', 'authors.mood': 'character varying(5)',
      'authors.big': 'bigint', 'authors.ratio': 'double precision', 'authors.active': 'boolean', 'authors.born': 'timestamp with time zone',
      'authors.tags': 'character varying(16)[]', 'authors.scores': 'bigint[]', 'authors.spot': 'jsonb',
      'posts.id': 'text', 'posts.created_at': 'timestamp with time zone', 'posts.updated_at': 'timestamp with time zone',
      'posts.title': 'character varying(200)', 'posts.author': 'text', 'posts.readers': 'text[]',
    });

    const rows = await target.pool.query(`select id, name, mail, mood, big::text, ratio::text, active, born, tags, scores, spot, created_at from public.authors where id in ('ada', 'lin') order by id`);
    expect(rows.rows[0]).toMatchObject({
      id: 'ada', name: 'Ada "q" \\ tab\there ü', mail: 'ada@example.com', mood: 'happy', big: '9223372036854775807', ratio: '1.5e+300', active: true,
      tags: ['a', 'b"c'], scores: ['1', '-2'], spot: [12.5, -3.25],
    });
    expect((rows.rows[0].born as Date).toISOString()).toBe('1815-12-10T00:00:00.000Z');
    expect((rows.rows[0].created_at as Date).toISOString()).toBe('2024-05-06T07:08:09.123Z');
    expect(rows.rows[1]).toMatchObject({ id: 'lin', mail: null, big: null, ratio: '-2.5', active: false, born: null, tags: [], scores: [], spot: null });
    const posts = await target.pool.query(`select id, author, readers from public.posts order by id`);
    expect(posts.rows).toEqual([
      { id: 'p1', author: 'ada', readers: ['lin', 'bulk001'] },
      { id: 'p2', author: null, readers: [] },
    ]);

    const fks = await target.pool.query(`select conrelid::regclass::text as t, pg_get_constraintdef(oid) as def from pg_constraint where contype = 'f'`);
    expect(fks.rows).toEqual([{ t: 'posts', def: 'FOREIGN KEY (author) REFERENCES authors(id) ON DELETE CASCADE' }]);
    const idx = await target.pool.query(`select indexdef from pg_indexes where schemaname = 'public' and tablename = 'authors' order by indexname`);
    expect(idx.rows.map((r) => r.indexdef)).toEqual([
      'CREATE UNIQUE INDEX authors_pkey ON public.authors USING btree (id)',
      'CREATE UNIQUE INDEX by_name ON public.authors USING btree (name)',
      'CREATE INDEX recent ON public.authors USING btree (created_at DESC, big)',
    ]);
  }, 120_000);
});
