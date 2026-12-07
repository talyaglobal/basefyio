import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { MetricsService } from '../../modules/health/metrics.service';
import { ApiKeyCacheService, ApiKeyCacheStats } from '../guards/api-key-cache.service';
import { AuditLogWriterService } from './audit-log-writer.service';
import { BatchedInsertBufferStats } from './batched-insert-buffer';
import { DB_LOAD_CONFIG, DbLoadConfig, readDbLoadConfig } from './db-load.config';

export interface DbLoadSnapshot {
  audit: BatchedInsertBufferStats | null;
  /** Rows written to audit_logs since the previous snapshot. */
  auditWrittenDelta: number;
  /** INSERT statements for them (batches plus row-by-row fallbacks). */
  auditStatementsDelta: number;
  keyCache: ApiKeyCacheStats | null;
  /** Share of key lookups in the last interval answered from memory, 0–1; null with no lookups. */
  keyCacheHitRate: number | null;
  keyLookupsDelta: number;
  /** Time for `SELECT 1` through the Prisma pool: pool wait plus one round trip. Null if it failed. */
  prismaProbeMs: number | null;
}

/**
 * One line a minute (DB_LOAD_STATS_INTERVAL_MS) per replica, so the effect of
 * the audit batching and the key cache can be read in the live logs:
 *
 *   db-load: audit buffered=3 written+=5120 stmts+=31 dropped=0/0 | key cache hit=97.8% lookups+=48211 size=312 | prisma probe=2ms
 *
 * The same numbers are published as gauges on GET /api/metrics. The probe is
 * one `SELECT 1` through the shared Prisma pool; when the pool is exhausted it
 * waits for a free connection like any query, so its time is the pool wait.
 */
@Injectable()
export class DbLoadStatsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('DbLoad');
  private readonly intervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private prev = { auditWritten: 0, auditStatements: 0, hits: 0, negativeHits: 0, misses: 0, coalesced: 0 };

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly writer?: AuditLogWriterService,
    @Optional() private readonly keyCache?: ApiKeyCacheService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() @Inject(DB_LOAD_CONFIG) config?: DbLoadConfig,
  ) {
    this.intervalMs = (config ?? readDbLoadConfig()).stats.intervalMs;
  }

  onModuleInit(): void {
    if (this.intervalMs <= 0) return;
    this.timer = setInterval(() => void this.report(), this.intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async snapshot(): Promise<DbLoadSnapshot> {
    const audit = this.writer?.stats() ?? null;
    const keyCache = this.keyCache?.stats() ?? null;

    const auditWritten = audit?.written ?? 0;
    const auditStatements = (audit?.batches ?? 0) + (audit?.fallbackRows ?? 0);
    const hits = keyCache?.hits ?? 0;
    const negativeHits = keyCache?.negativeHits ?? 0;
    const misses = keyCache?.misses ?? 0;
    const coalesced = keyCache?.coalesced ?? 0;

    const served = hits - this.prev.hits + (negativeHits - this.prev.negativeHits) + (coalesced - this.prev.coalesced);
    const keyLookupsDelta = served + (misses - this.prev.misses);
    const snap: DbLoadSnapshot = {
      audit,
      auditWrittenDelta: auditWritten - this.prev.auditWritten,
      auditStatementsDelta: auditStatements - this.prev.auditStatements,
      keyCache,
      keyCacheHitRate: keyLookupsDelta > 0 ? served / keyLookupsDelta : null,
      keyLookupsDelta,
      prismaProbeMs: await this.probe(),
    };
    this.prev = { auditWritten, auditStatements, hits, negativeHits, misses, coalesced };
    return snap;
  }

  async report(): Promise<DbLoadSnapshot | null> {
    try {
      const s = await this.snapshot();
      this.logger.log(formatSnapshot(s));
      this.publish(s);
      return s;
    } catch (err: any) {
      this.logger.warn(`stats failed: ${err?.message ?? err}`);
      return null;
    }
  }

  private async probe(): Promise<number | null> {
    if (!this.prisma) return null;
    const started = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return Date.now() - started;
    } catch {
      return null;
    }
  }

  private publish(s: DbLoadSnapshot): void {
    const m = this.metrics;
    if (!m) return;
    if (s.audit) {
      m.setGauge('basefyio_audit_buffer_rows', 'audit_logs rows waiting in this replica\'s batch buffer.', '', s.audit.buffered);
      m.setGauge('basefyio_audit_rows_written', 'audit_logs rows written by this replica since start.', '', s.audit.written);
      m.setGauge('basefyio_audit_rows_dropped', 'audit_logs rows dropped since start, by reason.', 'reason="overflow"', s.audit.droppedOverflow);
      m.setGauge('basefyio_audit_rows_dropped', 'audit_logs rows dropped since start, by reason.', 'reason="failed"', s.audit.droppedFailed);
    }
    if (s.keyCache) {
      m.setGauge('basefyio_apikey_cache_entries', 'API keys cached in this replica.', '', s.keyCache.size);
      m.setGauge('basefyio_apikey_cache_lookups', 'API key lookups since start, by outcome.', 'outcome="hit"', s.keyCache.hits);
      m.setGauge('basefyio_apikey_cache_lookups', 'API key lookups since start, by outcome.', 'outcome="negative_hit"', s.keyCache.negativeHits);
      m.setGauge('basefyio_apikey_cache_lookups', 'API key lookups since start, by outcome.', 'outcome="coalesced"', s.keyCache.coalesced);
      m.setGauge('basefyio_apikey_cache_lookups', 'API key lookups since start, by outcome.', 'outcome="miss"', s.keyCache.misses);
    }
    if (s.prismaProbeMs !== null) {
      m.setGauge('basefyio_prisma_probe_ms', 'SELECT 1 through the Prisma pool (pool wait plus one round trip), last sample.', '', s.prismaProbeMs);
    }
  }
}

export function formatSnapshot(s: DbLoadSnapshot): string {
  const audit = s.audit
    ? `audit buffered=${s.audit.buffered} written+=${s.auditWrittenDelta} stmts+=${s.auditStatementsDelta} dropped=${s.audit.droppedOverflow}/${s.audit.droppedFailed}`
    : 'audit batching off';
  const key = s.keyCache?.enabled
    ? `key cache hit=${s.keyCacheHitRate === null ? 'n/a' : `${(s.keyCacheHitRate * 100).toFixed(1)}%`} lookups+=${s.keyLookupsDelta} size=${s.keyCache.size}`
    : 'key cache off';
  const probe = s.prismaProbeMs === null ? 'prisma probe=failed' : `prisma probe=${s.prismaProbeMs}ms`;
  return `db-load: ${audit} | ${key} | ${probe}`;
}
