// ProjectsService pulls in an ESM-only Keycloak client; only its identity matters here.
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { ConflictException, NotFoundException } from '@nestjs/common';
import { Int32, ObjectId } from 'mongodb';
import { isEncrypted } from '../../../../common/crypto/field-crypto';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { ImportProcessor } from '../../../queue/import.processor';
import { memoryPool, type MemoryPool } from '../firestore/memory-target.testing-spec';
import { fakeReader, type FakeCollection, type FakeReaderOptions } from './fake-mongo.testing-spec';
import { MongoSession, OVERSIZED_BSON_BYTES } from './mongodb-source';
import {
  DEFAULT_MONGO_MAX_SOURCE_BYTES,
  MONGODB_JOB_NAME,
  MongoMigrationService,
  mongoEnvSourceCap,
  type MongoJobData,
} from './mongodb-migration.service';
import { EXTEND_IF_OWNER, RELEASE_IF_OWNER, REPLACE_IF_EQUAL } from './mongodb-run-keys';
import { MIGRATION_TEAM_BUSY, migrationTeamLockKey } from '../../job/team-lock';
import { importCancelKey } from '../../job/cancel-flags';
import { MongoEnabledGuard } from './mongodb-enabled.guard';
import { overLimitError, SOURCE_SENT_TOO_MUCH } from './mongodb-child-protocol';
import { INDEX_REASONS } from './mongodb-indexes';
import { ProjectActivityKind } from '../../../projects/project-activity.service';

const PASSWORD = 'Src-Pa55word!';
const CONN = `mongodb://reader:${encodeURIComponent(PASSWORD)}@db.example.com/`;

function enable(on: boolean) {
  setMigrationFeatureGate(new EnvMigrationFeatureGate(on ? { MIGRATION_SOURCE_MONGODB: 'on' } : {}));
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
        return 1; // rate-limit counters and the distinct-target budget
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

const USERS: FakeCollection = {
  docs: [
    { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60701'), name: 'Batuhan', company: 'technoplatz', joined: new Date('2023-01-01T00:00:00Z'), n: 9007199254740993n },
    { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60702'), name: 'Ada', company: 'technoplatz' },
    { _id: new ObjectId('64b7f0c2a1b2c3d4e5f60703'), name: 'Huge', blob: 'x'.repeat(1024 * 1024 + 10) },
    { _id: 'odd-key', 'a.b': 1 },
  ],
  indexes: [
    { name: '_id_', key: { _id: 1 } },
    { name: 'company_1', key: { company: 1 } },
    { name: 'company_1_name_1', key: { company: 1, name: 1 } },
    { name: 'email_1', key: { email: 1 }, unique: true },
    { name: 'expire', key: { at: 1 }, expireAfterSeconds: 5 },
  ],
};

function build(
  collections: Record<string, FakeCollection> = { users: USERS, orders: { docs: [{ _id: 1, total: 9.5 }] } },
  readerOpts: FakeReaderOptions = {},
  opts: { plan?: bigint | null; member?: boolean } = {},
) {
  const pool: MemoryPool = memoryPool();
  // New collections enforce the key rule, as the real ones do (the shared memory pool does not answer the comment).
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
  const svc = new MongoMigrationService(projects as any, prisma as any, activity as any, realtime as any, queue as any, fakeRedis(store) as any);
  const readers: ReturnType<typeof fakeReader>[] = [];
  let opens = 0;
  const open = jest.fn(async () => {
    opens++;
    const r = fakeReader(collections, typeof readerOpts === 'function' ? (readerOpts as any)(opens) : readerOpts);
    readers.push(r);
    return new MongoSession(r, 'app', 'db.example.com:27017', { setName: 'rs0' }, PASSWORD);
  });
  (svc as any).openSession = open;
  (svc as any).targetPool = () => pool;
  (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { svc, pool, projects, queue, activity, realtime, prisma, store, open, readers };
}

function fakeJob(data: MongoJobData) {
  const progress: any[] = [];
  const job: any = {
    id: '42',
    name: MONGODB_JOB_NAME,
    data,
    updateProgress: jest.fn(async (p: any) => progress.push(p)),
    updateData: jest.fn(async (d: any) => (job.data = d)),
    getState: async () => 'active',
  };
  return { job, progress };
}

/** The proposal as the dashboard sends it back: the validate answer, with unticked collections marked skip. */
const approved = (units = [{ source: 'users', target: 'users' }], skipped: string[] = []) => ({
  version: 1,
  source: 'mongodb',
  target: 'NOSQL',
  units: [
    ...units.map((u) => ({ ...u, as: 'collection' })),
    ...skipped.map((s) => ({ source: s, as: 'collection', target: s, skip: true })),
  ],
  createdAt: new Date().toISOString(),
});

async function startedJob(b: ReturnType<typeof build>, units = [{ source: 'users', target: 'users' }], skipped: string[] = []) {
  await b.svc.start({ teamId: 't1', connectionString: CONN, database: 'app', name: 'my-app', proposal: approved(units, skipped) }, 'u1');
  const [, data] = (b.queue.add.mock.calls[0] as unknown) as [string, MongoJobData];
  return fakeJob(data);
}

describe('MongoMigrationService', () => {
  beforeEach(() => enable(true));
  afterAll(() => enable(false));

  describe('the switch', () => {
    it('off: validate and start answer 404 and nothing is dialled', async () => {
      enable(false);
      const b = build();
      await expect(b.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' }, 'u1')).rejects.toBeInstanceOf(NotFoundException);
      await expect(b.svc.start({ teamId: 't1', connectionString: CONN, database: 'app', name: 'x1', proposal: approved() }, 'u1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(b.open).not.toHaveBeenCalled();
      expect(await b.svc.enabled('t1', 'u1')).toBe(false);
    });

    it('the guard answers 404 for any body while off and is on both routes', async () => {
      const ctx = (body: unknown) =>
        ({ switchToHttp: () => ({ getRequest: () => ({ body, user: { sub: 'u1' }, method: 'POST', originalUrl: '/api/projects/migrate/mongodb' }) }) }) as any;
      const guard = new MongoEnabledGuard(build().svc);
      enable(false);
      for (const body of [undefined, 'garbage', { teamId: 7 }, { connectionString: 'x'.repeat(20_000) }]) {
        await expect(guard.canActivate(ctx(body))).rejects.toBeInstanceOf(NotFoundException);
      }
      enable(true);
      await expect(guard.canActivate(ctx({ teamId: 't1' }))).resolves.toBe(true);
      const { MongoMigrationController } = require('./mongodb-migration.controller');
      // On the class, first: it covers both routes and answers before the sign-in check.
      expect((Reflect.getMetadata('__guards__', MongoMigrationController) ?? [])[0]).toBe(MongoEnabledGuard);
    });

    it('the sources route lists mongodb only while on (the answer is unchanged while off)', async () => {
      const { FirestoreMigrationController } = require('../firestore/firestore-migration.controller');
      const other = { sources: jest.fn(async () => ({ firestore: false })) };
      const controller = new FirestoreMigrationController(other, undefined, build().svc);
      enable(false);
      expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: false });
      enable(true);
      expect(await controller.sources({ sub: 'u1' }, 't1')).toEqual({ firestore: false, postgres: false, mongodb: true });
    });

    it('a job queued while on stops when the switch is off by the time it runs', async () => {
      const b = build();
      const { job } = await startedJob(b);
      enable(false);
      await expect(b.svc.process(job, () => false)).rejects.toThrow(MongoMigrationService.SWITCHED_OFF);
      expect(job.data.source).toBe('');
    });
  });

  describe('validate', () => {
    it('returns the summary, the collections and the proposal, without the password', async () => {
      const b = build();
      const res: any = await b.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' }, 'u1');
      expect(res).toMatchObject({ valid: true, database: 'app', user: 'reader', member: 'db.example.com:27017', kind: 'replica set member', collectionCount: 2 });
      expect(res.proposal.source).toBe('mongodb');
      expect(res.tls).toEqual({ verified: true });
      expect(JSON.stringify(res)).not.toContain(PASSWORD);
      expect(b.readers[0].closed).toBe(true);
    });

    it('warns when the login can write', async () => {
      const b = build(undefined, {
        connectionStatus: { authInfo: { authenticatedUsers: [{ user: 'r' }], authenticatedUserPrivileges: [{ resource: { db: 'app', collection: '' }, actions: ['insert'] }] } },
      });
      const res: any = await b.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' }, 'u1');
      expect(res.canWrite).toBe(true);
      expect(res.writeWarning).toMatch(/can change data at the source/);
    });

    it('says when the source is larger than the team may migrate', async () => {
      const b = build(undefined, { dbStats: { dataSize: 5_000_000 } }, { plan: 1_000_000n });
      const res: any = await b.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' }, 'u1');
      expect(res.tooLarge).toBe(true);
      expect(res.maxSourceBytes).toBe(1_000_000);
      expect(res.warnings.join(' ')).toMatch(/this team can migrate up to/);
    });

    it('refuses a bad connection string with its message and a non-member with 404', async () => {
      await expect(build().svc.validate({ teamId: 't1', connectionString: 'mongodb://h.example.com/?tls=false', database: 'app' }, 'u1')).rejects.toThrow(
        /always connects over TLS/,
      );
      await expect(build(undefined, {}, { member: false }).svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' }, 'u1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('validate without a database: the list to pick from', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `db${String(i).padStart(3, '0')}`, sizeOnDisk: i * 10 }));

    it('answers the databases (system ones left out) with sizes, and reads nothing of any database', async () => {
      const b = build(undefined, {
        databases: [
          { name: 'admin', sizeOnDisk: 40960 },
          { name: 'local', sizeOnDisk: 1 },
          { name: 'config', sizeOnDisk: 1 },
          { name: 'shop', sizeOnDisk: 734003200 },
          { name: 'crm' },
          { name: 'bad\u0000name', sizeOnDisk: 5 },
        ],
      });
      const res: any = await b.svc.validate({ teamId: 't1', connectionString: CONN }, 'u1');
      expect(res).toEqual({
        valid: true,
        chooseDatabase: true,
        host: 'db.example.com:27017',
        user: 'reader',
        version: 'MongoDB 7.0.14',
        databases: [
          { name: 'crm', sizeBytes: null },
          { name: 'shop', sizeBytes: 734003200 },
        ],
        databaseLimit: 200,
        moreDatabases: false,
        warnings: [],
        tls: { verified: true },
      });
      expect(b.readers[0].listings).toBe(0);
      expect(b.readers[0].finds).toEqual([]);
      expect(b.readers[0].commands).toEqual(['buildInfo', 'listDatabases']);
      expect(b.readers[0].closed).toBe(true);
      expect(JSON.stringify(res)).not.toContain(PASSWORD);
    });

    it('a path of admin is the sign-in database only: the answer is the list', async () => {
      const b = build();
      const res: any = await b.svc.validate({ teamId: 't1', connectionString: CONN.replace(/\/$/, '/admin') }, 'u1');
      expect(res.chooseDatabase).toBe(true);
      expect(res.databases).toEqual([{ name: 'app', sizeBytes: 1024 }]);
    });

    it('cuts the list at 200 and says so', async () => {
      const b = build(undefined, { databases: many(250) });
      const res: any = await b.svc.validate({ teamId: 't1', connectionString: CONN, trustCertificate: true }, 'u1');
      expect(res.databases).toHaveLength(200);
      expect(res.databases[0]).toEqual({ name: 'db000', sizeBytes: 0 });
      expect(res.moreDatabases).toBe(true);
      expect(res.tls).toEqual({ verified: false });
      expect(res.warnings.join(' ')).toMatch(/more than 200 databases/);
      expect(res.warnings.join(' ')).toMatch(/certificate was not verified/);
    });

    it('a refused listing reads as the fixed sign-in message, never server text', async () => {
      const b = build(undefined, { databases: Object.assign(new Error(`not authorized ${PASSWORD}`), { code: 13, codeName: 'Unauthorized' }) });
      const err: any = await b.svc.validate({ teamId: 't1', connectionString: CONN }, 'u1').catch((e) => e);
      expect(err.getStatus()).toBe(400);
      expect(err.message).not.toContain(PASSWORD);
      expect(err.message).not.toMatch(/not authorized/);
    });

    it('a start still needs the database, and dials nothing without one', async () => {
      const b = build();
      await expect(b.svc.start({ teamId: 't1', connectionString: CONN, name: 'my-app', proposal: approved() }, 'u1')).rejects.toMatchObject({
        status: 400,
        message: 'Enter the database to copy.',
      });
      expect(b.open).not.toHaveBeenCalled();
      expect(b.projects.create).not.toHaveBeenCalled();
    });

    it('through the worker (MIGRATION_WORKER=off): the probe carries the empty database and the worker answers the list', async () => {
      const b = build();
      const runs: Array<{ kind: string; input: any }> = [];
      (b.svc as any).probe = { run: jest.fn(async (kind: string, input: any) => (runs.push({ kind, input }), b.svc.probeValidate(input, { remainingMs: 20_000 }))) };
      const saved = process.env.MIGRATION_WORKER;
      process.env.MIGRATION_WORKER = 'off';
      try {
        const res: any = await b.svc.validate({ teamId: 't1', connectionString: CONN }, 'u1');
        expect(res.chooseDatabase).toBe(true);
        expect(res.databases).toEqual([{ name: 'app', sizeBytes: 1024 }]);
        expect(runs.map((r) => r.kind)).toEqual(['mongodb-validate']);
        expect(JSON.parse(runs[0].input.source).d).toBe('');
        // The start check stays strict: a sealed source without a database is refused before any dial.
        await expect(b.svc.probeStartCheck({ source: runs[0].input.source })).rejects.toThrow('Enter the database to copy.');
        expect(b.open).toHaveBeenCalledTimes(1);
      } finally {
        if (saved === undefined) delete process.env.MIGRATION_WORKER;
        else process.env.MIGRATION_WORKER = saved;
      }
    });
  });

  describe('limits', () => {
    it('the env ceiling: 50 GiB by default, a number of bytes, or off', () => {
      expect(mongoEnvSourceCap({})).toBe(DEFAULT_MONGO_MAX_SOURCE_BYTES);
      expect(mongoEnvSourceCap({ MIGRATION_MONGODB_MAX_SOURCE_BYTES: '1000' })).toBe(1000);
      expect(mongoEnvSourceCap({ MIGRATION_MONGODB_MAX_SOURCE_BYTES: 'off' })).toBeNull();
      expect(mongoEnvSourceCap({ MIGRATION_MONGODB_MAX_SOURCE_BYTES: '0' })).toBeNull();
      expect(mongoEnvSourceCap({ MIGRATION_MONGODB_MAX_SOURCE_BYTES: 'junk' })).toBe(DEFAULT_MONGO_MAX_SOURCE_BYTES);
    });

    it('the smaller of the plan and the ceiling', async () => {
      expect(await build(undefined, {}, { plan: 1000n }).svc.maxSourceBytes('t1')).toBe(1000);
      expect(await build(undefined, {}, { plan: null }).svc.maxSourceBytes('t1')).toBe(DEFAULT_MONGO_MAX_SOURCE_BYTES);
    });

    it('a start over the limit creates no project and frees the lock', async () => {
      const b = build(undefined, {}, { plan: 10n });
      await expect(b.svc.start({ teamId: 't1', connectionString: CONN, database: 'app', name: 'my-app', proposal: approved() }, 'u1')).rejects.toThrow(
        /this team can migrate up to/,
      );
      expect(b.projects.create).not.toHaveBeenCalled();
      expect(b.store.has(migrationTeamLockKey('t1'))).toBe(false);
    });

    it('one migration per team: a second start is refused while the first holds the lock', async () => {
      const b = build();
      await startedJob(b);
      expect(b.store.get(migrationTeamLockKey('t1'))).toMatch(/:42$/);
      b.queue.getJob.mockResolvedValue({ getState: async () => 'active' });
      await expect(b.svc.start({ teamId: 't1', connectionString: CONN, database: 'app', name: 'other', proposal: approved() }, 'u1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(b.projects.create).toHaveBeenCalledTimes(1);
    });

    it('the lock is the one every source takes: a PostgreSQL run of the team blocks a MongoDB start', async () => {
      const b = build();
      b.store.set(migrationTeamLockKey('t1'), 'pg-token:99');
      b.queue.getJob.mockResolvedValue({ getState: async () => 'active' });
      await expect(b.svc.start({ teamId: 't1', connectionString: CONN, database: 'app', name: 'my-app', proposal: approved() }, 'u1')).rejects.toThrow(
        MIGRATION_TEAM_BUSY,
      );
      expect(b.projects.create).not.toHaveBeenCalled();
      expect(b.store.get(migrationTeamLockKey('t1'))).toBe('pg-token:99');
    });
  });

  describe('start', () => {
    it('refuses a proposal that is not a MongoDB one or names unknown collections', async () => {
      const b = build();
      const start = (proposal: any) => b.svc.start({ teamId: 't1', connectionString: CONN, database: 'app', name: 'my-app', proposal }, 'u1');
      await expect(start({ ...approved(), source: 'firestore' })).rejects.toThrow(/not a MongoDB proposal/);
      await expect(start(approved([{ source: 'system.users', target: 'x' }]))).rejects.toThrow();
      await expect(start(approved([{ source: 'users', target: 'renamed' }]))).rejects.toThrow();
      await expect(start(approved([{ source: 'gone', target: 'gone' }]))).rejects.toThrow(/None of the approved collections/);
      expect(b.projects.create).not.toHaveBeenCalled();
    });

    it('creates the project as a MongoDB import and seals the credentials in the job', async () => {
      const b = build();
      const res = await b.svc.start({ teamId: 't1', connectionString: CONN, database: 'app', name: 'my-app', proposal: approved() }, 'u1');
      expect(res).toEqual({ jobId: '42', project: { id: 'proj-1', name: 'my-app', slug: 'my-app' }, reimport: false });
      expect(b.projects.create).toHaveBeenCalledWith({ name: 'my-app', teamId: 't1' }, 'u1', 'MONGODB');
      const [name, data] = (b.queue.add.mock.calls[0] as unknown) as [string, MongoJobData];
      expect(name).toBe(MONGODB_JOB_NAME);
      expect(isEncrypted(data.source)).toBe(true);
      expect(isEncrypted(data.dbPassword)).toBe(true);
      expect(JSON.stringify(data)).not.toContain(PASSWORD);
      expect(JSON.stringify(data)).not.toContain('db-secret-password');
    });
  });

  describe('the run', () => {
    it('copies documents, maps values, skips oversized and bad-key documents with ids, creates indexes and reports the rest', async () => {
      const b = build();
      const { job, progress } = await startedJob(b, [{ source: 'users', target: 'users' }], ['orders']);
      const out = await b.svc.process(job, () => false);
      const rows = [...(b.pool.collections.get('users')?.values() ?? [])].map((r) => r.data);
      expect(rows).toHaveLength(2);
      const batuhan = rows.find((r) => r.name === 'Batuhan');
      expect(batuhan).toEqual({ _id: '64b7f0c2a1b2c3d4e5f60701', name: 'Batuhan', company: 'technoplatz', joined: '2023-01-01T00:00:00.000Z', n: '9007199254740993' });
      const created = [...b.pool.collections.get('users')!.values()].find((r) => r.data.name === 'Batuhan')!.created_at;
      expect(created).toBe(new Date(0x64b7f0c2 * 1000).toISOString());

      const nm = out.notMigrated ?? [];
      expect(nm.find((e) => e.kind === 'document' && /1024 KB/.test(e.reason))).toMatchObject({ ids: ['64b7f0c2a1b2c3d4e5f60703'] });
      expect(nm.find((e) => e.kind === 'document' && /odd-key/.test(JSON.stringify(e.ids)))).toBeDefined();
      expect(nm.find((e) => e.kind === 'collection' && e.reason === 'Not selected for this migration.')).toMatchObject({ ids: ['orders'] });
      expect(nm.find((e) => e.reason === INDEX_REASONS.ttl)).toMatchObject({ ids: ['expire'] });
      expect(nm.find((e) => e.reason === INDEX_REASONS.unique)).toMatchObject({ ids: ['email_1'] });

      const indexSql = b.pool.statements.filter((s) => /CREATE INDEX IF NOT EXISTS/.test(s));
      expect(indexSql).toHaveLength(3);
      expect(indexSql.join('\n')).toMatch(/idx_users_company\$\$name/);
      expect(out.warnings.join(' ')).toMatch(/kept as text/);
      expect(out.tables![0]).toMatchObject({ table: 'users', sourceRows: 4, importedRows: 2, destinationRows: 2, sourceCountMethod: 'direct' });
      expect(progress[progress.length - 1]).toMatchObject({ step: 'completed', percent: 100 });
      expect(b.prisma.project.update).toHaveBeenCalledWith(expect.objectContaining({ data: { supabaseImportLog: expect.objectContaining({ source: 'mongodb' }) } }));
      expect(b.activity.append).toHaveBeenCalledWith('proj-1', expect.objectContaining({ kind: ProjectActivityKind.MONGODB_MIGRATION_COMPLETED }));
      expect(job.data.source).toBe('');
      expect(job.data.dbPassword).toBe('');
      expect(b.store.has(migrationTeamLockKey('t1'))).toBe(false);
      expect(JSON.stringify([out, progress, b.activity.append.mock.calls])).not.toContain(PASSWORD);
      // Realtime on for each migrated collection, as for every document migration.
      expect(b.realtime.setBinding.mock.calls).toEqual([['proj-1', 'collection', 'users', true]]);
      expect(progress.find((p) => p.detail === 'Switching realtime on...')).toBeDefined();
    });

    it('a realtime binding that fails is reported and the migration still completes', async () => {
      const b = build();
      b.realtime.setBinding.mockRejectedValue(new Error(`connection refused for ${PASSWORD}`));
      const { job, progress } = await startedJob(b);
      const out = await b.svc.process(job, () => false);
      expect(out.warnings).toContain('Realtime could not be switched on for users; switch it on in the Realtime page.');
      expect(progress[progress.length - 1]).toMatchObject({ step: 'completed', percent: 100 });
      expect(b.pool.collections.get('users')!.size).toBe(2);
      expect(JSON.stringify([out, (b.svc as any).logger.warn.mock.calls])).not.toContain(PASSWORD);
    });

    it('creates at most MAX_INDEXES_PER_RUN indexes in one migration and reports the rest', async () => {
      const saved = MongoMigrationService.MAX_INDEXES_PER_RUN;
      MongoMigrationService.MAX_INDEXES_PER_RUN = 2;
      try {
        const b = build();
        const { job } = await startedJob(b);
        const out = await b.svc.process(job, () => false);
        expect(b.pool.statements.filter((q) => /CREATE INDEX IF NOT EXISTS/.test(q))).toHaveLength(2);
        expect(out.notMigrated?.find((e) => /at most 2 indexes/.test(e.reason))).toMatchObject({ kind: 'index', name: 'users', count: 1 });
      } finally {
        MongoMigrationService.MAX_INDEXES_PER_RUN = saved;
      }
    });

    it('an index build stopped by its statement timeout is reported and the migration completes', async () => {
      const b = build();
      const query = b.pool.query;
      b.pool.query = async (text, values) => {
        if (/CREATE INDEX IF NOT EXISTS "idx_users_company"/.test(text)) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
        return query(text, values);
      };
      const { job, progress } = await startedJob(b);
      const out = await b.svc.process(job, () => false);
      expect(out.notMigrated?.find((e) => /took longer than 10 minute/.test(e.reason))).toMatchObject({ kind: 'index', name: 'users', ids: ['company_1'] });
      expect(b.pool.statements.some((q) => /statement_timeout = 600000/.test(q))).toBe(true);
      expect(progress[progress.length - 1]).toMatchObject({ step: 'completed' });
    });

    it('a collection that clashes with a table gets no realtime binding', async () => {
      const b = build();
      b.pool.publicTables.add('users');
      const { job } = await startedJob(b);
      await b.svc.process(job, () => false);
      expect(b.realtime.setBinding).not.toHaveBeenCalled();
    });

    it('a read that fails mid-copy reconnects and continues after the last _id, writing each document once', async () => {
      const docs = Array.from({ length: 1200 }, (_, i) => ({ _id: i, v: i }));
      // The first session's second page read fails; the copy reconnects.
      const b = build({ big: { docs } }, ((n: number) => (n === 2 ? { failFindOn: [3] } : {})) as any);
      MongoMigrationService.RETRY_BASE_MS = 1;
      const { job } = await startedJob(b, [{ source: 'big', target: 'big' }]);
      const out = await b.svc.process(job, () => false);
      expect(b.open).toHaveBeenCalledTimes(3); // start, run, reconnect
      expect(b.pool.collections.get('big')!.size).toBe(1200);
      expect(out.tables![0]).toMatchObject({ sourceRows: 1200, importedRows: 1200, destinationRows: 1200, rowCountMismatch: false });
      const resumed = b.readers[2].finds[0];
      // Pages 1 and 2 were written; the third read failed, so the new session starts after the last _id of page 2.
      expect(resumed.filter).toEqual({ _id: { $gt: new Int32(999) } });
    });

    it('a session whose child the watchdog stopped fails at once with the plain notice, without reconnecting', async () => {
      const docs = Array.from({ length: 600 }, (_, i) => ({ _id: i, v: i }));
      const b = build({ big: { docs } });
      MongoMigrationService.RETRY_BASE_MS = 1;
      const { job } = await startedJob(b, [{ source: 'big', target: 'big' }]);
      const open = b.open.getMockImplementation()!;
      b.open.mockImplementation(async () => {
        const session: any = await open();
        const find = session.reader.find.bind(session.reader);
        let calls = 0;
        session.reader.find = async (...args: any[]) => {
          if (++calls === 2) throw overLimitError();
          return find(...args);
        };
        return session;
      });
      await expect(b.svc.process(job, () => false)).rejects.toThrow(SOURCE_SENT_TOO_MUCH);
      expect(b.open).toHaveBeenCalledTimes(2); // start, run: no reconnect
    });

    it('gives up after the retries with a fixed message', async () => {
      const b = build({ big: { docs: [{ _id: 1 }] } }, ((n: number) => (n >= 2 ? { failFindOn: [1, 2, 3, 4, 5] } : {})) as any);
      MongoMigrationService.RETRY_BASE_MS = 1;
      const { job } = await startedJob(b, [{ source: 'big', target: 'big' }]);
      await expect(b.svc.process(job, () => false)).rejects.toThrow(/failed 4 times/);
    });

    it('a collection name that clashes with a table is reported, not written', async () => {
      const b = build();
      b.pool.publicTables.add('users');
      const { job } = await startedJob(b);
      const out = await b.svc.process(job, () => false);
      expect(out.notMigrated?.find((e) => /already exists/.test(e.reason))).toBeDefined();
      expect(b.pool.collections.has('users')).toBe(false);
    });

    it('stops when the copy streams past twice the limit', async () => {
      const b = build({ big: { docs: Array.from({ length: 50 }, (_, i) => ({ _id: i, pad: 'x'.repeat(100) })), size: 1 } });
      const { job } = await startedJob(b, [{ source: 'big', target: 'big' }]);
      job.data.maxSourceBytes = 1000;
      await expect(b.svc.process(job, () => false)).rejects.toThrow(/passed the size this team can migrate/);
    });

    it('the shared cancel flag (import:cancel:<id>) set before the run stops it as cancelled', async () => {
      const b = build();
      const { job } = await startedJob(b);
      b.store.set(importCancelKey('42'), '1');
      expect(importCancelKey('42')).toBe('import:cancel:42');
      await expect(b.svc.process(job, () => false)).rejects.toThrow('Migration cancelled by user');
      expect(b.activity.append).toHaveBeenCalledWith('proj-1', expect.objectContaining({ kind: ProjectActivityKind.MONGODB_MIGRATION_CANCELLED }));
      expect(b.store.has(migrationTeamLockKey('t1'))).toBe(false);
      expect(b.pool.collections.has('users')).toBe(false);
    });

    it('the processor flag set during the run stops it as cancelled', async () => {
      const b = build();
      const { job } = await startedJob(b);
      let calls = 0;
      await expect(b.svc.process(job, () => ++calls > 3)).rejects.toThrow('Migration cancelled by user');
      expect(b.store.has(migrationTeamLockKey('t1'))).toBe(false);
      expect(job.data.source).toBe('');
    });

    it('oversized documents are skipped without being mapped', async () => {
      const b = build({ c: { docs: [{ _id: 1 }, { _id: 2 }], sizeOf: (d) => (d._id === 2 ? OVERSIZED_BSON_BYTES + 1 : 20) } });
      const { job } = await startedJob(b, [{ source: 'c', target: 'c' }]);
      const out = await b.svc.process(job, () => false);
      expect(b.pool.collections.get('c')!.size).toBe(1);
      expect(out.notMigrated?.find((e) => e.kind === 'document')).toMatchObject({ count: 1, ids: ['2'] });
    });
  });

  describe('session slots', () => {
    it('one source session per team at a time; another team still gets one', async () => {
      const b = build();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const open = b.open.getMockImplementation()!;
      b.open.mockImplementationOnce(async () => {
        await gate;
        return open();
      });
      const first = b.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' }, 'u1');
      await new Promise((r) => setImmediate(r));
      const second = await b.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' }, 'u2').catch((e) => e);
      expect(second.getStatus()).toBe(429);
      expect(second.message).toBe(MongoMigrationService.TEAM_BUSY);
      expect(second.message).toMatch(/Try again shortly/);
      const other = await b.svc.validate({ teamId: 't2', connectionString: CONN, database: 'app' }, 'u3').catch((e) => e);
      expect(other.getStatus?.()).not.toBe(429);
      release();
      await first;
      // Freed when the first check ends.
      await expect(b.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' }, 'u2')).resolves.toMatchObject({ valid: true });
    });
  });

  describe('the import processor', () => {
    it('hands MongoDB jobs to the MongoDB service with the shared cancel flag', async () => {
      const mongodb = { process: jest.fn(async () => ({ ok: true })) };
      const stopWatch = jest.fn();
      const importService = { isJobCancelled: jest.fn(() => true), watchJobCancel: jest.fn(() => stopWatch) };
      const processor = new ImportProcessor(importService as any, {} as any, {} as any, undefined, undefined, mongodb as any);
      const job: any = { id: 7, name: MONGODB_JOB_NAME, data: {} };
      await processor.process(job);
      expect(mongodb.process).toHaveBeenCalledWith(job, expect.any(Function));
      expect((mongodb.process.mock.calls[0] as any[])[1]()).toBe(true);
      // The processor copies a cancel answered on another pod into that flag while the job runs.
      expect(importService.watchJobCancel).toHaveBeenCalledWith('7');
      expect(stopWatch).toHaveBeenCalled();
    });
  });
});
