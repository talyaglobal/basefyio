import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handlers = { onOpen: () => void; onEvent: (type: string, data: string) => void; onError: (e: Error) => void };
const streams = vi.hoisted(() => [] as unknown[]);
vi.mock('../auth', () => ({ getAccessToken: () => 't' }));
vi.mock('../api', () => ({
  openEventStream: (_url: string, handlers: unknown) => {
    streams.push(handlers);
    return { close: () => undefined };
  },
}));
import { subscribebasefyioRealtime } from '../basefyio-realtime';
import { CATCH_UP_SPREAD_MS, catchUpOnReconnect } from '../realtime-catch-up';

const last = () => streams[streams.length - 1] as Handlers;

beforeEach(() => {
  vi.useFakeTimers();
  streams.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('realtime hub', () => {
  it('tells subscribers when a dropped stream is back, and not on the first connect', () => {
    const back = vi.fn();
    const stop = subscribebasefyioRealtime('project:1', () => undefined, back);
    last().onOpen();
    expect(back).not.toHaveBeenCalled();
    last().onError(new Error('ended'));
    vi.advanceTimersByTime(1000);
    expect(streams).toHaveLength(2);
    expect(back).not.toHaveBeenCalled();
    last().onOpen();
    expect(back).toHaveBeenCalledTimes(1);
    stop?.();
  });

  it('forgets a subscriber that left', () => {
    const back = vi.fn();
    const stopOther = subscribebasefyioRealtime('project:2', () => undefined);
    const stop = subscribebasefyioRealtime('project:2', () => undefined, back);
    last().onOpen();
    stop?.();
    last().onError(new Error('ended'));
    vi.advanceTimersByTime(1000);
    last().onOpen();
    expect(back).not.toHaveBeenCalled();
    stopOther?.();
  });
});

describe('catchUpOnReconnect', () => {
  it('reloads once inside the spread window, however often the stream comes back', () => {
    const refresh = vi.fn();
    const c = catchUpOnReconnect(refresh, () => 0.5);
    c.reconnected();
    c.reconnected();
    vi.advanceTimersByTime(CATCH_UP_SPREAD_MS / 2 - 1);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does nothing after cancel', () => {
    const refresh = vi.fn();
    const c = catchUpOnReconnect(refresh, () => 0.5);
    c.reconnected();
    c.cancel();
    vi.advanceTimersByTime(CATCH_UP_SPREAD_MS);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a hidden tab reloads when it is looked at', () => {
    const listeners = new Set<() => void>();
    const doc = {
      visibilityState: 'hidden',
      addEventListener: (_t: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_t: string, fn: () => void) => listeners.delete(fn),
    };
    vi.stubGlobal('document', doc);
    const refresh = vi.fn();
    const c = catchUpOnReconnect(refresh, () => 0);
    c.reconnected();
    vi.advanceTimersByTime(1);
    expect(refresh).not.toHaveBeenCalled();
    doc.visibilityState = 'visible';
    [...listeners].forEach((fn) => fn());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });
});
