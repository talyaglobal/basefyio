import type { RealtimeEventEnvelope } from './realtime-types';
import { getAccessToken } from './auth';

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
  source: EventSource | null;
  retryMs: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  seenEventIds: Set<string>;
};

// One EventSource per channel, shared by every subscriber in this tab (layout, notifications,
// pages and panels used to open one stream each for the same channel).
const hubs = new Map<string, ChannelHub>();

function attachHub(channelName: string, hub: ChannelHub) {
  if (hub.listeners.size === 0) return;
  const token = getAccessToken();
  if (!token) return;
  const params = new URLSearchParams({ channels: channelName, access_token: token });
  const source = new EventSource(`/api/proxy/realtime/stream?${params.toString()}`);
  hub.source = source;

  source.addEventListener('kb_event', (raw) => {
    try {
      const evt = raw as MessageEvent<string>;
      const event = JSON.parse(evt.data) as RealtimeEventEnvelope;
      if (event.eventId && hub.seenEventIds.has(event.eventId)) return;
      if (event.eventId) {
        hub.seenEventIds.add(event.eventId);
        if (hub.seenEventIds.size > 300) {
          const first = hub.seenEventIds.values().next().value;
          if (first) hub.seenEventIds.delete(first);
        }
      }
      for (const fn of [...hub.listeners]) fn(event);
    } catch {
      // Ignore malformed event payloads.
    }
  });

  source.onopen = () => {
    hub.retryMs = 1000;
  };

  source.onerror = () => {
    if (hub.listeners.size === 0) return;
    source.close();
    hub.source = null;
    if (hub.retryTimer) clearTimeout(hub.retryTimer);
    hub.retryTimer = setTimeout(() => {
      hub.retryTimer = null;
      attachHub(channelName, hub);
    }, hub.retryMs);
    hub.retryMs = Math.min(hub.retryMs * 2, 15000);
  };
}

export function subscribebasefyioRealtime(
  channelName: string,
  onEvent: (event: RealtimeEventEnvelope) => void,
): (() => void) | null {
  if (!isRealtimePhase1Enabled()) return null;
  if (!getAccessToken()) return null;

  let hub = hubs.get(channelName);
  if (!hub) {
    hub = { listeners: new Set(), source: null, retryMs: 1000, retryTimer: null, seenEventIds: new Set() };
    hubs.set(channelName, hub);
  }
  const mine = hub;
  mine.listeners.add(onEvent);
  if (!mine.source && !mine.retryTimer) attachHub(channelName, mine);

  return () => {
    mine.listeners.delete(onEvent);
    if (mine.listeners.size > 0) return;
    if (mine.retryTimer) clearTimeout(mine.retryTimer);
    mine.retryTimer = null;
    if (mine.source) mine.source.close();
    mine.source = null;
    if (hubs.get(channelName) === mine) hubs.delete(channelName);
  };
}
