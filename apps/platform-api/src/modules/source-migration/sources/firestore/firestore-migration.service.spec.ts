// ProjectsService pulls in an ESM-only Keycloak client; only its identity matters here.
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { BadRequestException, HttpException, NotFoundException, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { isEncrypted } from '../../../../common/crypto/field-crypto';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { FIRESTORE_JOB_NAME, FirestoreMigrationService, type FirestoreJobData } from './firestore-migration.service';
import { StartFirestoreDto, ValidateFirestoreDto } from './firestore-migration.dto';
import { MigrationCancelledError } from './firestore-client';
import { fv, startFakeFirestore, testServiceAccount, transportTo, type FakeFirestore } from './fake-firestore.testing-spec';
import { memoryPool, type MemoryPool } from './memory-target.testing-spec';
import { ImportProcessor } from '../../../queue/import.processor';

const P = 'demo-project-1';
const SA = testServiceAccount(P);
const KEY_FILE = JSON.stringify(SA.json);

const DOCS: Record<string, any> = {
  'users/u1': { fields: { name: fv.s('Batuhan'), company: fv.s('technoplatz'), big: fv.i('90071992547409930') }, createTime: '2023-01-01T00:00:00Z' },
  'users/u2': { fields: { name: fv.s('Ada'), company: fv.s('technoplatz'), odd: { futureValue: 1 } } },
  'users/u3': { fields: { name: fv.s('Huge'), blob: fv.s('x'.repeat(1024 * 1024 + 1)) } },
  'users/u1/posts/p1': { fields: { title: fv.s('Hello') } },
  'users/u2/posts/p2': { fields: { title: fv.s('World') } },
  'orders/o1': { fields: { total: fv.d(9.5) } },
};

function enableFirestore(on: boolean) {
  setMigrationFeatureGate(new EnvMigrationFeatureGate(on ? { MIGRATION_SOURCE_FIRESTORE: 'on' } : {}));
}

interface Built {
  svc: FirestoreMigrationService;
  pool: MemoryPool;
  projects: { create: jest.Mock; getProjectForSupabaseImport: jest.Mock };
  queue: { add: jest.Mock; getJobs: jest.Mock };
  activity: { append: jest.Mock };
  realtime: { setBinding: jest.Mock };
  prisma: any;
  redisHits: Map<string, number>;
}

function build(fake: FakeFirestore, opts: { redis?: boolean; member?: boolean } = {}): Built {
  const pool = memoryPool();
  const project = { id: 'proj-1', name: 'my-app', slug: 'my-app', teamId: 't1', dbHost: '127.0.0.1', dbPort: 5432, dbUser: 'u', dbPassword: 'db-secret-password', dbName: 'db' };
  const projects = { create: jest.fn(async () => project), getProjectForSupabaseImport: jest.fn(async () => project) };
  const queue = { add: jest.fn(async () => ({ id: '42' })), getJobs: jest.fn(async () => []) };
  const activity = { append: jest.fn(async () => undefined) };
  const realtime = { setBinding: jest.fn(async () => undefined) };
  const prisma = {
    teamMember: {
      findUnique: jest.fn(async () => (opts.member === false ? null : { teamId: 't1' })),
      findMany: jest.fn(async () => [{ teamId: 't1' }, { teamId: 't2' }]),
    },
    project: { update: jest.fn(async () => undefined) },
  };
  const redisHits = new Map<string, number>();
  const redis = {
    getClient: () => ({
      eval: async (_script: string, _n: number, key: string) => {
        const n = (redisHits.get(key) ?? 0) + 1;
        redisHits.set(key, n);
        return n;
      },
    }),
  };
  const svc = new FirestoreMigrationService(
    projects as any,
    prisma as any,
    activity as any,
    realtime as any,
    queue as any,
    opts.redis === false ? undefined : (redis as any),
    transportTo(fake).fetch,
  );
  (svc as any).targetPool = () => pool;
  (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { svc, pool, projects, queue, activity, realtime, prisma, redisHits };
}

function fakeJob(data: FirestoreJobData) {
  const progress: any[] = [];
  const job: any = {
    id: '42',
    name: FIRESTORE_JOB_NAME,
    data,
    updateProgress: jest.fn(async (p: any) => void progress.push(JSON.parse(JSON.stringify(p)))),
    updateData: jest.fn(async (d: any) => {
      job.data = d;
    }),
  };
  return { job, progress };
}

describe('Firestore migration API and run', () => {
  let fake: FakeFirestore;
  beforeAll(async () => {
    fake = await startFakeFirestore({ docs: DOCS, publicKeyPem: SA.publicKeyPem });
  });
  afterAll(async () => {
    await fake.close();
    enableFirestore(false);
  });
  beforeEach(() => enableFirestore(true));

  describe('feature switch', () => {
    it('is off by default: sources says so and both routes answer 404', async () => {
      setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
      const { svc, projects, queue } = build(fake);
      expect(await svc.sources('user-1', 't1')).toEqual({ firestore: false });
      await expect(svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-1')).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'x1', proposal: {} }, 'user-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(projects.create).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('is on with MIGRATION_SOURCE_FIRESTORE=on', async () => {
      expect(await build(fake).svc.sources('user-1', 't1')).toEqual({ firestore: true });
    });

    it('answers only for teams the user belongs to', async () => {
      await expect(build(fake, { member: false }).svc.sources('user-1', 't9')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('validate', () => {
    it('returns the collection tree and a serializable proposal', async () => {
      const { svc } = build(fake);
      const out = await svc.validate({ serviceAccount: KEY_FILE, teamId: 't1', sampleSize: 10 }, 'user-1');
      expect(out.sourceProjectId).toBe(P);
      expect(out.collections.map((c) => [c.unit, c.kind])).toEqual([
        ['orders', 'collection'],
        ['users', 'collection'],
        ['users/{}/posts', 'subcollection'],
      ]);
      expect(out.proposal.units.map((u) => u.target)).toEqual(['orders', 'users', 'users_posts']);
      expect(JSON.stringify(out)).not.toContain('PRIVATE KEY');
    });

    it('limits checks to 5 per user and 10 per team every 10 minutes, as SEC-48 does', async () => {
      const { svc, redisHits } = build(fake);
      for (let i = 0; i < 5; i++) await svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-a');
      const err = await svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-a').catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(429);
      expect(redisHits.get('rl:firestore-validate:user:user-a')).toBe(6);

      // The team counter: other users of the same team share it.
      const b = build(fake);
      b.redisHits.set('rl:firestore-validate:team:t2', 10);
      const teamErr = await b.svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-b').catch((e) => e);
      expect(teamErr.getStatus()).toBe(429);
    });

    it('fails closed without Redis', async () => {
      await expect(build(fake, { redis: false }).svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('says only "could not connect with these credentials" when Google refuses, whatever the reason', async () => {
      const other = testServiceAccount(P); // signed with a key the fake does not know
      const { svc } = build(fake);
      const err = await svc.validate({ serviceAccount: JSON.stringify(other.json), teamId: 't1' }, 'user-c').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse().message).toBe('could not connect with these credentials');

      const down = await startFakeFirestore({ docs: DOCS, publicKeyPem: SA.publicKeyPem, failAlways: 403 });
      const err2 = await build(down).svc.validate({ serviceAccount: KEY_FILE, teamId: 't1' }, 'user-d').catch((e) => e);
      await down.close();
      expect(err2.getResponse().message).toBe('could not connect with these credentials');
    });

    it('names a malformed key file without echoing it', async () => {
      const err = await build(fake).svc.validate({ serviceAccount: '{"type":"service_account","project_id":"x"}', teamId: 't1' }, 'user-e').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse().message).toBe('The key file has no valid project_id.');
    });
  });

  describe('request bodies', () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true });
    it('refuses a missing key, a huge key and an out-of-range sample size', async () => {
      const check = (body: unknown, cls: any) => pipe.transform(body, { type: 'body', metatype: cls });
      await expect(check({ teamId: 't1' }, ValidateFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: 'x'.repeat(16 * 1024 + 1) }, ValidateFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: '{}', sampleSize: 1000 }, ValidateFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: '{}', name: 'a', proposal: {} }, StartFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: '{}', name: 'app', proposal: {}, existingProjectId: 'nope' }, StartFirestoreDto)).rejects.toBeInstanceOf(BadRequestException);
      await expect(check({ teamId: 't1', serviceAccount: '{}', name: 'app', proposal: {} }, StartFirestoreDto)).resolves.toBeDefined();
    });
  });

  describe('start', () => {
    const proposal = (units: any[]) => ({ version: 1, source: 'firestore', target: 'NOSQL', units, createdAt: new Date().toISOString() });

    it('creates the project and queues a job with only sealed credentials and the checked selection', async () => {
      const { svc, projects, queue } = build(fake);
      const out = await svc.start(
        {
          serviceAccount: KEY_FILE,
          teamId: 't1',
          name: 'my-app',
          proposal: proposal([
            { source: 'users', as: 'collection', target: 'users', fields: [{ path: 'x', types: ['string'], presence: 1 }] },
            { source: 'orders', target: 'orders', skip: true },
            { source: 'users/{}/posts', target: 'users_posts' },
          ]),
        },
        'user-1',
      );
      expect(out).toEqual({ jobId: '42', project: { id: 'proj-1', name: 'my-app', slug: 'my-app' }, reimport: false });
      expect(projects.create).toHaveBeenCalledWith({ name: 'my-app', teamId: 't1' }, 'user-1', 'FIRESTORE');
      const [name, data] = queue.add.mock.calls[0] as unknown as [string, FirestoreJobData];
      expect(name).toBe(FIRESTORE_JOB_NAME);
      expect(isEncrypted(data.serviceAccount)).toBe(true);
      expect(isEncrypted(data.dbPassword)).toBe(true);
      expect(JSON.stringify(data)).not.toMatch(/PRIVATE KEY|db-secret-password|evil|169\.254/);
      expect(data.proposal).toEqual({
        version: 1,
        source: 'firestore',
        units: [
          { source: 'users', target: 'users' },
          { source: 'users/{}/posts', target: 'users_posts' },
        ],
        skipped: ['orders'],
        createdAt: expect.any(String),
      });
    });

    it('refuses a tampered proposal before creating anything', async () => {
      const { svc, projects } = build(fake);
      for (const units of [
        [{ source: '../../etc', target: 'x' }],
        [{ source: 'users', target: 'bad name' }],
        [{ source: 'users', target: 'a' }, { source: 'orders', target: 'A' }],
        [{ source: 'users', target: 'users', skip: true }],
        [{ source: 'users', target: 'users', as: 'table' }],
      ]) {
        await expect(svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: proposal(units) }, 'user-1')).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(projects.create).not.toHaveBeenCalled();
    });

    it('runs one migration per team at a time, and creates nothing for a key that does not sign in', async () => {
      const busy = build(fake);
      busy.queue.getJobs.mockResolvedValue([{ name: FIRESTORE_JOB_NAME, data: { teamId: 't1' } }]);
      await expect(
        busy.svc.start({ serviceAccount: KEY_FILE, teamId: 't1', name: 'app', proposal: proposal([{ source: 'users', target: 'users' }]) }, 'user-1'),
      ).rejects.toMatchObject({ status: 409 });

      const bad = build(fake);
      const err = await bad.svc
        .start({ serviceAccount: JSON.stringify(testServiceAccount(P).json), teamId: 't1', name: 'app', proposal: proposal([{ source: 'users', target: 'users' }]) }, 'user-1')
        .catch((e) => e);
      expect(err.getResponse().message).toBe('could not connect with these credentials');
      expect(bad.projects.create).not.toHaveBeenCalled();
    });
  });

  describe('the run (processor end to end against the fake Firestore)', () => {
    async function queued(b: Built, units = [
      { source: 'users', target: 'users' },
      { source: 'users/{}/posts', target: 'users_posts' },
      { source: 'orders', target: 'orders' },
    ]) {
      await b.svc.start(
        { serviceAccount: KEY_FILE, teamId: 't1', name: 'my-app', proposal: { version: 1, source: 'firestore', target: 'NOSQL', units } },
        'user-1',
      );
      return (b.queue.add.mock.calls[0] as unknown as [string, FirestoreJobData])[1];
    }

    it('copies the approved collections, reports what did not fit, reconciles, turns realtime on and clears the key', async () => {
      const b = build(fake);
      const { job, progress } = fakeJob(await queued(b));
      const result = await b.svc.process(job, () => false);

      const users = [...b.pool.collections.get('users')!.values()];
      expect(users.map((u) => u.data.name).sort()).toEqual(['Ada', 'Batuhan']);
      expect(users.find((u) => u.data.name === 'Batuhan')!.data).toEqual({
        name: 'Batuhan',
        company: 'technoplatz',
        big: '90071992547409930',
        _firestoreId: 'u1',
      });
      expect(users.find((u) => u.data.name === 'Batuhan')!.created_at).toBe('2023-01-01T00:00:00Z');
      const posts = [...b.pool.collections.get('users_posts')!.values()].map((r) => r.data);
      expect(posts).toEqual(
        expect.arrayContaining([
          { title: 'Hello', _firestoreId: 'p1', _parent: 'users/u1' },
          { title: 'World', _firestoreId: 'p2', _parent: 'users/u2' },
        ]),
      );

      expect(result.database).toEqual({ tables: 3, rows: 5, failedTables: [] });
      expect(result.tables).toEqual([
        expect.objectContaining({ table: 'users', sourceRows: 3, importedRows: 2, destinationRows: 2, rowCountMismatch: true, note: '1 document(s) skipped, listed under Not migrated' }),
        expect.objectContaining({ table: 'users_posts', sourceRows: 2, importedRows: 2, destinationRows: 2, rowCountMismatch: false, sourceCountMethod: 'rest' }),
        expect.objectContaining({ table: 'orders', sourceRows: 1, importedRows: 1, destinationRows: 1, rowCountMismatch: false }),
      ]);
      expect(result.notMigrated).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'security rules', count: 1 }),
          expect.objectContaining({ kind: 'document', name: 'users', count: 1, ids: ['users/u3'], reason: expect.stringContaining('1024 KB') }),
          expect.objectContaining({ kind: 'field', name: 'users', ids: ['users/u2'], reason: expect.stringContaining('futureValue') }),
        ]),
      );
      expect(result.warnings).toEqual([expect.stringContaining('users: 1 number(s)')]);

      expect(b.realtime.setBinding.mock.calls.map((c: any[]) => c.slice(0, 4))).toEqual([
        ['proj-1', 'collection', 'users', true],
        ['proj-1', 'collection', 'users_posts', true],
        ['proj-1', 'collection', 'orders', true],
      ]);
      expect(b.prisma.project.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { supabaseImportLog: expect.objectContaining({ source: 'firestore', notMigrated: expect.any(Array) }) } }),
      );
      expect(b.activity.append).toHaveBeenCalledWith('proj-1', expect.objectContaining({ kind: 'firestore_migration.completed' }));
      expect(progress[progress.length - 1]).toMatchObject({ step: 'completed', percent: 100 });
      expect(progress.every((p) => !JSON.stringify(p).includes('PRIVATE KEY'))).toBe(true);
      expect(job.data.serviceAccount).toBe('');
      expect(job.data.dbPassword).toBe('');
      expect(b.pool.ended).toBe(true);
    });

    it('is idempotent: a second run upserts the same documents', async () => {
      const b = build(fake);
      const data = await queued(b);
      await b.svc.process(fakeJob(data).job, () => false);
      const before = b.pool.collections.get('users')!.size;
      const second = await b.svc.process(fakeJob(data).job, () => false);
      expect(b.pool.collections.get('users')!.size).toBe(before);
      expect(second.tables![0]).toMatchObject({ destinationRows: 2 });
    });

    it('stops when cancelled, says so, and still clears the key', async () => {
      const b = build(fake);
      const { job } = fakeJob(await queued(b));
      let calls = 0;
      await expect(b.svc.process(job, () => ++calls > 4)).rejects.toBeInstanceOf(MigrationCancelledError);
      expect(b.activity.append).toHaveBeenCalledWith('proj-1', expect.objectContaining({ kind: 'firestore_migration.cancelled' }));
      expect(job.data.serviceAccount).toBe('');
    });

    it('never writes the key or the database password into the failure reason or the activity log', async () => {
      const b = build(fake);
      const data = await queued(b);
      (b.svc as any).targetPool = () => ({
        connect: async () => {
          throw new Error(`password authentication failed: db-secret-password / ${SA.privateKeyPem}`);
        },
        query: async () => ({ rows: [] }),
        end: async () => undefined,
      });
      const err: any = await b.svc.process(fakeJob(data).job, () => false).catch((e) => e);
      expect(err.message).toContain('***');
      expect(err.message).not.toContain('db-secret-password');
      expect(err.message).not.toContain('PRIVATE KEY');
      const detail = (b.activity.append.mock.calls as any[]).map((c) => c[1].detail).join('\n');
      expect(detail).not.toContain('db-secret-password');
      expect(detail).not.toMatch(/BEGIN PRIVATE KEY/);
    });

    it('leaves a collection whose name a table holds, and reports it', async () => {
      const b = build(fake);
      b.pool.publicTables.add('orders');
      const res = await b.svc.process(fakeJob(await queued(b, [{ source: 'orders', target: 'orders' }])).job, () => false);
      expect(res.database.failedTables).toEqual(['orders']);
      expect(res.notMigrated).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'collection', name: 'orders' })]));
      expect(b.realtime.setBinding).not.toHaveBeenCalled();
    });

    it('only ever reached the two fixed Google hosts, with read methods', () => {
      for (const r of fake.requests) {
        if (r.path === '/token') continue;
        expect(r.method === 'GET' || /:(listCollectionIds|runQuery|runAggregationQuery)$/.test(r.path)).toBe(true);
      }
    });
  });

  describe('the import processor', () => {
    it('hands Firestore jobs to the Firestore service with the shared cancel flag', async () => {
      const firestore = { process: jest.fn(async () => ({ ok: true })) };
      const importService = { isJobCancelled: jest.fn(() => true) };
      const processor = new ImportProcessor(importService as any, {} as any, {} as any, firestore as any);
      const job: any = { id: 7, name: FIRESTORE_JOB_NAME, data: {} };
      await processor.process(job);
      expect(firestore.process).toHaveBeenCalledWith(job, expect.any(Function));
      const isCancelled = (firestore.process.mock.calls[0] as any[])[1];
      expect(isCancelled()).toBe(true);
      expect(importService.isJobCancelled).toHaveBeenCalledWith('7');
    });
  });
});
