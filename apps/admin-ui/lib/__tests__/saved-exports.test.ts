import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXPORT_KEPT_MS, forgetExport, forgetSavedJobs, readSavedExports, saveExport } from '../saved-exports';

const KEY = 'basefyio_active_exports';
const NOW = 1_800_000_000_000;
const item = (jobId: string, startedAt = NOW) => ({ jobId, projectId: 'p1', projectName: 'Shop', startedAt });

describe('exports remembered in the browser', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('adds and removes one export without touching those of another tab', () => {
    saveExport(item('a'));
    store.set(KEY, JSON.stringify([item('other-tab'), ...JSON.parse(store.get(KEY)!)]));
    saveExport(item('b'));
    forgetExport('a');
    expect(readSavedExports(NOW).map((x) => x.jobId)).toEqual(['b', 'other-tab']);
    forgetExport('b');
    forgetExport('other-tab');
    expect(store.has(KEY)).toBe(false);
  });

  it('keeps the first start time and forgets exports the server has removed', () => {
    saveExport(item('old', NOW - EXPORT_KEPT_MS));
    saveExport(item('recent', NOW - 1000));
    expect(readSavedExports(NOW)).toEqual([item('recent', NOW - 1000)]);
    expect(JSON.parse(store.get(KEY)!)).toHaveLength(1);
  });

  it('leaves nothing for the next person after a sign-out', () => {
    saveExport(item('a'));
    store.set('basefyio_active_import', '{}');
    store.set('theme', 'dark');
    forgetSavedJobs();
    expect([...store.keys()]).toEqual(['theme']);
  });

  it('survives broken or blocked storage', () => {
    store.set(KEY, '{oops');
    expect(readSavedExports(NOW)).toEqual([]);
    store.set(KEY, JSON.stringify([null, { jobId: 1 }, item('ok')]));
    expect(readSavedExports(NOW)).toHaveLength(1);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); } });
    expect(readSavedExports(NOW)).toEqual([]);
    expect(() => saveExport(item('a'))).not.toThrow();
  });
});
