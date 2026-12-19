import { IMPORT_CANCEL_TTL_S, JobCancelFlags, importCancelKey, type CancelStore } from './cancel-flags';

function fakeStore() {
  const keys = new Map<string, string>();
  let down = false;
  const store = {
    set: jest.fn(async (k: string, v: string) => {
      if (down) throw new Error('connect ECONNREFUSED');
      keys.set(k, v);
      return 'OK';
    }),
    exists: jest.fn(async (k: string) => {
      if (down) throw new Error('connect ECONNREFUSED');
      return keys.has(k) ? 1 : 0;
    }),
  };
  return { store: store as CancelStore & typeof store, keys, setDown: (d: boolean) => (down = d) };
}

const logger = () => ({ log: jest.fn(), warn: jest.fn() });
const until = async (cond: () => boolean, ms = 1000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
};

describe('JobCancelFlags', () => {
  it('a cancel sets the in-memory flag and the shared key with an expiry past the job ceiling', async () => {
    const { store, keys } = fakeStore();
    const flags = new JobCancelFlags(() => store, logger());
    expect(await flags.mark('7')).toBe(true);
    expect(flags.isCancelled('7')).toBe(true);
    expect(keys.get(importCancelKey('7'))).toBe('1');
    expect(store.set).toHaveBeenCalledWith('import:cancel:7', '1', 'EX', IMPORT_CANCEL_TTL_S);
    expect(IMPORT_CANCEL_TTL_S).toBeGreaterThan(8 * 60 * 60);
  });

  it('a cancel answered on another pod reaches the job through the watcher', async () => {
    const shared = fakeStore();
    const apiPod = new JobCancelFlags(() => shared.store, logger());
    const worker = new JobCancelFlags(() => shared.store, logger(), { pollMs: 5 });
    const stop = worker.watch('9');
    expect(worker.isCancelled('9')).toBe(false);
    await apiPod.mark('9');
    await until(() => worker.isCancelled('9'));
    stop();
    expect(worker.isCancelled('9')).toBe(true);
  });

  it('with Redis down a cancel still stops a job in the same process, and says the shared write failed', async () => {
    const { store, setDown } = fakeStore();
    setDown(true);
    const log = logger();
    const flags = new JobCancelFlags(() => store, log);
    expect(await flags.mark('3')).toBe(false);
    expect(flags.isCancelled('3')).toBe(true);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('could not be shared'));
  });

  it('with Redis down the watcher keeps the job running, warns once, and picks the cancel up when Redis is back', async () => {
    const { store, keys, setDown } = fakeStore();
    const log = logger();
    const worker = new JobCancelFlags(() => store, log, { pollMs: 5 });
    setDown(true);
    const stop = worker.watch('5');
    await until(() => store.exists.mock.calls.length >= 4);
    expect(worker.isCancelled('5')).toBe(false);
    expect(log.warn).toHaveBeenCalledTimes(1);
    keys.set(importCancelKey('5'), '1'); // written by a pod that could reach Redis
    setDown(false);
    await until(() => worker.isCancelled('5'));
    stop();
    expect(worker.isCancelled('5')).toBe(true);
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining('readable again'));
  });

  it('a store that throws when asked for (no client yet) is treated as no store', async () => {
    const flags = new JobCancelFlags(() => {
      throw new Error('not connected');
    }, logger());
    expect(await flags.mark('1')).toBe(false);
    expect(flags.isCancelled('1')).toBe(true);
    expect(await flags.refresh('2')).toBe(false);
  });

  it('does not read Redis while shared reads are off (MIGRATION_WORKER unset)', async () => {
    const { store } = fakeStore();
    const flags = new JobCancelFlags(() => store, logger(), { readShared: () => false, pollMs: 5 });
    const stop = flags.watch('4');
    await new Promise((r) => setTimeout(r, 40));
    stop();
    expect(store.exists).not.toHaveBeenCalled();
  });

  it('stops reading when the job ends', async () => {
    const { store } = fakeStore();
    const flags = new JobCancelFlags(() => store, logger(), { pollMs: 5 });
    const stop = flags.watch('8');
    await until(() => store.exists.mock.calls.length >= 2);
    stop();
    const calls = store.exists.mock.calls.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(store.exists.mock.calls.length).toBeLessThanOrEqual(calls + 1);
  });
});
