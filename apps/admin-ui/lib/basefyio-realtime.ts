import type { RealtimeEventEnvelope } from './realtime-types';
import { getAccessToken } from './auth';
import { openEventStream, type EventStreamHandle } from './api';

/**
 * Realtime is on by default. The legacy NEXT_PUBLIC_BASEFYIO_REALTIME_PHASE1 opt-in
 * is still recognised but ignored when the new NEXT_PUBLIC_BASEFYIO_REALTIME_DISABLE
 * kill switch is set. Set NEXT_PUBLIC_BASEFYIO_REALTIME_DISABLE=1 to fall back to
 * the polling notification path without a redeploy.
 */
export function isRealtimePhase1Enabled() {
  if (process.env.NEXT_PUBLIC_BASEFYIO_REALTIME_DISABLE === '1') return false;
  return true;
}

type ChannelHub = {
  listeners: Set<(event: RealtimeEventEnvelope) => void>;
  /** Called when the stream is back after a drop: events sent in between never arrive. */
  reconnectListeners: Set<() => void>;
  dropped: boolean;
  source: EventStreamHandle | null;
  retryMs: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  seenEventIds: Set<string>;
};

// One stream per channel, shared by every subscriber in this tab (layout, notifications,
// pages and panels used to open one stream each for the same channel).
const hubs = new Map<string, ChannelHub>();

function attachHub(channelName: string, hub: ChannelHub) {
  if (hub.listeners.size === 0) return;
  if (!getAccessToken()) return;
  // fetch-based SSE: the token goes in the Authorization header, never in the
  // URL (#15). Reconnects use this hub's own backoff below.
  const params = new URLSearchParams({ channels: channelName });
  const source = openEventStream(`/api/proxy/realtime/stream?${params.toString()}`, {
    // The server pings every 25 s.
    silenceMs: 75_000,
    onOpen: () => {
      hub.retryMs = 1000;
      if (!hub.dropped) return;
      hub.dropped = false;
      for (const fn of [...hub.reconnectListeners]) {
        try {
          fn();
        } catch (err) {
          console.error('A realtime reconnect listener failed', err);
        }
      }
    },
    onEvent: (type, data) => {
      if (type !== 'kb_event') return;
      try {
        const event = JSON.parse(data) as RealtimeEventEnvelope;
        if (event.eventId && hub.seenEventIds.has(event.eventId)) return;
        if (event.eventId) {
          hub.seenEventIds.add(event.eventId);
          if (hub.seenEventIds.size > 300) {
            const first = hub.seenEventIds.values().next().value;
            if (first) hub.seenEventIds.delete(first);
          }
        }
        for (const fn of [...hub.listeners]) {
          try {
            fn(event);
          } catch (err) {
            // One screen's error must not keep the event from the others.
            console.error('A realtime listener failed', err);
          }
        }
      } catch {
        // Ignore malformed event payloads.
      }
    },
    onError: () => {
      if (hub.source !== source) return;
      source.close();
      hub.source = null;
      hub.dropped = true;
      if (hub.listeners.size === 0) return;
      if (hub.retryTimer) clearTimeout(hub.retryTimer);
      hub.retryTimer = setTimeout(() => {
        hub.retryTimer = null;
        attachHub(channelName, hub);
      }, hub.retryMs);
      hub.retryMs = Math.min(hub.retryMs * 2, 15000);
    },
  });
  hub.source = source;
}

export function subscribebasefyioRealtime(
  channelName: string,
  onEvent: (event: RealtimeEventEnvelope) => void,
  onReconnect?: () => void,
): (() => void) | null {
  if (!isRealtimePhase1Enabled()) return null;
  if (!getAccessToken()) return null;

  let hub = hubs.get(channelName);
  if (!hub) {
    hub = { listeners: new Set(), reconnectListeners: new Set(), dropped: false, source: null, retryMs: 1000, retryTimer: null, seenEventIds: new Set() };
    hubs.set(channelName, hub);
  }
  const mine = hub;
  mine.listeners.add(onEvent);
  if (onReconnect) mine.reconnectListeners.add(onReconnect);
  if (!mine.source && !mine.retryTimer) attachHub(channelName, mine);

  return () => {
    mine.listeners.delete(onEvent);
    if (onReconnect) mine.reconnectListeners.delete(onReconnect);
    if (mine.listeners.size > 0) return;
    if (mine.retryTimer) clearTimeout(mine.retryTimer);
    mine.retryTimer = null;
    if (mine.source) mine.source.close();
    mine.source = null;
    if (hubs.get(channelName) === mine) hubs.delete(channelName);
  };
}
