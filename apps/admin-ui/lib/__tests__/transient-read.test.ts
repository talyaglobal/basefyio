import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerWasLost, fetchUpstream, isTransientReadError, retryTransientRead } from '../transient-read';

const failed = (over: Record<string, unknown>) => Object.assign(new Error('x'), over);

describe('retryTransientRead', () => {
  it.each([[{ isNetworkError: true }], [{ status: 502 }], [{ status: 503 }], [{ status: 520 }], [{ status: 521 }], [{ status: 522 }], [{ status: 523 }]])('asks again after %j', async (over) => {
    const read = vi.fn().mockRejectedValueOnce(failed(over)).mockResolvedValue('row');
    await expect(retryTransientRead(read, [0, 0])).resolves.toBe('row');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([[400], [401], [403], [404], [429], [500], [504], [524]])('shows a %i at once', async (status) => {
    const read = vi.fn().mockRejectedValue(failed({ status }));
    await expect(retryTransientRead(read, [0, 0])).rejects.toMatchObject({ status });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('gives up after the last try with the last error', async () => {
    const read = vi.fn().mockRejectedValue(failed({ status: 503 }));
    await expect(retryTransientRead(read, [0, 0])).rejects.toMatchObject({ status: 503 });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('does not treat a missing error as transient', () => {
    expect(isTransientReadError(null)).toBe(false);
    expect(isTransientReadError(new Error('Request timed out'))).toBe(false);
  });
});

describe('answerWasLost', () => {
  it('knows the statuses after which the work may still be running', () => {
    for (const status of [502, 504, 520, 524]) expect(answerWasLost(failed({ status }))).toBe(true);
    expect(answerWasLost(failed({ isNetworkError: true }))).toBe(true);
  });

  it('a real answer is not lost', () => {
    for (const status of [400, 402, 409, 500, 503]) expect(answerWasLost(failed({ status }))).toBe(false);
    expect(answerWasLost(null)).toBe(false);
  });
});

describe('fetchUpstream', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends a read once more when its connection fails', async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(new Response('ok'));
    vi.stubGlobal('fetch', f);
    expect((await fetchUpstream('http://api/x', { method: 'GET' })).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('never repeats a write', async () => {
    const f = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', f);
    await expect(fetchUpstream('http://api/x', { method: 'POST' })).rejects.toThrow('fetch failed');
    expect(f).toHaveBeenCalledTimes(1);
  });
});
