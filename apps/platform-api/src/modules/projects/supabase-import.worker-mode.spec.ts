import { SupabaseImportService } from './supabase-import.service';
import { importCancelKey } from '../source-migration/job/cancel-flags';

/**
 * The import job service when the queue may be consumed by another process (MIGRATION_WORKER set), and proof that
 * with the switch unset it behaves as before.
 */
const ORIGINAL = process.env.MIGRATION_WORKER;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.MIGRATION_WORKER;
  else process.env.MIGRATION_WORKER = ORIGINAL;
  delete process.env.IMPORT_WORKER_WAIT_WARN_MS;
});

function redisWith(keys = new Map<string, string>()) {
  const client = {
    set: jest.fn(async (k: string, v: string) => {
      keys.set(k, v);
      return 'OK';
    }),
    exists: jest.fn(async (k: string) => (keys.has(k) ? 1 : 0)),
  };
  return { keys, client, service: { getDurableClient: () => client, getClient: () => client } };
}

function build(queue: Record<string, unknown> = {}, redis = redisWith()) {
  const svc = new SupabaseImportService(
    {} as any, // http
    {} as any, // config
    { findOne: jest.fn(async () => ({})), forceDelete: jest.fn(async () => undefined) } as any,
    {} as any, // keycloak
    {} as any, // storage
    {} as any, // prisma
    { append: jest.fn(async () => undefined) } as any,
    {} as any, // keys
    {} as any, // imported passwords
    queue as any,
    { claim: jest.fn(async () => true) } as any,
    redis.service as any,
  );
  const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  (svc as any).logger = logger;
  return { svc, logger, redis };
}

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
};

describe('cancel across pods', () => {
  it('MIGRATION_WORKER=only: a cancel answered on an api pod stops the job running in the worker', async () => {
    process.env.MIGRATION_WORKER = 'only';
    const shared = redisWith();
    const worker = build({}, shared).svc;
    process.env.MIGRATION_WORKER = 'off';
    const job = { id: '11', name: 'supabase-import', data: { projectId: 'p1', preserveProjectOnCancel: true }, getState: jest.fn(async () => 'active'), moveToFailed: jest.fn(async () => undefined) };
    const apiPod = build({ getJob: jest.fn(async () => job) }, shared).svc;
    process.env.MIGRATION_WORKER = 'only';

    const stop = worker.watchJobCancel('11');
    expect(worker.isJobCancelled('11')).toBe(false);
    await apiPod.cancelImport('11', 'u1');
    expect(shared.keys.get(importCancelKey('11'))).toBe('1');
    await until(() => worker.isJobCancelled('11'));
    stop();
    expect(worker.isJobCancelled('11')).toBe(true);
    expect(job.moveToFailed).toHaveBeenCalled();
  }, 10_000);

  it('MIGRATION_WORKER unset: the running job reads no shared flag (the in-memory path as before)', async () => {
    delete process.env.MIGRATION_WORKER;
    const { svc, redis } = build();
    const stop = svc.watchJobCancel('12');
    await new Promise((r) => setTimeout(r, 50));
    stop();
    expect(redis.client.exists).not.toHaveBeenCalled();
  });
});

describe('boot sweep wiring', () => {
  const longJob = () => ({ id: '5', processedOn: Date.now() - 3 * 60 * 60_000, data: {}, moveToFailed: jest.fn(async () => undefined) });

  it('unset: age alone decides, as before (no lock read)', async () => {
    delete process.env.MIGRATION_WORKER;
    const j = longJob();
    const client = { exists: jest.fn(async () => 1) };
    const { svc } = build({ getActive: async () => [j], client: Promise.resolve(client), toKey: (t: string) => `bull:import:${t}` });
    await (svc as any).cleanStaleActiveJobs();
    expect(client.exists).not.toHaveBeenCalled();
    expect(j.moveToFailed).toHaveBeenCalled();
  });

  it.each(['off', 'only'])('MIGRATION_WORKER=%s: a long job whose consumer holds the lock is left running', async (mode) => {
    process.env.MIGRATION_WORKER = mode;
    const j = longJob();
    const client = { exists: jest.fn(async (k: string) => (k === 'bull:import:5:lock' ? 1 : 0)) };
    const { svc } = build({ getActive: async () => [j], client: Promise.resolve(client), toKey: (t: string) => `bull:import:${t}` });
    await (svc as any).cleanStaleActiveJobs();
    expect(client.exists).toHaveBeenCalledWith('bull:import:5:lock');
    expect(j.moveToFailed).not.toHaveBeenCalled();
  });
});

describe('queue health monitor across processes', () => {
  it('does not fail a job another process is running while its progress advances', async () => {
    process.env.MIGRATION_WORKER = 'off';
    let percent = 5;
    const j = { id: '9', processedOn: Date.now() - 60 * 60_000, get progress() { return { percent }; }, data: {}, moveToFailed: jest.fn(async () => undefined) };
    const queue = { isPaused: async () => false, getActive: async () => [j], getWaitingCount: async () => 0 };
    const { svc } = build(queue);
    const realNow = Date.now;
    let t = realNow();
    jest.spyOn(Date, 'now').mockImplementation(() => t);
    try {
      for (let i = 0; i < 5; i++) {
        await (svc as any).checkQueueHealth();
        percent += 1; // the worker reports progress between passes
        t += 20 * 60_000;
      }
    } finally {
      (Date.now as jest.Mock).mockRestore();
    }
    expect(j.moveToFailed).not.toHaveBeenCalled();
  });

  it('fails a job whose progress has not moved for 30 min, whichever process runs it', async () => {
    process.env.MIGRATION_WORKER = 'only';
    const j = { id: '10', processedOn: Date.now() - 60 * 60_000, progress: { percent: 40 }, data: {}, moveToFailed: jest.fn(async () => undefined) };
    const queue = { isPaused: async () => false, getActive: async () => [j], getWaitingCount: async () => 0 };
    const { svc } = build(queue);
    let t = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => t);
    try {
      await (svc as any).checkQueueHealth();
      t += 31 * 60_000;
      await (svc as any).checkQueueHealth();
    } finally {
      (Date.now as jest.Mock).mockRestore();
    }
    expect(j.moveToFailed).toHaveBeenCalledTimes(1);
  });
});

describe('a job waiting with no worker (MIGRATION_WORKER=off)', () => {
  const waitingQueue = (workers: number | Error) => ({
    isPaused: async () => false,
    getActive: async () => [],
    getWaitingCount: async () => 1,
    getWaiting: async () => [{ id: '3', timestamp: Date.now() - 15 * 60_000 }],
    getWorkersCount: async () => {
      if (workers instanceof Error) throw workers;
      return workers;
    },
  });

  it('logs a clear warning when nobody consumes the queue', async () => {
    process.env.MIGRATION_WORKER = 'off';
    const { svc, logger } = build(waitingQueue(0));
    await (svc as any).checkQueueHealth();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/no worker is consuming the queue.*MIGRATION_WORKER=off/));
    logger.warn.mockClear();
    await (svc as any).checkQueueHealth(); // not repeated every minute
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('says so too when the consumers cannot be listed', async () => {
    process.env.MIGRATION_WORKER = 'off';
    const { svc, logger } = build(waitingQueue(new Error('ERR unknown command CLIENT')));
    await (svc as any).checkQueueHealth();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('cannot be listed'));
  });

  it('stays quiet while a worker is connected (busy, not missing), before the wait threshold, and when unset', async () => {
    process.env.MIGRATION_WORKER = 'off';
    const busy = build(waitingQueue(1));
    await (busy.svc as any).checkQueueHealth();
    expect(busy.logger.warn).not.toHaveBeenCalled();

    process.env.IMPORT_WORKER_WAIT_WARN_MS = String(60 * 60_000);
    const early = build(waitingQueue(0));
    await (early.svc as any).checkQueueHealth();
    expect(early.logger.warn).not.toHaveBeenCalled();

    delete process.env.MIGRATION_WORKER;
    delete process.env.IMPORT_WORKER_WAIT_WARN_MS;
    const q = waitingQueue(0);
    const spy = jest.spyOn(q, 'getWaiting');
    const unset = build(q);
    await (unset.svc as any).checkQueueHealth();
    expect(spy).not.toHaveBeenCalled();
    expect(unset.logger.warn).not.toHaveBeenCalled();
  });
});
