/**
 * The Realtime page's live inspector, minus React: turning SSE frames from
 * `GET /projects/:id/realtime-bindings/inspect` into rows, the capped list
 * with pause / resume / clear, and the connection status after an error.
 *
 * The inspect stream is the project's own data stream read as the service
 * role (a team member sees every row, as in the table editor). It carries
 * `data_change`, `broadcast` and `presence` frames, plus `ready`, `ping`,
 * `warning` and `reconnect` control frames.
 */

import type { RealtimeProjectStatus } from './realtime-types';

/** How many rows the inspector keeps; older ones fall off the end. */
export const INSPECTOR_MAX_EVENTS = 100;

export type InspectorEventKind = 'data_change' | 'broadcast' | 'presence';

export interface InspectorEvent {
  /** Unique within one page view (React key). */
  key: string;
  kind: InspectorEventKind;
  /** When the event happened according to the server, else when it arrived. */
  time: string;
  /** Table, collection or broadcast channel name. */
  target: string;
  /** INSERT / UPDATE / DELETE, the broadcast event name, or join / leave / sync. */
  operation: string;
  /** What the preview and the expanded view show. */
  payload: unknown;
}

export type InspectorConnection =
  | { state: 'connecting' }
  | { state: 'live' }
  | { state: 'reconnecting'; message: string }
  | { state: 'error'; message: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown, fallback: string): string {
  return typeof v === 'string' && v ? v : fallback;
}

/** `broadcast:room-1` → `room-1`; anything without a prefix is kept. */
function channelName(channel: unknown): string {
  const c = str(channel, '');
  const i = c.indexOf(':');
  return i > 0 ? c.slice(i + 1) : c || '(unknown)';
}

/**
 * One SSE frame → one inspector row, or null for control frames
 * (`ready`, `ping`, `warning`, `reconnect`) and malformed data.
 */
export function parseInspectorFrame(
  type: string,
  data: string,
  seq: number,
  now: Date = new Date(),
): InspectorEvent | null {
  if (type !== 'data_change' && type !== 'broadcast' && type !== 'presence') return null;
  let body: unknown;
  try {
    body = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isObject(body)) return null;
  const received = now.toISOString();
  const id = str(body.eventId, '');
  const key = `${seq}-${id || type}`;

  if (type === 'data_change') {
    const kind = str(body.kind, 'table');
    const entity = str(body.entity, '(unknown)');
    return {
      key,
      kind: 'data_change',
      time: str(body.commitTimestamp, received),
      target: kind === 'collection' ? `${entity} (collection)` : entity,
      operation: str(body.type, 'CHANGE'),
      // DELETE has no new row; the old one (the whole row) is what matters.
      payload: body.type === 'DELETE' ? body.old : body.type === 'UPDATE' ? { new: body.new, old: body.old } : body.new,
    };
  }
  if (type === 'broadcast') {
    return {
      key,
      kind: 'broadcast',
      time: str(body.sentAt, received),
      target: channelName(body.channel),
      operation: str(body.event, 'message'),
      payload: body.payload,
    };
  }
  return {
    key,
    kind: 'presence',
    time: str(body.at, received),
    target: channelName(body.channel),
    operation: str(body.type, 'presence'),
    payload: body.type === 'sync' ? { members: body.members } : { key: body.key, meta: body.meta },
  };
}

/** A single-line JSON preview, cut to `max` characters with an ellipsis. */
export function payloadPreview(value: unknown, max = 120): string {
  if (value === undefined) return '';
  let text: string;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

export interface InspectorState {
  /** Shown rows, newest first. */
  events: InspectorEvent[];
  /** Rows that arrived while paused, newest first; shown on resume. */
  pending: InspectorEvent[];
  paused: boolean;
}

export type InspectorAction =
  | { type: 'event'; event: InspectorEvent }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'clear' };

export const initialInspectorState: InspectorState = { events: [], pending: [], paused: false };

/** Newest first, never more than `max`. */
export function pushCapped<T>(list: T[], item: T, max = INSPECTOR_MAX_EVENTS): T[] {
  const next = [item, ...list];
  return next.length > max ? next.slice(0, max) : next;
}

export function inspectorReducer(
  state: InspectorState,
  action: InspectorAction,
  max = INSPECTOR_MAX_EVENTS,
): InspectorState {
  switch (action.type) {
    case 'event':
      return state.paused
        ? { ...state, pending: pushCapped(state.pending, action.event, max) }
        : { ...state, events: pushCapped(state.events, action.event, max) };
    case 'pause':
      return state.paused ? state : { ...state, paused: true };
    case 'resume':
      return {
        events: [...state.pending, ...state.events].slice(0, max),
        pending: [],
        paused: false,
      };
    case 'clear':
      return { ...state, events: [], pending: [] };
    default:
      return state;
  }
}

/**
 * What the status pill says after the stream failed. A 4xx is final
 * (`openEventStream` does not retry it): no access, project gone. Anything
 * else (network, 5xx, the stream ending) is retried with backoff.
 */
export function connectionAfterError(status?: number): InspectorConnection {
  if (status === 401 || status === 403) {
    return { state: 'error', message: 'You do not have access to this project’s realtime stream.' };
  }
  if (status && status >= 400 && status < 500) {
    return { state: 'error', message: `The realtime stream was refused (HTTP ${status}).` };
  }
  return { state: 'reconnecting', message: 'Connection lost. Reconnecting…' };
}

/** `HH:MM:SS.mmm` in the viewer's time zone; the raw value if it does not parse. */
export function formatEventTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export interface RealtimeLimitRow {
  label: string;
  value: string;
  hint?: string;
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024 && n % (1024 * 1024) === 0) return `${n / (1024 * 1024)} MB`;
  if (n >= 1024 && n % 1024 === 0) return `${n / 1024} KB`;
  return `${n.toLocaleString('en-US')} bytes`;
}

function formatSeconds(s: number): string {
  if (s >= 60 && s % 60 === 0) return `${s / 60} min`;
  return `${s} s`;
}

const RLS_FILTER_LABEL: Record<RealtimeProjectStatus['rlsFilter'], string> = {
  all: 'Every subscriber',
  jwt: 'Signed-in subscribers only',
  off: 'Off',
};

/**
 * The status endpoint's numbers as label / value rows. Only fields the server
 * returned are listed: no plan quota exists for realtime, so none is shown.
 */
export function describeRealtimeLimits(status: RealtimeProjectStatus): RealtimeLimitRow[] {
  const rows: RealtimeLimitRow[] = [
    {
      label: 'Open streams (this server)',
      value: String(status.connectionsOnThisServer),
      hint: 'Streams for this project on the API server that answered, this page included. Each server counts its own.',
    },
    {
      label: 'Row-level security filter',
      value: RLS_FILTER_LABEL[status.rlsFilter] ?? status.rlsFilter,
      hint: 'Which subscribers have change events filtered by the table\u2019s SELECT policies.',
    },
  ];
  if (status.replay.windowSeconds > 0) {
    rows.push({
      label: 'Resume after reconnect',
      value: `${formatSeconds(status.replay.windowSeconds)}, up to ${status.replay.maxEvents.toLocaleString('en-US')} events`,
      hint: 'A client that reconnects with Last-Event-ID receives what it missed within this window.',
    });
  } else {
    rows.push({ label: 'Resume after reconnect', value: 'Off' });
  }
  rows.push({ label: 'Heartbeat', value: `every ${formatSeconds(status.heartbeatSeconds)}` });
  rows.push({
    label: 'Presence expiry',
    value: formatSeconds(status.presence.ttlSeconds),
    hint: `Member keys up to ${status.presence.keyMaxLength} characters, metadata up to ${formatBytes(status.presence.metaMaxBytes)}.`,
  });
  if (status.broadcast) {
    const b = status.broadcast;
    rows.push({ label: 'Broadcast payload', value: `up to ${formatBytes(b.maxBytes)}` });
    rows.push({
      label: 'Broadcast rate',
      value:
        b.projectRatePerMin <= 0
          ? 'Disabled'
          : `${b.ratePerMin.toLocaleString('en-US')}/min per sender, ${b.projectRatePerMin.toLocaleString('en-US')}/min per project`,
      hint: b.requireJwt ? 'Broadcasts need a signed-in user.' : undefined,
    });
  }
  return rows;
}
