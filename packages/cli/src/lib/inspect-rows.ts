import type { Pool } from 'pg';

/** Tables counted exactly; any further table keeps the planner estimate. */
export const EXACT_COUNT_MAX_TABLES = 100;
/** Per-table time box for COUNT(*), in milliseconds. */
export const EXACT_COUNT_TIMEOUT_MS = 3000;

export interface TableRowInfo {
  table_name: string;
  est_rows: number | string | null;
}

/** Quote a Postgres identifier. */
export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Text for the Rows column. An exact count prints as is. A planner estimate is prefixed
 * with "~"; a never-analyzed table reports -1 and has no estimate, so it prints "—".
 */
export function formatRowCount(value: number | string | null | undefined, exact: boolean): string {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '—';
  return `${exact ? '' : '~'}${n.toLocaleString()}`;
}

/**
 * Row counts for the `inspect` table list: an exact COUNT(*) per table (the planner
 * estimate is -1 for a table that was never analyzed), for at most
 * EXACT_COUNT_MAX_TABLES tables and with a statement timeout per table. A table whose
 * count fails or times out falls back to its estimate.
 */
export async function rowCounts(pool: Pool, tables: TableRowInfo[]): Promise<string[]> {
  const out = tables.map((t) => formatRowCount(t.est_rows, false));
  const client = await pool.connect();
  try {
    await client.query(`SET statement_timeout = ${EXACT_COUNT_TIMEOUT_MS}`);
    const limit = Math.min(tables.length, EXACT_COUNT_MAX_TABLES);
    for (let i = 0; i < limit; i += 1) {
      try {
        const { rows } = await client.query(
          `SELECT count(*)::text AS n FROM public.${quoteIdent(tables[i].table_name)}`,
        );
        out[i] = formatRowCount(rows[0]?.n, true);
      } catch {
        // keep the estimate; a failed statement does not poison a non-transactional session
      }
    }
  } finally {
    client.release();
  }
  return out;
}
