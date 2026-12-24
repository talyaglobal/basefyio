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
import type { Translator } from '@/lib/i18n/translator';
import { formatNumber } from './format';

/** How many rows the inspector keeps; older ones fall off the end. */
export const INSPECTOR_MAX_EVENTS = 100;

export type InspectorEventKind = 'data_change' | 'broadcast' | 'presence';

export interface InspectorEvent {
  /** Unique within one page view (React key). */
  key: string;
  kind: InspectorEventKind;
  /** When the event happened according to the server, else when it arrived. */
  time: string;
  /** Table, collection or broadcast channel name; '' when the frame names none. */
  target: string;
  /** The target is a collection. */
  collection?: true;
  /** INSERT / UPDATE / DELETE, the broadcast event name, or join / leave / sync. */
  operation: string;
  /** What the preview and the expanded view show. */
  payload: unknown;
}

export type InspectorConnection =
  | { state: 'connecting' }
  | { state: 'live' }
  | { state: 'reconnecting'; message: 'restarting' | 'lost' }
  | { state: 'error'; message: 'noAccess' }
  | { state: 'error'; message: 'refused'; status: number };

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
  return i > 0 ? c.slice(i + 1) : c;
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
    const entity = str(body.entity, '');
    return {
      key,
      kind: 'data_change',
      time: str(body.commitTimestamp, received),
      target: entity,
      ...(kind === 'collection' && { collection: true as const }),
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
    return { state: 'error', message: 'noAccess' };
  }
  if (status && status >= 400 && status < 500) {
    return { state: 'error', message: 'refused', status };
  }
  return { state: 'reconnecting', message: 'lost' };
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

type Texts = Translator<'realtime.limits'>;

function formatBytes(n: number, t: Texts): string {
  if (n >= 1024 * 1024 && n % (1024 * 1024) === 0) return `${n / (1024 * 1024)} MB`;
  if (n >= 1024 && n % 1024 === 0) return `${n / 1024} KB`;
  return t('bytes', { count: formatNumber(n) });
}

function formatSeconds(s: number, t: Texts): string {
  if (s >= 60 && s % 60 === 0) return t('minutes', { count: String(s / 60) });
  return t('seconds', { count: String(s) });
}

/**
 * The status endpoint's numbers as label / value rows. Only fields the server
 * returned are listed: no plan quota exists for realtime, so none is shown.
 */
export function describeRealtimeLimits(status: RealtimeProjectStatus, t: Texts): RealtimeLimitRow[] {
  const known = ['all', 'jwt', 'off'].includes(status.rlsFilter);
  const rows: RealtimeLimitRow[] = [
    {
      label: t('openStreams'),
      value: String(status.connectionsOnThisServer),
      hint: t('openStreamsHint'),
    },
    {
      label: t('rls'),
      value: known ? t(`rlsValue.${status.rlsFilter}`) : status.rlsFilter,
      hint: t('rlsHint'),
    },
  ];
  if (status.replay.windowSeconds > 0) {
    rows.push({
      label: t('resume'),
      value: t('resumeValue', { window: formatSeconds(status.replay.windowSeconds, t), events: formatNumber(status.replay.maxEvents) }),
      hint: t('resumeHint'),
    });
  } else {
    rows.push({ label: t('resume'), value: t('off') });
  }
  rows.push({ label: t('heartbeat'), value: t('every', { time: formatSeconds(status.heartbeatSeconds, t) }) });
  rows.push({
    label: t('presence'),
    value: formatSeconds(status.presence.ttlSeconds, t),
    hint: t('presenceHint', { length: String(status.presence.keyMaxLength), size: formatBytes(status.presence.metaMaxBytes, t) }),
  });
  if (status.broadcast) {
    const b = status.broadcast;
    rows.push({ label: t('payload'), value: t('upTo', { size: formatBytes(b.maxBytes, t) }) });
    rows.push({
      label: t('rate'),
      value:
        b.projectRatePerMin <= 0
          ? t('disabled')
          : t('rateValue', { sender: formatNumber(b.ratePerMin), project: formatNumber(b.projectRatePerMin) }),
      hint: b.requireJwt ? t('needsUser') : undefined,
    });
  }
  return rows;
}

/** The phrases in which the API names the writes that send no event -> keys of `realtime.limits.source`. */
const SILENT_SOURCES: Record<string, 'sqlEditor' | 'rawSql' | 'databaseCode'> = {
  'SQL editor': 'sqlEditor',
  'raw SQL from outside the platform': 'rawSql',
  'database triggers and functions': 'databaseCode',
};

/** One of those writes in the reader's language; a phrase of a newer API is shown as it came. */
export function silentSource(source: string, t: Translator<'realtime.limits'>): string {
  const key = Object.hasOwn(SILENT_SOURCES, source) ? SILENT_SOURCES[source] : undefined;
  return key ? t(`source.${key}`) : source;
}
