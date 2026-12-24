import { BeforeApplicationShutdown, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { hostname } from 'os';
import { randomBytes, randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectRlsRunner } from '../project-db/project-rls-runner';
import { RedisService } from '../redis/redis.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { FunctionLimitsService } from './function-limits';
import { AsyncInvokeSink, AsyncRequest, AsyncStatusView, EventOutcome, FunctionsGatewayService, RelayError } from './functions-gateway.service';
import { outboxBacklog, installDbTrigger, setDbTriggersPaused } from './function-trigger-installer';
import { CLAIM_OUTBOX_SQL, OUTBOX_ROW_KEY_MAX_BYTES } from './function-triggers.sql';
import {
  ASYNC_EVENT_TYPE,
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  BREAKER_BASE_MS,
  BREAKER_FAILURES,
  BREAKER_MAX_MS,
  DEAD_RETENTION_MS,
  DEFAULT_MAX_ATTEMPTS,
  DELIVERED_RETENTION_MS,
  DELIVERY_MAX_INFLIGHT,
  DELIVERY_PER_PROJECT_INFLIGHT,
  EVENT_STATUS,
  LEASE_MS,
  MAX_RETRY_BATCH,
  OUTBOX_MAX_ROWS,
  PUMP_BATCH,
  PUMP_IDLE_MS,
  TRIGGER_CACHE_MS,
  PUMP_PROJECTS_PER_TICK,
  TRIGGER_CAPS,
  TRIGGER_STATE,
  TriggerCaps,
} from './function-triggers.constants';
import { codeBeside, functionErrorCode } from '../../common/text-codes/screen-text-codes';
import type { TextCode } from '../../common/text-codes/text-codes';

/** A claimed event, as the delivery sees it. */
export interface ClaimedEvent {
  id: string;
  projectId: string;
  functionId: string;
  triggerId: string | null;
  eventType: string;
  payload: any;
  attempts: number;
  maxAttempts: number;
  createdAt: Date;
}

export interface EventView {
  id: string;
  type: string;
  status: string;
  triggerId: string | null;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastErrorCode?: TextCode;
  lastInvocationId: string | null;
  data: unknown;
}

interface DbTriggerRow {
  id: string;
  projectId: string;
  functionId: string;
  schemaName: string | null;
  tableName: string | null;
  events: string[];
  enabled: boolean;
  state: string;
  stateReason: string | null;
  maxAttempts: number;
  keyColumns: string[];
}

interface Breaker {
  failures: number;
  openUntil: number;
  cooldownMs: number;
}

/** Exponential backoff after the n-th failed attempt (n >= 1), with +-20% jitter. */
export function backoffMs(attempt: number, rand = Math.random()): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.8 + 0.4 * rand));
}

export function eventView(r: any): EventView {
  const p = r.payload ?? {};
  const data =
    r.eventType === ASYNC_EVENT_TYPE
      ? { method: p.request?.method ?? null, path: `${p.request?.subpath ?? ''}${p.request?.search ?? ''}` || '/' }
      : (p.data ?? null);
  const iso = (d: any) => (d ? new Date(d).toISOString() : null);
  return {
    id: r.id,
    type: r.eventType,
    status: r.status,
    triggerId: r.triggerId ?? null,
    attempts: r.attempts,
    maxAttempts: r.maxAttempts,
    createdAt: iso(r.createdAt)!,
    updatedAt: iso(r.updatedAt)!,
    nextAttemptAt: r.status === EVENT_STATUS.PENDING ? iso(r.nextAttemptAt) : null,
    deliveredAt: iso(r.deliveredAt),
    lastHttpStatus: r.lastHttpStatus ?? null,
    lastError: r.lastError ?? null,
    ...codeBeside('lastErrorCode', functionErrorCode, r.lastError),
    lastInvocationId: r.lastInvocationId ?? null,
    data,
  };
}

/** The envelope a triggered function receives as its JSON body. */
export function eventEnvelope(e: { id: string; eventType: string; projectId: string; triggerId: string | null; createdAt: Date; payload: any }, attempt: number): Buffer {
  return Buffer.from(
    JSON.stringify({
      id: e.id,
      type: e.eventType,
      project: e.projectId,
      trigger: e.triggerId,
      attempt,
      createdAt: new Date(e.payload?.occurredAt ?? e.createdAt).toISOString(),
      data: e.payload?.data ?? null,
    }),
  );
}

/** Bytes of one database event's stored payload (JSON) at most; a larger one is dropped, never copied. */
export const EVENT_PAYLOAD_MAX_BYTES = 16 * 1024;

/** Whether a JSON value can be stored in a Postgres jsonb column (no NUL, no lone surrogate), at a bounded depth. */
function jsonbSafe(v: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (typeof v === 'string') return !v.includes('\u0000') && (typeof (v as any).isWellFormed !== 'function' || (v as any).isWellFormed());
  if (v === null || typeof v === 'number' || typeof v === 'boolean') return true;
  if (Array.isArray(v)) return v.every((x) => jsonbSafe(x, depth + 1));
  if (typeof v === 'object') return Object.entries(v as Record<string, unknown>).every(([k, x]) => jsonbSafe(k, depth + 1) && jsonbSafe(x, depth + 1));
  return false;
}

/**
 * The events one claimed outbox batch becomes (pure; the claim SQL has bounded every column already). Only rows of a
 * known, switched-on trigger of this project whose table and operation match it are copied; rows of a removed trigger
 * are left out quietly, and a row that is oversized or malformed (a key past the cap, a payload past
 * EVENT_PAYLOAD_MAX_BYTES, text a jsonb column refuses, a bad id) is counted in `dropped`. No row can throw here, so
 * one row written by hand never holds the batch (or the queue behind it) back.
 */
export function outboxEvents(
  projectId: string,
  rows: any[],
  triggers: Array<Pick<DbTriggerRow, 'id' | 'functionId' | 'enabled' | 'schemaName' | 'tableName' | 'events' | 'maxAttempts'>>,
  newId: () => string,
  now = Date.now(),
): { events: any[]; dropped: number } {
  const byId = new Map(triggers.map((t) => [t.id, t]));
  const events: any[] = [];
  let dropped = 0;
  for (const r of rows) {
    try {
      if (r?.oversize === true || typeof r?.id !== 'string' || !/^[0-9A-Za-z-]{1,36}$/.test(r.id)) {
        dropped++;
        continue;
      }
      const t = byId.get(String(r.trigger_id));
      const op = String(r.op);
      if (!t || !t.enabled || t.schemaName !== r.schema_name || t.tableName !== r.table_name || !t.events.includes(op)) continue;
      const at = typeof r.created_at === 'string' ? Date.parse(r.created_at) : r.created_at instanceof Date ? r.created_at.getTime() : NaN;
      const key = r.row_key === null || r.row_key === undefined ? {} : r.row_key;
      const payload = { data: { schema: r.schema_name, table: r.table_name, op, key }, occurredAt: new Date(Number.isFinite(at) ? at : now).toISOString() };
      if (!jsonbSafe(key) || Buffer.byteLength(JSON.stringify(payload)) > EVENT_PAYLOAD_MAX_BYTES) {
        dropped++;
        continue;
      }
      events.push({ id: newId(), projectId, functionId: t.functionId, triggerId: t.id, eventType: `db.${op}`, dedupeKey: `db:${r.id}`, payload, maxAttempts: t.maxAttempts });
    } catch {
      dropped++;
    }
  }
  return { events, dropped };
}

async function mapLimit<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const x = items[i++];
      await fn(x).catch(() => undefined);
    }
  });
  await Promise.all(workers);
}

/**
 * The delivery side of Functions event triggers (Stage 16), and the queue behind asynchronous calls.
 *
 * Sources: database rows reach `bf_hooks.outbox` in the project database (trigger function, function-triggers.sql.ts);
 * the pump moves them to `edge_function_events` in one transaction per project (claim and delete the batch, copy it
 * with a unique key, then commit), so a failed copy rolls the delete back and a lost commit leaves duplicates that the
 * key absorbs, never a lost row. The outbox is writable by the project's own role, so the claim bounds every column in
 * the project database and oversized or malformed rows are deleted without being copied (outboxEvents). Storage and
 * auth events and asynchronous calls are written to `edge_function_events` directly.
 *
 * Delivery, every second on the scheduler leader: claim due events with a lease (FOR UPDATE SKIP LOCKED, re-checked on
 * the locked row), at most DELIVERY_MAX_INFLIGHT on this process and DELIVERY_PER_PROJECT_INFLIGHT per project (oldest
 * first within each project), then run each without waiting for it; a slow function holds only its own slots. A
 * process that dies mid-delivery leaves the lease to expire (LEASE_MS) and the event is delivered again: at least once.
 * A result is written only while this process still holds the lease (exactly once per lease).
 *
 * Retries: exponential backoff (10 s doubling, at most 1 h) up to the event's attempts, then `dead` until "run again".
 * Circuit breaker per function: BREAKER_FAILURES failed attempts in a row stop its deliveries for a minute, doubling
 * up to 30 minutes; events wait (no attempt is used) and the first one after the pause decides.
 *
 * Caps per project (plan tier): events per minute, events waiting, and an outbox backlog cap that pauses the
 * project's database triggers instead of filling its disk. Everything is a no-op unless the server switch and
 * EDGE_FUNCTION_TRIGGERS_ENABLED are both on.
 */
@Injectable()
export class FunctionEventsService implements AsyncInvokeSink, OnModuleInit, OnModuleDestroy, BeforeApplicationShutdown {
  private readonly logger = new Logger(FunctionEventsService.name);
  private readonly me = `${hostname()}-${randomBytes(4).toString('hex')}`;
  private ticking = false;
  private stopping = false;
  private inflight = 0;
  private readonly perProject = new Map<string, number>();
  private readonly running = new Set<Promise<void>>();
  private readonly breakers = new Map<string, Breaker>();
  private readonly nextPoll = new Map<string, number>();
  private readonly lastBacklogCheck = new Map<string, number>();
  private readonly localRate = new Map<string, { minute: number; n: number }>();
  private readonly pendingCache = new Map<string, { at: number; n: number }>();
  private readonly lastEventStamp = new Map<string, number>();
  private dbTriggerCache: { at: number; byProject: Map<string, DbTriggerRow[]> } | null = null;
  private lastCleanup = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly limits: FunctionLimitsService,
    private readonly gateway: FunctionsGatewayService,
    @Optional() private readonly runner?: ProjectRlsRunner,
    @Optional() private readonly redis?: RedisService,
  ) {}

  onModuleInit(): void {
    this.gateway.setAsyncSink?.(this);
  }

  onModuleDestroy(): void {
    this.gateway.setAsyncSink?.(undefined);
  }

  /** Server switch and the triggers switch (EDGE_FUNCTION_TRIGGERS_ENABLED). */
  enabled(): boolean {
    return this.gates.serverEnabled() && this.config.get<boolean>('edgeFunctions.triggersEnabled') === true;
  }

  asyncEnabled(): boolean {
    return this.enabled();
  }

  // ── Caps ───────────────────────────────────────────────────────────────

  async caps(projectId: string): Promise<TriggerCaps> {
    const plan = await this.limits.planForProject(projectId).catch(() => null);
    return plan && !plan.freeTier ? TRIGGER_CAPS.paid : TRIGGER_CAPS.free;
  }

  /** Events counted against the project's per-minute cap this minute; `add` counts more. Redis first, this process otherwise. */
  private async rateCount(projectId: string, add: number): Promise<number> {
    const minute = Math.floor(Date.now() / 60_000);
    const client = this.redis?.getDurableClient?.();
    if (client) {
      try {
        const key = `fn:evt:rate:${projectId}:${minute}`;
        const n = add > 0 ? await client.incrby(key, add) : Number((await client.get(key)) ?? 0);
        if (add > 0 && n === add) await client.expire(key, 120);
        return n;
      } catch {
        /* this process's count below */
      }
    }
    const hit = this.localRate.get(projectId);
    const n = (hit && hit.minute === minute ? hit.n : 0) + add;
    this.localRate.set(projectId, { minute, n });
    if (this.localRate.size > 10_000) for (const [k, v] of this.localRate) if (v.minute < minute) this.localRate.delete(k);
    return n;
  }

  /** Events of the project waiting or running; cached for 5 s (a cap, not an exact figure). */
  private async pendingCount(projectId: string, fresh = false): Promise<number> {
    const hit = this.pendingCache.get(projectId);
    if (!fresh && hit && Date.now() - hit.at < 5_000) return hit.n;
    const n = await this.prisma.edgeFunctionEvent.count({ where: { projectId, status: { in: [EVENT_STATUS.PENDING, EVENT_STATUS.RUNNING] } } });
    this.pendingCache.set(projectId, { at: Date.now(), n });
    if (this.pendingCache.size > 5000) this.pendingCache.clear();
    return n;
  }

  private bumpPending(projectId: string, n: number): void {
    const hit = this.pendingCache.get(projectId);
    if (hit) hit.n += n;
  }

  /** Room for `n` more events of this project now (rate and waiting caps), and counts them when there is. */
  async admitEvents(projectId: string, n: number): Promise<{ ok: boolean; reason?: string }> {
    const caps = await this.caps(projectId);
    if ((await this.pendingCount(projectId)) + n > caps.pendingEvents) return { ok: false, reason: `more than ${caps.pendingEvents} events are waiting` };
    const used = await this.rateCount(projectId, n);
    if (used > caps.eventsPerMinute) return { ok: false, reason: `more than ${caps.eventsPerMinute} events a minute` };
    this.bumpPending(projectId, n);
    return { ok: true };
  }

  // ── Enqueue ────────────────────────────────────────────────────────────

  /** A storage or auth event for one trigger. Dropped (and logged) past the project's caps; never throws. */
  async enqueueTriggerEvent(t: { id: string; projectId: string; functionId: string; maxAttempts: number }, eventType: string, data: unknown): Promise<string | null> {
    try {
      if (!this.enabled()) return null;
      const admit = await this.admitEvents(t.projectId, 1);
      if (!admit.ok) {
        this.logger.warn(`Event ${eventType} of trigger ${t.id} dropped: ${admit.reason}`);
        return null;
      }
      const id = randomUUID();
      await this.prisma.edgeFunctionEvent.create({
        data: { id, projectId: t.projectId, functionId: t.functionId, triggerId: t.id, eventType, payload: { data, occurredAt: new Date().toISOString() } as any, maxAttempts: t.maxAttempts },
      });
      this.stampLastEvent([t.id]);
      return id;
    } catch (err) {
      this.logger.warn(`Event ${eventType} of trigger ${t.id} not stored: ${(err as Error)?.message ?? err}`);
      return null;
    }
  }

  /** `Prefer: respond-async`: stores the call; 429 past the project's caps. */
  async enqueueAsync(a: { projectId: string; functionId: string; request: AsyncRequest }): Promise<{ id: string }> {
    const admit = await this.admitEvents(a.projectId, 1);
    if (!admit.ok) throw new RelayError(429, 'rate_limited', `This project has too many queued calls (${admit.reason}); try again shortly.`, 10);
    const id = randomUUID();
    await this.prisma.edgeFunctionEvent.create({
      data: { id, projectId: a.projectId, functionId: a.functionId, triggerId: null, eventType: ASYNC_EVENT_TYPE, payload: { request: a.request } as any, maxAttempts: DEFAULT_MAX_ATTEMPTS },
    });
    return { id };
  }

  async asyncStatus(projectId: string, id: string): Promise<AsyncStatusView | null> {
    const r = await this.prisma.edgeFunctionEvent.findFirst({ where: { id, projectId, eventType: ASYNC_EVENT_TYPE } });
    if (!r) return null;
    const fn = await this.prisma.edgeFunction.findFirst({ where: { id: r.functionId, projectId }, select: { authMode: true } });
    const v = eventView(r);
    return {
      id: v.id,
      status: v.status === EVENT_STATUS.RUNNING ? 'running' : v.status === EVENT_STATUS.PENDING ? (r.attempts > 0 ? 'retrying' : 'queued') : v.status === EVENT_STATUS.DEAD ? 'failed' : 'succeeded',
      attempts: v.attempts,
      maxAttempts: v.maxAttempts,
      lastHttpStatus: v.lastHttpStatus,
      lastError: v.lastError,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
      nextAttemptAt: v.nextAttemptAt,
      deliveredAt: v.deliveredAt,
      authMode: fn?.authMode ?? 'key',
    };
  }

  // ── Control plane reads and "run again" (access is checked by FunctionTriggersService) ──────────────

  async list(projectId: string, functionId: string, q: { status?: string; triggerId?: string; limit?: number; before?: string }): Promise<EventView[]> {
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
    const where: any = { projectId, functionId };
    if (q.status) where.status = q.status === 'failed' ? EVENT_STATUS.DEAD : q.status;
    if (q.triggerId) where.triggerId = q.triggerId;
    if (q.before && !Number.isNaN(Date.parse(q.before))) where.createdAt = { lt: new Date(q.before) };
    const rows = await this.prisma.edgeFunctionEvent.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit });
    return rows.map(eventView);
  }

  async get(projectId: string, functionId: string, id: string): Promise<EventView | null> {
    const r = await this.prisma.edgeFunctionEvent.findFirst({ where: { id, projectId, functionId } });
    return r ? eventView(r) : null;
  }

  /** Runs dead or delivered events again from the first attempt: one by id, or every dead one (MAX_RETRY_BATCH at most). */
  async retry(projectId: string, functionId: string, ids: string[] | 'dead'): Promise<number> {
    const where: any = { projectId, functionId, status: { in: [EVENT_STATUS.DEAD, EVENT_STATUS.DELIVERED] } };
    if (ids === 'dead') {
      where.status = EVENT_STATUS.DEAD;
      const pick = await this.prisma.edgeFunctionEvent.findMany({ where, select: { id: true }, orderBy: { createdAt: 'asc' }, take: MAX_RETRY_BATCH });
      where.id = { in: pick.map((p: { id: string }) => p.id) };
    } else where.id = { in: ids.slice(0, MAX_RETRY_BATCH) };
    const out = await this.prisma.edgeFunctionEvent.updateMany({
      where,
      data: { status: EVENT_STATUS.PENDING, attempts: 0, nextAttemptAt: new Date(), leaseUntil: null, leaseOwner: null, lastError: null, deliveredAt: null },
    });
    if (out.count) this.bumpPending(projectId, out.count);
    return out.count;
  }

  /** Forgets every waiting event of one trigger (the trigger was removed). */
  async dropTriggerEvents(triggerId: string): Promise<void> {
    await this.prisma.edgeFunctionEvent.deleteMany({ where: { triggerId, status: { in: [EVENT_STATUS.PENDING, EVENT_STATUS.DEAD] } } }).catch(() => undefined);
  }

  /** Breaker state of a function, as the leader last wrote it (best effort; null when closed or unknown). */
  async breakerOf(functionId: string): Promise<{ openUntil: string; failures: number } | null> {
    const local = this.breakers.get(functionId);
    if (local && local.openUntil > Date.now()) return { openUntil: new Date(local.openUntil).toISOString(), failures: local.failures };
    try {
      const raw = await this.redis?.getDurableClient?.().get(`fn:evt:breaker:${functionId}`);
      if (!raw) return null;
      const b = JSON.parse(raw) as { openUntil: number; failures: number };
      return b.openUntil > Date.now() ? { openUntil: new Date(b.openUntil).toISOString(), failures: b.failures } : null;
    } catch {
      return null;
    }
  }

  // ── The tick ───────────────────────────────────────────────────────────

  /** Every second on the scheduler leader: move outbox rows, start due deliveries, now and then clean up. */
  @Cron('* * * * * *')
  async tick(now = Date.now()): Promise<void> {
    if (this.ticking || this.stopping || !this.enabled()) return;
    if (await this.gates.platformOpen()) return;
    this.ticking = true;
    try {
      const moved = await this.pump(now).catch((err) => { this.logger.warn(`Outbox poll failed: ${(err as Error)?.message ?? err}`); return 0; });
      // Events the pump just created carry the database's clock, later than this tick's `now`: with the old cutoff they
      // waited for the next tick (a second). A fresh cutoff delivers them in this one.
      await this.deliverDue(new Date(moved > 0 ? Math.max(now, Date.now()) : now)).catch((err) => this.logger.warn(`Event delivery round failed: ${(err as Error)?.message ?? err}`));
      if (now - this.lastCleanup > 3_600_000) {
        this.lastCleanup = now;
        await this.cleanup(new Date(now)).catch(() => undefined);
      }
    } finally {
      this.ticking = false;
    }
  }

  // ── Pump: project outbox -> edge_function_events ───────────────────────

  /** Database triggers that are switched on (active, paused by the backlog cap, or waiting for a reinstall), by project; cached for 10 s. */
  async dbTriggers(now = Date.now()): Promise<Map<string, DbTriggerRow[]>> {
    if (this.dbTriggerCache && now - this.dbTriggerCache.at < TRIGGER_CACHE_MS) return this.dbTriggerCache.byProject;
    const rows = (await this.prisma.edgeFunctionTrigger.findMany({
      where: { source: 'database', enabled: true, state: { in: [TRIGGER_STATE.ACTIVE, TRIGGER_STATE.PAUSED, TRIGGER_STATE.ERROR] } },
      select: { id: true, projectId: true, functionId: true, schemaName: true, tableName: true, events: true, enabled: true, state: true, stateReason: true, maxAttempts: true, keyColumns: true },
    })) as DbTriggerRow[];
    const byProject = new Map<string, DbTriggerRow[]>();
    for (const r of rows) byProject.set(r.projectId, [...(byProject.get(r.projectId) ?? []), r]);
    this.dbTriggerCache = { at: now, byProject };
    return byProject;
  }

  /** Forget cached trigger rows (a trigger changed on this process). */
  invalidate(): void {
    this.dbTriggerCache = null;
  }

  async pump(now = Date.now()): Promise<number> {
    if (!this.runner) return 0;
    const byProject = await this.dbTriggers(now);
    const due = [...byProject.keys()]
      .filter((p) => (this.nextPoll.get(p) ?? 0) <= now)
      .sort((a, b) => (this.nextPoll.get(a) ?? 0) - (this.nextPoll.get(b) ?? 0))
      .slice(0, PUMP_PROJECTS_PER_TICK);
    for (const p of this.nextPoll.keys()) if (!byProject.has(p)) this.nextPoll.delete(p);
    let moved = 0;
    await mapLimit(due, 4, async (p) => {
      moved += await this.pumpProject(p, byProject.get(p)!, now);
    });
    return moved;
  }

  /** Moves up to one batch of one project's outbox rows; returns how many became events. */
  async pumpProject(projectId: string, triggers: DbTriggerRow[], now = Date.now()): Promise<number> {
    const caps = await this.caps(projectId);
    const room = caps.pendingEvents - (await this.pendingCount(projectId));
    const rateLeft = caps.eventsPerMinute - (await this.rateCount(projectId, 0));
    const batch = Math.min(PUMP_BATCH, room, rateLeft);
    if (batch <= 0) {
      // Rows wait in the project's outbox (the writes still succeed); the backlog cap below protects its disk.
      this.nextPoll.set(projectId, now + 5_000);
      await this.checkBacklog(projectId, triggers, now, true);
      return 0;
    }
    let claimed = 0;
    let events: any[] = [];
    let dropped = 0;
    try {
      await this.runner!.runAsOwner(projectId, async (c) => {
        await c.query('BEGIN');
        try {
          await c.query(`SET LOCAL statement_timeout = '10s'`);
          // Claim and delete in one statement, every column bounded in the project database; the copy below and the
          // COMMIT decide (a failed copy rolls the delete back, a lost COMMIT leaves duplicates the key absorbs).
          const { rows } = await c.query(CLAIM_OUTBOX_SQL, [batch, OUTBOX_ROW_KEY_MAX_BYTES]);
          claimed = rows.length;
          const out = outboxEvents(projectId, rows, triggers, () => randomUUID());
          events = out.events;
          dropped = out.dropped;
          if (events.length) await this.prisma.edgeFunctionEvent.createMany({ data: events, skipDuplicates: true });
          await c.query('COMMIT');
        } catch (err) {
          await c.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      });
    } catch (err: any) {
      this.nextPoll.set(projectId, now + 15_000);
      if (err?.code === '42P01' || err?.code === '3F000') await this.reinstall(projectId, triggers);
      else this.logger.warn(`Outbox of project ${projectId} not read: ${err?.message ?? err}`);
      return 0;
    }
    if (dropped) this.logger.warn(`Project ${projectId}: ${dropped} outbox row(s) dropped (oversized or malformed)`);
    if (events.length) {
      await this.rateCount(projectId, events.length);
      this.bumpPending(projectId, events.length);
      this.stampLastEvent([...new Set(events.map((e) => e.triggerId as string))]);
    }
    this.nextPoll.set(projectId, claimed >= batch ? now : now + (claimed ? 500 : PUMP_IDLE_MS));
    await this.checkBacklog(projectId, triggers, now, claimed >= batch);
    return events.length;
  }

  /**
   * Backlog cap: when a full batch was read (or nothing could be moved), at most once a minute, count the outbox up to
   * OUTBOX_MAX_ROWS. Past it the project's database triggers pause (state paused, reason backlog) so the outbox stops
   * growing; under half of it they resume.
   */
  private async checkBacklog(projectId: string, triggers: DbTriggerRow[], now: number, full: boolean): Promise<void> {
    const paused = triggers.filter((t) => t.state === TRIGGER_STATE.PAUSED && t.stateReason === 'backlog');
    if (!full && !paused.length) return;
    if (now - (this.lastBacklogCheck.get(projectId) ?? 0) < 60_000) return;
    this.lastBacklogCheck.set(projectId, now);
    try {
      const n = await outboxBacklog(this.runner!, projectId, OUTBOX_MAX_ROWS);
      if (n > OUTBOX_MAX_ROWS) {
        const ids = triggers.filter((t) => t.enabled && t.state !== TRIGGER_STATE.PAUSED).map((t) => t.id);
        if (!ids.length) return;
        await setDbTriggersPaused(this.runner!, projectId, ids, true);
        await this.prisma.edgeFunctionTrigger.updateMany({ where: { id: { in: ids } }, data: { state: TRIGGER_STATE.PAUSED, stateReason: 'backlog' } });
        this.logger.warn(`Project ${projectId}: outbox holds more than ${OUTBOX_MAX_ROWS} rows; ${ids.length} database trigger(s) paused`);
        this.invalidate();
      } else if (n < OUTBOX_MAX_ROWS / 2 && paused.length) {
        const ids = paused.filter((t) => t.enabled).map((t) => t.id);
        await setDbTriggersPaused(this.runner!, projectId, ids, false);
        await this.prisma.edgeFunctionTrigger.updateMany({ where: { id: { in: ids }, stateReason: 'backlog' }, data: { state: TRIGGER_STATE.ACTIVE, stateReason: null } });
        this.invalidate();
      }
    } catch (err) {
      this.logger.warn(`Outbox backlog of project ${projectId} not checked: ${(err as Error)?.message ?? err}`);
    }
  }

  /** The outbox disappeared (dropped by hand, database restored): install it again, at most once per poll back-off. */
  private async reinstall(projectId: string, triggers: DbTriggerRow[]): Promise<void> {
    for (const t of triggers.filter((x) => x.enabled && x.schemaName && x.tableName)) {
      try {
        await installDbTrigger(this.runner!, projectId, { id: t.id, schemaName: t.schemaName!, tableName: t.tableName!, events: t.events }, t.keyColumns, false);
        await this.prisma.edgeFunctionTrigger.update({ where: { id: t.id }, data: { state: TRIGGER_STATE.ACTIVE, stateReason: null, installedAt: new Date() } });
      } catch (err) {
        await this.prisma.edgeFunctionTrigger
          .update({ where: { id: t.id }, data: { state: TRIGGER_STATE.ERROR, stateReason: String((err as Error)?.message ?? err).slice(0, 500) } })
          .catch(() => undefined);
      }
    }
    this.invalidate();
  }

  /** lastEventAt of triggers, at most every 30 s per trigger. */
  private stampLastEvent(ids: string[]): void {
    const now = Date.now();
    const due = ids.filter((id) => now - (this.lastEventStamp.get(id) ?? 0) > 30_000);
    if (!due.length) return;
    for (const id of due) this.lastEventStamp.set(id, now);
    if (this.lastEventStamp.size > 10_000) this.lastEventStamp.clear();
    void this.prisma.edgeFunctionTrigger.updateMany({ where: { id: { in: due } }, data: { lastEventAt: new Date(now) } }).catch(() => undefined);
  }

  // ── Delivery ───────────────────────────────────────────────────────────

  /**
   * Claims due events: per project the oldest DELIVERY_PER_PROJECT_INFLIGHT (projects already at that many in flight on
   * this process are left out), oldest first across projects, `limit` in all. The due condition is checked again on the
   * locked row, so an event another process claimed a moment earlier is never taken twice.
   */
  async claim(limit: number, excluded: string[], now: Date): Promise<ClaimedEvent[]> {
    if (limit <= 0) return [];
    const leaseUntil = new Date(now.getTime() + LEASE_MS);
    return (await this.prisma.$queryRawUnsafe(
      `WITH cand AS (
         SELECT "id" FROM (
           SELECT "id", "next_attempt_at", row_number() OVER (PARTITION BY "project_id" ORDER BY "next_attempt_at", "id") AS "rn"
             FROM "edge_function_events"
            WHERE (("status" = 'pending' AND "next_attempt_at" <= $1) OR ("status" = 'running' AND "lease_until" < $1))
              AND NOT ("project_id" = ANY ($3::text[]))
         ) AS "d"
         WHERE "rn" <= $4
         ORDER BY "next_attempt_at", "id"
         LIMIT $2
       ), "locked" AS (
         SELECT e."id" FROM "edge_function_events" e JOIN cand ON cand."id" = e."id"
          WHERE ((e."status" = 'pending' AND e."next_attempt_at" <= $1) OR (e."status" = 'running' AND e."lease_until" < $1))
          FOR UPDATE OF e SKIP LOCKED
       )
       UPDATE "edge_function_events" AS u
          SET "status" = 'running', "attempts" = u."attempts" + 1, "lease_until" = $5, "lease_owner" = $6, "updated_at" = $1
         FROM "locked" WHERE u."id" = "locked"."id"
       RETURNING u."id", u."project_id" AS "projectId", u."function_id" AS "functionId", u."trigger_id" AS "triggerId",
                 u."event_type" AS "eventType", u."payload", u."attempts", u."max_attempts" AS "maxAttempts", u."created_at" AS "createdAt"`,
      now,
      limit,
      excluded,
      DELIVERY_PER_PROJECT_INFLIGHT,
      leaseUntil,
      this.me,
    )) as ClaimedEvent[];
  }

  /** Starts the due deliveries this process has room for; returns how many it started. */
  async deliverDue(now = new Date()): Promise<number> {
    const free = DELIVERY_MAX_INFLIGHT - this.inflight;
    if (free <= 0) return 0;
    const excluded = [...this.perProject].filter(([, n]) => n >= DELIVERY_PER_PROJECT_INFLIGHT).map(([p]) => p);
    const claimed = await this.claim(free, excluded, now);
    let started = 0;
    for (const ev of claimed) {
      const b = this.breakers.get(ev.functionId);
      if (b && b.openUntil > now.getTime()) {
        await this.settle(ev, { outcome: 'busy', httpStatus: null, error: 'The function failed too often in a row; deliveries resume after a pause.' }, new Date(b.openUntil));
        continue;
      }
      started++;
      this.inflight++;
      this.perProject.set(ev.projectId, (this.perProject.get(ev.projectId) ?? 0) + 1);
      const p: Promise<void> = this.deliver(ev).finally(() => {
        this.inflight = Math.max(0, this.inflight - 1);
        const n = (this.perProject.get(ev.projectId) ?? 1) - 1;
        if (n <= 0) this.perProject.delete(ev.projectId);
        else this.perProject.set(ev.projectId, n);
        this.running.delete(p);
      });
      this.running.add(p);
    }
    return started;
  }

  /** One delivery attempt and its result. Never throws. */
  async deliver(ev: ClaimedEvent): Promise<void> {
    let out: EventOutcome;
    try {
      if (ev.eventType === ASYNC_EVENT_TYPE) {
        const r = (ev.payload?.request ?? {}) as AsyncRequest;
        out = await this.gateway.invokeEvent({
          projectId: ev.projectId,
          functionId: ev.functionId,
          eventId: ev.id,
          eventType: ev.eventType,
          attempt: ev.attempts,
          trigger: 'async',
          method: typeof r.method === 'string' ? r.method : 'POST',
          subpath: typeof r.subpath === 'string' ? r.subpath : '',
          search: typeof r.search === 'string' ? r.search : '',
          headers: r.headers && typeof r.headers === 'object' ? r.headers : {},
          body: typeof r.body === 'string' ? Buffer.from(r.body, 'base64') : null,
          auth: r.auth,
        });
      } else {
        const data = ev.payload?.data ?? {};
        out = await this.gateway.invokeEvent({
          projectId: ev.projectId,
          functionId: ev.functionId,
          eventId: ev.id,
          eventType: ev.eventType,
          attempt: ev.attempts,
          trigger: 'event',
          method: 'POST',
          subpath: '',
          search: '',
          headers: { 'content-type': 'application/json', ...(data?.table ? { 'x-bf-event-table': `${data.schema}.${data.table}` } : {}) },
          body: eventEnvelope(ev, ev.attempts),
        });
      }
    } catch (err) {
      out = { outcome: 'retry', httpStatus: null, error: String((err as Error)?.message ?? err).slice(0, 300) };
    }
    this.recordBreaker(ev.functionId, out);
    await this.settle(ev, out).catch((err) => this.logger.warn(`Result of event ${ev.id} not saved: ${(err as Error)?.message ?? err}`));
  }

  /** Writes the result while this process still holds the lease (a late result after a lease ran out is dropped). */
  async settle(ev: ClaimedEvent, out: EventOutcome, busyUntil?: Date): Promise<void> {
    const now = new Date();
    const common = { leaseUntil: null, leaseOwner: null, lastHttpStatus: out.httpStatus, lastError: out.error ? out.error.slice(0, 500) : null, ...(out.invocationId ? { lastInvocationId: out.invocationId } : {}) };
    let data: any;
    if (out.outcome === 'delivered') data = { ...common, lastError: null, status: EVENT_STATUS.DELIVERED, deliveredAt: now, ...this.scrubbed(ev) };
    else if (out.outcome === 'busy') data = { ...common, status: EVENT_STATUS.PENDING, attempts: { decrement: 1 }, nextAttemptAt: busyUntil ?? new Date(now.getTime() + 2_000) };
    else if (out.outcome === 'retry' && ev.attempts < ev.maxAttempts) data = { ...common, status: EVENT_STATUS.PENDING, nextAttemptAt: new Date(now.getTime() + backoffMs(ev.attempts)) };
    else data = { ...common, status: EVENT_STATUS.DEAD, ...this.scrubbed(ev) };
    await this.prisma.edgeFunctionEvent.updateMany({ where: { id: ev.id, leaseOwner: this.me, status: EVENT_STATUS.RUNNING }, data });
    if (data.status === EVENT_STATUS.DELIVERED || data.status === EVENT_STATUS.DEAD) this.bumpPending(ev.projectId, -1);
  }

  /** A finished asynchronous call keeps no user token. */
  private scrubbed(ev: ClaimedEvent): { payload?: any } {
    const auth = ev.payload?.request?.auth;
    if (ev.eventType !== ASYNC_EVENT_TYPE || !auth?.tokenEnc) return {};
    return { payload: { ...ev.payload, request: { ...ev.payload.request, auth: { ...auth, tokenEnc: null } } } };
  }

  /** Counts failed attempts in a row per function; opens the breaker at BREAKER_FAILURES, doubling the pause each time. */
  recordBreaker(functionId: string, out: EventOutcome, now = Date.now()): void {
    if (out.outcome === 'busy') return;
    const b = this.breakers.get(functionId) ?? { failures: 0, openUntil: 0, cooldownMs: 0 };
    if (out.outcome === 'delivered' || out.outcome === 'fail') {
      if (b.failures || b.openUntil) {
        this.breakers.delete(functionId);
        void this.redis?.getDurableClient?.().del(`fn:evt:breaker:${functionId}`).catch(() => undefined);
      }
      return;
    }
    b.failures++;
    if (b.failures >= BREAKER_FAILURES && b.openUntil <= now) {
      b.cooldownMs = Math.min(BREAKER_MAX_MS, b.cooldownMs ? b.cooldownMs * 2 : BREAKER_BASE_MS);
      b.openUntil = now + b.cooldownMs;
      // Half-open after the pause: one more failure opens it again at once.
      b.failures = BREAKER_FAILURES - 1;
      this.logger.warn(`Function ${functionId}: deliveries paused for ${Math.round(b.cooldownMs / 1000)} s after repeated failures`);
      void this.redis
        ?.getDurableClient?.()
        .set(`fn:evt:breaker:${functionId}`, JSON.stringify({ openUntil: b.openUntil, failures: BREAKER_FAILURES }), 'PX', b.cooldownMs)
        .catch(() => undefined);
    }
    this.breakers.set(functionId, b);
    if (this.breakers.size > 10_000) for (const [k, v] of this.breakers) if (v.openUntil < now && v.failures === 0) this.breakers.delete(k);
  }

  /** Delivered events older than 3 days and dead ones older than 14 days go, 5,000 at a time. */
  async cleanup(now = new Date()): Promise<number> {
    let removed = 0;
    for (const [status, ms] of [
      [EVENT_STATUS.DELIVERED, DELIVERED_RETENTION_MS],
      [EVENT_STATUS.DEAD, DEAD_RETENTION_MS],
    ] as const) {
      const before = new Date(now.getTime() - ms);
      removed += Number(
        await this.prisma.$executeRawUnsafe(
          `DELETE FROM "edge_function_events" WHERE "id" IN (SELECT "id" FROM "edge_function_events" WHERE "status" = $1 AND "updated_at" < $2 LIMIT 5000)`,
          status,
          before,
        ),
      );
    }
    return removed;
  }

  /** Deliveries in flight on this process (tests, root console). */
  inflightCount(): number {
    return this.inflight;
  }

  /** Stops claiming; deliveries already running finish within the drain budget (their gateway calls are waited for too). */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    const deadline = Date.now() + 20_000;
    while (this.running.size && Date.now() < deadline) await Promise.race([Promise.allSettled([...this.running]), new Promise((r) => setTimeout(r, 500))]);
  }
}
