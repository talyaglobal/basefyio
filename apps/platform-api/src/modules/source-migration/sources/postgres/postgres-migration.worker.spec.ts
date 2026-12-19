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
import { serializeCredentials } from './postgres-credentials';
import { POSTGRES_JOB_NAME, PostgresMigrationService } from './postgres-migration.service';

/**
 * A PostgreSQL migration when the job runs in another process than the one that answers the user (the migration
 * worker beside api pods, or two api replicas): cancel goes through the shared flag (job/cancel-flags.ts), and the
 * boot sweep never fails a run whose consumer still holds the job's lock.
 */
jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' })));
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
    eval: jest.fn(async () => 1),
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

const CREDS = { host: 'db.example.com', port: 5432, database: 'shop', user: 'reader', password: 'pw-123456', tls: {} };

function postgresJob(id: string) {
  return {
    id,
    name: POSTGRES_JOB_NAME,
    data: {
      kind: 'postgres', projectId: 'p1', projectName: 'app', userId: 'u1', teamId: 't1', sourceLabel: 'reader@db.example.com:5432/shop',
      source: serializeCredentials(CREDS as any), dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'x', dbName: 'd',
      preserveProjectOnCancel: false, includeIndexes: true, includeForeignKeys: true, maxSourceBytes: null, lockToken: 'tok',
    },
    getState: jest.fn(async () => 'active'),
    updateProgress: jest.fn(async () => undefined),
    updateData: jest.fn(async () => undefined),
    moveToFailed: jest.fn(async () => undefined),
  };
}

/** The worker's PostgreSQL service: the source answers its first question only once the test lets it. */
function workerPostgres(redis: ReturnType<typeof sharedRedis>, gate: () => boolean) {
  const activity = { append: jest.fn(async () => undefined) };
  const svc = new PostgresMigrationService({} as any, {} as any, activity as any, {} as any, redis.service as any);
  const opened = jest.fn();
  (svc as any).openSession = async () => {
    opened();
    return {
      snapshot: null,
      summary: async () => {
        const end = Date.now() + 5000;
        while (!gate() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
        return { version: 'PostgreSQL 16.4', versionNum: 160004, major: 16, encoding: 'UTF8', database: 'shop', bytes: 10, counts: { units: 0, rows: 0 }, canWrite: false };
      },
      tables: async () => [],
      notMigrated: async () => [],
      close: async () => undefined,
    };
  };
  (svc as any).assertVersion = async () => ({ major: 16, bin: 'pg_dump' });
  (svc as any).targetPool = () => ({ query: async () => ({ rows: [{ v: '160004' }] }), end: async () => undefined });
  return { svc, activity, opened };
}

describe('cancel of a PostgreSQL migration across processes', () => {
  it('a cancel answered on an api pod stops the run in the migration worker (shared flag, read by the processor)', async () => {
    const redis = sharedRedis();
    const job = postgresJob('31');
    // The worker process: its own import service (its own in-memory flags) and the processor that runs the job.
    const worker = importService({}, redis).svc;
    let cancelSeen = false;
    const pg = workerPostgres(redis, () => cancelSeen);
    const processor = new ImportProcessor(worker, {} as any, {} as any, undefined, pg.svc);
    // The api pod: answers the cancel route.
    const apiPod = importService({ getJob: jest.fn(async () => job) }, redis).svc;

    const running = processor.process(job as any);
    await new Promise((r) => setTimeout(r, 50));
    expect(pg.opened).toHaveBeenCalled();
    await apiPod.cancelImport('31', 'u1');
    expect(redis.keys.get(importCancelKey('31'))).toBe('1');
    // The worker's flag is copied from Redis while the job runs.
    const end = Date.now() + 3000;
    while (!worker.isJobCancelled('31') && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    expect(worker.isJobCancelled('31')).toBe(true);
    cancelSeen = true;

    await expect(running).rejects.toThrow('Migration cancelled by user');
    expect(pg.activity.append).toHaveBeenCalledWith('p1', expect.objectContaining({ kind: ProjectActivityKind.POSTGRES_MIGRATION_CANCELLED }));
    // The run cleared the credentials from the job and released its team lock (owner token).
    expect(job.updateData).toHaveBeenCalledWith(expect.objectContaining({ source: '', dbPassword: '' }));
    expect(redis.client.eval).toHaveBeenCalledWith(expect.any(String), 1, migrationTeamLockKey('t1'), 'tok');
  }, 15_000);

  it('a cancel answered before the worker took the job stops it before the source is dialled', async () => {
    const redis = sharedRedis();
    redis.keys.set(importCancelKey('32'), '1');
    const worker = importService({}, redis).svc;
    const pg = workerPostgres(redis, () => true);
    const processor = new ImportProcessor(worker, {} as any, {} as any, undefined, pg.svc);
    await expect(processor.process(postgresJob('32') as any)).rejects.toThrow('Migration cancelled by user');
    expect(pg.opened).not.toHaveBeenCalled();
  });
});

describe('stale PostgreSQL jobs (the shared, lock-aware boot sweep)', () => {
  const longJob = () => ({ ...postgresJob('5'), processedOn: Date.now() - 3 * 60 * 60_000 });

  it('leaves a long run alone while its consumer (the migration worker) holds the job lock', async () => {
    const j = longJob();
    const client = { exists: jest.fn(async (k: string) => (k === 'bull:import:5:lock' ? 1 : 0)) };
    const { svc, activity } = importService({ getActive: async () => [j], client: Promise.resolve(client), toKey: (t: string) => `bull:import:${t}` }, sharedRedis());
    await (svc as any).cleanStaleActiveJobs();
    expect(j.moveToFailed).not.toHaveBeenCalled();
    expect(activity.append).not.toHaveBeenCalled();
  });

  it('fails one whose consumer died (lock lapsed) and tells its owner, naming the PostgreSQL migration', async () => {
    const j = longJob();
    const client = { exists: jest.fn(async () => 0) };
    const { svc, activity } = importService({ getActive: async () => [j], client: Promise.resolve(client), toKey: (t: string) => `bull:import:${t}` }, sharedRedis());
    await (svc as any).cleanStaleActiveJobs();
    expect(j.moveToFailed).toHaveBeenCalled();
    expect(activity.append).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ kind: ProjectActivityKind.POSTGRES_MIGRATION_CANCELLED, title: 'PostgreSQL migration auto-cancelled' }),
    );
  });
});
