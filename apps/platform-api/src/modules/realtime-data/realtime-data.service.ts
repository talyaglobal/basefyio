/**
 * Public data realtime — change events for app clients.
 *
 * Model: per-table/collection OPT-IN (RealtimeBinding). Nothing broadcasts
 * unless the developer enables the entity. Events are produced at the API
 * layer (REST v1, dashboard table editor, collections, and `/sql/execute` for
 * a single INSERT/UPDATE/DELETE that returns its rows — the SDK's builder) —
 * not from the write-ahead log — so writes made through the platform broadcast
 * instantly; SQL without RETURNING and external clients do not.
 *
 * Transport is SSE over the existing infra (Traefik flushInterval already
 * tuned). Subscribers authenticate through ApiKeyGuard: the anon key may travel
 * in the query string because EventSource cannot set headers; a signed-in
 * user's token may come as a Bearer header or `?access_token=`.
 *
 * Delivery runs through RealtimeFanoutService so several API instances serve
 * one project, and through RealtimePolicyService so a table with row-level
 * security reaches each subscriber only with the rows that subscriber may read.
 * A table without RLS is delivered exactly as before to every subscriber.
 */

import { HELD_PROJECT_WHERE, PROJECT_DEACTIVATED_MESSAGE } from '../../common/project-hold';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeFanoutService } from './realtime-fanout.service';
import { RealtimePolicyService, eventFor, missingColumns, policyGroupOf, type PolicyResult } from './realtime-policy.service';
import { RealtimePresenceService } from './realtime-presence.service';
import { RealtimeReplayService } from './realtime-replay.service';
import { eventMatchesFilters, type RowFilter } from './realtime-filter';
import { WalSourceService } from './wal/wal-source.service';
import { WalPublicationService } from './wal/wal-publication.service';
import { RedisService } from '../redis/redis.service';
import { isRevoked } from '../../common/auth/session-revocation';
import {
  CHANNEL_ACCESS_MODULE_KEY,
  ChannelAccessSettings,
  channelAccessFromModules,
  channelActorOf,
  channelAllows,
  firstDenied,
} from './realtime-channel-access';
import { WouldDenyCounter, envSwitchOn } from '../../common/utils/enforce-switch';
import type {
  DataChangeEvent,
  DataChangeType,
  FanoutMessage,
  RealtimeKind,
  SubscriberRole,
  SystemFrame,
} from './realtime-data.types';

export type { DataChangeEvent, DataChangeType, RealtimeKind } from './realtime-data.types';

interface PendingFrame {
  eventName: string;
  data: unknown;
}

export interface Subscriber {
  id: string;
  projectId: string;
  /** 'table:orders', 'collection:posts', 'broadcast:room-1', or '*' */
  channels: Set<string>;
  res: Response;
  /** Postgres role the subscriber is evaluated as (from ApiKeyGuard). */
  role: SubscriberRole;
  jwtClaims?: Record<string, unknown>;
  /** Subscribers with the same group share one policy verdict per event. */
  policyGroup: string;
  presenceKey?: string;
  presenceMeta?: Record<string, unknown>;
  /** True while missed events are being replayed; live frames wait in `pending`. */
  replaying?: boolean;
  pending?: PendingFrame[];
  /** Ids written during the replay, so a live copy of the same event is not sent twice. */
  replayedIds?: Set<string>;
  /** Server-side row filters (#432): data changes whose row does not match are not sent. */
  filters?: RowFilter[];
  /** Closes the stream when the signed-in user's access token expires (#436). */
  expiryTimer?: ReturnType<typeof setTimeout>;
  /** Since when more than STALL_BYTES wait for this subscriber without a break (see overloaded()). */
  behindSince?: number;
  /** Opened on the public stream: the project's channel access rules apply (#437). */
  channelAccess?: boolean;
  /** The project's channel access rules as of the join, refreshed by the sweep; null = switch off (#605). */
  channelAccessSettings?: ChannelAccessSettings | null;
}

export interface SubscribeOptions {
  role?: SubscriberRole;
  jwtClaims?: Record<string, unknown>;
  presenceKey?: string;
  presenceMeta?: Record<string, unknown>;
  /** The id of the last event the client saw (SSE Last-Event-ID): replay what came after it. */
  lastEventId?: string;
  /** Requested data channels that are not enabled; reported in `ready` and as a `warning` frame. */
  inactive?: string[];
  /** Server-side row filters for data changes (#432). */
  filters?: RowFilter[];
  /**
   * When the access token the stream was opened with expires (ms since epoch).
   * The stream is ended then with a `token_expired` frame, so a client must
   * reconnect with a fresh token (#436). Absent: the stream has no expiry.
   */
  expiresAt?: number;
  /** Where the project's change events come from right now; reported in `ready` (SDK `channel.source`). */
  source?: 'api' | 'database_log';
  /**
   * The public stream checked the project's channel access rules at join (#437); the sweep checks the
   * stream again, so a rule tightened later ends it. The dashboard inspector leaves this unset.
   */
  channelAccess?: boolean;
  /** The rules in force when the stream opened; who may see presence frames is judged on them (#605). */
  channelAccessSettings?: ChannelAccessSettings | null;
}

const BINDING_CACHE_TTL_MS = 30_000;

/** How often open streams are checked against deliberate deactivation (#314). */
export const HELD_SWEEP_MS = 30_000;

/**
 * A subscriber that stops reading (a suspended phone, a frozen tab) keeps its connection open while Node queues every
 * frame for it in memory. One that has had more than STALL_BYTES waiting for STALL_MS, or more than MAX_QUEUED_BYTES at
 * once, is disconnected; its client reconnects with the last event id and gets what it missed from the replay buffer.
 */
export const STALL_BYTES = 1024 * 1024;
export const STALL_MS = 20_000;
export const MAX_QUEUED_BYTES = 32 * 1024 * 1024;

/**
 * Env switch (#605): `on` sends presence frames (`join`, `leave`) of a channel only to listeners that
 * may be presence members of it under the project's channel access rules. Off (the default) sends them
 * to every listener of the channel, as before, and logs the listeners it would have left out. With the
 * project's rules off, every listener receives them either way.
 */
export const PRESENCE_FRAMES_MEMBERS_ONLY_ENV = 'REALTIME_PRESENCE_FRAMES_MEMBERS_ONLY';

/** Frames that carry an event id, written as the SSE `id:` field so a client can resume after them. */
const RESUMABLE_FRAMES = new Set(['data_change', 'broadcast']);

@Injectable()
export class RealtimeDataService {
  private readonly logger = new Logger(RealtimeDataService.name);
  private readonly presenceFramesWouldDeny = new WouldDenyCounter(
    this.logger,
    `${PRESENCE_FRAMES_MEMBERS_ONLY_ENV}=on would withhold a presence frame from a listener that may not be a presence member`,
  );
  private readonly subscribers = new Map<string, Subscriber>();
  /** projectId → enabled 'kind:entity' set, with fetch timestamp. */
  private readonly bindingCache = new Map<string, { set: Set<string>; at: number }>();
  /** projectId → the binding lookup in flight, shared by concurrent callers. */
  private readonly bindingInflight = new Map<string, Promise<Set<string>>>();
  /** projectId → tail of the ordered write queue for data changes. */
  private readonly writeTail = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly fanout: RealtimeFanoutService,
    private readonly policy: RealtimePolicyService,
    private readonly presence: RealtimePresenceService,
    @Optional() private readonly replay?: RealtimeReplayService,
    @Optional() private readonly walSource?: WalSourceService,
    @Optional() private readonly walPublications?: WalPublicationService,
    // Sessions ended by sign-out (#436, #445): open signed-in streams of them are closed by the sweep.
    @Optional() private readonly redis?: RedisService,
  ) {
    this.fanout.setLocalDeliverer((msg) => this.deliverLocal(msg));
    if (this.replay) {
      const replay = this.replay;
      this.fanout.setRecorder?.((msg) => replay.record(msg));
    }
  }

  // ── Subscriptions ────────────────────────────────────────

  subscribe(projectId: string, channels: string[], res: Response, opts: SubscribeOptions = {}): string {
    const id = randomUUID();
    const normalized = new Set(
      channels.length === 0 ? ['*'] : channels.map((c) => c.trim()).filter(Boolean),
    );
    const role: SubscriberRole = opts.role ?? 'anon';
    const sub: Subscriber = {
      id,
      projectId,
      channels: normalized,
      res,
      role,
      jwtClaims: opts.jwtClaims,
      policyGroup: policyGroupOf(role, opts.jwtClaims),
      presenceKey: opts.presenceKey,
      presenceMeta: opts.presenceMeta,
      ...(opts.filters?.length ? { filters: opts.filters } : {}),
      ...(opts.channelAccess ? { channelAccess: true, channelAccessSettings: opts.channelAccessSettings ?? null } : {}),
    };
    const replayFrom = opts.lastEventId && this.replay?.enabled() ? opts.lastEventId : undefined;
    if (replayFrom) {
      sub.replaying = true;
      sub.pending = [];
      sub.replayedIds = new Set();
    }
    this.subscribers.set(id, sub);
    this.ensureHeldSweep();
    this.fanout.onLocalSubscriberAdded(projectId);
    this.write(res, 'ready', {
      subscriptionId: id,
      channels: [...normalized],
      role,
      presence: opts.presenceKey,
      ...(opts.inactive?.length ? { inactive: opts.inactive } : {}),
      ...(replayFrom ? { resumedAfter: replayFrom } : {}),
      ...(opts.filters?.length ? { filters: opts.filters } : {}),
      ...(opts.expiresAt ? { expiresAt: new Date(opts.expiresAt).toISOString() } : {}),
      ...(opts.source ? { source: opts.source } : {}),
    });
    if (opts.expiresAt) this.scheduleExpiry(sub, opts.expiresAt);
    if (opts.inactive?.length) {
      this.write(res, 'warning', {
        code: 'channel_not_enabled',
        channels: opts.inactive,
        message:
          `Realtime is not enabled for ${opts.inactive.join(', ')} (or it does not exist). ` +
          'Enable it on the Realtime page of the dashboard or with PUT /api/rest/v1/realtime/bindings; ' +
          'this subscription starts receiving its changes as soon as it is enabled.',
      });
    }
    if (replayFrom) {
      void this.replayMissed(sub, replayFrom)
        .catch((err) => this.logger.warn(`replay failed: ${err?.message}`))
        .finally(() => this.finishReplay(sub));
    }
    if (opts.presenceKey) {
      void this.presence
        .join({
          id,
          projectId,
          channels: [...normalized],
          presenceKey: opts.presenceKey,
          presenceMeta: opts.presenceMeta,
        })
        .catch((err) => this.logger.warn(`presence join failed: ${err?.message}`));
    }
    return id;
  }

  /**
   * The source of the project's change events right now, for the `ready` frame. With the database-log gates
   * closed this makes no Redis call (WalSourceService answers from the gates alone) and reports `api`.
   */
  async currentSource(projectId: string): Promise<'api' | 'database_log' | undefined> {
    if (!this.walSource) return undefined;
    const apiPublishes = await this.walSource.apiShouldPublish(projectId).catch(() => true);
    return apiPublishes ? 'api' : 'database_log';
  }

  unsubscribe(clientId: string): void {
    this.dropSubscriber(clientId);
  }

  /**
   * End a signed-in user's stream when its access token expires (#436). A
   * stream used to outlive its token: a user who signed out, or whose access
   * was taken away, kept receiving rows while the tab stayed open. The
   * `token_expired` frame tells the client why; the SDK reconnects with its
   * refreshed token, and an expired token is refused (401) on reconnect.
   */
  private scheduleExpiry(sub: Subscriber, expiresAt: number): void {
    const close = () => {
      if (!this.subscribers.has(sub.id)) return;
      try {
        this.write(sub.res, 'token_expired', {
          reason: 'token_expired',
          message: 'The access token of this stream has expired. Reconnect with a fresh token.',
        });
        sub.res.end();
      } catch {
        /* the socket may already be gone */
      }
      this.dropSubscriber(sub.id);
    };
    const delay = expiresAt - Date.now();
    if (delay <= 0) {
      setImmediate(close);
      return;
    }
    // setTimeout holds at most ~24.8 days; a longer token is re-armed on the way.
    const step = Math.min(delay, 2 ** 31 - 1);
    sub.expiryTimer = setTimeout(() => (step < delay ? this.scheduleExpiry(sub, expiresAt) : close()), step);
    sub.expiryTimer.unref?.();
  }

  /**
   * Ends every stream this instance holds for a project, with a `closed` frame naming why.
   * Used when a team member deactivates the project (#314): its realtime stops with it.
   */
  closeProject(projectId: string, reason = 'project_deactivated'): number {
    let n = 0;
    for (const [id, sub] of [...this.subscribers]) {
      if (sub.projectId !== projectId) continue;
      try {
        this.write(sub.res, 'closed', { reason, message: PROJECT_DEACTIVATED_MESSAGE });
        sub.res.end();
      } catch {
        /* the socket may already be gone */
      }
      this.dropSubscriber(id);
      n++;
    }
    return n;
  }

  /**
   * One pass of the held-project sweep: closes the streams of every project this instance
   * serves that a team member has deactivated since they connected. Runs on each replica
   * (the deactivation may have happened on another one), every HELD_SWEEP_MS while there
   * are subscribers. New connections are refused by ApiKeyGuard already.
   */
  async sweepHeldProjects(): Promise<number> {
    const ids = [...new Set([...this.subscribers.values()].map((s) => s.projectId))];
    if (ids.length === 0) return 0;
    let held: { id: string }[];
    try {
      held = await this.prisma.project.findMany({
        where: { id: { in: ids }, ...HELD_PROJECT_WHERE },
        select: { id: true },
      });
    } catch (err: any) {
      this.logger.warn(`held-project sweep skipped: ${err?.message ?? err}`);
      return 0;
    }
    let closed = 0;
    for (const row of held) closed += this.closeProject(row.id);
    return closed;
  }

  /**
   * One pass of the signed-out sweep (#436, #445): ends every signed-in stream whose session
   * was ended by a sign-out or a session revoke since the stream opened. New streams with such a
   * token are refused by ApiKeyGuard; an open one used to keep receiving rows until its token
   * expired. The stream gets a `token_expired` frame with reason `session_revoked`, so a client
   * reconnects as it does on expiry (and is refused there). A Redis failure closes nothing, as the
   * guard admits the token then.
   */
  async sweepRevokedSessions(): Promise<number> {
    if (!this.redis) return 0;
    const signedIn = [...this.subscribers.values()].filter((s) => s.role === 'authenticated' && s.jwtClaims);
    if (signedIn.length === 0) return 0;
    let realms: Map<string, string>;
    try {
      const rows = await this.prisma.project.findMany({
        where: { id: { in: [...new Set(signedIn.map((s) => s.projectId))] } },
        select: { id: true, keycloakRealm: true },
      });
      realms = new Map(rows.filter((r) => r.keycloakRealm).map((r) => [r.id, r.keycloakRealm as string]));
    } catch (err: any) {
      this.logger.warn(`signed-out sweep skipped: ${err?.message ?? err}`);
      return 0;
    }
    const store = this.redis.durable();
    // One lookup per distinct token, however many tabs share it.
    const verdicts = new Map<string, Promise<boolean>>();
    let closed = 0;
    for (const sub of signedIn) {
      const realm = realms.get(sub.projectId);
      if (!realm || !this.subscribers.has(sub.id)) continue;
      const c = sub.jwtClaims!;
      const key = `${realm}|${String(c.sid ?? c.session_state ?? '')}|${String(c.sub ?? '')}|${String(c.iat ?? '')}`;
      let verdict = verdicts.get(key);
      if (!verdict) {
        verdict = isRevoked(store, realm, c).catch(() => false);
        verdicts.set(key, verdict);
      }
      if (!(await verdict) || !this.subscribers.has(sub.id)) continue;
      try {
        this.write(sub.res, 'token_expired', {
          reason: 'session_revoked',
          message: 'The session of this stream was signed out. Sign in again to reconnect.',
        });
        sub.res.end();
      } catch {
        /* the socket may already be gone */
      }
      this.dropSubscriber(sub.id);
      closed++;
    }
    return closed;
  }

  /**
   * One pass of the channel access sweep (#437): ends every public stream that its project's channel
   * access rules no longer admit (a rule tightened, or the switch turned on, after it opened), with a
   * `closed` frame naming the channel. Only streams on a broadcast channel or with a presence key are
   * looked at, so projects without them cost no query. A failed lookup closes nothing (the join was
   * checked); a reconnect is checked again in full.
   */
  async sweepChannelAccess(): Promise<number> {
    // With #605's switch on, a listener on a table or collection channel hears that channel's presence
    // frames by the rules, so its copy of them is kept fresh too.
    const presenceAudience = envSwitchOn(process.env[PRESENCE_FRAMES_MEMBERS_ONLY_ENV]);
    const watched = [...this.subscribers.values()].filter(
      (s) =>
        s.channelAccess &&
        (s.presenceKey ||
          [...s.channels].some((c) => c.startsWith('broadcast:') || (presenceAudience && c !== '*'))),
    );
    if (watched.length === 0) return 0;
    let modules: Map<string, unknown>;
    try {
      // Only projects with the switch on come back (and only their modules are read); with it off
      // everywhere the answer is empty. The query itself stays: a switch turned on after a stream
      // opened is known only to the replica that wrote it.
      const rows = await this.prisma.project.findMany({
        where: {
          id: { in: [...new Set(watched.map((s) => s.projectId))] },
          modules: { path: [CHANNEL_ACCESS_MODULE_KEY, 'enabled'], equals: true },
        },
        select: { id: true, modules: true },
      });
      modules = new Map(rows.map((r) => [r.id, r.modules]));
    } catch (err: any) {
      this.logger.warn(`channel access sweep skipped: ${err?.message ?? err}`);
      return 0;
    }
    let closed = 0;
    for (const sub of watched) {
      if (!this.subscribers.has(sub.id)) continue;
      const settings = modules.has(sub.projectId) ? channelAccessFromModules(modules.get(sub.projectId)) : null;
      sub.channelAccessSettings = settings;
      if (!settings) continue;
      const actor = channelActorOf({ dbRole: sub.role });
      const join = firstDenied(settings, actor, 'join', sub.channels);
      const track = sub.presenceKey ? firstDenied(settings, actor, 'presence', sub.channels) : undefined;
      const channel = join ?? track;
      if (!channel) continue;
      try {
        this.write(sub.res, 'closed', {
          reason: 'channel_forbidden',
          channel,
          action: join ? 'join' : 'presence',
          message: `The project's channel access rules no longer allow this stream on ${channel}.`,
        });
        sub.res.end();
      } catch {
        /* the socket may already be gone */
      }
      this.dropSubscriber(sub.id);
      closed++;
    }
    return closed;
  }

  private heldSweep?: NodeJS.Timeout;

  private ensureHeldSweep(): void {
    if (this.heldSweep) return;
    this.heldSweep = setInterval(() => {
      void this.sweepHeldProjects().catch((err) => this.logger.warn(`held-project sweep failed: ${err?.message ?? err}`));
      void this.sweepRevokedSessions().catch((err) => this.logger.warn(`signed-out sweep failed: ${err?.message ?? err}`));
      void this.sweepChannelAccess().catch((err) => this.logger.warn(`channel access sweep failed: ${err?.message ?? err}`));
    }, HELD_SWEEP_MS);
    this.heldSweep.unref?.();
  }

  private stopHeldSweepIfIdle(): void {
    if (this.heldSweep && this.subscribers.size === 0) {
      clearInterval(this.heldSweep);
      this.heldSweep = undefined;
    }
  }

  /**
   * On shutdown: tell every subscriber to reconnect and end its stream, so
   * the browser's EventSource comes back to a replica that is staying,
   * instead of hanging on a socket this process is about to close.
   */
  closeAllForDrain(): number {
    let n = 0;
    for (const [id, sub] of [...this.subscribers]) {
      try {
        this.write(sub.res, 'reconnect', { reason: 'draining' });
        sub.res.end();
      } catch {
        /* the socket may already be gone */
      }
      this.dropSubscriber(id);
      n++;
    }
    return n;
  }

  heartbeat(clientId: string): void {
    const sub = this.subscribers.get(clientId);
    if (!sub || this.overloaded(sub)) return;
    try {
      this.write(sub.res, 'ping', { t: Date.now() });
    } catch {
      this.dropSubscriber(clientId);
      return;
    }
    if (sub.presenceKey) {
      void this.presence.heartbeat(clientId).catch(() => undefined);
    }
  }

  /** Local subscriber count for a project — this instance only. */
  hasSubscribers(projectId: string): boolean {
    for (const sub of this.subscribers.values()) {
      if (sub.projectId === projectId) return true;
    }
    return false;
  }

  /** Whether any instance has a subscriber for the project. */
  hasAnySubscribers(projectId: string): Promise<boolean> {
    if (this.hasSubscribers(projectId)) return Promise.resolve(true);
    return this.fanout.hasAnySubscribers(projectId);
  }

  getSubscriber(clientId: string): Subscriber | undefined {
    return this.subscribers.get(clientId);
  }

  private dropSubscriber(clientId: string): void {
    const sub = this.subscribers.get(clientId);
    if (!sub) return;
    this.subscribers.delete(clientId);
    if (sub.expiryTimer) clearTimeout(sub.expiryTimer);
    this.stopHeldSweepIfIdle();
    this.fanout.onLocalSubscriberRemoved(sub.projectId);
    // Keep recording for a while: the subscriber that just dropped may be
    // reconnecting and will ask for what it missed.
    if (!this.hasSubscribers(sub.projectId)) this.replay?.markWarm(sub.projectId);
    if (sub.presenceKey) {
      void this.presence.leave(clientId).catch(() => undefined);
    }
  }

  /** Subscribers of a project connected to this instance (status pages). */
  localSubscriberCount(projectId: string): number {
    let n = 0;
    for (const sub of this.subscribers.values()) if (sub.projectId === projectId) n++;
    return n;
  }

  // ── Replay after a reconnect ─────────────────────────────

  /** The subscriber listens to the channel and, for a data change, its row filters (#432) pass. */
  private subscriberWants(sub: Subscriber, kind: FanoutMessage['kind'], channel: string, event: unknown): boolean {
    // A system frame for the whole project ('*') reaches every subscriber of it; one for a channel
    // reaches those listening to that channel or to every data channel.
    if (kind === 'system') return channel === '*' || sub.channels.has(channel) || sub.channels.has('*');
    const listens = sub.channels.has(channel) || (kind === 'data_change' && sub.channels.has('*'));
    if (!listens) return false;
    if (kind !== 'data_change' || !sub.filters?.length) return true;
    return eventMatchesFilters(event as DataChangeEvent, sub.filters);
  }

  /**
   * Write what the subscriber missed since `lastId`, each data change checked
   * against row-level security exactly as live delivery would. When the id is
   * no longer in the buffer, say so: the client should reload what it shows.
   */
  private async replayMissed(sub: Subscriber, lastId: string): Promise<void> {
    if (!this.replay) return;
    const { found, entries } = await this.replay.since(sub.projectId, lastId);
    if (!found) {
      this.writeDirect(sub, 'warning', {
        code: 'replay_gap',
        message:
          'Events from before this reconnect are no longer available, so some may have been missed. Reload the data you show.',
      });
      return;
    }
    for (const entry of entries) {
      if (!this.subscribers.has(sub.id)) return;
      if (!this.subscriberWants(sub, entry.kind, entry.channel, entry.event)) continue;
      if (entry.kind === 'data_change') {
        const result = await this.policy.filterByPolicy(sub.projectId, entry.event as DataChangeEvent, [sub]);
        if (!result.deliverTo.includes(sub)) continue;
        this.writeDirect(sub, 'data_change', eventForSubscriber(result, sub));
      } else {
        this.writeDirect(sub, entry.kind, entry.event);
      }
      sub.replayedIds?.add(entry.id);
    }
  }

  /** Replay done: send what arrived live meanwhile, minus anything the replay already sent. */
  private finishReplay(sub: Subscriber): void {
    const pending = sub.pending ?? [];
    const seen = sub.replayedIds ?? new Set<string>();
    sub.replaying = false;
    sub.pending = undefined;
    sub.replayedIds = undefined;
    if (!this.subscribers.has(sub.id)) return;
    for (const frame of pending) {
      const id = (frame.data as { eventId?: unknown } | null)?.eventId;
      if (typeof id === 'string' && seen.has(id)) continue;
      this.writeDirect(sub, frame.eventName, frame.data);
    }
  }

  /** Whether the subscriber has fallen too far behind; it is then disconnected and nothing more is written to it. */
  private overloaded(sub: Subscriber): boolean {
    const queued = sub.res.writableLength ?? 0;
    if (queued <= STALL_BYTES) {
      sub.behindSince = undefined;
      return false;
    }
    sub.behindSince ??= Date.now();
    if (queued <= MAX_QUEUED_BYTES && Date.now() - sub.behindSince < STALL_MS) return false;
    this.logger.warn(`realtime stream of project ${sub.projectId} closed: ${queued} bytes waiting, the client is not reading`);
    this.dropSubscriber(sub.id);
    // Not end(): that would wait for the queue to drain, which is what does not happen.
    sub.res.destroy();
    return true;
  }

  private writeDirect(sub: Subscriber, eventName: string, data: unknown): void {
    if (this.overloaded(sub)) return;
    try {
      this.write(sub.res, eventName, data);
    } catch {
      this.dropSubscriber(sub.id);
    }
  }

  // ── Publishing (fire-and-forget from write paths) ────────

  publishChange(
    projectId: string,
    input: {
      type: DataChangeType;
      kind: RealtimeKind;
      entity: string;
      new?: Record<string, unknown> | null;
      old?: Record<string, unknown> | null;
      /** An INSERT that was an upsert (merge on conflict). */
      upsert?: boolean;
    },
  ): void {
    // Never let realtime break a write path.
    void this.publishChangeAsync(projectId, input).catch((err) =>
      this.logger.warn(`publishChange failed: ${err?.message}`),
    );
  }

  private async publishChangeAsync(
    projectId: string,
    input: {
      type: DataChangeType;
      kind: RealtimeKind;
      entity: string;
      new?: Record<string, unknown> | null;
      old?: Record<string, unknown> | null;
      upsert?: boolean;
    },
  ): Promise<void> {
    if (!(await this.hasAnySubscribers(projectId)) && !(await this.replay?.isWarm(projectId))) return;
    if (!(await this.isEnabled(projectId, input.kind, input.entity))) return;
    // Source arbitration: while a live stream from the database log covers the project, it publishes
    // this change (and every other write); the API path steps aside. Gates closed: no Redis read.
    if (this.walSource && !(await this.walSource.apiShouldPublish(projectId))) return;

    let old = input.old ?? null;
    if (input.type === 'UPDATE' && !old && input.new) {
      old = await this.identifyingFields(projectId, input.kind, input.entity, input.new);
    }

    const partial = await this.absentColumns(projectId, input.kind, input.entity, input.type === 'DELETE' ? old : input.new ?? null);

    const event: DataChangeEvent = {
      eventId: randomUUID(),
      type: input.type,
      kind: input.kind,
      entity: input.entity,
      new: input.new ?? null,
      old,
      commitTimestamp: new Date().toISOString(),
      ...(input.upsert && input.type === 'INSERT' ? { upsert: true as const } : {}),
      ...(partial.length ? { partial } : {}),
    };

    this.fanout.publish({
      kind: 'data_change',
      projectId,
      channel: `${input.kind}:${input.entity}`,
      event,
    });
  }

  /**
   * The table's columns the written row does not carry (#429, #430): SQL that
   * returns some columns (`RETURNING id`), or a collection delete the writer
   * could not read back. They are named in the event's `partial`, so a client
   * knows the row is incomplete, and a DELETE marked so reaches policy-checked
   * subscribers of a row-level-security table no more (its policies cannot be
   * judged on the missing values). Empty when the columns cannot be read.
   */
  private async absentColumns(
    projectId: string,
    kind: RealtimeKind,
    entity: string,
    row: Record<string, unknown> | null,
  ): Promise<string[]> {
    if (!row) return [];
    try {
      const schema = kind === 'collection' ? 'nosql' : 'public';
      const meta = await this.policy.tableMeta(projectId, schema, entity);
      if (missingColumns(row, meta?.cols).length === 0) return [];
      // The cached column list may predate a dropped column: ask the catalogue once more.
      const current = await this.policy.tableMeta(projectId, schema, entity, true);
      return missingColumns(row, current?.cols);
    } catch {
      return [];
    }
  }

  /**
   * The fields that identify a row — its primary key — taken from the new row
   * of an UPDATE, so `old` tells a subscriber which row changed (`{ id: 42 }`).
   * A collection document is identified by `id`. Null when the table has no
   * primary key or it cannot be read; the event is never held back for it.
   */
  private async identifyingFields(
    projectId: string,
    kind: RealtimeKind,
    entity: string,
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    if (kind === 'collection') return row.id !== undefined ? { id: row.id } : null;
    try {
      const meta = await this.policy.tableMeta(projectId, 'public', entity);
      if (!meta || meta.pk.length === 0) return null;
      const out: Record<string, unknown> = {};
      for (const c of meta.pk) {
        if (!(c in row)) return null;
        out[c] = row[c];
      }
      return out;
    } catch {
      return null;
    }
  }

  // ── Delivery to this instance's subscribers ──────────────

  /**
   * Deliver one message to the local subscribers it is for. Broadcast and
   * presence frames go out at once; a data change first passes the policy
   * filter, and its write is queued behind the previous data change of the
   * project so a subscriber sees changes in publish order.
   */
  deliverLocal(msg: FanoutMessage): void {
    const candidates = this.match(msg);
    if (candidates.length === 0) return;

    if (msg.kind === 'system') {
      const frame = msg.event as SystemFrame | null;
      if (frame?.frame === 'warning' && frame.data) this.writeAll(candidates, frame.frame, frame.data);
      return;
    }
    if (msg.kind === 'presence') {
      this.writeAll(this.presenceAudience(candidates, msg), msg.kind, msg.event);
      return;
    }
    if (msg.kind !== 'data_change') {
      this.writeAll(candidates, msg.kind, msg.event);
      return;
    }

    // The check starts now (so concurrent checks batch together); only the
    // write waits for its turn.
    const check = this.policy
      .filterByPolicy(msg.projectId, msg.event as DataChangeEvent, candidates)
      .catch((err) => {
        this.logger.warn(`policy filter failed: ${err?.message}`);
        return null;
      });
    const prev = this.writeTail.get(msg.projectId) ?? Promise.resolve();
    const next = prev
      .then(() => check)
      .then((result) => {
        if (!result) return;
        if (result.perSubscriber?.size) {
          // Group by the copy each subscriber receives, so shared copies are serialised once.
          const byEvent = new Map<DataChangeEvent, Subscriber[]>();
          for (const s of result.deliverTo) {
            const ev = eventForSubscriber(result, s);
            const list = byEvent.get(ev);
            if (list) list.push(s);
            else byEvent.set(ev, [s]);
          }
          for (const [ev, subs] of byEvent) this.writeAll(subs, 'data_change', ev);
        } else if (result.checkedEvent && result.checked?.size) {
          const checked = result.checked;
          this.writeAll(result.deliverTo.filter((s) => !checked.has(s)), 'data_change', result.event);
          this.writeAll(result.deliverTo.filter((s) => checked.has(s)), 'data_change', result.checkedEvent);
        } else {
          this.writeAll(result.deliverTo, 'data_change', result.event);
        }
      })
      .catch((err) => this.logger.warn(`delivery failed: ${err?.message}`));
    this.writeTail.set(msg.projectId, next);
    void next.then(() => {
      if (this.writeTail.get(msg.projectId) === next) this.writeTail.delete(msg.projectId);
    });
  }

  private match(msg: FanoutMessage): Subscriber[] {
    const out: Subscriber[] = [];
    for (const sub of this.subscribers.values()) {
      if (sub.projectId !== msg.projectId) continue;
      if (msg.only && sub.id !== msg.only) continue;
      if (msg.exclude && sub.id === msg.exclude) continue;
      if (this.subscriberWants(sub, msg.kind, msg.channel, msg.event)) out.push(sub);
    }
    return out;
  }

  /**
   * Who receives a presence frame (#605): a joiner's own `sync`, the dashboard inspector, and every
   * listener the project's rules allow to be a presence member of the channel. With
   * PRESENCE_FRAMES_MEMBERS_ONLY_ENV off, the others receive it too and are counted.
   */
  private presenceAudience(subs: Subscriber[], msg: FanoutMessage): Subscriber[] {
    let enforce: boolean | undefined;
    return subs.filter((s) => {
      if (msg.only === s.id || !s.channelAccess || !s.channelAccessSettings?.enabled) return true;
      if (channelAllows(s.channelAccessSettings, channelActorOf({ dbRole: s.role }), 'presence', msg.channel)) return true;
      enforce ??= envSwitchOn(process.env[PRESENCE_FRAMES_MEMBERS_ONLY_ENV]);
      if (enforce) return false;
      this.presenceFramesWouldDeny.hit(`project ${s.projectId}, ${msg.channel}, ${s.role}`);
      return true;
    });
  }

  private writeAll(subs: Subscriber[], eventName: string, data: unknown): void {
    for (const sub of subs) {
      // The subscriber may have gone while a check was pending.
      if (!this.subscribers.has(sub.id)) continue;
      if (sub.replaying) {
        sub.pending?.push({ eventName, data });
        continue;
      }
      if (this.overloaded(sub)) continue;
      try {
        this.write(sub.res, eventName, data);
      } catch {
        this.dropSubscriber(sub.id);
      }
    }
  }

  /**
   * One SSE frame. Data changes and broadcasts carry their event id as the
   * `id:` field, so a client can resume after the last one it saw.
   */
  private write(res: Response, eventName: string, data: unknown): void {
    const id = RESUMABLE_FRAMES.has(eventName) ? (data as { eventId?: unknown } | null)?.eventId : undefined;
    const idLine = typeof id === 'string' && id && !/[\r\n]/.test(id) ? `id: ${id}\n` : '';
    res.write(`${idLine}event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  // ── Bindings (per-entity opt-in) ─────────────────────────

  async isEnabled(projectId: string, kind: RealtimeKind, entity: string): Promise<boolean> {
    const cached = this.bindingCache.get(projectId);
    if (cached && Date.now() - cached.at < BINDING_CACHE_TTL_MS) {
      return cached.set.has(`${kind}:${entity}`);
    }
    // Concurrent misses share one query (#452): twenty streams opening at once used to send twenty
    // identical lookups to the platform database, queueing for its connections.
    let pending = this.bindingInflight.get(projectId);
    if (!pending) {
      const lookup: Promise<Set<string>> = this.prisma.realtimeBinding
        .findMany({ where: { projectId }, select: { kind: true, entity: true } })
        .then((rows) => {
          const set = new Set(rows.map((r) => `${r.kind}:${r.entity}`));
          // A binding changed while this was in flight (setBinding dropped it): do not cache a stale answer.
          if (this.bindingInflight.get(projectId) === lookup) this.bindingCache.set(projectId, { set, at: Date.now() });
          return set;
        })
        .finally(() => {
          if (this.bindingInflight.get(projectId) === lookup) this.bindingInflight.delete(projectId);
        });
      this.bindingInflight.set(projectId, lookup);
      pending = lookup;
    }
    return (await pending).has(`${kind}:${entity}`);
  }

  async listBindings(projectId: string) {
    const rows = await this.prisma.realtimeBinding.findMany({
      where: { projectId },
      orderBy: [{ kind: 'asc' }, { entity: 'asc' }],
      select: { kind: true, entity: true, createdAt: true },
    });
    return rows.map((r) => ({
      kind: r.kind as RealtimeKind,
      entity: r.entity,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async setBinding(
    projectId: string,
    kind: RealtimeKind,
    entity: string,
    enabled: boolean,
  ): Promise<{ kind: RealtimeKind; entity: string; enabled: boolean }> {
    if (enabled) {
      await this.prisma.realtimeBinding.upsert({
        where: { projectId_kind_entity: { projectId, kind, entity } },
        update: {},
        create: { projectId, kind, entity },
      });
    } else {
      await this.prisma.realtimeBinding.deleteMany({
        where: { projectId, kind, entity },
      });
    }
    this.bindingCache.delete(projectId);
    this.bindingInflight.delete(projectId);
    // Publication membership follows the bindings when the project streams from the database log.
    // Background, never fails the request; nothing happens with REALTIME_WAL_MODE=off.
    this.walPublications?.requestReconcile(projectId);
    return { kind, entity, enabled };
  }
}

/**
 * The event a subscriber receives: policy-checked subscribers may get a reduced copy (UPDATE `old` = key),
 * and a role granted only some columns gets a copy with just those columns.
 */
function eventForSubscriber<S>(result: PolicyResult<S>, sub: S): DataChangeEvent {
  return eventFor(result, sub);
}
