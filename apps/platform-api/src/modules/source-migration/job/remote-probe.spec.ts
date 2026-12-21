// ProjectsService pulls in an ESM-only Keycloak client; only its identity matters here.
jest.mock('../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 7).toString('base64');

import { BadRequestException, HttpException, Logger } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import { isEncrypted } from '../../../common/crypto/field-crypto';
import { EnvMigrationFeatureGate, heldOffSourceWarnings, migrationFeatureGate, setMigrationFeatureGate } from '../features';
import { SOURCE_CONNECT_FAILED } from '../net/connect-failure';
import { fakeReader } from '../sources/mongodb/fake-mongo.testing-spec';
import { MongoSession } from '../sources/mongodb/mongodb-source';
import { MongoMigrationService } from '../sources/mongodb/mongodb-migration.service';
import { PostgresMigrationService } from '../sources/postgres/postgres-migration.service';
import { MysqlMigrationService } from '../sources/mysql/mysql-migration.service';
import { CouchbaseMigrationService } from '../sources/couchbase/couchbase-migration.service';
import { MssqlMigrationService } from '../sources/mssql/mssql-migration.service';
import { PocketbaseMigrationService } from '../sources/pocketbase/pocketbase-migration.service';
import { AppwriteMigrationService } from '../sources/appwrite/appwrite-migration.service';
import {
  MIGRATIONS_UNAVAILABLE,
  PROBE_RESULT_PREFIX,
  PROBE_WORKER_KEY,
  probeTimeoutMs,
  SourceProbeClient,
  toProbeAnswer,
  usesRemoteProbe,
  type ProbeJobData,
} from './remote-probe';
import { SourceProbeProcessor } from './source-probe.processor';

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

const PASSWORD = 'Probe-Pa55word!';
const CONN = `mongodb://reader:${encodeURIComponent(PASSWORD)}@db.example.com/`;

/** One Redis that the api and the worker both see. */
function sharedRedis() {
  const keys = new Map<string, string>();
  const ttl = new Map<string, number>();
  const client = {
    eval: jest.fn(async () => 1),
    exists: jest.fn(async (k: string) => (keys.has(k) ? 1 : 0)),
    get: jest.fn(async (k: string) => keys.get(k) ?? null),
    del: jest.fn(async (k: string) => (keys.delete(k) ? 1 : 0)),
    set: jest.fn(async (k: string, v: string, ...opts: Array<string | number>) => {
      keys.set(k, v);
      const ex = opts.indexOf('EX');
      if (ex >= 0) ttl.set(k, Number(opts[ex + 1]));
      return 'OK';
    }),
  };
  return { keys, ttl, client, service: { getClient: () => client, getDurableClient: () => client } as any };
}

/** A queue whose jobs are handed to `consume` (the worker) right after they are added, as BullMQ would. */
function fakeQueue(consume?: (job: any) => Promise<unknown>) {
  const jobs = new Map<string, any>();
  const added: any[] = [];
  const queue = {
    add: jest.fn(async (name: string, data: ProbeJobData, opts: any) => {
      const job = { id: opts.jobId, name, data, opts, remove: jest.fn(async () => jobs.delete(opts.jobId)) };
      jobs.set(opts.jobId, job);
      added.push(job);
      if (consume) setTimeout(() => void consume(job).finally(() => jobs.delete(job.id)), 5);
      return job;
    }),
    getJob: jest.fn(async (id: string) => jobs.get(id) ?? null),
  };
  return { queue, jobs, added };
}

function mongoService(redis: ReturnType<typeof sharedRedis>, probe?: SourceProbeClient) {
  const prisma = {
    teamMember: { findUnique: jest.fn(async () => ({ teamId: 't1' })) },
    subscription: { findUnique: jest.fn(async () => null) },
    plan: { findUnique: jest.fn(async () => ({ maxDbSizeBytes: null })) },
  };
  const svc = new MongoMigrationService({} as any, prisma as any, { append: jest.fn() } as any, {} as any, {} as any, redis.service, probe);
  const open = jest.fn(async () =>
    new MongoSession(
      fakeReader({ users: { docs: [{ _id: new ObjectId('64b7f0c2a1b2c3d4e5f60701'), name: 'Ada' }] } }),
      'app',
      'db.example.com:27017',
      { setName: 'rs0' },
      PASSWORD,
    ),
  );
  (svc as any).openSession = open;
  (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { svc, open };
}

function withWorkerMode<T>(mode: string | undefined, fn: () => Promise<T>): Promise<T> {
  const before = process.env.MIGRATION_WORKER;
  if (mode === undefined) delete process.env.MIGRATION_WORKER;
  else process.env.MIGRATION_WORKER = mode;
  return fn().finally(() => {
    if (before === undefined) delete process.env.MIGRATION_WORKER;
    else process.env.MIGRATION_WORKER = before;
  });
}

beforeAll(() => {
  setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_MONGODB: 'on', MIGRATION_SOURCE_POSTGRES: 'on', MIGRATION_SOURCE_MYSQL: 'on', MIGRATION_SOURCE_COUCHBASE: 'on', MIGRATION_SOURCE_MSSQL: 'on', MIGRATION_SOURCE_POCKETBASE: 'on', MIGRATION_SOURCE_APPWRITE: 'on' }));
  (SourceProbeClient as any).POLL_MS = 5;
});
afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

describe('mode and settings', () => {
  it('routes through the worker only with MIGRATION_WORKER=off', () => {
    expect(usesRemoteProbe({})).toBe(false);
    expect(usesRemoteProbe({ MIGRATION_WORKER: 'off' })).toBe(true);
    expect(usesRemoteProbe({ MIGRATION_WORKER: 'only' })).toBe(false);
  });

  it('waits 25 s by default', () => {
    expect(probeTimeoutMs({})).toBe(25_000);
    expect(probeTimeoutMs({ MIGRATION_PROBE_TIMEOUT_MS: '5000' })).toBe(5000);
    expect(probeTimeoutMs({ MIGRATION_PROBE_TIMEOUT_MS: '10' })).toBe(25_000);
  });

  it('turns a fault of the probe itself into "unavailable", never into its text', () => {
    expect(toProbeAnswer(new Error('ECONNRESET at 10.0.0.7:27017'))).toEqual({ ok: false, status: 503, message: MIGRATIONS_UNAVAILABLE });
    expect(toProbeAnswer(new BadRequestException(SOURCE_CONNECT_FAILED))).toEqual({ ok: false, status: 400, message: SOURCE_CONNECT_FAILED });
  });
});

describe('MongoDB validate through the probe queue (MIGRATION_WORKER=off)', () => {
  it('runs in the worker: the api never opens a source session, the job is sealed and removed', async () => {
    const redis = sharedRedis();
    const worker = mongoService(redis);
    const processor = new SourceProbeProcessor(worker.svc, {} as any, redis.service);
    processor.onApplicationBootstrap();
    try {
      const { queue, added, jobs } = fakeQueue((job) => processor.process(job));
      const client = new SourceProbeClient(queue as any, redis.service);
      const api = mongoService(redis, client);
      const res: any = await withWorkerMode('off', () => api.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' } as any, 'u1'));
      expect(res.valid).toBe(true);
      expect(res.collections.map((c: any) => c.unit)).toEqual(['users']);
      expect(api.open).not.toHaveBeenCalled();
      expect(worker.open).toHaveBeenCalledTimes(1);
      // The job: sealed input, gone once answered; the answer key is read once and removed.
      expect(added).toHaveLength(1);
      expect(added[0].name).toBe('mongodb-validate');
      expect(isEncrypted(added[0].data.sealed)).toBe(true);
      expect(JSON.stringify(added[0].data)).not.toContain(PASSWORD);
      expect(added[0].opts).toEqual(expect.objectContaining({ attempts: 1, removeOnComplete: true, removeOnFail: true }));
      expect(jobs.size).toBe(0);
      expect([...redis.keys.keys()].some((k) => k.startsWith(PROBE_RESULT_PREFIX))).toBe(false);
      expect(redis.ttl.get(PROBE_WORKER_KEY)).toBe(30);
    } finally {
      processor.onModuleDestroy();
    }
  });

  it('passes the single connection failure through unchanged', async () => {
    const redis = sharedRedis();
    const worker = mongoService(redis);
    worker.open.mockRejectedValue(new Error('getaddrinfo ENOTFOUND internal.example'));
    const saved = MongoMigrationService.CONNECT_FAILURE_MS;
    MongoMigrationService.CONNECT_FAILURE_MS = 10;
    const processor = new SourceProbeProcessor(worker.svc, {} as any, redis.service);
    processor.onApplicationBootstrap();
    try {
      const { queue } = fakeQueue((job) => processor.process(job));
      const api = mongoService(redis, new SourceProbeClient(queue as any, redis.service));
      const err: any = await withWorkerMode('off', () =>
        api.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' } as any, 'u1'),
      ).catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(400);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    } finally {
      processor.onModuleDestroy();
      MongoMigrationService.CONNECT_FAILURE_MS = saved;
    }
  });

  it('answers 503 "unavailable" when no worker is alive, and queues nothing', async () => {
    const redis = sharedRedis();
    const { queue, added } = fakeQueue();
    const api = mongoService(redis, new SourceProbeClient(queue as any, redis.service));
    const err: any = await withWorkerMode('off', () =>
      api.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' } as any, 'u1'),
    ).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(err.message).toBe(MIGRATIONS_UNAVAILABLE);
    expect(added).toHaveLength(0);
    expect(api.open).not.toHaveBeenCalled();
  });

  it('answers the single connection failure when the worker does not answer in time, and removes the queued job', async () => {
    const redis = sharedRedis();
    redis.keys.set(PROBE_WORKER_KEY, '1');
    const { queue, jobs } = fakeQueue();
    const client = new SourceProbeClient(queue as any, redis.service);
    const err: any = await client.run('mongodb-validate', { x: 1 }, 1000).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    expect(jobs.size).toBe(0);
  });

  it('the start check also runs in the worker; the api compares the answer with the proposal', async () => {
    const redis = sharedRedis();
    const run = jest.fn(async () => [{ name: 'other', estimatedBytes: 1 }]);
    const api = mongoService(redis, { run } as any);
    const dto = {
      teamId: 't1',
      name: 'app',
      connectionString: CONN,
      database: 'app',
      proposal: { version: 1, source: 'mongodb', target: 'NOSQL', units: [{ source: 'users', target: 'users' }], skipped: [] },
    } as any;
    const err: any = await withWorkerMode('off', () => api.svc.start(dto, 'u1')).catch((e) => e);
    expect(err.message).toBe('None of the approved collections exist at the source any more. Test the connection again.');
    expect(run).toHaveBeenCalledWith('mongodb-start-check', { source: expect.any(String) });
    expect(api.open).not.toHaveBeenCalled();
  });

  it('with MIGRATION_WORKER unset, still runs inline', async () => {
    const redis = sharedRedis();
    const { queue, added } = fakeQueue();
    const api = mongoService(redis, new SourceProbeClient(queue as any, redis.service));
    const res: any = await withWorkerMode(undefined, () => api.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' } as any, 'u1'));
    expect(res.valid).toBe(true);
    expect(api.open).toHaveBeenCalledTimes(1);
    expect(added).toHaveLength(0);
  });

  it('with MIGRATION_WORKER=off and no probe client, answers 503 rather than dialling', async () => {
    const redis = sharedRedis();
    const api = mongoService(redis);
    const err: any = await withWorkerMode('off', () =>
      api.svc.validate({ teamId: 't1', connectionString: CONN, database: 'app' } as any, 'u1'),
    ).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(api.open).not.toHaveBeenCalled();
  });
});

describe('the probe worker', () => {
  it('never dials for a probe nobody waits for any more', async () => {
    const redis = sharedRedis();
    const worker = mongoService(redis);
    const processor = new SourceProbeProcessor(worker.svc, {} as any, redis.service);
    await processor.process({ id: 'late', data: { kind: 'mongodb-validate', sealed: 'x', deadlineAt: Date.now() - 1 } } as any);
    expect(worker.open).not.toHaveBeenCalled();
    expect(redis.keys.size).toBe(0);
  });

  it('runs the MongoDB start check: names and sizes only', async () => {
    const redis = sharedRedis();
    redis.keys.set(PROBE_WORKER_KEY, '1');
    const worker = mongoService(redis);
    const processor = new SourceProbeProcessor(worker.svc, {} as any, redis.service);
    const { queue } = fakeQueue((job) => processor.process(job));
    const client = new SourceProbeClient(queue as any, redis.service);
    const { serializeMongoCredentials, mongoCredentialsFromInput } = await import('../sources/mongodb/mongodb-credentials');
    const units = await client.run('mongodb-start-check', {
      source: serializeMongoCredentials(mongoCredentialsFromInput({ connectionString: CONN, database: 'app' } as any)),
    });
    expect(units).toEqual([{ name: 'users', estimatedBytes: expect.any(Number) }]);
  });

  it('routes a PostgreSQL validate to the PostgreSQL service', async () => {
    const redis = sharedRedis();
    redis.keys.set(PROBE_WORKER_KEY, '1');
    const postgres = { probeValidate: jest.fn(async () => ({ valid: true, tableCount: 3 })) };
    const processor = new SourceProbeProcessor({} as any, postgres as any, redis.service);
    const { queue } = fakeQueue((job) => processor.process(job));
    const client = new SourceProbeClient(queue as any, redis.service);
    await expect(client.run('postgres-validate', { teamId: 't1', source: 'sealed-later' })).resolves.toEqual({ valid: true, tableCount: 3 });
    expect(postgres.probeValidate).toHaveBeenCalledWith({ teamId: 't1', source: 'sealed-later' });
  });
});

describe('MySQL checks through the probe queue', () => {
  function mysqlService(probe?: SourceProbeClient) {
    const redis = sharedRedis();
    const prisma = {
      teamMember: { findUnique: jest.fn(async () => ({ teamId: 't1' })) },
      subscription: { findUnique: jest.fn(async () => null) },
      plan: { findUnique: jest.fn(async () => ({ maxDbSizeBytes: null })) },
    };
    const svc = new MysqlMigrationService({ create: jest.fn() } as any, prisma as any, {} as any, {} as any, redis.service, probe);
    const open = jest.fn(async () => {
      throw new Error('must not dial in the api');
    });
    (svc as any).openSession = open;
    (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return { svc, open };
  }
  const dto = { teamId: 't1', connectionString: 'mysql://reader:pw-123456@db.example.com:3306/shop' } as any;

  it('hands the validate and the start check to the worker with sealed-on-queue credentials, never dialling here', async () => {
    const run = jest.fn(async (kind: string) => (kind === 'mysql-validate' ? { valid: true } : [{ name: 'orders', bytes: 10 }]));
    const { svc, open } = mysqlService({ run } as any);
    await expect(withWorkerMode('off', () => svc.validate(dto, 'u1'))).resolves.toEqual({ valid: true });
    expect(run).toHaveBeenCalledWith('mysql-validate', { teamId: 't1', source: expect.any(String) });
    // A start without the probe answer it needs fails before anything is created; the check itself went to the worker.
    await withWorkerMode('off', () => svc.start({ ...dto, name: 'app' }, 'u1')).catch(() => undefined);
    expect(run).toHaveBeenCalledWith('mysql-start-check', { source: expect.any(String) });
    expect(open).not.toHaveBeenCalled();
  });

  it('answers 503 without a probe client in MIGRATION_WORKER=off', async () => {
    const { svc, open } = mysqlService();
    const err: any = await withWorkerMode('off', () => svc.validate(dto, 'u1')).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(open).not.toHaveBeenCalled();
  });

  it('the worker routes a MySQL probe to the MySQL service, and refuses one when it has no MySQL service', async () => {
    const redis = sharedRedis();
    redis.keys.set(PROBE_WORKER_KEY, '1');
    const mysql = { probeValidate: jest.fn(async () => ({ valid: true, tableCount: 2 })), probeStartCheck: jest.fn(async () => []) };
    const processor = new SourceProbeProcessor({} as any, {} as any, redis.service, mysql as any);
    const { queue } = fakeQueue((job) => processor.process(job));
    const client = new SourceProbeClient(queue as any, redis.service);
    await expect(client.run('mysql-validate', { teamId: 't1', source: 'sealed-later' })).resolves.toEqual({ valid: true, tableCount: 2 });
    expect(mysql.probeValidate).toHaveBeenCalledWith({ teamId: 't1', source: 'sealed-later' });
    const without = new SourceProbeProcessor({} as any, {} as any, redis.service);
    await expect((without as any).dispatch('mysql-validate', {}, {})).rejects.toThrow();
  });
});

describe('SQL Server checks through the probe queue', () => {
  function mssqlService(probe?: SourceProbeClient) {
    const redis = sharedRedis();
    const prisma = {
      teamMember: { findUnique: jest.fn(async () => ({ teamId: 't1' })) },
      subscription: { findUnique: jest.fn(async () => null) },
      plan: { findUnique: jest.fn(async () => ({ maxDbSizeBytes: null })) },
    };
    const svc = new MssqlMigrationService({ create: jest.fn() } as any, prisma as any, {} as any, {} as any, redis.service, probe);
    const open = jest.fn(async () => {
      throw new Error('must not dial in the api');
    });
    (svc as any).openSession = open;
    (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return { svc, open };
  }
  const dto = { teamId: 't1', connectionString: 'sqlserver://reader:pw-123456@sql.example.com:1433/shop' } as any;

  it('hands the validate and the start check to the worker with sealed-on-queue credentials, never dialling here', async () => {
    const run = jest.fn(async (kind: string) => (kind === 'mssql-validate' ? { valid: true } : [{ name: 'orders', bytes: 10 }]));
    const { svc, open } = mssqlService({ run } as any);
    await expect(withWorkerMode('off', () => svc.validate(dto, 'u1'))).resolves.toEqual({ valid: true });
    expect(run).toHaveBeenCalledWith('mssql-validate', { teamId: 't1', source: expect.any(String) });
    await withWorkerMode('off', () => svc.start({ ...dto, name: 'app' }, 'u1')).catch(() => undefined);
    expect(run).toHaveBeenCalledWith('mssql-start-check', { source: expect.any(String) });
    expect(open).not.toHaveBeenCalled();
  });

  it('answers 503 without a probe client in MIGRATION_WORKER=off', async () => {
    const { svc, open } = mssqlService();
    const err: any = await withWorkerMode('off', () => svc.validate(dto, 'u1')).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(open).not.toHaveBeenCalled();
  });

  it('the worker routes a SQL Server probe to the SQL Server service, and refuses one when it has none', async () => {
    const redis = sharedRedis();
    redis.keys.set(PROBE_WORKER_KEY, '1');
    const mssql = { probeValidate: jest.fn(async () => ({ valid: true, tableCount: 2 })), probeStartCheck: jest.fn(async () => []) };
    const processor = new SourceProbeProcessor({} as any, {} as any, redis.service, undefined, undefined, mssql as any);
    const { queue } = fakeQueue((job) => processor.process(job));
    const client = new SourceProbeClient(queue as any, redis.service);
    await expect(client.run('mssql-start-check', { source: 'sealed-later' })).resolves.toEqual([]);
    await expect(client.run('mssql-validate', { teamId: 't1', source: 'sealed-later' })).resolves.toEqual({ valid: true, tableCount: 2 });
    expect(mssql.probeValidate).toHaveBeenCalledWith({ teamId: 't1', source: 'sealed-later' });
    const without = new SourceProbeProcessor({} as any, {} as any, redis.service);
    await expect((without as any).dispatch('mssql-validate', {}, {})).rejects.toThrow();
  });
});

describe('PocketBase checks through the probe queue', () => {
  function pocketbaseService(probe?: SourceProbeClient) {
    const redis = sharedRedis();
    const prisma = {
      teamMember: { findUnique: jest.fn(async () => ({ teamId: 't1' })) },
      subscription: { findUnique: jest.fn(async () => null) },
      plan: { findUnique: jest.fn(async () => ({ maxDbSizeBytes: null })) },
    };
    const svc = new PocketbaseMigrationService({ create: jest.fn() } as any, prisma as any, {} as any, {} as any, redis.service, probe);
    const open = jest.fn(async () => {
      throw new Error('must not dial in the api');
    });
    (svc as any).openSession = open;
    (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return { svc, open };
  }
  const dto = { teamId: 't1', url: 'https://pb.example.com', email: 'admin@example.com', password: 'pw-123456' } as any;

  it('hands the validate and the start check to the worker with sealed-on-queue credentials, never dialling here', async () => {
    const run = jest.fn(async (kind: string) => (kind === 'pocketbase-validate' ? { valid: true } : [{ name: 'posts', bytes: 10 }]));
    const { svc, open } = pocketbaseService({ run } as any);
    await expect(withWorkerMode('off', () => svc.validate(dto, 'u1'))).resolves.toEqual({ valid: true });
    expect(run).toHaveBeenCalledWith('pocketbase-validate', { teamId: 't1', source: expect.any(String) });
    await withWorkerMode('off', () => svc.start({ ...dto, name: 'app' }, 'u1')).catch(() => undefined);
    expect(run).toHaveBeenCalledWith('pocketbase-start-check', { source: expect.any(String) });
    expect(open).not.toHaveBeenCalled();
  });

  it('answers 503 without a probe client in MIGRATION_WORKER=off', async () => {
    const { svc, open } = pocketbaseService();
    const err: any = await withWorkerMode('off', () => svc.validate(dto, 'u1')).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(open).not.toHaveBeenCalled();
  });

  it('the worker routes a PocketBase probe to the PocketBase service, and refuses one when it has none', async () => {
    const redis = sharedRedis();
    redis.keys.set(PROBE_WORKER_KEY, '1');
    const pocketbase = { probeValidate: jest.fn(async () => ({ valid: true, tableCount: 2 })), probeStartCheck: jest.fn(async () => []) };
    const processor = new SourceProbeProcessor({} as any, {} as any, redis.service, undefined, undefined, undefined, pocketbase as any);
    const { queue } = fakeQueue((job) => processor.process(job));
    const client = new SourceProbeClient(queue as any, redis.service);
    await expect(client.run('pocketbase-start-check', { source: 'sealed-later' })).resolves.toEqual([]);
    await expect(client.run('pocketbase-validate', { teamId: 't1', source: 'sealed-later' })).resolves.toEqual({ valid: true, tableCount: 2 });
    expect(pocketbase.probeValidate).toHaveBeenCalledWith({ teamId: 't1', source: 'sealed-later' });
    const without = new SourceProbeProcessor({} as any, {} as any, redis.service);
    await expect((without as any).dispatch('pocketbase-validate', {}, {})).rejects.toThrow();
  });
});

describe('Appwrite checks through the probe queue', () => {
  function appwriteService(probe?: SourceProbeClient) {
    const redis = sharedRedis();
    const prisma = {
      teamMember: { findUnique: jest.fn(async () => ({ teamId: 't1' })) },
      subscription: { findUnique: jest.fn(async () => null) },
      plan: { findUnique: jest.fn(async () => ({ maxDbSizeBytes: null })) },
    };
    const svc = new AppwriteMigrationService({ create: jest.fn() } as any, prisma as any, {} as any, {} as any, redis.service, probe);
    const open = jest.fn(async () => {
      throw new Error('must not dial in the api');
    });
    (svc as any).openSession = open;
    (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return { svc, open };
  }
  const dto = { teamId: 't1', endpoint: 'https://appwrite.example.com/v1', projectId: 'shop-project', apiKey: 'standard_pw123456' } as any;

  it('hands the validate and the start check to the worker with sealed-on-queue credentials, never dialling here', async () => {
    const run = jest.fn(async (kind: string) => (kind === 'appwrite-validate' ? { valid: true } : [{ name: 'posts', bytes: 10 }]));
    const { svc, open } = appwriteService({ run } as any);
    await expect(withWorkerMode('off', () => svc.validate(dto, 'u1'))).resolves.toEqual({ valid: true });
    expect(run).toHaveBeenCalledWith('appwrite-validate', { teamId: 't1', source: expect.any(String) });
    await withWorkerMode('off', () => svc.start({ ...dto, name: 'app' }, 'u1')).catch(() => undefined);
    expect(run).toHaveBeenCalledWith('appwrite-start-check', { source: expect.any(String) });
    expect(open).not.toHaveBeenCalled();
  });

  it('answers 503 without a probe client in MIGRATION_WORKER=off', async () => {
    const { svc, open } = appwriteService();
    const err: any = await withWorkerMode('off', () => svc.validate(dto, 'u1')).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(open).not.toHaveBeenCalled();
  });

  it('the worker routes a Appwrite probe to the Appwrite service, and refuses one when it has none', async () => {
    const redis = sharedRedis();
    redis.keys.set(PROBE_WORKER_KEY, '1');
    const appwrite = { probeValidate: jest.fn(async () => ({ valid: true, tableCount: 2 })), probeStartCheck: jest.fn(async () => []) };
    const processor = new SourceProbeProcessor({} as any, {} as any, redis.service, undefined, undefined, undefined, undefined, appwrite as any);
    const { queue } = fakeQueue((job) => processor.process(job));
    const client = new SourceProbeClient(queue as any, redis.service);
    await expect(client.run('appwrite-start-check', { source: 'sealed-later' })).resolves.toEqual([]);
    await expect(client.run('appwrite-validate', { teamId: 't1', source: 'sealed-later' })).resolves.toEqual({ valid: true, tableCount: 2 });
    expect(appwrite.probeValidate).toHaveBeenCalledWith({ teamId: 't1', source: 'sealed-later' });
    const without = new SourceProbeProcessor({} as any, {} as any, redis.service);
    await expect((without as any).dispatch('appwrite-validate', {}, {})).rejects.toThrow();
  });
});

describe('Couchbase checks through the probe queue', () => {
  function couchbaseService(probe?: SourceProbeClient) {
    const redis = sharedRedis();
    const prisma = {
      teamMember: { findUnique: jest.fn(async () => ({ teamId: 't1' })) },
      subscription: { findUnique: jest.fn(async () => null) },
      plan: { findUnique: jest.fn(async () => ({ maxDbSizeBytes: null })) },
    };
    const svc = new CouchbaseMigrationService({ create: jest.fn() } as any, prisma as any, {} as any, {} as any, {} as any, redis.service, probe);
    const open = jest.fn(async () => {
      throw new Error('must not dial in the api');
    });
    (svc as any).openSession = open;
    (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return { svc, open };
  }
  const dto = { teamId: 't1', connectionString: 'couchbases://cb.example.com', bucket: 'travel', username: 'reader', password: 'pw-123456' } as any;
  const proposal = {
    version: 1,
    source: 'couchbase',
    target: 'NOSQL',
    sampled: {},
    units: [{ source: 'inventory.hotel', as: 'collection', target: 'inventory_hotel', fields: [] }],
    notMigrated: [],
    estimate: { rows: null, bytes: null, seconds: null },
    createdAt: new Date().toISOString(),
  };

  it('hands the validate and the start check to the worker, never dialling here', async () => {
    const run = jest.fn(async (kind: string) => (kind === 'couchbase-validate' ? { valid: true } : []));
    const { svc, open } = couchbaseService({ run } as any);
    await expect(withWorkerMode('off', () => svc.validate(dto, 'u1'))).resolves.toEqual({ valid: true });
    expect(run).toHaveBeenCalledWith('couchbase-validate', { teamId: 't1', source: expect.any(String) });
    await withWorkerMode('off', () => svc.start({ ...dto, name: 'app', proposal }, 'u1')).catch(() => undefined);
    expect(run).toHaveBeenCalledWith('couchbase-start-check', { source: expect.any(String) });
    expect(open).not.toHaveBeenCalled();
  });

  it('answers 503 without a probe client in MIGRATION_WORKER=off', async () => {
    const { svc, open } = couchbaseService();
    const err: any = await withWorkerMode('off', () => svc.validate(dto, 'u1')).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(open).not.toHaveBeenCalled();
  });

  it('the worker routes a Couchbase probe to the Couchbase service, and refuses one when it has none', async () => {
    const redis = sharedRedis();
    redis.keys.set(PROBE_WORKER_KEY, '1');
    const couchbase = { probeValidate: jest.fn(async () => ({ valid: true, collectionCount: 2 })), probeStartCheck: jest.fn(async () => []) };
    const processor = new SourceProbeProcessor({} as any, {} as any, redis.service, undefined, couchbase as any);
    const { queue } = fakeQueue((job) => processor.process(job));
    const client = new SourceProbeClient(queue as any, redis.service);
    await expect(client.run('couchbase-validate', { teamId: 't1', source: 'sealed-later' })).resolves.toEqual({ valid: true, collectionCount: 2 });
    expect(couchbase.probeValidate).toHaveBeenCalledWith({ teamId: 't1', source: 'sealed-later' }, expect.objectContaining({ remainingMs: expect.any(Number) }));
    const without = new SourceProbeProcessor({} as any, {} as any, redis.service);
    await expect((without as any).dispatch('couchbase-validate', {}, {})).rejects.toThrow();
  });
});

describe('PostgreSQL validate through the probe queue', () => {
  function pgService(probe?: SourceProbeClient) {
    const redis = sharedRedis();
    const prisma = { teamMember: { findUnique: jest.fn(async () => ({ teamId: 't1' })) } };
    const svc = new PostgresMigrationService({} as any, prisma as any, {} as any, {} as any, redis.service, probe);
    const open = jest.fn(async () => {
      throw new Error('must not dial in the api');
    });
    (svc as any).openSession = open;
    (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return { svc, open };
  }

  it('hands the check to the probe client with sealed-on-queue credentials, never dialling here', async () => {
    const run = jest.fn(async () => ({ valid: true }));
    const { svc, open } = pgService({ run } as any);
    const dto = { teamId: 't1', connectionString: 'postgresql://reader:pw-123456@db.example.com:5432/app' } as any;
    await expect(withWorkerMode('off', () => svc.validate(dto, 'u1'))).resolves.toEqual({ valid: true });
    expect(open).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith('postgres-validate', { teamId: 't1', source: expect.any(String) });
  });

  it('answers 503 without a probe client in MIGRATION_WORKER=off', async () => {
    const { svc, open } = pgService();
    const dto = { teamId: 't1', connectionString: 'postgresql://reader:pw-123456@db.example.com:5432/app' } as any;
    const err: any = await withWorkerMode('off', () => svc.validate(dto, 'u1')).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('the two new sources stay off in a production api without the worker', () => {
  const gate = (env: Record<string, string>) => new EnvMigrationFeatureGate(env as NodeJS.ProcessEnv);
  const on = { MIGRATION_SOURCE_MONGODB: 'on', MIGRATION_SOURCE_POSTGRES: 'on', MIGRATION_SOURCE_FIRESTORE: 'on' };

  it('Couchbase is held off the same way', async () => {
    const env = { MIGRATION_SOURCE_COUCHBASE: 'on', NODE_ENV: 'production' };
    await expect(gate(env).isEnabled({ kind: 'source', source: 'couchbase' })).resolves.toBe(false);
    expect(heldOffSourceWarnings(env)).toEqual([expect.stringMatching(/^MIGRATION_SOURCE_COUCHBASE is on, but MIGRATION_WORKER is unset in production/)]);
    await expect(gate({ ...env, MIGRATION_WORKER: 'off' }).isEnabled({ kind: 'source', source: 'couchbase' })).resolves.toBe(true);
  });

  it('SQL Server is held off the same way', async () => {
    const env = { MIGRATION_SOURCE_MSSQL: 'on', NODE_ENV: 'production' };
    await expect(gate(env).isEnabled({ kind: 'source', source: 'mssql' })).resolves.toBe(false);
    expect(heldOffSourceWarnings(env)).toEqual([expect.stringMatching(/^MIGRATION_SOURCE_MSSQL is on, but MIGRATION_WORKER is unset in production/)]);
    await expect(gate({ ...env, MIGRATION_WORKER: 'off' }).isEnabled({ kind: 'source', source: 'mssql' })).resolves.toBe(true);
    await expect(gate({ ...env, MIGRATION_WORKER: 'only' }).isEnabled({ kind: 'source', source: 'mssql' })).resolves.toBe(true);
  });

  it('PocketBase is held off the same way', async () => {
    const env = { MIGRATION_SOURCE_POCKETBASE: 'on', NODE_ENV: 'production' };
    await expect(gate(env).isEnabled({ kind: 'source', source: 'pocketbase' })).resolves.toBe(false);
    expect(heldOffSourceWarnings(env)).toEqual([expect.stringMatching(/^MIGRATION_SOURCE_POCKETBASE is on, but MIGRATION_WORKER is unset in production/)]);
    await expect(gate({ ...env, MIGRATION_WORKER: 'off' }).isEnabled({ kind: 'source', source: 'pocketbase' })).resolves.toBe(true);
    await expect(gate({ ...env, MIGRATION_WORKER: 'only' }).isEnabled({ kind: 'source', source: 'pocketbase' })).resolves.toBe(true);
  });

  it('Appwrite is held off the same way', async () => {
    const env = { MIGRATION_SOURCE_APPWRITE: 'on', NODE_ENV: 'production' };
    await expect(gate(env).isEnabled({ kind: 'source', source: 'appwrite' })).resolves.toBe(false);
    expect(heldOffSourceWarnings(env)).toEqual([expect.stringMatching(/^MIGRATION_SOURCE_APPWRITE is on, but MIGRATION_WORKER is unset in production/)]);
    await expect(gate({ ...env, MIGRATION_WORKER: 'off' }).isEnabled({ kind: 'source', source: 'appwrite' })).resolves.toBe(true);
    await expect(gate({ ...env, MIGRATION_WORKER: 'only' }).isEnabled({ kind: 'source', source: 'appwrite' })).resolves.toBe(true);
  });

  it('MySQL is held off the same way', async () => {
    const env = { MIGRATION_SOURCE_MYSQL: 'on', NODE_ENV: 'production' };
    await expect(gate(env).isEnabled({ kind: 'source', source: 'mysql' })).resolves.toBe(false);
    expect(heldOffSourceWarnings(env)).toEqual([expect.stringMatching(/^MIGRATION_SOURCE_MYSQL is on, but MIGRATION_WORKER is unset in production/)]);
    await expect(gate({ ...env, MIGRATION_WORKER: 'off' }).isEnabled({ kind: 'source', source: 'mysql' })).resolves.toBe(true);
    await expect(gate({ ...env, MIGRATION_WORKER: 'only' }).isEnabled({ kind: 'source', source: 'mysql' })).resolves.toBe(true);
  });

  it('NODE_ENV=production with MIGRATION_WORKER unset: MongoDB and PostgreSQL off, one warning each', async () => {
    const g = gate({ ...on, NODE_ENV: 'production' });
    await expect(g.isEnabled({ kind: 'source', source: 'mongodb' })).resolves.toBe(false);
    await expect(g.isEnabled({ kind: 'source', source: 'postgres' })).resolves.toBe(false);
    await expect(g.isEnabled({ kind: 'source', source: 'supabase' })).resolves.toBe(true);
    await expect(g.isEnabled({ kind: 'source', source: 'firestore' })).resolves.toBe(true);
    const warnings = heldOffSourceWarnings({ ...on, NODE_ENV: 'production' });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^MIGRATION_SOURCE_MONGODB is on, but MIGRATION_WORKER is unset in production/);
    expect(warnings[1]).toMatch(/^MIGRATION_SOURCE_POSTGRES is on/);
  });

  it('on with the worker (off on the api, only in the worker) and outside production', async () => {
    for (const env of [
      { ...on, NODE_ENV: 'production', MIGRATION_WORKER: 'off' },
      { ...on, NODE_ENV: 'production', MIGRATION_WORKER: 'only' },
      { ...on, NODE_ENV: 'development' },
    ]) {
      await expect(gate(env).isEnabled({ kind: 'source', source: 'mongodb' })).resolves.toBe(true);
      await expect(gate(env).isEnabled({ kind: 'source', source: 'postgres' })).resolves.toBe(true);
      expect(heldOffSourceWarnings(env)).toEqual([]);
    }
  });

  it('a switch that is off gives no warning', () => {
    expect(heldOffSourceWarnings({ NODE_ENV: 'production' })).toEqual([]);
    expect(migrationFeatureGate()).toBeDefined();
  });
});

describe('PostgreSQL start through the probe queue', () => {
  const GB = 1024 * 1024 * 1024;
  const DTO = { teamId: 't1', connectionString: 'postgresql://reader:pw-123456@db.example.com:5432/app', name: 'app' } as any;

  function services() {
    const redis = sharedRedis();
    redis.keys.set(PROBE_WORKER_KEY, '1');
    // The worker side: the only place the source is opened.
    const workerOpen = jest.fn(async () => ({
      snapshot: null,
      summary: async () => ({ version: 'PostgreSQL 16.4', versionNum: 160004, major: 16, encoding: 'UTF8', database: 'app', inRecovery: false, bytes: 10, counts: { units: 2, rows: 2 }, canWrite: false }),
      tables: async () => [
        { schema: 'public', name: 'orders', kind: 'r', rows: 1, bytes: 1 * GB, indexes: 0, primaryKey: true, uniques: 0, references: [], partitions: [], rlsFiltered: false },
        { schema: 'public', name: 'notes', kind: 'r', rows: 1, bytes: 4096, indexes: 0, primaryKey: true, uniques: 0, references: [], partitions: [], rlsFiltered: false },
      ],
      close: async () => undefined,
    }));
    const worker = new PostgresMigrationService({} as any, {} as any, {} as any, {} as any, redis.service);
    (worker as any).openSession = workerOpen;
    (worker as any).assertVersion = jest.fn(async () => undefined);
    (worker as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const processor = new SourceProbeProcessor({} as any, worker, redis.service);
    const { queue: probeQueue, added } = fakeQueue((job) => processor.process(job));
    const probe = new SourceProbeClient(probeQueue as any, redis.service);

    // The api side: never opens the source.
    const prisma = {
      teamMember: { findUnique: jest.fn(async () => ({ teamId: 't1' })) },
      subscription: { findUnique: jest.fn(async () => ({ plan: { maxDbSizeBytes: BigInt(512 * 1024 * 1024) } })) },
      plan: { findUnique: jest.fn(async () => null) },
    };
    const projects = { create: jest.fn(async () => ({ id: 'p1', name: 'app', slug: 'app', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'pw', dbName: 'd' })), forceDelete: jest.fn() };
    const importQueue = { add: jest.fn(async () => ({ id: '7', remove: jest.fn() })), getJob: jest.fn(async () => null) };
    const api = new PostgresMigrationService(projects as any, prisma as any, { append: jest.fn() } as any, importQueue as any, redis.service, probe);
    const apiOpen = jest.fn(async () => {
      throw new Error('must not dial in the api');
    });
    (api as any).openSession = apiOpen;
    (api as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return { api, apiOpen, workerOpen, projects, importQueue, added };
  }

  it('checks names, sizes and the version in the worker; the api never opens the source', async () => {
    const s = services();
    const res: any = await withWorkerMode('off', () => s.api.start({ ...DTO, tables: ['public.notes'] }, 'u1'));
    expect(res.jobId).toBe('7');
    expect(s.apiOpen).not.toHaveBeenCalled();
    expect(s.workerOpen).toHaveBeenCalledTimes(1);
    expect(s.added.map((j: any) => j.name)).toEqual(['postgres-start-check']);
    expect(isEncrypted(s.added[0].data.sealed)).toBe(true);
    expect(s.projects.create).toHaveBeenCalled();
  });

  it('refuses a pick above the limit with the sizes the worker read, before anything is created', async () => {
    const s = services();
    const err: any = await withWorkerMode('off', () => s.api.start({ ...DTO, tables: ['public.orders'] }, 'u1')).catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.message).toMatch(/^The selected tables hold 1\.0 GB; this team can migrate up to 512 MB\./);
    expect(s.apiOpen).not.toHaveBeenCalled();
    expect(s.projects.create).not.toHaveBeenCalled();
  });
});
