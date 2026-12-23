import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openEventStream } from '@/lib/api';

describe('event stream on a connection that died without a word', () => {
  let push!: (text: string) => void;
  let cancelled = false;
  beforeEach(() => {
    vi.useFakeTimers();
    cancelled = false;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(c) { push = (text) => c.enqueue(new TextEncoder().encode(text)); },
      cancel() { cancelled = true; },
    }))));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is reported once the pings stay away, and not before', async () => {
    const onError = vi.fn();
    const stream = openEventStream('/x', { onEvent: () => {}, onError, silenceMs: 75_000 });
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(25_000);
      push('event: ping\ndata: {}\n\n');
    }
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(76_000);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(cancelled).toBe(true);
    stream.close();
  });

  it('may stay quiet for as long as it likes when no limit is given', async () => {
    const onError = vi.fn();
    const stream = openEventStream('/x', { onEvent: () => {}, onError });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(onError).not.toHaveBeenCalled();
    stream.close();
  });
});
