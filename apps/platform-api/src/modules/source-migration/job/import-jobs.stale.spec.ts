import { cleanStaleActiveJobs, jobLockHeld } from './import-jobs';

const HOUR = 60 * 60_000;

function job(id: string, startedAgoMs: number) {
  return {
    id,
    processedOn: Date.now() - startedAgoMs,
    timestamp: Date.now() - startedAgoMs,
    data: { projectName: `p-${id}` },
    token: undefined as string | undefined,
    moveToFailed: jest.fn(async () => undefined),
  };
}

const logger = () => ({ log: jest.fn(), warn: jest.fn() });

describe('cleanStaleActiveJobs (boot sweep)', () => {
  it('without a lock check (MIGRATION_WORKER unset): fails every job active past the threshold, as before', async () => {
    const old = job('1', 2 * HOUR);
    const young = job('2', 60_000);
    const notify = jest.fn(async () => undefined);
    const n = await cleanStaleActiveJobs({ getActive: async () => [old, young] as any }, {
      logger: logger(),
      staleAfterMs: 30 * 60_000,
      notify,
    });
    expect(n).toBe(1);
    expect(old.moveToFailed).toHaveBeenCalled();
    expect(young.moveToFailed).not.toHaveBeenCalled();
  });

  it('an api pod booting does not fail a long job the worker is running (its lock is held)', async () => {
    const running = job('1', 3 * HOUR);
    const orphan = job('2', 3 * HOUR);
    const isLocked = jest.fn(async (j: any) => j.id === '1');
    const n = await cleanStaleActiveJobs({ getActive: async () => [running, orphan] as any }, {
      logger: logger(),
      staleAfterMs: 30 * 60_000,
      notify: jest.fn(async () => undefined),
      isLocked,
    });
    expect(n).toBe(1);
    expect(running.moveToFailed).not.toHaveBeenCalled();
    expect(orphan.moveToFailed).toHaveBeenCalled();
  });

  it('the worker booting does not fail a long job an api pod is still running (the reverse)', async () => {
    const onApiPod = job('7', 90 * 60_000);
    const n = await cleanStaleActiveJobs({ getActive: async () => [onApiPod] as any }, {
      logger: logger(),
      staleAfterMs: 30 * 60_000,
      notify: jest.fn(async () => undefined),
      isLocked: async () => true,
    });
    expect(n).toBe(0);
    expect(onApiPod.moveToFailed).not.toHaveBeenCalled();
  });
});

describe('jobLockHeld', () => {
  const queue = (exists: (k: string) => Promise<number>) => ({
    client: Promise.resolve({ exists }),
    toKey: (type: string) => `bull:import:${type}`,
  });

  it('reads BullMQ\'s lock key of the job', async () => {
    const exists = jest.fn(async (k: string) => (k === 'bull:import:42:lock' ? 1 : 0));
    expect(await jobLockHeld(queue(exists), '42')).toBe(true);
    expect(await jobLockHeld(queue(exists), '43')).toBe(false);
  });

  it('counts an unanswered check as held, so nothing is failed on a guess', async () => {
    expect(await jobLockHeld(queue(async () => Promise.reject(new Error('down'))), '42')).toBe(true);
  });

  it('a job without an id holds no lock', async () => {
    expect(await jobLockHeld(queue(async () => 1), undefined)).toBe(false);
  });
});
