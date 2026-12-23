import type { TableRows } from './types';

/** Most rows one export of the table editor holds. */
export const TABLE_EXPORT_MAX = 100_000;

export interface CollectedRows {
  rows: Record<string, unknown>[];
  fields: string[];
  /** There were more rows than the export holds. */
  truncated: boolean;
}

/**
 * Every row of a table or a filter, page by page. With a filter the server counts only up to its
 * first thousand matches, so the total cannot say where the end is: a page that is not full does.
 */
export async function collectTableRows(
  loadPage: (page: number) => Promise<Pick<TableRows, 'rows' | 'fields' | 'limit'>>,
  max = TABLE_EXPORT_MAX,
): Promise<CollectedRows> {
  const rows: Record<string, unknown>[] = [];
  let fields: string[] = [];
  for (let page = 1; ; page++) {
    const answer = await loadPage(page);
    if (page === 1) fields = answer.fields.map((f) => f.name).filter((n) => n !== '_bf_ctid');
    for (const row of answer.rows) rows.push(row);
    if (rows.length > max) return { rows: rows.slice(0, max), fields, truncated: true };
    if (answer.rows.length === 0 || answer.rows.length < answer.limit) return { rows, fields, truncated: false };
  }
}
