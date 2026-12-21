// ProjectsService pulls in an ESM-only Keycloak client; only its identity matters here.
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { ConflictException, NotFoundException } from '@nestjs/common';
import { isEncrypted } from '../../../../common/crypto/field-crypto';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { SafeDialer } from '../../net/safe-dial';
import { MIGRATION_TEAM_BUSY, migrationTeamLockKey } from '../../job/team-lock';
import { ImportProcessor } from '../../../queue/import.processor';
import { ProjectActivityKind } from '../../../projects/project-activity.service';
import { memoryPool, type MemoryPool } from '../firestore/memory-target.testing-spec';
import { EXTEND_IF_OWNER, RELEASE_IF_OWNER, REPLACE_IF_EQUAL } from './couchbase-run-keys';
import {
  COUCHBASE_JOB_NAME,
  COUCHBASE_SOURCE_ID_FIELD,
  couchbaseDocumentData,
  couchbaseEnvSourceCap,
  CouchbaseMigrationService,
  couchbaseRowId,
  DEFAULT_COUCHBASE_MAX_SOURCE_BYTES,
  type CouchbaseBucketValidation,
  type CouchbaseJobData,
} from './couchbase-migration.service';
import { CouchbaseEnabledGuard } from './couchbase-enabled.guard';
import { OVERSIZED_DOCUMENT_BYTES } from './couchbase-source';
import { fakeCluster, manyDocs, type FakeClusterOptions } from './fake-couchbase.testing-spec';

const PASSWORD = 'pw-secret-1';
const CONN = { connectionString: 'couchbases://cb.example.com', bucket: 'travel', username: 'reader', password: PASSWORD };

function enable(on: boolean) {
  setMigrationFeatureGate(new EnvMigrationFeatureGate(on ? { MIGRATION_SOURCE_COUCHBASE: 'on' } : {}));
}

function fakeRedis(store: Map<string, string>) {
  return {
    getClient: () => ({
      eval: async (script: string, _n: number, key: string, ...args: Array<string | number>) => {
        if (script === EXTEND_IF_OWNER) return store.get(key)?.startsWith(String(args[0])) ? 1 : 0;
        if (script === RELEASE_IF_OWNER) {
          if (store.get(key)?.startsWith(String(args[0]))) {
            store.delete(key);
            return 1;
          }
          return 0;
        }
        if (script === REPLACE_IF_EQUAL) {
          if (store.get(key) === String(args[0])) {
            store.set(key, String(args[1]));
            return 1;
          }
          return 0;
        }
        return 1;
      },
      get: async (key: string) => store.get(key) ?? null,
      set: async (key: string, value: string, ...opts: Array<string | number>) => {
        if (opts.includes('NX') && store.has(key)) return null;
        store.set(key, value);
        return 'OK';
      },
    }),
    getDurableClient: () => ({ exists: async (key: string) => (store.has(key) ? 1 : 0) }),
  };
}

const HOTELS = {
  docs: [
    { id: 'hotel_1', json: '{"name":"Medway","stars":4,"geo":{"lat":51.35,"lon":0.5},"ref":9007199254740993}' },
    { id: 'hotel_2', json: '{"_id":"legacy-7","name":"Ada"}' },
    { id: 'hotel_3', json: '{"name":"Huge"}', size: OVERSIZED_DOCUMENT_BYTES + 5 },
    { id: 'hotel_4' },
    { id: 'hotel_5', json: '{"a.b":1}' },
  ],
};

function build(cluster: Partial<FakeClusterOptions> = {}, opts: { plan?: bigint | null; member?: boolean } = {}) {
  const pool: MemoryPool = memoryPool();
  const query = pool.query;
  pool.query = async (text, values) => (/obj_description/.test(text) ? { rows: [{ comment: 'basefyio:strict-keys' }] } : query(text, values));
  const project = { id: 'proj-1', name: 'my-app', slug: 'my-app', teamId: 't1', dbHost: '127.0.0.1', dbPort: 5432, dbUser: 'u', dbPassword: 'db-secret-password', dbName: 'db' };
  const projects = { create: jest.fn(async () => project), forceDelete: jest.fn(async () => undefined) };
  const queue = { add: jest.fn(async () => ({ id: '42', remove: jest.fn() })), getJob: jest.fn(async () => null as any) };
  const activity = { append: jest.fn(async () => undefined) };
  const realtime = { setBinding: jest.fn(async (..._args: unknown[]) => undefined as unknown) };
  const prisma = {
    teamMember: { findUnique: jest.fn(async () => (opts.member === false ? null : { teamId: 't1' })) },
    subscription: { findUnique: jest.fn(async () => (opts.plan === undefined ? null : { plan: { maxDbSizeBytes: opts.plan } })) },
    plan: { findUnique: jest.fn(async () => ({ maxDbSizeBytes: null })) },
    project: { update: jest.fn(async () => undefined) },
  };
  const store = new Map<string, string>();
  const svc = new CouchbaseMigrationService(projects as any, prisma as any, activity as any, realtime as any, queue as any, fakeRedis(store) as any);
  const fake = fakeCluster({ collections: { 'inventory.hotel': HOTELS, '_default._default': { docs: manyDocs('d', 3) } }, password: PASSWORD, ...cluster });
  (svc as any).sourceOptions = { fetch: fake.fetch };
  // No SRV lookups from a spec.
  (svc as any).dialer = new SafeDialer({ warn: () => undefined, resolve: async () => [{ address: '93.184.215.14', family: 4 }] });
  (svc as any).targetPool = () => pool;
  (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { svc, pool, projects, queue, activity, realtime, prisma, store, fake };
}

function fakeJob(data: CouchbaseJobData) {
  const progress: any[] = [];
  const job: any = {
    id: '42',
    name: COUCHBASE_JOB_NAME,
    data,
    updateProgress: jest.fn(async (p: any) => progress.push(p)),
    updateData: jest.fn(async (d: any) => (job.data = d)),
    getState: async () => 'active',
  };
  return { job, progress };
}

const approved = (units = [{ source: 'inventory.hotel', target: 'inventory_hotel' }], skipped: string[] = []) => ({
  version: 1,
  source: 'couchbase',
  target: 'NOSQL',
  units: [...units.map((u) => ({ ...u, as: 'collection' })), ...skipped.map((s) => ({ source: s, as: 'collection', target: 'travel', skip: true }))],
  createdAt: new Date().toISOString(),
});

async function startedJob(b: ReturnType<typeof build>, units?: Array<{ source: string; target: string }>, skipped: string[] = []) {
  await b.svc.start({ teamId: 't1', ...CONN, name: 'my-app', proposal: approved(units, skipped) } as any, 'u1');
  const [, data] = b.queue.add.mock.calls[0] as unknown as [string, CouchbaseJobData];
  return fakeJob(data);
}

describe('CouchbaseMigrationService', () => {
  beforeEach(() => enable(true));
  afterAll(() => enable(false));

  describe('the switch', () => {
    it('off: validate and start answer 404 and nothing is dialled', async () => {
      enable(false);
      const b = build();
      await expect(b.svc.validate({ teamId: 't1', ...CONN } as any, 'u1')).rejects.toBeInstanceOf(NotFoundException);
      await expect(b.svc.start({ teamId: 't1', ...CONN, name: 'x1', proposal: approved() } as any, 'u1')).rejects.toBeInstanceOf(NotFoundException);
      expect(b.fake.calls).toHaveLength(0);
    });

    it('the guard answers 404 for any body while off and is first on the controller', async () => {
      const ctx = (body: unknown) =>
        ({ switchToHttp: () => ({ getRequest: () => ({ body, user: { sub: 'u1' }, method: 'POST', originalUrl: '/api/projects/migrate/couchbase' }) }) }) as any;
      const guard = new CouchbaseEnabledGuard(build().svc);
      enable(false);
      for (const body of [undefined, 'garbage', { teamId: 7 }]) await expect(guard.canActivate(ctx(body))).rejects.toBeInstanceOf(NotFoundException);
      enable(true);
      await expect(guard.canActivate(ctx({ teamId: 't1' }))).resolves.toBe(true);
      const { CouchbaseMigrationController } = require('./couchbase-migration.controller');
      expect((Reflect.getMetadata('__guards__', CouchbaseMigrationController) ?? [])[0]).toBe(CouchbaseEnabledGuard);
    });

    it('the sources route lists couchbase only while on', async () => {
      const { FirestoreMigrationController } = require('../firestore/firestore-migration.controller');
      const other = { sources: jest.fn(async () => ({ firestore: false })) };
      const controller = new FirestoreMigrationController(other, undefined, undefined, undefined, build().svc);
      enable(false);
      expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: false });
      enable(true);
      expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: false, couchbase: true });
    });

    it('a job queued while on stops when the switch is off by the time it runs, and its credentials are cleared', async () => {
      const b = build();
      const { job } = await startedJob(b);
      enable(false);
      await expect(b.svc.process(job, () => false)).rejects.toThrow(CouchbaseMigrationService.SWITCHED_OFF);
      expect(job.data.source).toBe('');
      expect(job.data.dbPassword).toBe('');
    });
  });

  describe('validate', () => {
    it('returns the summary, the collections and the proposal, without the password', async () => {
      const b = build();
      const res = (await b.svc.validate({ teamId: 't1', ...CONN } as any, 'u1')) as CouchbaseBucketValidation;
      expect(res).toMatchObject({ valid: true, bucket: 'travel', user: 'reader', collectionCount: 2, canWrite: false, tls: { verified: true } });
      expect(res.proposal.source).toBe('couchbase');
      expect(res.proposal.units.map((u) => u.target)).toEqual(['travel', 'inventory_hotel']);
      expect(JSON.stringify(res)).not.toContain(PASSWORD);
      for (const call of b.fake.calls) expect(call.body.readonly).toBe(true);
    });

    it('warns when the user can write, and when the source is larger than the team may migrate', async () => {
      const b = build({ roles: [{ role: 'bucket_admin', bucket_name: 'travel' }] }, { plan: 10n });
      const res = (await b.svc.validate({ teamId: 't1', ...CONN } as any, 'u1')) as CouchbaseBucketValidation;
      expect(res.writeWarning).toMatch(/can change data at the source/);
      expect(res.tooLarge).toBe(true);
      expect(res.warnings.join(' ')).toMatch(/this team can migrate up to/);
    });

    it('without a bucket: lists the buckets this login can see (one read-only statement), no collections or proposal', async () => {
      const b = build({ buckets: ['travel', 'beer-sample', 'bad`name'] });
      const res = await b.svc.validate({ teamId: 't1', ...CONN, bucket: '' } as any, 'u1');
      expect(res).toEqual({
        valid: true,
        chooseDatabase: true,
        host: 'cb.example.com:18093',
        user: 'reader',
        version: 'Couchbase Server 7.6.2',
        databases: [
          { name: 'beer-sample', sizeBytes: null },
          { name: 'travel', sizeBytes: null },
        ],
        databaseLimit: 200,
        moreDatabases: false,
        warnings: [],
        tls: { verified: true },
      });
      expect(b.fake.calls.map((c) => c.body.statement)).toEqual(['SELECT RAW DS_VERSION()', 'SELECT RAW b.name FROM system:buckets AS b ORDER BY b.name LIMIT $1']);
      for (const call of b.fake.calls) expect(call.body.readonly).toBe(true);
      expect(JSON.stringify(res)).not.toContain(PASSWORD);
    });

    it('the bucket list stops at 200 and says so', async () => {
      const b = build({ buckets: Array.from({ length: 250 }, (_, i) => `b${String(i).padStart(3, '0')}`) });
      const res = await b.svc.validate({ teamId: 't1', ...CONN, bucket: undefined } as any, 'u1');
      expect(res).toMatchObject({ chooseDatabase: true, moreDatabases: true, databaseLimit: 200 });
      expect((res as { databases: unknown[] }).databases).toHaveLength(200);
      expect(b.fake.calls[1].body.args).toEqual([201]);
      expect(res.warnings.join(' ')).toMatch(/more than 200/);
    });

    it('a bucket list keeps the fixed failures: a refused login, the rate limit counter, the target budget', async () => {
      const refused = build({ password: 'other' });
      await expect(refused.svc.validate({ teamId: 't1', ...CONN, bucket: '' } as any, 'u1')).rejects.toThrow(/refused the user name or password/);
      const b = build();
      const counted = jest.spyOn(b.svc as any, 'count');
      const budget = jest.spyOn(b.svc as any, 'assertTargetBudget');
      await b.svc.validate({ teamId: 't1', ...CONN, bucket: '' } as any, 'u1');
      expect(counted).toHaveBeenCalledWith('rl:couchbase-validate:user:u1', expect.any(Number));
      expect(budget).toHaveBeenCalled();
    });

    it('a start without a bucket answers the fixed message and dials nothing', async () => {
      const b = build();
      await expect(b.svc.start({ teamId: 't1', ...CONN, bucket: '', name: 'my-app', proposal: approved() } as any, 'u1')).rejects.toThrow(/Choose the bucket to migrate/);
      expect(b.fake.calls).toHaveLength(0);
      expect(b.projects.create).not.toHaveBeenCalled();
    });

    it('through the worker (MIGRATION_WORKER=off) the empty bucket travels in the probe and the probe lists the buckets', async () => {
      const b = build({ buckets: ['travel'] });
      const runs: Array<{ kind: string; input: any }> = [];
      (b.svc as any).probe = { run: async (kind: string, input: any) => (runs.push({ kind, input }), b.svc.probeValidate(input, { remainingMs: 20_000 })) };
      const prev = process.env.MIGRATION_WORKER;
      process.env.MIGRATION_WORKER = 'off';
      try {
        const res = await b.svc.validate({ teamId: 't1', ...CONN, bucket: '' } as any, 'u1');
        expect(res).toMatchObject({ chooseDatabase: true, databases: [{ name: 'travel', sizeBytes: null }] });
        expect(runs.map((r) => r.kind)).toEqual(['couchbase-validate']);
        // A start check never accepts a sealed source without a bucket.
        await expect(b.svc.probeStartCheck({ source: runs[0].input.source })).rejects.toThrow(/Choose the bucket/);
      } finally {
        if (prev === undefined) delete process.env.MIGRATION_WORKER;
        else process.env.MIGRATION_WORKER = prev;
      }
    });

    it('a refused login answers the fixed message; bad input answers its own; a non-member 404', async () => {
      const b = build({ password: 'other' });
      await expect(b.svc.validate({ teamId: 't1', ...CONN } as any, 'u1')).rejects.toThrow(/refused the user name or password/);
      await expect(build().svc.validate({ teamId: 't1', ...CONN, connectionString: 'couchbase://cb.example.com' } as any, 'u1')).rejects.toThrow(/TLS/);
      await expect(build({}, { member: false }).svc.validate({ teamId: 't1', ...CONN } as any, 'u1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('limits and the team lock', () => {
    it('the env ceiling: 50 GiB by default, a number of bytes, or off', () => {
      expect(couchbaseEnvSourceCap({})).toBe(DEFAULT_COUCHBASE_MAX_SOURCE_BYTES);
      expect(couchbaseEnvSourceCap({ MIGRATION_COUCHBASE_MAX_SOURCE_BYTES: '1000' })).toBe(1000);
      expect(couchbaseEnvSourceCap({ MIGRATION_COUCHBASE_MAX_SOURCE_BYTES: 'off' })).toBeNull();
      expect(couchbaseEnvSourceCap({ MIGRATION_COUCHBASE_MAX_SOURCE_BYTES: 'junk' })).toBe(DEFAULT_COUCHBASE_MAX_SOURCE_BYTES);
    });

    it('a start over the limit creates no project and frees the lock', async () => {
      const b = build({}, { plan: 10n });
      await expect(b.svc.start({ teamId: 't1', ...CONN, name: 'my-app', proposal: approved() } as any, 'u1')).rejects.toThrow(/this team can migrate up to/);
      expect(b.projects.create).not.toHaveBeenCalled();
      expect(b.store.has(migrationTeamLockKey('t1'))).toBe(false);
    });

    it('the lock is the one every source takes: another run of the team blocks a Couchbase start', async () => {
      const b = build();
      b.store.set(migrationTeamLockKey('t1'), 'pg-token:99');
      b.queue.getJob.mockResolvedValue({ getState: async () => 'active' });
      await expect(b.svc.start({ teamId: 't1', ...CONN, name: 'my-app', proposal: approved() } as any, 'u1')).rejects.toThrow(MIGRATION_TEAM_BUSY);
      expect(b.projects.create).not.toHaveBeenCalled();
    });

    it('a second start is refused while the first holds the lock', async () => {
      const b = build();
      await startedJob(b);
      b.queue.getJob.mockResolvedValue({ getState: async () => 'active' });
      await expect(b.svc.start({ teamId: 't1', ...CONN, name: 'other', proposal: approved() } as any, 'u1')).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('start', () => {
    it('refuses a proposal of another source, renamed targets and collections the source cannot read', async () => {
      const b = build({ collections: { 'inventory.hotel': HOTELS, 'inventory.legacy': { docs: [], noIndex: true } } });
      const start = (proposal: any) => b.svc.start({ teamId: 't1', ...CONN, name: 'my-app', proposal } as any, 'u1');
      await expect(start({ ...approved(), source: 'mongodb' })).rejects.toThrow(/not a Couchbase proposal/);
      await expect(start(approved([{ source: 'inventory.hotel', target: 'renamed' }]))).rejects.toThrow();
      await expect(start(approved([{ source: 'inventory.ho`tel', target: 'x' }]))).rejects.toThrow();
      await expect(start(approved([{ source: 'inventory.legacy', target: 'inventory_legacy' }]))).rejects.toThrow(/None of the approved collections/);
      expect(b.projects.create).not.toHaveBeenCalled();
    });

    it('creates the project as a Couchbase import and seals the credentials in the job', async () => {
      const b = build();
      const res = await b.svc.start({ teamId: 't1', ...CONN, name: 'my-app', proposal: approved() } as any, 'u1');
      expect(res).toEqual({ jobId: '42', project: { id: 'proj-1', name: 'my-app', slug: 'my-app' }, reimport: false });
      expect(b.projects.create).toHaveBeenCalledWith({ name: 'my-app', teamId: 't1' }, 'u1', 'COUCHBASE');
      const [name, data] = b.queue.add.mock.calls[0] as unknown as [string, CouchbaseJobData];
      expect(name).toBe(COUCHBASE_JOB_NAME);
      expect(isEncrypted(data.source)).toBe(true);
      expect(isEncrypted(data.dbPassword)).toBe(true);
      expect(JSON.stringify(data)).not.toContain(PASSWORD);
      expect(JSON.stringify(data)).not.toContain('db-secret-password');
      expect(b.store.get(migrationTeamLockKey('t1'))).toMatch(/:42$/);
    });
  });

  describe('the run', () => {
    it('copies documents with their key as _id, keeps big numbers as text, reports every skipped document, and switches realtime on', async () => {
      const b = build();
      const { job, progress } = await startedJob(b, undefined, ['_default._default']);
      const out = await b.svc.process(job, () => false);
      const rows = [...(b.pool.collections.get('inventory_hotel')?.entries() ?? [])];
      expect(rows.map(([, r]) => r.data._id).sort()).toEqual(['hotel_1', 'hotel_2']);
      const medway = rows.find(([, r]) => r.data._id === 'hotel_1')!;
      expect(medway[0]).toBe(couchbaseRowId('proj-1', 'travel', 'inventory.hotel', 'hotel_1'));
      expect(medway[1].data).toEqual({ _id: 'hotel_1', name: 'Medway', stars: 4, geo: { lat: 51.35, lon: 0.5 }, ref: '9007199254740993' });
      expect(rows.find(([, r]) => r.data._id === 'hotel_2')![1].data).toEqual({ _id: 'hotel_2', name: 'Ada', [COUCHBASE_SOURCE_ID_FIELD]: 'legacy-7' });

      const nm = out.notMigrated ?? [];
      expect(nm.find((e) => e.kind === 'document' && /1024 KB/.test(e.reason))).toMatchObject({ ids: ['hotel_3'] });
      expect(nm.find((e) => e.kind === 'document' && /not JSON/.test(e.reason))).toMatchObject({ ids: ['hotel_4'] });
      expect(nm.find((e) => e.kind === 'document' && (e.ids ?? []).includes('hotel_5'))).toBeDefined();
      expect(nm.find((e) => e.reason === 'Not selected for this migration.')).toMatchObject({ ids: ['_default._default'] });
      expect(out.warnings.join('\n')).toMatch(/1 number\(s\) beyond what JSON holds exactly/);
      expect(out.warnings.join('\n')).toMatch(/kept as "_source_id"/);
      expect(out.tables![0]).toMatchObject({ table: 'inventory_hotel', sourceRows: 5, importedRows: 2, strategy: CouchbaseMigrationService.STRATEGY });
      expect(b.realtime.setBinding).toHaveBeenCalledWith('proj-1', 'collection', 'inventory_hotel', true);
      expect(progress.at(-1)).toMatchObject({ step: 'completed', percent: 100 });
      expect(b.activity.append).toHaveBeenCalledWith('proj-1', expect.objectContaining({ kind: ProjectActivityKind.COUCHBASE_MIGRATION_COMPLETED }));
      expect(job.data.source).toBe('');
      expect(job.data.dbPassword).toBe('');
      expect(b.store.has(migrationTeamLockKey('t1'))).toBe(false);
      for (const call of b.fake.calls) expect(call.body.readonly).toBe(true);
    });

    it('a re-run writes the same rows (ids from the key), never duplicates', async () => {
      const b = build();
      const first = await startedJob(b);
      await b.svc.process(first.job, () => false);
      b.queue.add.mockClear();
      const second = await startedJob(b);
      await b.svc.process(second.job, () => false);
      expect(b.pool.collections.get('inventory_hotel')!.size).toBe(2);
    });

    it('a read that fails mid-copy reconnects and continues after the last key written', async () => {
      CouchbaseMigrationService.RETRY_BASE_MS = 1;
      let pages = 0;
      const b = build({
        collections: { 'inventory.hotel': { docs: manyDocs('h', 450) } },
        before: (s) => {
          if (!s.startsWith('SELECT META(c).id')) return;
          pages++;
          if (pages === 2) return { throw: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) };
        },
      });
      const { job } = await startedJob(b);
      const out = await b.svc.process(job, () => false);
      expect(b.pool.collections.get('inventory_hotel')!.size).toBe(450);
      expect(out.tables![0]).toMatchObject({ sourceRows: 450, importedRows: 450, rowCountMismatch: false });
      const versions = b.fake.calls.filter((c) => c.body.statement === 'SELECT RAW DS_VERSION()').length;
      expect(versions).toBeGreaterThanOrEqual(3); // start check, run, reconnect
    });

    it('a cancel stops the run and records it; the password never reaches a log or a message', async () => {
      const b = build({ collections: { 'inventory.hotel': { docs: manyDocs('h', 450) } } });
      const { job } = await startedJob(b);
      let calls = 0;
      await expect(b.svc.process(job, () => ++calls > 4)).rejects.toThrow(/cancelled/);
      expect(b.activity.append).toHaveBeenCalledWith('proj-1', expect.objectContaining({ kind: ProjectActivityKind.COUCHBASE_MIGRATION_CANCELLED }));
      const logged = JSON.stringify([(b.svc as any).logger.warn.mock.calls, (b.svc as any).logger.error.mock.calls]);
      expect(logged).not.toContain(PASSWORD);
      expect(job.data.source).toBe('');
    });

    it('a refused login mid-run fails the run with the fixed message, without retries', async () => {
      let n = 0;
      const b = build({ before: (s) => (s.startsWith('SELECT META(c).id') && ++n === 1 ? { status: 401 } : undefined) });
      const { job } = await startedJob(b);
      await expect(b.svc.process(job, () => false)).rejects.toThrow(/refused the user name or password/);
      expect(b.activity.append).toHaveBeenCalledWith('proj-1', expect.objectContaining({ kind: ProjectActivityKind.COUCHBASE_MIGRATION_FAILED }));
    });
  });

  it('the import processor hands a couchbase-import job to this service', async () => {
    const svc = { process: jest.fn(async () => ({ ok: true })) };
    const importService = { watchJobCancel: () => () => undefined, isJobCancelled: () => false };
    const processor = new ImportProcessor(importService as any, {} as any, {} as any, undefined, undefined, undefined, undefined, svc as any);
    await expect(processor.process({ id: '9', name: COUCHBASE_JOB_NAME, data: {} } as any)).resolves.toEqual({ ok: true });
    expect(svc.process).toHaveBeenCalled();
  });

  it('couchbaseDocumentData: the key is _id; an own _id moves to _source_id, or is reported when that is taken', () => {
    expect(couchbaseDocumentData('k', { a: 1 })).toEqual({ data: { _id: 'k', a: 1 }, lostOwnId: false, movedOwnId: false });
    expect(couchbaseDocumentData('k', { _id: 'k', a: 1 })).toEqual({ data: { _id: 'k', a: 1 }, lostOwnId: false, movedOwnId: false });
    expect(couchbaseDocumentData('k', { _id: 5 }).data).toEqual({ _id: 'k', _source_id: 5 });
    expect(couchbaseDocumentData('k', { _id: 5, _source_id: 1 })).toMatchObject({ data: { _id: 'k', _source_id: 1 }, lostOwnId: true });
  });
});
