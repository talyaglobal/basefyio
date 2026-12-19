jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 9).toString('base64');

import { Logger } from '@nestjs/common';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { importCancelKey } from '../../job/cancel-flags';
import { migrationTeamLockKey } from '../../job/team-lock';
import { SupabaseImportService } from '../../../projects/supabase-import.service';
import { ProjectActivityKind } from '../../../projects/project-activity.service';
import { ImportProcessor } from '../../../queue/import.processor';
import { serializeMongoCredentials } from './mongodb-credentials';
import { MONGODB_JOB_NAME, MongoMigrationService } from './mongodb-migration.service';
import { RELEASE_IF_OWNER } from './mongodb-run-keys';

/**
 * A MongoDB migration when the job runs in another process than the one that answers the user (the migration
 * worker beside api pods, or two api replicas): cancel goes through the shared flag (job/cancel-flags.ts), the team
 * lock is the one common to every source, and the boot sweep never fails a run whose consumer still holds the job's
 * lock.
 */
jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_MONGODB: 'on' })));
afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

/** One Redis both processes see. */
function sharedRedis() {
  const keys = new Map<string, string>();
  const client = {
    set: jest.fn(async (k: string, v: string) => {
      keys.set(k, v);
      return 'OK';
    }),
    get: jest.fn(async (k: string) => keys.get(k) ?? null),
    exists: jest.fn(async (k: string) => (keys.has(k) ? 1 : 0)),
    eval: jest.fn(async (script: string, _n: number, key: string, token: string) => {
      if (script === RELEASE_IF_OWNER && keys.get(key)?.startsWith(token)) {
        keys.delete(key);
        return 1;
      }
      return 1;
    }),
  };
  return { keys, client, service: { getDurableClient: () => client, getClient: () => client } };
}

function importService(queue: Record<string, unknown>, redis: ReturnType<typeof sharedRedis>, activity = { append: jest.fn(async () => undefined) }) {
  const svc = new SupabaseImportService(
    {} as any,
    {} as any,
    { findOne: jest.fn(async () => ({})), forceDelete: jest.fn(async () => undefined) } as any,
    {} as any,
    {} as any,
    {} as any,
    activity as any,
    {} as any,
    {} as any,
    queue as any,
    { claim: jest.fn(async () => true) } as any,
    redis.service as any,
  );
  (svc as any).cancelFlags.opts = { pollMs: 20 };
  return { svc, activity };
}

const CREDS = {
  srv: false,
  hosts: [{ host: 'db.example.com', port: 27017 }],
  username: 'reader',
  password: 'pw-123456',
  database: 'shop',
  tls: {},
};

function mongoJob(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: MONGODB_JOB_NAME,
    data: {
      kind: 'mongodb', projectId: 'p1', projectName: 'app', userId: 'u1', teamId: 't1', sourceLabel: 'reader@db.example.com:27017/shop',
      source: serializeMongoCredentials(CREDS as any), dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'x', dbName: 'd',
      preserveProjectOnCancel: false, proposal: { version: 1, source: 'mongodb', target: 'NOSQL', units: [], skipped: [] }, maxSourceBytes: null, lockToken: 'tok',
    },
    getState: jest.fn(async () => 'active'),
    updateProgress: jest.fn(async () => undefined),
    updateData: jest.fn(async () => undefined),
    moveToFailed: jest.fn(async () => undefined),
    ...extra,
  };
}

/** The worker's MongoDB service: the source answers its first question only once the test lets it. */
function workerMongo(redis: ReturnType<typeof sharedRedis>, gate: () => boolean) {
  const activity = { append: jest.fn(async () => undefined) };
  const svc = new MongoMigrationService({} as any, {} as any, activity as any, { setBinding: jest.fn() } as any, {} as any, redis.service as any);
  const opened = jest.fn();
  (svc as any).openSession = async () => {
    opened();
    return {
      introspect: async () => {
        const end = Date.now() + 5000;
        while (!gate() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
        return { units: [], notMigrated: [] };
      },
      close: async () => undefined,
    };
  };
  (svc as any).targetPool = () => ({ query: async () => ({ rows: [] }), end: async () => undefined });
  return { svc, activity, opened };
}

describe('cancel of a MongoDB migration across processes', () => {
  it('a cancel answered on an api pod stops the run in the migration worker (shared flag, read by the processor)', async () => {
    const redis = sharedRedis();
    const job = mongoJob('31');
    const worker = importService({}, redis).svc;
    let cancelSeen = false;
    const mongo = workerMongo(redis, () => cancelSeen);
    const processor = new ImportProcessor(worker, {} as any, {} as any, undefined, undefined, mongo.svc);
    const apiPod = importService({ getJob: jest.fn(async () => job) }, redis).svc;

    const running = processor.process(job as any);
    await new Promise((r) => setTimeout(r, 50));
    expect(mongo.opened).toHaveBeenCalled();
    await apiPod.cancelImport('31', 'u1');
    expect(redis.keys.get(importCancelKey('31'))).toBe('1');
    const end = Date.now() + 3000;
    while (!worker.isJobCancelled('31') && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    expect(worker.isJobCancelled('31')).toBe(true);
    cancelSeen = true;

    await expect(running).rejects.toThrow('Migration cancelled by user');
    expect(mongo.activity.append).toHaveBeenCalledWith('p1', expect.objectContaining({ kind: ProjectActivityKind.MONGODB_MIGRATION_CANCELLED }));
    expect(job.updateData).toHaveBeenCalledWith(expect.objectContaining({ source: '', dbPassword: '' }));
    expect(redis.client.eval).toHaveBeenCalledWith(RELEASE_IF_OWNER, 1, migrationTeamLockKey('t1'), 'tok');
  }, 15_000);

  it('a cancel answered before the worker took the job stops it before the source is dialled', async () => {
    const redis = sharedRedis();
    redis.keys.set(importCancelKey('32'), '1');
    const worker = importService({}, redis).svc;
    const mongo = workerMongo(redis, () => true);
    const processor = new ImportProcessor(worker, {} as any, {} as any, undefined, undefined, mongo.svc);
    await expect(processor.process(mongoJob('32') as any)).rejects.toThrow('Migration cancelled by user');
    expect(mongo.opened).not.toHaveBeenCalled();
  });
});

describe('stale MongoDB jobs (the shared, lock-aware boot sweep)', () => {
  const longJob = () => mongoJob('5', { processedOn: Date.now() - 3 * 60 * 60_000 });

  it('leaves a long run alone while its consumer (the migration worker) holds the job lock', async () => {
    const j = longJob();
    const client = { exists: jest.fn(async (k: string) => (k === 'bull:import:5:lock' ? 1 : 0)) };
    const { svc, activity } = importService({ getActive: async () => [j], client: Promise.resolve(client), toKey: (t: string) => `bull:import:${t}` }, sharedRedis());
    await (svc as any).cleanStaleActiveJobs();
    expect(j.moveToFailed).not.toHaveBeenCalled();
    expect(activity.append).not.toHaveBeenCalled();
  });

  it('fails one whose consumer died (lock lapsed) and tells its owner, naming the MongoDB migration', async () => {
    const j = longJob();
    const client = { exists: jest.fn(async () => 0) };
    const { svc, activity } = importService({ getActive: async () => [j], client: Promise.resolve(client), toKey: (t: string) => `bull:import:${t}` }, sharedRedis());
    await (svc as any).cleanStaleActiveJobs();
    expect(j.moveToFailed).toHaveBeenCalled();
    expect(activity.append).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ kind: ProjectActivityKind.MONGODB_MIGRATION_CANCELLED, title: 'MongoDB migration auto-cancelled' }),
    );
  });

  it('frees the common team lock of an auto-cancelled MongoDB job only when the job never ran', async () => {
    const redis = sharedRedis();
    const { svc } = importService({}, redis);
    redis.keys.set(migrationTeamLockKey('t1'), 'tok:5');
    await (svc as any).notifyAutoCancelledJob(longJob(), 'stale');
    expect(redis.keys.get(migrationTeamLockKey('t1'))).toBe('tok:5');
    await (svc as any).notifyAutoCancelledJob(mongoJob('5'), 'stale');
    expect(redis.keys.has(migrationTeamLockKey('t1'))).toBe(false);
  });
});
