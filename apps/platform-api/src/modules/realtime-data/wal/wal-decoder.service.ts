import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { hostname } from 'os';
import { randomBytes } from 'crypto';
import { Pool } from 'pg';
import { platformPgSsl } from '../../../common/pg/pg-ssl';
import { PrismaService } from '../../../prisma/prisma.service';
import { EntitlementService } from '../../entitlement/entitlement.service';
import { EntitlementKey } from '../../entitlement/entitlement-key';
import { RedisService } from '../../redis/redis.service';
import { RealtimeFanoutService } from '../realtime-fanout.service';
import { RealtimeDataService } from '../realtime-data.service';
import type { RealtimeKind } from '../realtime-data.types';
import type { ChangeSink } from './change-sink';
import { parsersForProject, type TypeParsers } from './pg-value-codec';
import { RealtimeSink } from './realtime-sink';
import type { ReplicationTarget } from './replication-connection';
import { dropWalSlot, type AdminTarget } from './wal-admin';
import { WalGatesService } from './wal-gates.service';
import { WalPublicationService } from './wal-publication.service';
import { WalSourceService } from './wal-source.service';
import { WalStream } from './wal-stream';
import {
  walHoldKey,
  walSlotName,
  WAL_DECODER_LEASE_KEY,
  WAL_LIVE_RENEW_MS,
  WAL_PUBLICATION,
  WAL_PUBLICATION_INSERT_ONLY,
} from './wal.constants';

/** Lease: taken if free, extended if ours (same script as the cron leader). */
const ACQUIRE_OR_RENEW = `
local v = redis.call('GET', KEYS[1])
if not v then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
if v == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
return 0`;

const RELEASE_IF_OWNED = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

const LEASE_TTL_MS = 20_000;
/** Publication membership is re-checked this often while a stream runs. */
const RECONCILE_MS = 60_000;
/** A failed stream waits this long before the next attempt, doubling up to 5 minutes. */
const RETRY_BASE_MS = 10_000;
const RETRY_MAX_MS = 5 * 60_000;

interface Running {
  stream: WalStream;
  dbName: string;
  temporary: boolean;
  parsers: TypeParsers;
  fillPool?: Pool;
}

export interface WalStreamStatus {
  projectId: string;
  slot: string;
  state: string;
  temporary: boolean;
  startedAt: string | null;
  ackedLsn: string;
  lastError: string | null;
  lastGap: { at: string; reason: string } | null;
}

/**
 * Runs the streams from the database log (plan 2.4, 2.8): one process holds every stream through the
 * Redis lease `basefyio:wal-decoder`; each switched-on project with all four gates open gets one slot
 * and one replication connection, up to REALTIME_WAL_MAX_STREAMS.
 *
 * REALTIME_WAL_MODE=off: onApplicationBootstrap returns at once, no timer, no connection, no Redis call.
 * `worker` mode runs only in the separate wal-worker process (Stage 6), never in an API process.
 */
@Injectable()
export class WalDecoderService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WalDecoderService.name);
  private readonly holder = `${hostname()}-${randomBytes(4).toString('hex')}`;
  private readonly running = new Map<string, Running>();
  private readonly retryAt = new Map<string, { at: number; delay: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private leader = false;
  private overCapLogged = new Set<string>();
  private slotKind: { temporary: boolean; at: number } | null = null;
  private readonly reconciledAt = new Map<string, number>();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly gates: WalGatesService,
    private readonly source: WalSourceService,
    private readonly fanout: RealtimeFanoutService,
    private readonly realtime: RealtimeDataService,
    private readonly entitlement: EntitlementService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly publications?: WalPublicationService,
  ) {}

  /** This process may run streams: inline mode, or worker mode inside the wal-worker entry. */
  runsHere(): boolean {
    if (this.gates.mode === 'inline') return true;
    return this.gates.mode === 'worker' && process.env.BASEFYIO_WAL_WORKER === '1';
  }

  onApplicationBootstrap(): void {
    if (!this.gates.modeOn() || !this.runsHere()) return;
    this.logger.log(`realtime from the database log: mode ${this.gates.mode}, at most ${this.maxStreams()} streams`);
    this.timer = setInterval(() => void this.tick(), WAL_LIVE_RENEW_MS);
    this.timer.unref?.();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.stopAll('shutdown', false);
    if (this.leader) await this.releaseLease();
  }

  maxStreams(): number {
    return Number(this.config.get<number>('realtimeWal.maxStreams') ?? 4);
  }

  adminTarget(): AdminTarget {
    return {
      host: this.config.get<string>('database.host')!,
      port: Number(this.config.get<number>('database.port')),
      user: this.config.get<string>('database.user')!,
      password: this.config.get<string>('database.password')!,
      ssl: platformPgSsl(this.config.get<string>('database.host')),
    };
  }

  status(): WalStreamStatus[] {
    return [...this.running.entries()].map(([projectId, r]) => ({
      projectId,
      slot: walSlotName(projectId),
      state: r.stream.state,
      temporary: r.temporary,
      startedAt: r.stream.startedAt?.toISOString() ?? null,
      ackedLsn: r.stream.ackedLsn.toString(16),
      lastError: r.stream.lastError,
      lastGap: r.stream.lastGap ? { at: r.stream.lastGap.at.toISOString(), reason: r.stream.lastGap.reason } : null,
    }));
  }

  isLeader(): boolean {
    return this.leader;
  }

  // ── Lease ────────────────────────────────────────────────

  private async takeLease(): Promise<boolean> {
    if (!this.redis?.isReady()) return false;
    try {
      const r = await this.redis.getClient().eval(ACQUIRE_OR_RENEW, 1, WAL_DECODER_LEASE_KEY, this.holder, String(LEASE_TTL_MS));
      return Number(r) === 1;
    } catch (err: any) {
      this.logger.debug(`lease failed: ${err?.message}`);
      return false;
    }
  }

  private async releaseLease(): Promise<void> {
    try {
      await this.redis?.getClient().eval(RELEASE_IF_OWNED, 1, WAL_DECODER_LEASE_KEY, this.holder);
    } catch {
      /* it expires on its own */
    }
    this.leader = false;
  }

  // ── Reconcile ────────────────────────────────────────────

  /** One pass: hold the lease, renew live keys, start what should run, stop what should not. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const leader = await this.takeLease();
      if (!leader) {
        // Redis unreachable or another process holds it: run nothing (correctness does not rest on the lease,
        // a second reader would fail on the active slot, but there is no reason to try).
        if (this.leader || this.running.size) await this.stopAll('lease_lost', false);
        this.leader = false;
        return;
      }
      this.leader = true;

      const blocked = await this.gates.platformBlockedBy();
      if (blocked) {
        if (this.running.size) await this.stopAll(`gate_${blocked}`, true);
        return;
      }

      const desired = await this.desiredProjects();
      for (const [projectId, r] of [...this.running]) {
        const done = r.stream.state === 'failed' || r.stream.state === 'stopped';
        if (!desired.has(projectId)) await this.stopProject(projectId, 'switched_off', true);
        else if (done) {
          await this.stopProject(projectId, r.stream.lastError ?? 'stopped', false);
          this.backoff(projectId);
        }
      }
      for (const [projectId, p] of desired) {
        if (this.running.has(projectId)) continue;
        const retry = this.retryAt.get(projectId);
        if (retry && Date.now() < retry.at) continue;
        await this.startProject(projectId, p.dbName, p.modules);
      }
      for (const [projectId, r] of this.running) {
        if (r.stream.state === 'live') await this.source.markLive(projectId, this.holder).catch(() => undefined);
      }
      await this.reconcileRunning();
    } catch (err: any) {
      this.logger.warn(`wal reconcile failed: ${err?.message ?? err}`);
    } finally {
      this.ticking = false;
    }
  }

  /** Projects with gates 3 and 4 open, ACTIVE, on the shared cluster, not held, within the cap. */
  private async desiredProjects(): Promise<Map<string, { dbName: string; modules: unknown }>> {
    const host = this.config.get<string>('database.host');
    const rows = await this.prisma.project.findMany({
      where: { status: 'ACTIVE', dbHost: host, modules: { path: ['realtime_wal'], equals: true } },
      select: { id: true, dbName: true, modules: true },
      orderBy: { createdAt: 'asc' },
    });
    const out = new Map<string, { dbName: string; modules: unknown }>();
    const cap = this.maxStreams();
    for (const row of rows) {
      if (!(await this.entitlement.can(row.id, EntitlementKey.REALTIME_WAL).catch(() => false))) continue;
      if (this.redis?.isReady() && (await this.redis.get(walHoldKey(row.id)).catch(() => null)) !== null) continue;
      if (out.size >= cap) {
        if (!this.overCapLogged.has(row.id)) {
          this.overCapLogged.add(row.id);
          this.logger.warn(`project ${row.id} asks for a database stream but the cap of ${cap} streams is reached`);
        }
        continue;
      }
      out.set(row.id, { dbName: row.dbName, modules: row.modules });
    }
    return out;
  }

  /** Slot kind (plan 2.2): without a server-side cap only temporary slots are used. Cached 5 min. */
  async useTemporarySlots(): Promise<boolean> {
    if (this.slotKind && Date.now() - this.slotKind.at < 5 * 60_000) return this.slotKind.temporary;
    let temporary = true;
    try {
      const rows = await this.prisma.$queryRawUnsafe<{ max_slot_wal_keep_size: string }[]>('SHOW max_slot_wal_keep_size');
      const v = String(rows[0]?.max_slot_wal_keep_size ?? '-1').trim();
      temporary = v === '-1' || v === '';
    } catch (err: any) {
      this.logger.warn(`could not read max_slot_wal_keep_size, using temporary slots: ${err?.message}`);
    }
    this.slotKind = { temporary, at: Date.now() };
    return temporary;
  }

  /** Publications the stream reads, reconciled with the bindings first (plan 2.3). */
  protected async publicationsFor(projectId: string, dbName: string): Promise<string[]> {
    if (this.publications) {
      await this.publications.reconcile(projectId, dbName);
      this.reconciledAt.set(projectId, Date.now());
    }
    return [WAL_PUBLICATION, WAL_PUBLICATION_INSERT_ONLY];
  }

  /** Every 60 s per running stream: a table that lost its key moves to the insert-only publication (R1). */
  private async reconcileRunning(): Promise<void> {
    if (!this.publications) return;
    for (const [projectId, r] of this.running) {
      if (r.stream.state !== 'live') continue;
      if (Date.now() - (this.reconciledAt.get(projectId) ?? 0) < RECONCILE_MS) continue;
      this.reconciledAt.set(projectId, Date.now());
      await this.publications
        .reconcile(projectId, r.dbName)
        .catch((err) => this.logger.warn(`publication reconcile for ${projectId} failed: ${err?.message}`));
    }
  }

  protected sinksFor(projectId: string, parsers: TypeParsers, fill: RealtimeSinkFill | undefined): ChangeSink[] {
    return [
      new RealtimeSink({
        fanout: this.fanout,
        isEnabled: (pid, kind, entity) => this.realtime.isEnabled(pid, kind, entity),
        parsers: () => parsers,
        fillUnchanged: fill,
      }),
    ];
  }

  private async startProject(projectId: string, dbName: string, modules: unknown): Promise<void> {
    const slot = walSlotName(projectId);
    const temporary = await this.useTemporarySlots();
    const target: ReplicationTarget = { ...this.adminTarget(), database: dbName };
    const parsers = parsersForProject(modules);
    let fillPool: Pool | undefined;
    let stream: WalStream;
    try {
      fillPool = await this.fillPoolFor(projectId, dbName);
      const publications = await this.publicationsFor(projectId, dbName);
      stream = new WalStream({
        projectId,
        target,
        slot,
        publications,
        temporary,
        sinks: this.sinksFor(projectId, parsers, makeFill(fillPool, parsers)),
        logger: this.logger,
      });
      this.running.set(projectId, { stream, dbName, temporary, parsers, fillPool });
      stream.onEnd(() => void this.source.clearLive(projectId));
      await stream.start();
      this.retryAt.delete(projectId);
      await this.source.markLive(projectId, this.holder);
    } catch (err: any) {
      this.running.delete(projectId);
      await fillPool?.end().catch(() => undefined);
      const delay = this.backoff(projectId);
      this.logger.warn(`could not start the database stream of ${projectId}: ${err?.message ?? err}; next try in ${Math.round(delay / 1000)} s`);
    }
  }

  /**
   * The pool that reads back unchanged large values. It logs in as the project's own database role, never
   * as the platform superuser: the read compares the customer's key columns, and a customer can define the
   * types, operators, casts and domain checks that comparison runs (security tick 2026-12-16, HIGH-1).
   * search_path is pinned to pg_catalog so a database-level search_path cannot redirect anything either.
   */
  private async fillPoolFor(projectId: string, dbName: string): Promise<Pool> {
    const p = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      select: { dbHost: true, dbPort: true, dbUser: true, dbPassword: true },
    });
    if (!p?.dbUser) throw new Error('project database login not found');
    const pool = new Pool({
      host: p.dbHost,
      port: p.dbPort,
      user: p.dbUser,
      password: p.dbPassword,
      database: dbName,
      ssl: platformPgSsl(p.dbHost) as any,
      max: 1,
      idleTimeoutMillis: 30_000,
      statement_timeout: 2_000,
      options: PIN_SEARCH_PATH,
    } as any);
    pool.on('error', () => undefined);
    return pool;
  }

  private backoff(projectId: string): number {
    const prev = this.retryAt.get(projectId)?.delay ?? 0;
    const delay = Math.min(RETRY_MAX_MS, prev ? prev * 2 : RETRY_BASE_MS);
    this.retryAt.set(projectId, { at: Date.now() + delay, delay });
    return delay;
  }

  /**
   * Stop one stream. The live key goes first, so the API path publishes again at once. With
   * `dropSlot` a persistent slot is removed too (switch, gate or flag closed: plan 2.7).
   */
  async stopProject(projectId: string, reason: string, dropSlot: boolean): Promise<void> {
    const r = this.running.get(projectId);
    this.running.delete(projectId);
    await this.source.clearLive(projectId).catch(() => undefined);
    if (!r) return;
    await r.stream.stop().catch(() => undefined);
    await r.fillPool?.end().catch(() => undefined);
    if (dropSlot && !r.temporary) {
      await dropWalSlot(this.adminTarget(), walSlotName(projectId), r.dbName).catch((err) =>
        this.logger.warn(`could not drop slot of ${projectId}: ${err?.message}`),
      );
    }
    if (dropSlot && reason === 'switched_off') {
      // Switched off for good: the publications go too (plan 2.3); a later switch-on recreates them.
      await this.publications?.drop(r.dbName).catch((err) => this.logger.warn(`could not drop publications of ${projectId}: ${err?.message}`));
    }
    this.reconciledAt.delete(projectId);
    this.logger.log(`database stream of ${projectId} stopped (${reason})`);
  }

  async stopAll(reason: string, dropSlots: boolean): Promise<void> {
    for (const projectId of [...this.running.keys()]) await this.stopProject(projectId, reason, dropSlots);
  }
}

export type RealtimeSinkFill = (
  projectId: string,
  kind: RealtimeKind,
  entity: string,
  key: Record<string, unknown>,
  columns: string[],
) => Promise<Record<string, unknown> | null>;

/** Connection option for every session we open inside a customer database. */
export const PIN_SEARCH_PATH = '-c search_path=pg_catalog';

const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;

/**
 * Read back columns the log did not carry (unchanged large values), by key, as the project's own role
 * (see fillPoolFor). Defence in depth on top of that: the comparison names pg_catalog's equality operator
 * and casts each value to the column's exact type, so no operator from a customer schema is chosen.
 * A key type with no pg_catalog equality fails the read and the event keeps `partial` (fails closed).
 */
export function makeFill(pool: Pool, parsers: TypeParsers): RealtimeSinkFill {
  const columnTypes = new Map<string, Map<string, string>>();
  const typesOf = async (schema: string, entity: string): Promise<Map<string, string>> => {
    const k = `${schema}.${entity}`;
    const hit = columnTypes.get(k);
    if (hit) return hit;
    const r = await pool.query(
      `SELECT a.attname::text AS name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type
         FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = pg_catalog.to_regclass($1::text) AND a.attnum > 0 AND NOT a.attisdropped`,
      [`${quoteIdent(schema)}.${quoteIdent(entity)}`],
    );
    const m = new Map<string, string>(r.rows.map((x: { name: string; type: string }) => [x.name, x.type]));
    if (columnTypes.size > 500) columnTypes.clear();
    columnTypes.set(k, m);
    return m;
  };
  return async (_projectId, kind, entity, key, columns) => {
    const schema = kind === 'collection' ? 'nosql' : 'public';
    const keys = Object.keys(key);
    if (!keys.length || !columns.length) return null;
    const types = await typesOf(schema, entity);
    if (keys.some((k) => !types.has(k)) || columns.some((c) => !types.has(c))) return null;
    const where = keys
      .map((k, i) => `${quoteIdent(k)} OPERATOR(pg_catalog.=) CAST($${i + 1}::text AS ${types.get(k)})`)
      .join(' AND ');
    const r = await pool.query({
      text: `SELECT ${columns.map(quoteIdent).join(', ')} FROM ${quoteIdent(schema)}.${quoteIdent(entity)} WHERE ${where} LIMIT 1`,
      values: keys.map((k) => keyText(key[k])),
      types: parsers as any,
    });
    return (r.rows[0] as Record<string, unknown>) ?? null;
  };
}

/** A key value as the text form Postgres reads back with the column's input function. */
function keyText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return `\\x${v.toString('hex')}`;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
