/**
 * Realtime — data change subscriptions, presence and client-to-client
 * broadcast over SSE.
 *
 * Tables/collections broadcast only after being enabled in the dashboard
 * (Settings → Realtime). Changes arrive as `data_change` with
 * { type: INSERT|UPDATE|DELETE, kind, entity, new, old, commitTimestamp }.
 *
 * Transport: with no signed-in user the stream opens with the platform
 * EventSource (browser-native; Node has no global EventSource, so there the
 * stream is read with fetch instead), the anon key in the URL as it
 * always was. When a user is signed in, the stream is read with `fetch` so the
 * key and the user's access token travel as headers and never in a URL; a
 * table with row-level security then delivers only the rows that user may
 * read. `transport: 'eventsource'` forces the EventSource path (the token is
 * then sent as `?access_token=`), `transport: 'fetch'` forces fetch.
 */

import type { BasefyioError } from '../lib/types.js';

export type RealtimeChangeType = 'INSERT' | 'UPDATE' | 'DELETE';

export interface RealtimeChangePayload<T = Record<string, unknown>> {
  eventId: string;
  type: RealtimeChangeType;
  kind: 'table' | 'collection';
  entity: string;
  new: T | null;
  old: Partial<T> | null;
  commitTimestamp: string;
  /** Set on an INSERT written as an upsert: the row may already exist, replace it by primary key. */
  upsert?: true;
  /**
   * The table's columns the row (`new`, or `old` on a DELETE) does not carry, e.g. a SQL write with
   * `RETURNING id`. Absent when the row is whole. Merge such a row into what you hold; do not replace it.
   */
  partial?: string[];
}

/**
 * A `warning` frame: the stream is still open but something you should know happened, for example
 * `stream_gap` (some changes were not delivered, reload what you show), `changes_skipped`,
 * `replay_gap` or `channel_not_enabled`. Delivery is best effort with announced gaps.
 */
export interface RealtimeWarning {
  code: string;
  message: string;
  [key: string]: unknown;
}

/** Where a project's change events come from; optional in `ready`, sent by newer servers only. */
export type RealtimeSource = 'api' | 'database_log';

export interface RealtimeSubscribeOptions {
  /** Relational table to watch. */
  table?: string;
  /** NoSQL collection to watch. */
  collection?: string;
  /** Filter by change type. Default: all. */
  event?: RealtimeChangeType | '*';
  /**
   * Server-side row filter: only changes whose row matches are sent, e.g.
   * `user_id=eq.42`, `status=neq.done`, `kind=in.(a,b)`. Several are AND-ed.
   */
  filter?: string | string[];
  /** Called for each `warning` frame (a gap in delivery, a skipped burst, a channel that is not enabled). */
  onWarning?: (warning: RealtimeWarning) => void;
}

export interface RealtimeSubscription {
  unsubscribe(): void;
}

export type RealtimeTransport = 'auto' | 'fetch' | 'eventsource';

export interface RealtimeClientOptions {
  /** Returns the signed-in user's access token, or null when nobody is signed in. */
  tokenAccessor?: () => string | null;
  /** How the stream is opened. Default `auto`: EventSource without a token, fetch with one. */
  transport?: RealtimeTransport;
  /** fetch implementation to use instead of the global one. */
  fetch?: typeof globalThis.fetch;
}

/** A message another client sent with `channel.send()`. */
export interface RealtimeBroadcastMessage<P = unknown> {
  eventId: string;
  channel: string;
  event: string;
  payload: P;
  sender: { role: string; sub?: string };
  sentAt: string;
}

export interface RealtimePresenceMember {
  key: string;
  meta?: Record<string, unknown>;
  lastSeen: number;
}

export interface RealtimePresenceEvent {
  type: 'sync' | 'join' | 'leave';
  channel: string;
  key?: string;
  meta?: Record<string, unknown>;
  members?: RealtimePresenceMember[];
  truncated?: boolean;
  at: string;
}

export interface RealtimeChannelOptions {
  /** Join the channel's presence under this key; `'auto'` uses the signed-in user's id. */
  presenceKey?: string | 'auto';
  /** Small JSON object shown to the other members (at most 1 KB). */
  presenceMeta?: Record<string, unknown>;
}

/** The first frame of a stream. */
export interface RealtimeReady {
  subscriptionId: string;
  channels: string[];
  role?: string;
  presence?: string;
  /** Where change events come from; absent on older servers. */
  source?: RealtimeSource;
}

export interface RealtimeStreamParams {
  channels: string[];
  presence?: string;
  presenceMeta?: Record<string, unknown>;
  /** Server-side row filters, each `<column>=eq.<value>`, `neq.<value>` or `in.(a,b)`. */
  filters?: string[];
  /** Start after this event: what came since is sent first, as far as the server still has it. */
  lastEventId?: string;
}

export interface RealtimeStreamHandle {
  close(): void;
  /** The id of the last event received, which a later stream can resume after. */
  lastEventId?(): string | undefined;
}

type FrameHandler = (event: string, data: string) => void;

/**
 * Where a stream stands, so that a reconnect gets what was sent while it was away. After the server said that it no
 * longer has everything (`replay_gap`), that id is of no more use and would only repeat the warning.
 */
class ResumePoint {
  constructor(private id: string | undefined) {}
  seen(event: string, data: string, id: string | undefined): void {
    if (id && (event === 'data_change' || event === 'broadcast')) this.id = id;
    else if (event === 'warning' && parseFrame(data)?.code === 'replay_gap') this.id = undefined;
  }
  get current(): string | undefined {
    return this.id;
  }
}

type EventSourceLike = {
  addEventListener(type: string, cb: (e: { data: string; lastEventId?: string }) => void): void;
  close(): void;
  onerror: ((e: unknown) => void) | null;
};

/** SSE frames the server emits; the EventSource path listens to each by name. */
const FRAME_EVENTS = ['ready', 'data_change', 'broadcast', 'presence', 'warning', 'ping'];

const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 15_000;
/** The server sends a ping every 25 s; a stream silent for three of them is dead, even if no error arrived. */
const SILENCE_LIMIT_MS = 75_000;

/**
 * Runs an app's handler. An error in it belongs to the app: it is reported on the console and
 * neither hides behind a "malformed frame" nor takes the connection down.
 */
function deliver<T>(cb: (value: T) => void, value: T): void {
  try {
    cb(value);
  } catch (err) {
    console.error('basefyio: a realtime handler threw an error', err);
  }
}

function parseFrame(data: string): any {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/** Calls `onSilence` once when `heard` has not been called for {@link SILENCE_LIMIT_MS}. */
function silenceWatch(onSilence: () => void): { heard: () => void; stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);
  const heard = () => {
    stop();
    timer = setTimeout(onSilence, SILENCE_LIMIT_MS);
  };
  heard();
  return { heard, stop };
}

/**
 * Incremental parser for a `text/event-stream` body: feed it text as it
 * arrives, get back the complete frames it contains.
 */
export class SseParser {
  private buffer = '';
  private event = 'message';
  private data: string[] = [];
  private id: string | undefined;

  feed(chunk: string): Array<{ event: string; data: string; id?: string }> {
    this.buffer += chunk;
    const out: Array<{ event: string; data: string; id?: string }> = [];
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      let line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line === '') {
        if (this.data.length) {
          out.push({ event: this.event, data: this.data.join('\n'), ...(this.id !== undefined ? { id: this.id } : {}) });
        }
        this.event = 'message';
        this.data = [];
        this.id = undefined;
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') this.event = value;
      else if (field === 'data') this.data.push(value);
      else if (field === 'id') this.id = value;
      // `retry` carries nothing this client needs.
    }
    return out;
  }
}

export class RealtimeClient {
  private readonly tokenAccessor: () => string | null;
  private readonly transport: RealtimeTransport;
  private readonly fetchImpl: typeof globalThis.fetch | undefined;

  constructor(
    private readonly apiUrl: string,
    private readonly apiKey: string,
    options: RealtimeClientOptions = {},
  ) {
    this.tokenAccessor = options.tokenAccessor ?? (() => null);
    this.transport = options.transport ?? 'auto';
    this.fetchImpl = options.fetch;
  }

  /**
   * Subscribe to data changes. Reconnects automatically with backoff and then receives what it missed in between;
   * when that is no longer available, `onWarning` is called with the code `replay_gap`: reload what you show.
   *
   * @example
   * const sub = bf.realtime.subscribe(
   *   { table: 'orders', event: 'INSERT' },
   *   (change) => console.log('new order', change.new),
   * );
   * // later: sub.unsubscribe()
   */
  subscribe<T = Record<string, unknown>>(
    options: RealtimeSubscribeOptions,
    callback: (change: RealtimeChangePayload<T>) => void,
  ): RealtimeSubscription {
    const channels: string[] = [];
    if (options.table) channels.push(`table:${options.table}`);
    if (options.collection) channels.push(`collection:${options.collection}`);
    const wantedEvent = options.event ?? '*';
    const filters = options.filter === undefined ? undefined : ([] as string[]).concat(options.filter);

    const handle = this.openStream({ channels, ...(filters?.length ? { filters } : {}) }, (event, data) => {
      if (event === 'warning') {
        const warning = parseFrame(data) as RealtimeWarning | undefined;
        if (options.onWarning && warning) deliver(options.onWarning, warning);
        return;
      }
      if (event !== 'data_change') return;
      const change = parseFrame(data) as RealtimeChangePayload<T> | undefined;
      if (!change || (wantedEvent !== '*' && change.type !== wantedEvent)) return;
      deliver(callback, change);
    });

    return { unsubscribe: () => handle.close() };
  }

  /**
   * A named channel for presence and client-to-client messages (it can carry
   * data-change subscriptions too, so one connection serves a screen).
   *
   * @example
   * const room = bf.realtime.channel('room-1', { presenceKey: 'auto' })
   *   .on('presence', { event: 'sync' }, () => render(room.presenceState()))
   *   .on('broadcast', { event: 'cursor' }, (msg) => draw(msg.payload));
   * await room.subscribe();
   * await room.send({ event: 'cursor', payload: { x: 1, y: 2 } });
   */
  channel(name: string, options: RealtimeChannelOptions = {}): RealtimeChannel {
    return new RealtimeChannel(this, name, options);
  }

  /**
   * Send a broadcast without a channel object. `from` is the subscription id
   * that must not receive its own message.
   */
  async broadcast(
    channel: string,
    event: string,
    payload: unknown,
    from?: string,
  ): Promise<{ eventId: string }> {
    const fetchImpl = this.fetchImpl ?? globalThis.fetch;
    if (!fetchImpl) throw new Error('fetch is not available in this environment');
    const headers: Record<string, string> = { apikey: this.apiKey, 'Content-Type': 'application/json' };
    const token = this.tokenAccessor();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetchImpl(`${this.apiUrl}/api/realtime/v1/broadcast`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ channel, event, payload, from }),
    });
    if (!res.ok) {
      let message = `Broadcast failed with status ${res.status}`;
      try {
        const body = await res.json();
        message = body.message || message;
      } catch {}
      const err: BasefyioError = { message, status: res.status };
      throw err;
    }
    return (await res.json()) as { eventId: string };
  }

  /** The stream URL for the given parameters. */
  buildStreamUrl(
    params: RealtimeStreamParams,
    opts: { keyInUrl: boolean; token: string | null; ticket?: string | null },
  ): string {
    const q = new URLSearchParams();
    if (opts.keyInUrl) q.set('apikey', this.apiKey);
    if (params.channels.length) q.set('channels', params.channels.join(','));
    if (params.presence) q.set('presence', params.presence);
    if (params.presenceMeta) q.set('presence_meta', JSON.stringify(params.presenceMeta));
    for (const f of params.filters ?? []) q.append('filter', f);
    if (params.lastEventId) q.set('last_event_id', params.lastEventId);
    if (opts.ticket) q.set('ticket', opts.ticket);
    else if (opts.token) q.set('access_token', opts.token);
    return `${this.apiUrl}/api/realtime/v1/stream?${q.toString()}`;
  }

  /**
   * A single-use stream ticket for the signed-in user (`POST
   * /api/realtime/v1/ticket`, token in the Authorization header), or null
   * when the server does not offer tickets or fetch is unavailable.
   */
  async fetchTicket(token: string): Promise<string | null> {
    const fetchImpl = this.fetchImpl ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') return null;
    try {
      const res = await fetchImpl(`${this.apiUrl}/api/realtime/v1/ticket`, {
        method: 'POST',
        headers: { apikey: this.apiKey, Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { ticket?: unknown };
      return typeof body.ticket === 'string' ? body.ticket : null;
    } catch {
      return null;
    }
  }

  /**
   * Open a stream and hand every frame to `onFrame`. Reconnects with backoff
   * until closed. Used by `subscribe()` and by channels.
   */
  openStream(params: RealtimeStreamParams, onFrame: FrameHandler): RealtimeStreamHandle {
    const token = this.tokenAccessor();
    // With no global EventSource (Node up to 24 has none) the auto transport
    // reads the stream with fetch instead of failing.
    const hasEventSource = typeof (globalThis as { EventSource?: unknown }).EventSource === 'function';
    const useFetch =
      this.transport === 'fetch' ||
      (this.transport === 'auto' && (!!token || !hasEventSource) && this.canStreamWithFetch());
    return useFetch ? this.openFetchStream(params, onFrame) : this.openEventSourceStream(params, onFrame);
  }

  private canStreamWithFetch(): boolean {
    return (
      typeof (this.fetchImpl ?? globalThis.fetch) === 'function' &&
      typeof ReadableStream !== 'undefined' &&
      typeof TextDecoder !== 'undefined'
    );
  }

  private openEventSourceStream(params: RealtimeStreamParams, onFrame: FrameHandler): RealtimeStreamHandle {
    const EventSourceCtor = (globalThis as { EventSource?: new (url: string) => EventSourceLike }).EventSource;
    if (!EventSourceCtor) {
      throw new Error(
        'EventSource is not available in this runtime. Use transport: \'auto\' or \'fetch\' (reads the stream with fetch), or assign an EventSource polyfill to globalThis.EventSource.',
      );
    }

    let disposed = false;
    let source: EventSourceLike | null = null;
    const resume = new ResumePoint(params.lastEventId);
    let retryMs = RETRY_MIN_MS;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const attach = async () => {
      if (disposed) return;
      const token = this.tokenAccessor();
      // A signed-in user's token is exchanged for a single-use ticket, so the
      // token itself never sits in a URL; older servers without tickets get
      // the token as before.
      const ticket = token ? await this.fetchTicket(token) : null;
      if (disposed) return;
      const url = this.buildStreamUrl({ ...params, lastEventId: resume.current }, { keyInUrl: true, token: ticket ? null : token, ticket });
      source = new EventSourceCtor(url);
      for (const name of FRAME_EVENTS) {
        source.addEventListener(name, (raw) => {
          retryMs = RETRY_MIN_MS;
          resume.seen(name, raw.data, raw.lastEventId);
          onFrame(name, raw.data);
        });
      }
      source.onerror = () => {
        if (disposed) return;
        source?.close();
        source = null;
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => void attach(), retryMs);
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      };
    };

    void attach();

    return {
      close: () => {
        disposed = true;
        if (retryTimer) clearTimeout(retryTimer);
        source?.close();
      },
      lastEventId: () => resume.current,
    };
  }

  private openFetchStream(params: RealtimeStreamParams, onFrame: FrameHandler): RealtimeStreamHandle {
    const fetchImpl = (this.fetchImpl ?? globalThis.fetch) as typeof globalThis.fetch;
    const resume = new ResumePoint(params.lastEventId);
    let disposed = false;
    let controller: AbortController | null = null;
    let retryMs = RETRY_MIN_MS;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let wake: (() => void) | null = null;

    const run = async () => {
      while (!disposed) {
        const attempt = new AbortController();
        controller = attempt;
        const watch = silenceWatch(() => attempt.abort());
        try {
          const headers: Record<string, string> = { apikey: this.apiKey, Accept: 'text/event-stream' };
          const token = this.tokenAccessor();
          if (token) headers['Authorization'] = `Bearer ${token}`;
          // In the query, not as a header: a header would add a CORS preflight that older servers do not allow.
          const url = this.buildStreamUrl({ ...params, lastEventId: resume.current }, { keyInUrl: false, token: null });
          const res = await fetchImpl(url, { headers, signal: attempt.signal });
          if (!res.ok || !res.body) throw new Error(`stream failed with status ${res.status}`);
          retryMs = RETRY_MIN_MS;
          await this.readSse(
            res.body,
            (frame) => {
              resume.seen(frame.event, frame.data, frame.id);
              onFrame(frame.event, frame.data);
            },
            watch.heard,
          );
        } catch {
          // Connection lost, silent or refused — fall through to the retry wait.
        } finally {
          watch.stop();
        }
        if (disposed) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
          retryTimer = setTimeout(resolve, retryMs);
        });
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      }
    };
    void run();

    return {
      close: () => {
        disposed = true;
        if (retryTimer) clearTimeout(retryTimer);
        controller?.abort();
        wake?.();
      },
      lastEventId: () => resume.current,
    };
  }

  private async readSse(
    body: ReadableStream<Uint8Array>,
    onFrame: (frame: { event: string; data: string; id?: string }) => void,
    heard: () => void,
  ): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        heard();
        for (const frame of parser.feed(decoder.decode(value, { stream: true }))) {
          onFrame(frame);
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {}
    }
  }
}

interface BroadcastListener {
  event?: string;
  cb: (msg: RealtimeBroadcastMessage) => void;
}
interface PresenceListener {
  event: RealtimePresenceEvent['type'];
  cb: (ev: RealtimePresenceEvent) => void;
}
interface ChangeListener {
  channel: string;
  event: RealtimeChangeType | '*';
  cb: (change: RealtimeChangePayload) => void;
}

/**
 * One named channel: presence, broadcast and optional data-change
 * subscriptions over a single connection.
 */
export class RealtimeChannel {
  private handle: RealtimeStreamHandle | null = null;
  private subscriptionId: string | null = null;
  private subscribed = false;
  private presenceKey: string | undefined;
  private presenceMeta: Record<string, unknown> | undefined;
  private readonly members = new Map<string, RealtimePresenceMember>();
  private readyWaiters: Array<{ resolve: (v: { subscriptionId: string; source?: RealtimeSource }) => void; reject: (e: Error) => void }> = [];
  private readonly broadcastListeners: BroadcastListener[] = [];
  private readonly presenceListeners: PresenceListener[] = [];
  private readonly changeListeners: ChangeListener[] = [];
  private readonly warningListeners: Array<(w: RealtimeWarning) => void> = [];
  private streamSource: RealtimeSource | undefined;
  /** Ids of messages this object sent without `echo`: a reconnect replays them, and they are not for the sender. */
  private readonly ownMessages = new Set<string>();

  constructor(
    private readonly client: RealtimeClient,
    readonly name: string,
    options: RealtimeChannelOptions = {},
  ) {
    this.presenceKey = options.presenceKey;
    this.presenceMeta = options.presenceMeta;
  }

  on(type: 'broadcast', filter: { event?: string }, cb: (msg: RealtimeBroadcastMessage) => void): this;
  on(
    type: 'presence',
    filter: { event: RealtimePresenceEvent['type'] },
    cb: (ev: RealtimePresenceEvent) => void,
  ): this;
  on(
    type: 'data_change',
    filter: { table?: string; collection?: string; event?: RealtimeChangeType | '*' },
    cb: (change: RealtimeChangePayload) => void,
  ): this;
  on(type: 'warning', filter: Record<string, never> | undefined, cb: (warning: RealtimeWarning) => void): this;
  on(type: 'broadcast' | 'presence' | 'data_change' | 'warning', filter: any, cb: any): this {
    if (type === 'warning') {
      this.warningListeners.push(cb);
    } else if (type === 'broadcast') {
      this.broadcastListeners.push({ event: filter?.event, cb });
    } else if (type === 'presence') {
      this.presenceListeners.push({ event: filter.event, cb });
    } else {
      const channel = filter.table ? `table:${filter.table}` : filter.collection ? `collection:${filter.collection}` : null;
      if (!channel) throw new Error('data_change needs a table or a collection');
      const known = this.changeListeners.some((l) => l.channel === channel);
      this.changeListeners.push({ channel, event: filter.event ?? '*', cb });
      // A new entity has to be part of the subscription on the wire.
      if (this.subscribed && !known) this.reopen();
    }
    return this;
  }

  /** Shorthand for `on('warning', {}, cb)`: gaps and notices the server announces on this channel. */
  onWarning(cb: (warning: RealtimeWarning) => void): this {
    this.warningListeners.push(cb);
    return this;
  }

  /** Where change events come from, once the server has said (`ready`); undefined from older servers. */
  get source(): RealtimeSource | undefined {
    return this.streamSource;
  }

  /** Open the connection; resolves with the server's subscription id. */
  subscribe(): Promise<{ subscriptionId: string; source?: RealtimeSource }> {
    this.subscribed = true;
    this.open();
    if (this.subscriptionId) return Promise.resolve({ subscriptionId: this.subscriptionId });
    return new Promise((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
  }

  unsubscribe(): void {
    this.subscribed = false;
    this.handle?.close();
    this.handle = null;
    this.subscriptionId = null;
    this.members.clear();
    const waiters = this.readyWaiters.splice(0);
    for (const w of waiters) w.reject(new Error('unsubscribed'));
  }

  /**
   * Join the channel's presence (reconnecting if already subscribed). Uses the
   * presence key given at creation, or `'auto'` — the signed-in user's id.
   */
  async track(meta?: Record<string, unknown>): Promise<void> {
    this.presenceKey = this.presenceKey ?? 'auto';
    if (meta !== undefined) this.presenceMeta = meta;
    if (this.subscribed) {
      this.reopen(true);
      await this.subscribe();
    }
  }

  /** Leave presence while staying subscribed to the channel. */
  async untrack(): Promise<void> {
    this.presenceKey = undefined;
    this.presenceMeta = undefined;
    this.members.clear();
    if (this.subscribed) {
      this.reopen(true);
      await this.subscribe();
    }
  }

  /** Members currently on the channel, kept up to date from presence frames. */
  presenceState(): RealtimePresenceMember[] {
    return [...this.members.values()];
  }

  /**
   * Send a message to the other subscribers of this channel. The sender's own
   * connection does not receive it unless `echo` is set.
   */
  async send(message: { event: string; payload?: unknown }, opts: { echo?: boolean } = {}): Promise<{ eventId: string }> {
    const from = opts.echo ? undefined : this.subscriptionId ?? undefined;
    const sent = await this.client.broadcast(this.name, message.event, message.payload ?? null, from);
    if (from && sent.eventId) {
      this.ownMessages.add(sent.eventId);
      // As many as the server keeps for a replay.
      if (this.ownMessages.size > 500) this.ownMessages.delete(this.ownMessages.values().next().value as string);
    }
    return sent;
  }

  /** Channels this object listens to on the wire. */
  channels(): string[] {
    const set = new Set<string>([`broadcast:${this.name}`]);
    for (const l of this.changeListeners) set.add(l.channel);
    return [...set];
  }

  private open(lastEventId?: string): void {
    if (this.handle) return;
    this.handle = this.client.openStream(
      {
        channels: this.channels(),
        presence: this.presenceKey,
        presenceMeta: this.presenceMeta,
        ...(lastEventId ? { lastEventId } : {}),
      },
      (event, data) => this.onFrame(event, data),
    );
  }

  /** `resume`: the same channels again, so go on where the old stream stood; a new table starts from now. */
  private reopen(resume = false): void {
    const lastEventId = resume ? this.handle?.lastEventId?.() : undefined;
    this.handle?.close();
    this.handle = null;
    this.subscriptionId = null;
    this.open(lastEventId);
  }

  private onFrame(event: string, data: string): void {
    const parsed = parseFrame(data);
    if (parsed === undefined) return;
    switch (event) {
      case 'ready': {
        this.subscriptionId = typeof parsed?.subscriptionId === 'string' ? parsed.subscriptionId : null;
        this.streamSource = parsed?.source === 'api' || parsed?.source === 'database_log' ? parsed.source : undefined;
        if (this.subscriptionId) {
          const waiters = this.readyWaiters.splice(0);
          for (const w of waiters) {
            w.resolve(this.streamSource ? { subscriptionId: this.subscriptionId, source: this.streamSource } : { subscriptionId: this.subscriptionId });
          }
        }
        return;
      }
      case 'warning': {
        for (const cb of this.warningListeners) deliver(cb, parsed as RealtimeWarning);
        return;
      }
      case 'broadcast': {
        const msg = parsed as RealtimeBroadcastMessage;
        if (msg.channel !== this.name || this.ownMessages.has(msg.eventId)) return;
        for (const l of this.broadcastListeners) if (!l.event || l.event === msg.event) deliver(l.cb, msg);
        return;
      }
      case 'presence': {
        const ev = parsed as RealtimePresenceEvent;
        // Presence is kept per wire channel; this object's room is its broadcast channel.
        if (ev.channel !== `broadcast:${this.name}`) return;
        this.reducePresence(ev);
        for (const l of this.presenceListeners) if (l.event === ev.type) deliver(l.cb, ev);
        return;
      }
      case 'data_change': {
        const change = parsed as RealtimeChangePayload;
        const channel = `${change.kind}:${change.entity}`;
        for (const l of this.changeListeners) {
          if (l.channel === channel && (l.event === '*' || l.event === change.type)) deliver(l.cb, change);
        }
        return;
      }
      default:
        return;
    }
  }

  private reducePresence(ev: RealtimePresenceEvent): void {
    if (ev.type === 'sync') {
      this.members.clear();
      for (const m of ev.members ?? []) this.members.set(m.key, m);
    } else if (ev.type === 'join' && ev.key) {
      this.members.set(ev.key, { key: ev.key, meta: ev.meta, lastSeen: Date.parse(ev.at) || Date.now() });
    } else if (ev.type === 'leave' && ev.key) {
      this.members.delete(ev.key);
    }
  }
}
