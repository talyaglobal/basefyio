/**
 * Reading rows from the source database without losing anything, and without
 * mistaking a failed read for an empty table.
 *
 * Pure functions, so the rules are testable without a database.
 */

/** The source column description the importer already carries. */
export interface CopyColumn {
  column_name: string;
  data_type: string;
  /** Its name at the source, where an earlier import shortened it here. */
  source_name?: string;
}

/** A name as an SQL identifier, every character kept. */
export const quoteName = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** The name earlier imports gave a table or column: every character but letters, digits and `_` was dropped. */
const shortenedName = (name: string): string => name.replace(/[^a-zA-Z0-9_]/g, '');

/**
 * The source's name of something called `local` here: the same name, or the one name that an earlier import
 * shortened to it. Undefined when the source has no such name, or it cannot be told which of several it is.
 */
export function sourceNameOf(local: string, sourceNames: readonly string[], localNames: readonly string[]): string | undefined {
  if (sourceNames.includes(local)) return local;
  const candidates = sourceNames.filter((n) => shortenedName(n) === local && !localNames.includes(n));
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** The name here of something called `source` there, or null when it is not here. */
export function localNameOf(source: string, sourceNames: readonly string[], localNames: readonly string[]): string | null {
  if (localNames.includes(source)) return source;
  const short = shortenedName(source);
  return localNames.includes(short) && sourceNameOf(short, sourceNames, localNames) === source ? short : null;
}

/** The two names a source's table or column may have here. */
export const possibleLocalNames = (source: string): string[] => [source, shortenedName(source)];

/**
 * Types the Postgres driver turns into JavaScript objects: a `timestamptz`
 * becomes a `Date` (milliseconds, so the microseconds are gone), a `bytea` a
 * `Buffer`, an `interval` an object. The copy then stringified those, which
 * either truncated the value or sent something Postgres refuses.
 *
 * They are read as text instead, which keeps the exact value, and written back
 * as text, which Postgres parses into the column's own type.
 */
const READ_AS_TEXT = [
  'timestamp with time zone',
  'timestamptz',
  'timestamp without time zone',
  'timestamp',
  'date',
  'time with time zone',
  'timetz',
  'time without time zone',
  'time',
  'interval',
  'bytea',
  // json and jsonb come back parsed, so a JSON string such as "true" or "123"
  // could no longer be told from the boolean or the number; their text form is
  // exactly the JSON Postgres stored (#418).
  'json',
  'jsonb',
  // Arrays come back as JavaScript arrays, which have no faithful way back into
  // an array literal (jsonb[] elements, quotes, NULLs, more dimensions). Their
  // text form is the literal itself (#418).
  'array',
  // The driver makes objects of these two, which Postgres refuses.
  'point',
  'circle',
];

export function readsAsText(dataType: string | undefined): boolean {
  return READ_AS_TEXT.includes((dataType ?? '').trim().toLowerCase());
}

/** `"a", "b"::text AS "b"` — the column list for the source SELECT. */
export function sourceSelectList(columns: CopyColumn[]): string {
  return columns
    .map((c) => {
      const name = quoteName(c.column_name);
      const from = quoteName(c.source_name ?? c.column_name);
      if (readsAsText(c.data_type)) return `${from}::text AS ${name}`;
      return from === name ? name : `${from} AS ${name}`;
    })
    .join(', ');
}

/**
 * A row's place at the source: its partition and position. The position alone repeats in every partition of a
 * partitioned table, so pages ordered by it could repeat rows and miss others.
 */
export const SOURCE_ROW_KEY = `tableoid::text || '/' || ctid::text`;
export const SOURCE_ROW_ORDER = 'tableoid, ctid';

/** The rows of a batch by {@link SOURCE_ROW_KEY} (`$1`); the positions alone narrow the read to a few pages. */
export const SOURCE_ROW_BATCH = `ctid = ANY(ARRAY(SELECT split_part(k, '/', 2)::tid FROM unnest($1::text[]) k)) AND ${SOURCE_ROW_KEY} = ANY($1::text[])`;

/**
 * The width of every row of a page as the copy would read it: its key and the length in bytes of each value's text
 * form, which is what the driver receives, in the page's order (`ORDER BY tableoid, ctid LIMIT $1 OFFSET $2`). Every value is
 * measured: a compressed value's stored size can be a small fraction of what is read. Only numbers leave the server.
 */
export function pageWidthSql(table: string, columns: CopyColumn[]): string {
  const reads = columns.map((c) => {
    const col = quoteName(c.source_name ?? c.column_name);
    return readsAsText(c.data_type) ? `${col}::text` : col;
  });
  return `SELECT ${SOURCE_ROW_KEY} AS t, (${rowWidthSql(reads)}) AS w FROM public.${quoteName(table)} ORDER BY ${SOURCE_ROW_ORDER} LIMIT $1 OFFSET $2`;
}

/** The sum of the text lengths of the given (already quoted) expressions: a row's width as it is read. */
export function rowWidthSql(expressions: string[]): string {
  return expressions.length ? expressions.map((e) => `coalesce(octet_length((${e})::text), 0)::bigint`).join(' + ') : '0';
}

export interface PageReadPlan {
  /** Every row is under the cap and so is the page: read it with the usual page query. */
  whole: boolean;
  /** Otherwise: the rows to read, by key, in batches whose widths add up to at most the cap. */
  batches: string[][];
  /** Rows above the cap: not read. */
  skipped: string[];
}

/** How to read a page of measured rows without holding more than `cap` bytes of it (or one row up to `cap`). */
export function planPageReads(widths: Array<{ t: string; w: number | string }>, cap: number): PageReadPlan {
  const rows = widths.map((r) => ({ t: r.t, w: Number(r.w) || 0 }));
  const total = rows.reduce((n, r) => n + r.w, 0);
  // A page under the cap in all (so every row is too) is read whole.
  if (total <= cap) return { whole: true, batches: [], skipped: [] };
  const skipped: string[] = [];
  const batches: string[][] = [];
  let batch: string[] = [];
  let size = 0;
  for (const r of rows) {
    if (r.w > cap) {
      skipped.push(r.t);
      continue;
    }
    if (batch.length && size + r.w > cap) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(r.t);
    size += r.w;
  }
  if (batch.length) batches.push(batch);
  return { whole: false, batches, skipped };
}

/**
 * Errors that go away by themselves: the server (or its pooler) is out of
 * connection slots, is starting or shutting down, or dropped the connection.
 * Anything else — a missing table, a permission, a syntax error — is a real
 * answer and retrying it only delays it.
 */
export function isTransientSourceError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code && ['53300', '53400', '57P01', '57P02', '57P03', '08000', '08001', '08003', '08006', '40001'].includes(err.code)) {
    return true;
  }
  return /remaining connection slots|too many clients|max(?:imum)? clients|no more connections|connection (?:terminated|reset|refused)|ECONNRESET|ETIMEDOUT|EPIPE|timeout exceeded when trying to connect/i.test(
    err.message ?? '',
  );
}

export interface BackoffOptions {
  /** Attempts after the first one. */
  retries?: number;
  /** Delay before the first retry; doubled each time. */
  baseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (attempt: number, delayMs: number, err: unknown) => void;
  /** What counts as worth retrying; defaults to a transient source-database error. */
  isRetryable?: (err: any) => boolean;
}

/**
 * Run `fn`, and run it again after a growing pause while it fails with a
 * transient error. A non-transient error, or the last failed attempt, is
 * thrown unchanged.
 */
export async function withTransientRetry<T>(fn: () => Promise<T>, options: BackoffOptions = {}): Promise<T> {
  const retries = options.retries ?? 4;
  const baseMs = options.baseMs ?? 500;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      if (attempt >= retries || !(options.isRetryable ?? isTransientSourceError)(err)) throw err;
      const delay = baseMs * 2 ** attempt;
      options.onRetry?.(attempt + 1, delay, err);
      await sleep(delay);
    }
  }
}
