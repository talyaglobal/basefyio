import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_RETRY_DELAYS_MS, isRejectedSession, retryWithBackoff } from './retry-with-backoff';

const noWait = () => Promise.resolve();

describe('retryWithBackoff', () => {
  it('returns the first success without waiting', async () => {
    const sleep = vi.fn((_ms: number) => noWait());
    const result = await retryWithBackoff(async () => 'ok', { sleep });
    expect(result).toEqual({ ok: true, value: 'ok', attempts: 1 });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries a transient failure with growing waits and then succeeds', async () => {
    const sleep = vi.fn((_ms: number) => noWait());
    let calls = 0;
    const result = await retryWithBackoff(
      async () => {
        calls++;
        if (calls < 3) throw new Error('Request failed: 503');
        return 'profile';
      },
      { sleep },
    );
    expect(result).toEqual({ ok: true, value: 'profile', attempts: 3 });
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1_500, 4_000]);
  });

  it('gives up after the last delay and reports the last error', async () => {
    const sleep = vi.fn((_ms: number) => noWait());
    const failure = new Error('Request failed: 502');
    const load = vi.fn(async () => {
      throw failure;
    });
    const result = await retryWithBackoff(load, { sleep });
    expect(result).toEqual({ ok: false, error: failure, attempts: DEFAULT_RETRY_DELAYS_MS.length + 1, stopped: 'exhausted' });
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('does not retry a rejected session', async () => {
    const sleep = vi.fn((_ms: number) => noWait());
    const load = vi.fn(async () => {
      throw new Error('Session expired');
    });
    const result = await retryWithBackoff(load, { sleep, isFatal: isRejectedSession });
    expect(result).toMatchObject({ ok: false, attempts: 1, stopped: 'fatal' });
    expect(load).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('stops quietly when cancelled during a wait', async () => {
    let cancelled = false;
    const load = vi.fn(async () => {
      throw new Error('Connection issue');
    });
    const result = await retryWithBackoff(load, {
      sleep: async () => {
        cancelled = true;
      },
      isCancelled: () => cancelled,
    });
    expect(result).toMatchObject({ ok: false, stopped: 'cancelled' });
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('isRejectedSession', () => {
  it('matches only the API client message for a rejected session', () => {
    expect(isRejectedSession(new Error('Session expired'))).toBe(true);
    expect(isRejectedSession(new Error('Connection issue while refreshing session. Please retry.'))).toBe(false);
    expect(isRejectedSession(new Error('Request failed: 503'))).toBe(false);
    expect(isRejectedSession('Session expired')).toBe(false);
  });
});
