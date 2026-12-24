import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPublicAuthPath, trackJob, type TrackedJobStatus, type TrackedJobStream } from '../job-tracker';

function setup(readStatus: () => Promise<TrackedJobStatus | null | undefined>, mayPoll?: () => boolean) {
  let stream!: TrackedJobStream;
  const close = vi.fn();
  const on = {
    onState: vi.fn(), onProgress: vi.fn(), onCompleted: vi.fn(), onFailed: vi.fn(), onGone: vi.fn(),
  };
  const read = vi.fn(readStatus);
  const tracker = trackJob({
    openStream: (callbacks) => { stream = callbacks; return { close }; },
    readStatus: read, pollMs: 1000, mayPoll, failedFallback: 'Export failed', ...on,
  });
  return { stream, close, read, tracker, ...on };
}

describe('following a background job', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('reports the ending once when the stream and a poll in flight both see it', async () => {
    let answer!: (s: TrackedJobStatus) => void;
    const t = setup(() => new Promise((resolve) => { answer = resolve; }));
    await vi.advanceTimersByTimeAsync(1000);
    t.stream.onCompleted({ size: 1 });
    answer({ state: 'completed', result: { size: 1 } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.onCompleted).toHaveBeenCalledTimes(1);
    expect(t.close).toHaveBeenCalledTimes(1);
    expect(t.read).toHaveBeenCalledTimes(1);
  });

  it('passes state and progress on while the job runs, and nothing after stop()', async () => {
    const t = setup(async () => ({ state: 'active', progress: { percent: 40 } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.onState).toHaveBeenCalledWith('active');
    expect(t.onProgress).toHaveBeenCalledWith({ percent: 40 });
    t.tracker.stop();
    t.stream.onProgress({ percent: 50 });
    t.stream.onFailed('late');
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.onProgress).toHaveBeenCalledTimes(1);
    expect(t.onFailed).not.toHaveBeenCalled();
    expect(t.close).toHaveBeenCalled();
  });

  it.each<[string, () => Promise<TrackedJobStatus>]>([
    ['an unknown job', async () => ({ error: 'Job not found' })],
    ['a deleted project', async () => { throw Object.assign(new Error('Not found'), { status: 404 }); }],
    ['lost access', async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); }],
  ])('stops asking about %s', async (_name, read) => {
    const t = setup(read);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.onGone).toHaveBeenCalledTimes(1);
    expect(t.read).toHaveBeenCalledTimes(1);
    expect(t.onFailed).not.toHaveBeenCalled();
  });

  it('passes the code of a reason on, from the stream and from a poll', async () => {
    const reason = { failedReason: 'Cancelled by user', failedCode: { code: 'JOB_CANCELLED' } };
    const polled = setup(async () => ({ state: 'failed', ...reason }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(polled.onFailed).toHaveBeenCalledExactlyOnceWith(reason.failedReason, reason.failedCode);
    const streamed = setup(async () => null);
    streamed.stream.onFailed(reason.failedReason, reason.failedCode);
    expect(streamed.onFailed).toHaveBeenCalledExactlyOnceWith(reason.failedReason, reason.failedCode);
  });

  it('takes the unknown job of the stream the same way', () => {
    const t = setup(async () => null);
    t.stream.onFailed('Job not found');
    expect(t.onGone).toHaveBeenCalledTimes(1);
    expect(t.onFailed).not.toHaveBeenCalled();
  });

  it('keeps asking through server and network trouble, one request at a time', async () => {
    let calls = 0;
    const t = setup(async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('Bad gateway'), { status: 502 });
      if (calls === 2) return undefined;
      if (calls === 3) await new Promise((resolve) => setTimeout(resolve, 3500));
      return { state: 'failed' };
    });
    await vi.advanceTimersByTimeAsync(6000);
    expect(calls).toBe(3);
    expect(t.onFailed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.onFailed).toHaveBeenCalledExactlyOnceWith('Export failed', undefined);
  });

  it('does not ask while signed out', async () => {
    let signedIn = false;
    const t = setup(async () => ({ state: 'completed', progress: { percent: 100 } }), () => signedIn);
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.read).not.toHaveBeenCalled();
    signedIn = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.onCompleted).toHaveBeenCalledExactlyOnceWith(undefined, { percent: 100 });
  });
});

it('knows the sign-in pages', () => {
  expect(isPublicAuthPath('/login')).toBe(true);
  expect(isPublicAuthPath('/auth/callback')).toBe(true);
  expect(isPublicAuthPath('/authors')).toBe(false);
  expect(isPublicAuthPath('/dashboard')).toBe(false);
  expect(isPublicAuthPath(null)).toBe(false);
});
