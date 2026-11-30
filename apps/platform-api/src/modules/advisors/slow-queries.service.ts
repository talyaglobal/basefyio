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
  | { available: true; generatedAt: string; queries: SlowQuery[] }
  | { available: false; reason: 'not_preloaded' | 'not_installed'; hint: string };

const STATEMENT_TIMEOUT_MS = 5_000;
export const SLOW_QUERY_LIMIT = 20;
const ENABLE_SQL = 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements;';

/**
 * Slowest statements of one project database, read from pg_stat_statements
 * (#advisors). Read-only: one `BEGIN READ ONLY` transaction, always rolled
 * back. Only this database's statements are returned, never another project's.
 */
@Injectable()
export class SlowQueriesService {
  constructor(private readonly db: ProjectDatabaseService) {}

  report(projectId: string, userId: string): Promise<SlowQueryReport> {
    return this.db.withProjectDb(projectId, userId, (client) => readSlowQueries(client));
  }
}

export async function readSlowQueries(client: PoolClient): Promise<SlowQueryReport> {
  await client.query('BEGIN READ ONLY');
  try {
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    const pre = await client.query(`SELECT current_setting('shared_preload_libraries', true) AS libs`);
    if (!String(pre.rows?.[0]?.libs ?? '').split(',').map((l) => l.trim()).includes('pg_stat_statements')) {
      return {
        available: false,
        reason: 'not_preloaded',
        hint: 'The database server does not load pg_stat_statements. Add it to shared_preload_libraries and restart Postgres, then enable the extension.',
      };
    }
    const ext = await client.query(`SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'`);
    if (!ext.rows?.length) {
      return {
        available: false,
        reason: 'not_installed',
        hint: `Enable the extension in this project: ${ENABLE_SQL}`,
      };
    }
    const res = await client.query(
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
        LIMIT ${SLOW_QUERY_LIMIT}`,
    );
    return {
      available: true,
      generatedAt: new Date().toISOString(),
      queries: (res.rows ?? []).map((r: any) => ({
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
