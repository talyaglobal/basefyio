import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ProjectDatabaseService } from '../projects/project-database.service';

export interface SlowQuery {
  queryId: string | null;
  query: string;
  calls: number;
  totalMs: number;
  meanMs: number;
  maxMs: number;
  rows: number;
}

export type SlowQueryReport =
  | {
      available: true;
      generatedAt: string;
      queries: SlowQuery[];
      /** Statements of the platform itself left out of `queries` (#359). */
      hiddenPlatformQueries: number;
      /** When the statistics were last reset, when the server says (Postgres 14+). */
      statsResetAt: string | null;
    }
  | { available: false; reason: 'not_preloaded' | 'not_installed'; hint: string };

const STATEMENT_TIMEOUT_MS = 5_000;
export const SLOW_QUERY_LIMIT = 20;
/** Rows read before the platform's own statements are filtered out. */
const SLOW_QUERY_SCAN = 300;

/**
 * Statements the platform runs on every request or for its own pages (#359): session
 * setup (`BEGIN`, `SET LOCAL`, `set_config`, savepoints), catalog reads by the Advisors,
 * the Table editor and the API (pg_catalog, information_schema, privilege checks), and
 * the storage bucket list. They filled the list and hid the customer's own queries.
 */
const UTILITY_RE =
  /^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|SET|RESET|SHOW|DISCARD|DEALLOCATE|LISTEN|UNLISTEN|NOTIFY)\b/i;
const PLATFORM_RE = [
  /\bset_config\s*\(/i,
  /\bpg_catalog\./i,
  /\binformation_schema\./i,
  /\bfrom\s+pg_(class|namespace|roles|extension|policy|policies|attribute|index|indexes|constraint|proc|type|tables|views|stat_\w+|settings|database|depend|trigger|description|publication\w*|event_trigger|sequences?|matviews|available_extensions)\b/i,
  /\bjoin\s+pg_(class|namespace|roles|attribute|index|constraint|proc|type|depend)\b/i,
  /\bhas_(table|schema|column|function|sequence)_privilege\s*\(/i,
  /\bstorage\.(buckets|objects)\b/i,
  /\bnosql\./i,
  /\bbasefyio_internal\./i,
];

export function isPlatformQuery(query: string): boolean {
  const q = query.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\r\n]*/g, ' ').trim();
  if (!q) return true;
  if (UTILITY_RE.test(q)) return true;
  return PLATFORM_RE.some((re) => re.test(q));
}
const ENABLE_SQL = 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements;';

/**
 * Slowest statements of one project database, read from pg_stat_statements
 * (#advisors). Read-only: one `BEGIN READ ONLY` transaction, always rolled
 * back. Only this database's statements are returned, never another project's.
 */
@Injectable()
export class SlowQueriesService {
  constructor(private readonly db: ProjectDatabaseService) {}

  async report(projectId: string, userId: string, opts: { includePlatform?: boolean } = {}): Promise<SlowQueryReport> {
    const first = await this.db.withProjectDb(projectId, userId, (client) => readSlowQueries(client, opts));
    if (first.available || first.reason !== 'not_installed') return first;
    // The statistics extension ships with the server and is on the platform's allowlist; turning it on is what the
    // page would otherwise ask the user to do, and the project role cannot (CREATE EXTENSION needs the admin role).
    try {
      await this.db.setExtension(projectId, userId, { name: 'pg_stat_statements', enabled: true });
    } catch {
      return first;
    }
    return this.db.withProjectDb(projectId, userId, (client) => readSlowQueries(client, opts));
  }
}

export async function readSlowQueries(
  client: PoolClient,
  opts: { includePlatform?: boolean } = {},
): Promise<SlowQueryReport> {
  await client.query('BEGIN READ ONLY');
  try {
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    const ext = await client.query(`SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'`);
    if (!ext.rows?.length) {
      return {
        available: false,
        reason: 'not_installed',
        hint: 'Enable pg_stat_statements under Database > Extensions (or run: ' + ENABLE_SQL + ' as an admin), then reload.',
      };
    }
    let res;
    try {
      res = await client.query(
      `SELECT queryid::text AS query_id,
              left(query, 2000) AS query,
              calls::float8 AS calls,
              total_exec_time AS total_ms,
              mean_exec_time AS mean_ms,
              max_exec_time AS max_ms,
              rows::float8 AS rows
         FROM pg_stat_statements
        WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND query NOT LIKE '<insufficient privilege>%'
          AND query NOT ILIKE '%pg_stat_statements%'
        ORDER BY mean_exec_time DESC
        LIMIT ${opts.includePlatform ? SLOW_QUERY_LIMIT : SLOW_QUERY_SCAN}`,
      );
    } catch (err: any) {
      // The project role is not allowed to read shared_preload_libraries, so the check is the query itself: the
      // extension errors with SQLSTATE 55000 when the server did not load its library.
      if (err?.code === '55000') {
        return {
          available: false,
          reason: 'not_preloaded',
          hint: 'The database server does not load pg_stat_statements. Add it to shared_preload_libraries and restart Postgres, then enable the extension.',
        };
      }
      throw err;
    }
    const all = res.rows ?? [];
    const kept = opts.includePlatform ? all : all.filter((r: any) => !isPlatformQuery(String(r.query ?? '')));
    let statsResetAt: string | null = null;
    try {
      await client.query('SAVEPOINT bf_stats_info');
      const info = await client.query(`SELECT stats_reset FROM pg_stat_statements_info`);
      const at = info.rows?.[0]?.stats_reset;
      statsResetAt = at ? new Date(at).toISOString() : null;
      await client.query('RELEASE SAVEPOINT bf_stats_info');
    } catch {
      // Older pg_stat_statements has no info view.
      await client.query('ROLLBACK TO SAVEPOINT bf_stats_info').catch(() => undefined);
    }
    return {
      available: true,
      generatedAt: new Date().toISOString(),
      hiddenPlatformQueries: all.length - kept.length,
      statsResetAt,
      queries: kept.slice(0, SLOW_QUERY_LIMIT).map((r: any) => ({
        queryId: r.query_id ?? null,
        query: String(r.query ?? ''),
        calls: Number(r.calls),
        totalMs: Number(r.total_ms),
        meanMs: Number(r.mean_ms),
        maxMs: Number(r.max_ms),
        rows: Number(r.rows),
      })),
    };
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
  }
}
