/**
 * Switches for the platform database load reductions (2026-12-07 incident:
 * `audit_logs` inserts and the per-request API-key lookup were the top two
 * statements on the platform database, and Keycloak ran out of connections).
 *
 * Every value is read from the environment once, at construction, with a safe
 * default; an unparseable number falls back to the default.
 */
export interface DbLoadConfig {
  auditBatch: {
    /** AUDIT_LOG_BATCH (default on). `off` restores one INSERT per request. */
    enabled: boolean;
    /** AUDIT_LOG_BATCH_MAX_ROWS (default 200): rows per INSERT, and the size that triggers a flush. */
    maxRows: number;
    /** AUDIT_LOG_BATCH_FLUSH_MS (default 1000). */
    flushMs: number;
    /** AUDIT_LOG_BATCH_MAX_BUFFERED (default 10000): the oldest rows are dropped past this. */
    maxBuffered: number;
  };
  apiKeyCache: {
    /** API_KEY_CACHE (default on). `off` looks the key up in the database on every request, as before. */
    enabled: boolean;
    /** API_KEY_CACHE_TTL_MS (default 5000, at most 5000: entries carry the project's status). */
    ttlMs: number;
    /** API_KEY_CACHE_NEGATIVE_TTL_MS (default 2000, at most 5000): unknown keys. */
    negativeTtlMs: number;
    /** API_KEY_CACHE_MAX_ENTRIES (default 10000). */
    maxEntries: number;
    /** API_KEY_CACHE_BROADCAST (default on): publish invalidations to the other replicas over Redis. */
    broadcast: boolean;
  };
  stats: {
    /** DB_LOAD_STATS_INTERVAL_MS (default 60000; 0 = no log line). */
    intervalMs: number;
  };
}

/** Injection token; tests provide their own config, production reads the environment. */
export const DB_LOAD_CONFIG = Symbol('DB_LOAD_CONFIG');

/** Upper bound for any cached copy of a project's status (deactivation must hold within it). */
export const MAX_STATUS_STALENESS_MS = 5_000;

type Env = Record<string, string | undefined>;

function flag(env: Env, name: string, fallback: boolean): boolean {
  const raw = (env[name] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  if (['0', 'off', 'false', 'no', 'disabled'].includes(raw)) return false;
  if (['1', 'on', 'true', 'yes', 'enabled'].includes(raw)) return true;
  return fallback;
}

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function readDbLoadConfig(env: Env = process.env): DbLoadConfig {
  const maxRows = int(env, 'AUDIT_LOG_BATCH_MAX_ROWS', 200, 1, 5_000);
  return {
    auditBatch: {
      enabled: flag(env, 'AUDIT_LOG_BATCH', true),
      maxRows,
      flushMs: int(env, 'AUDIT_LOG_BATCH_FLUSH_MS', 1_000, 50, 60_000),
      maxBuffered: int(env, 'AUDIT_LOG_BATCH_MAX_BUFFERED', 10_000, maxRows, 1_000_000),
    },
    apiKeyCache: {
      enabled: flag(env, 'API_KEY_CACHE', true),
      ttlMs: int(env, 'API_KEY_CACHE_TTL_MS', 5_000, 0, MAX_STATUS_STALENESS_MS),
      negativeTtlMs: int(env, 'API_KEY_CACHE_NEGATIVE_TTL_MS', 2_000, 0, MAX_STATUS_STALENESS_MS),
      maxEntries: int(env, 'API_KEY_CACHE_MAX_ENTRIES', 10_000, 10, 1_000_000),
      broadcast: flag(env, 'API_KEY_CACHE_BROADCAST', true),
    },
    stats: {
      intervalMs: int(env, 'DB_LOAD_STATS_INTERVAL_MS', 60_000, 0, 3_600_000),
    },
  };
}
