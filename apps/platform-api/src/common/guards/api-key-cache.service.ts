import { createHash } from 'crypto';
import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import type Redis from 'ioredis';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../modules/redis/redis.service';
import { DB_LOAD_CONFIG, DbLoadConfig, readDbLoadConfig } from '../db/db-load.config';

/** The project fields the API-key guard decides on, and the Data API guard reads after it. */
export interface KeyProject {
  id: string;
  anonKey: string;
  serviceKey: string;
  serviceKeyLastUsedAt: Date | null;
  keycloakRealm: string;
  status: string;
  deactivatedAt?: Date | null;
  dataApiEnabled?: boolean | null;
  restExposedSchemas?: unknown;
  modules?: unknown;
}

/** What one API key resolves to: its project (null = unknown or revoked key) and, for a secret key, the key row. */
export interface KeyLookup {
  project: KeyProject | null;
  secretKey: { id: string; lastUsedAt: Date | null } | null;
}

export interface ApiKeyCacheStats {
  enabled: boolean;
  size: number;
  hits: number;
  negativeHits: number;
  misses: number;
  coalesced: number;
  invalidations: number;
  evictions: number;
}

interface Entry {
  value: KeyLookup;
  expiresAt: number;
}

/** Redis channel the replicas tell each other about invalidations on. */
export const API_KEY_CACHE_CHANNEL = 'basefyio:apikey-cache-invalidate';
const ALL = '*';

/** Prisma actions that change rows. */
const WRITES = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);

/** Writes the guard makes itself and patches into the cache instead (see `noteKeyUse`). */
const BOOKKEEPING_FIELDS: Record<string, string> = { Project: 'serviceKeyLastUsedAt', ProjectSecretKey: 'lastUsedAt' };

/**
 * A short-lived, per-replica cache of "which project does this API key open".
 *
 * Before it, every keyed request ran `SELECT … FROM projects WHERE anon_key = $1
 * OR service_key = $1` (13.5 million calls by 2026-12-07, the second largest
 * cost on the platform database) and the Data API guard read the same row again.
 *
 * Correctness rules:
 *  - **TTL at most 5 s** (API_KEY_CACHE_TTL_MS, clamped). An entry carries the
 *    project's status, so a deactivation (the 423 hold), a pause, a deletion or
 *    a key rotation made on another replica takes effect within 5 s even if
 *    nothing else reaches this one.
 *  - **Explicit invalidation**: every Prisma write to `Project` or
 *    `ProjectSecretKey` in this process drops the affected entries (by project
 *    id; everything when the write is not by id), and is published on Redis so
 *    the other replicas drop theirs too (API_KEY_CACHE_BROADCAST). In practice a
 *    status change or rotation is seen everywhere within milliseconds; the TTL
 *    is the bound when Redis is unavailable.
 *  - **No stale refill**: a lookup that started before an invalidation does not
 *    store its (possibly old) result.
 *  - **Negative cache** for unknown keys (API_KEY_CACHE_NEGATIVE_TTL_MS, 2 s),
 *    so a scan with random keys costs one query per key per 2 s, not per request.
 *  - **Bounded**: at most API_KEY_CACHE_MAX_ENTRIES entries; the oldest go first.
 *  - Keyed by the SHA-256 of the key, never the key itself.
 *  - Concurrent misses for the same key share one query.
 *
 * The plan is not cached here: the key lookup never read it (plan limits are
 * enforced by the usage middleware and the admission layer with their own caches).
 */
@Injectable()
export class ApiKeyCacheService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('ApiKeyCache');
  private readonly cfg: DbLoadConfig['apiKeyCache'];
  private readonly entries = new Map<string, Entry>();
  private readonly byProject = new Map<string, Set<string>>();
  private readonly inflight = new Map<string, Promise<KeyLookup>>();
  /** Bumped by every invalidation; a lookup that saw another generation does not store. */
  private generation = 0;
  private subscriber: Redis | null = null;
  private readonly origin = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;

  private hits = 0;
  private negativeHits = 0;
  private misses = 0;
  private coalesced = 0;
  private invalidations = 0;
  private evictions = 0;

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly redis?: RedisService,
    @Optional() @Inject(DB_LOAD_CONFIG) config?: DbLoadConfig,
    /** Tests move the clock. */
    @Optional() @Inject('API_KEY_CACHE_NOW') private readonly now: () => number = Date.now,
  ) {
    this.cfg = (config ?? readDbLoadConfig()).apiKeyCache;
    if (typeof this.now !== 'function') this.now = Date.now;
  }

  get enabled(): boolean {
    return this.cfg.enabled && this.cfg.ttlMs > 0;
  }

  onModuleInit(): void {
    if (!this.enabled || !this.prisma || typeof (this.prisma as any).$use !== 'function') return;
    // Every write to the rows the cache copies, from any code path in this
    // process, invalidates; nothing has to remember to call us.
    this.prisma.$use(async (params, next) => {
      const result = await next(params);
      try {
        this.onPrismaWrite(params);
      } catch (err: any) {
        this.logger.warn(`invalidation hook failed: ${err?.message ?? err}`);
      }
      return result;
    });
    this.logger.log(
      `API key cache on: ${this.cfg.ttlMs} ms (unknown keys ${this.cfg.negativeTtlMs} ms), at most ${this.cfg.maxEntries} entries`,
    );
  }

  onApplicationBootstrap(): void {
    if (!this.enabled || !this.cfg.broadcast || !this.redis) return;
    try {
      const sub = this.redis.createSubscriber();
      sub.on('error', (err) => this.logger.debug(`invalidation subscriber: ${err?.message ?? err}`));
      sub.on('message', (_channel: string, message: string) => this.onBroadcast(message));
      void sub.subscribe(API_KEY_CACHE_CHANNEL).catch((err) =>
        this.logger.warn(`cannot subscribe to invalidations (TTL still bounds staleness): ${err?.message ?? err}`),
      );
      this.subscriber = sub;
    } catch (err: any) {
      this.logger.warn(`no cross-replica invalidation (TTL still bounds staleness): ${err?.message ?? err}`);
    }
  }

  onModuleDestroy(): void {
    try {
      this.subscriber?.disconnect();
    } catch {
      // shutting down
    }
    this.subscriber = null;
  }

  /**
   * The cached answer for `apiKey`, or `load()`'s. `load` is the guard's own
   * database lookup, unchanged; with the cache off it runs every time.
   */
  async lookup(apiKey: string, load: () => Promise<KeyLookup>): Promise<KeyLookup> {
    if (!this.enabled) return load();
    const id = hashKey(apiKey);
    const now = this.now();
    const hit = this.entries.get(id);
    if (hit) {
      if (hit.expiresAt > now) {
        if (hit.value.project) this.hits += 1;
        else this.negativeHits += 1;
        return hit.value;
      }
      this.forget(id);
    }

    const pending = this.inflight.get(id);
    if (pending) {
      this.coalesced += 1;
      return pending;
    }

    this.misses += 1;
    const generation = this.generation;
    const promise = (async () => {
      try {
        const value = await load();
        if (generation === this.generation) this.store(id, value);
        return value;
      } finally {
        this.inflight.delete(id);
      }
    })();
    this.inflight.set(id, promise);
    return promise;
  }

  /**
   * The guard just wrote a key's "last used" stamp; keep the cached copy in step
   * so the next request does not write it again.
   */
  noteKeyUse(apiKey: string, at: Date): void {
    const entry = this.entries.get(hashKey(apiKey));
    if (!entry?.value.project) return;
    if (entry.value.secretKey) entry.value.secretKey.lastUsedAt = at;
    else entry.value.project.serviceKeyLastUsedAt = at;
  }

  /** Drops every entry of one project here and, by default, on the other replicas. */
  invalidateProject(projectId: string, broadcast = true): void {
    this.generation += 1;
    this.invalidations += 1;
    const ids = this.byProject.get(projectId);
    if (ids) for (const id of [...ids]) this.forget(id);
    // Unknown keys are not tied to a project; a new key of this project may sit among them.
    for (const [id, entry] of this.entries) if (!entry.value.project) this.forget(id);
    if (broadcast) this.publish(projectId);
  }

  /** Drops everything here and, by default, on the other replicas. */
  invalidateAll(broadcast = true): void {
    this.generation += 1;
    this.invalidations += 1;
    this.entries.clear();
    this.byProject.clear();
    if (broadcast) this.publish(ALL);
  }

  stats(): ApiKeyCacheStats {
    return {
      enabled: this.enabled,
      size: this.entries.size,
      hits: this.hits,
      negativeHits: this.negativeHits,
      misses: this.misses,
      coalesced: this.coalesced,
      invalidations: this.invalidations,
      evictions: this.evictions,
    };
  }

  private store(id: string, value: KeyLookup): void {
    const ttl = value.project ? this.cfg.ttlMs : this.cfg.negativeTtlMs;
    if (ttl <= 0) return;
    this.forget(id);
    while (this.entries.size >= this.cfg.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.forget(oldest);
      this.evictions += 1;
    }
    this.entries.set(id, { value, expiresAt: this.now() + ttl });
    const projectId = value.project?.id;
    if (projectId) {
      let set = this.byProject.get(projectId);
      if (!set) this.byProject.set(projectId, (set = new Set()));
      set.add(id);
    }
  }

  private forget(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    const projectId = entry.value.project?.id;
    if (projectId) {
      const set = this.byProject.get(projectId);
      set?.delete(id);
      if (set && set.size === 0) this.byProject.delete(projectId);
    }
  }

  /** Called after every Prisma query; acts on writes to Project and ProjectSecretKey. */
  onPrismaWrite(params: { model?: string; action: string; args?: any; runInTransaction?: boolean }): void {
    const model = params.model;
    if (model !== 'Project' && model !== 'ProjectSecretKey') return;
    if (!WRITES.has(params.action)) return;
    // A brand-new row cannot be in the cache except as an "unknown key".
    if (params.action === 'create' || params.action === 'createMany') {
      if (model === 'ProjectSecretKey') this.dropNegative();
      return;
    }
    const data = params.args?.data;
    if (
      (params.action === 'update' || params.action === 'updateMany') &&
      data &&
      typeof data === 'object' &&
      Object.keys(data).length === 1 &&
      Object.keys(data)[0] === BOOKKEEPING_FIELDS[model]
    ) {
      return; // the guard's own "last used" stamp, already patched in place
    }

    const run = () => {
      const projectId = model === 'Project' ? idOf(params.args?.where) : null;
      if (projectId) this.invalidateProject(projectId);
      else this.invalidateAll();
    };
    run();
    // Inside an interactive transaction the change is not visible until commit;
    // a lookup between this point and the commit could store the old row, so
    // drop it again shortly after (the TTL bounds it in any case).
    if (params.runInTransaction) setTimeout(run, 1_000).unref?.();
  }

  private dropNegative(): void {
    this.generation += 1;
    for (const [id, entry] of this.entries) if (!entry.value.project) this.forget(id);
  }

  private publish(target: string): void {
    if (!this.cfg.broadcast || !this.redis) return;
    try {
      if (typeof this.redis.isReady === 'function' && !this.redis.isReady()) return;
      void this.redis.publish(API_KEY_CACHE_CHANNEL, `${this.origin}|${target}`).catch(() => undefined);
    } catch {
      // best effort; the TTL bounds staleness
    }
  }

  onBroadcast(message: string): void {
    const sep = message.indexOf('|');
    if (sep < 0) return;
    if (message.slice(0, sep) === this.origin) return;
    const target = message.slice(sep + 1);
    if (target === ALL) this.invalidateAll(false);
    else if (target) this.invalidateProject(target, false);
  }
}

export function hashKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

/** The project id a `where` names exactly, if it does. */
function idOf(where: unknown): string | null {
  const id = (where as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' && id ? id : null;
}
