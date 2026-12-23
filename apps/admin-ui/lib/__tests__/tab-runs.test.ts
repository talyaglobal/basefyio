import { expect, it, vi } from 'vitest';
import { TabRuns } from '../tab-runs';

it('keeps each tab apart: one that ends leaves the other running and cancellable', () => {
  const runs = new TabRuns();
  expect(runs.start('a', 'run-a')).toBe(true);
  expect(runs.start('b', 'run-b')).toBe(true);
  runs.end('a');
  expect(runs.isRunning('a')).toBe(false);
  expect(runs.isRunning('b')).toBe(true);
  expect(runs.beginCancel('b')).toBe('run-b');
  expect(runs.beginCancel('a')).toBeNull();
});

it('refuses a second run in the same tab until the first has ended', () => {
  const runs = new TabRuns();
  runs.start('a', '1');
  expect(runs.start('a', '2')).toBe(false);
  runs.end('a');
  expect(runs.start('a', '2')).toBe(true);
});

it('sends one cancel, and allows another when it could not be sent', () => {
  const changed = vi.fn();
  const runs = new TabRuns(changed);
  runs.start('a', '1');
  runs.beginCancel('a');
  expect(runs.isCancelling('a')).toBe(true);
  expect(runs.beginCancel('a')).toBeNull();
  runs.cancelFailed('a');
  expect(runs.beginCancel('a')).toBe('1');
  runs.end('a');
  runs.end('a');
  expect(changed).toHaveBeenCalledTimes(5);
  expect(runs.isRunning(undefined)).toBe(false);
});
