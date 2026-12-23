import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptureCancelledError, CaptureTimeoutError, startWithTimeoutAndCancel } from '../feedback-media';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('startWithTimeoutAndCancel (feedback #86)', () => {
  it('rejects with a timeout when the screen picker never answers, and discards a late stream', async () => {
    let resolveLate!: (v: string) => void;
    const discard = vi.fn();
    const p = startWithTimeoutAndCancel(() => new Promise<string>((r) => (resolveLate = r)), {
      timeoutMs: 60_000,
      discardLate: discard,
    });
    const assertion = expect(p).rejects.toBeInstanceOf(CaptureTimeoutError);
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
    resolveLate('late-stream');
    await Promise.resolve();
    expect(discard).toHaveBeenCalledWith('late-stream');
  });

  it('rejects as cancelled when the signal aborts', async () => {
    const ctl = new AbortController();
    const p = startWithTimeoutAndCancel(() => new Promise<string>(() => {}), { timeoutMs: 60_000, signal: ctl.signal });
    const assertion = expect(p).rejects.toBeInstanceOf(CaptureCancelledError);
    ctl.abort();
    await assertion;
  });

  it('resolves normally and passes real errors through', async () => {
    await expect(startWithTimeoutAndCancel(() => Promise.resolve('ok'), { timeoutMs: 1000 })).resolves.toBe('ok');
    const denied = Object.assign(new Error('x'), { name: 'NotAllowedError' });
    await expect(startWithTimeoutAndCancel(() => Promise.reject(denied), { timeoutMs: 1000 })).rejects.toBe(denied);
  });
});
