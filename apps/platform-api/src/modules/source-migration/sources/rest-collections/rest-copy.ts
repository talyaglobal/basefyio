import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { PoolClient } from 'pg';
import { from as copyFrom } from 'pg-copy-streams';
import { quoteIdent } from '../postgres/postgres-source';
import { plausiblePgName, restCopyLine, type RestColumn } from './rest-schema';

/**
 * A collection's records into `COPY public."table" (...) FROM STDIN` on a connection of the project database (as the
 * project's own role). The records come a page at a time from the source; each is converted field by field
 * (rest-schema.ts) and the lines stream into the one COPY statement, so a failure leaves the table as it was. The
 * next page is only asked for when the COPY has taken the last (back pressure).
 */

export interface RestCopyOptions {
  isCancelled?: () => boolean;
  /** The most COPY bytes this table may write (what is left of the size limit). */
  maxBytes?: number;
  onBytes?: (n: number) => void;
}

export interface RestCopyResult {
  sourceRows: number;
  rows: number;
  bytes: number;
}

export class RestCopyStopped extends Error {
  constructor(readonly reason: 'cancelled' | 'too_large') {
    super(reason === 'cancelled' ? 'cancelled' : 'size limit reached');
    this.name = 'RestCopyStopped';
  }
}

export async function copyRecords(
  pages: AsyncIterable<Array<Record<string, unknown>>>,
  table: string,
  columns: readonly RestColumn[],
  target: Pick<PoolClient, 'query'>,
  opts: RestCopyOptions = {},
): Promise<RestCopyResult> {
  if (!columns.length) throw new Error(`"${table}" has no columns to copy`);
  if (!plausiblePgName(table)) throw new Error(`"${table}" cannot be a PostgreSQL table name`);
  let sourceRows = 0;
  let bytes = 0;
  async function* lines() {
    for await (const page of pages) {
      if (opts.isCancelled?.()) throw new RestCopyStopped('cancelled');
      let chunk = '';
      for (const record of page) {
        const line = restCopyLine(columns, record);
        sourceRows++;
        const n = Buffer.byteLength(line);
        bytes += n;
        if (opts.maxBytes && bytes > opts.maxBytes) throw new RestCopyStopped('too_large');
        opts.onBytes?.(n);
        chunk += line;
      }
      if (chunk) yield chunk;
    }
  }
  const list = columns.map((c) => quoteIdent(c.name)).join(', ');
  const dst = target.query(copyFrom(`COPY public.${quoteIdent(table)} (${list}) FROM STDIN`) as any) as unknown as ReturnType<typeof copyFrom>;
  await pipeline(Readable.from(lines(), { objectMode: false }), dst);
  return { sourceRows, rows: Number(dst.rowCount ?? 0), bytes };
}
