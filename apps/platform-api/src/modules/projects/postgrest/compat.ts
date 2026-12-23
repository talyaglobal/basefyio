import { IncomingHttpHeaders } from 'http';
import { neutraliseCsvFormula, restCsvFormulaGuardOn } from '../../../common/csv/formula-guard';

/**
 * supabase-js / postgrest-js wire compatibility.
 *
 * basefyio's own SDKs read a `{data, count}` envelope, so the REST data API
 * cannot simply become PostgREST. Instead the behaviour is switched per
 * request: a caller that is recognisably a PostgREST client gets PostgREST's
 * wire format (bare arrays, `Content-Range`, `Prefer`, 406 for `.single()`,
 * `{code, message, details, hint}` errors); everyone else keeps today's
 * envelope byte for byte. The detection and the small header grammars live
 * here, with no Nest dependency, so they can be unit tested on their own.
 */

export type CompatMode = 'auto' | 'off' | 'always';

/** `REST_SUPABASE_COMPAT=auto|off|always` (default auto). */
export function compatMode(env: NodeJS.ProcessEnv = process.env): CompatMode {
  const raw = String(env.REST_SUPABASE_COMPAT ?? 'auto').toLowerCase();
  return raw === 'off' || raw === 'always' ? raw : 'auto';
}

const CLIENT_INFO = /^(supabase-(js|py|dart|swift|kt|csharp)|postgrest-(js|py|dart))/i;

function first(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

/** The query parameter that names the dialect explicitly: `?compat=postgrest` or `?compat=platform`. */
export const COMPAT_QUERY_PARAM = 'compat';

/** The response header that says which dialect answered (#327). */
export const DIALECT_HEADER = 'X-Basefyio-Dialect';

export type RestDialect = 'postgrest' | 'platform';

/**
 * An explicit dialect choice, from `X-Basefyio-Compat: postgrest|platform` or
 * `?compat=postgrest|platform` (#327). The header wins over the parameter.
 * Anything else (absent, another value) is no choice, and detection decides.
 */
export function explicitDialect(
  h: IncomingHttpHeaders,
  query?: Record<string, unknown> | null,
): RestDialect | null {
  const pick = (v: string): RestDialect | null => {
    const s = v.trim().toLowerCase();
    return s === 'postgrest' ? 'postgrest' : s === 'platform' ? 'platform' : null;
  };
  const fromHeader = pick(first(h['x-basefyio-compat']));
  if (fromHeader) return fromHeader;
  const raw = query?.[COMPAT_QUERY_PARAM];
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  return typeof value === 'string' ? pick(value) : null;
}

/**
 * Is this request from a PostgREST-speaking client?
 *
 * An explicit choice decides first: `X-Basefyio-Compat: postgrest|platform`
 * or `?compat=postgrest|platform` (for a client that cannot set headers, or
 * a fetch wrapper that drops them). Without one the request is detected:
 * supabase-js sends `X-Client-Info: supabase-js-node/<v>` (or `-web`) and
 * always an `Accept-Profile` / `Content-Profile`; bare postgrest-js sends the
 * profile headers only; a `vnd.pgrst` media type is PostgREST too. Nothing
 * basefyio-js or basefyio-python sends matches any of these.
 */
export function isSupabaseCompat(
  h: IncomingHttpHeaders,
  env: NodeJS.ProcessEnv = process.env,
  query?: Record<string, unknown> | null,
): boolean {
  const mode = compatMode(env);
  if (mode === 'off') return false;
  if (mode === 'always') return true;
  const explicit = explicitDialect(h, query);
  if (explicit) return explicit === 'postgrest';
  const ci = first(h['x-client-info']);
  return (
    CLIENT_INFO.test(ci) ||
    h['accept-profile'] !== undefined ||
    h['content-profile'] !== undefined ||
    /^application\/vnd\.pgrst\./i.test(first(h['accept']))
  );
}

export type CountMode = 'exact' | 'planned' | 'estimated';

export interface Prefer {
  return?: 'minimal' | 'representation' | 'headers-only';
  count?: CountMode;
  resolution?: 'merge-duplicates' | 'ignore-duplicates';
  missing?: 'default' | 'null';
  params?: 'single-object' | 'multiple-objects';
  /** Every `key=value` seen, for anything not modelled above. */
  raw: Map<string, string>;
}

/**
 * Parse a `Prefer` header. postgrest-js appends several values, which Node
 * joins with `, `: `return=representation, count=exact`. Unknown keys are
 * kept in `raw`; a key repeated keeps its last value.
 */
export function parsePrefer(header: string | string[] | undefined): Prefer {
  const out: Prefer = { raw: new Map() };
  const text = Array.isArray(header) ? header.join(',') : (header ?? '');
  for (const part of text.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim().toLowerCase();
    if (!key) continue;
    out.raw.set(key, value);
    switch (key) {
      case 'return':
        if (value === 'minimal' || value === 'representation' || value === 'headers-only') {
          out.return = value;
        }
        break;
      case 'count':
        if (value === 'exact' || value === 'planned' || value === 'estimated') out.count = value;
        break;
      case 'resolution':
        if (value === 'merge-duplicates' || value === 'ignore-duplicates') out.resolution = value;
        break;
      case 'missing':
        if (value === 'default' || value === 'null') out.missing = value;
        break;
      case 'params':
        if (value === 'single-object' || value === 'multiple-objects') out.params = value;
        break;
    }
  }
  return out;
}

const OBJECT_MEDIA = 'application/vnd.pgrst.object+json';
const ARRAY_MEDIA = 'application/vnd.pgrst.array+json';

/** `.single()` sends `Accept: application/vnd.pgrst.object+json[;nulls=stripped]`. */
export function wantsObject(accept: string | string[] | undefined): boolean {
  return first(accept).trim().toLowerCase().startsWith(OBJECT_MEDIA);
}

export const CSV_MEDIA = 'text/csv';

function jsonMedia(media: string): boolean {
  return media === '*/*' || media === 'application/*' || media === 'application/json' || media === OBJECT_MEDIA || media === ARRAY_MEDIA;
}

/** The media types of an Accept header in the order listed, `q=0` dropped. */
function acceptList(accept: string | string[] | undefined): string[] {
  return first(accept)
    .split(',')
    .map((part) => {
      const [media, ...params] = part.split(';').map((x) => x.trim().toLowerCase());
      const q = params.find((x) => x.startsWith('q='));
      return q && Number(q.slice(2)) === 0 ? '' : media;
    })
    .filter(Boolean);
}

/**
 * The media types this API can produce: JSON, and CSV for table reads and
 * function calls when `csv` is set (#442). Anything else that is a PostgREST media type
 * (`application/geo+json`, `vnd.pgrst.plan`, CSV elsewhere) is a clean 406
 * rather than JSON the client will not parse.
 */
export function acceptSupported(accept: string | string[] | undefined, opts: { csv?: boolean } = {}): boolean {
  if (!first(accept).trim()) return true;
  return acceptList(accept).some((media) => jsonMedia(media) || (opts.csv === true && (media === CSV_MEDIA || media === 'text/*')));
}

/**
 * Whether a table read or a function call answers in CSV: the first media type of Accept this API
 * serves is `text/csv` (PostgREST takes the first acceptable one too).
 */
export function wantsCsv(accept: string | string[] | undefined): boolean {
  for (const media of acceptList(accept)) {
    if (media === CSV_MEDIA || media === 'text/*') return true;
    if (jsonMedia(media)) return false;
  }
  return false;
}

function csvCell(v: unknown, neutraliseFormulas = false): string {
  if (v === null || v === undefined) return '';
  let s: string;
  if (v instanceof Date) s = v.toISOString();
  else if (Buffer.isBuffer(v)) s = `\\x${v.toString('hex')}`;
  else if (typeof v === 'object') s = JSON.stringify(v);
  else s = String(v);
  // #586: numbers, booleans and dates can never start a formula; text can.
  if (neutraliseFormulas && typeof v === 'string') s = neutraliseCsvFormula(s);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Rows as CSV (RFC 4180): a header line with the column names of the first
 * row, then one line per row. NULL is an empty field; JSON and arrays are
 * their JSON text. No rows, no body (as PostgREST).
 */
export function rowsToCsv(
  rows: Record<string, unknown>[],
  opts: { neutraliseFormulas?: boolean } = {},
): string {
  if (!rows.length) return '';
  // #586: formula cells get a leading apostrophe when the caller asks (the project's
  // setting) or REST_CSV_FORMULA_GUARD=on (see formula-guard.ts).
  const guard = opts.neutraliseFormulas ?? restCsvFormulaGuardOn();
  const cols = Object.keys(rows[0]);
  const lines = [cols.map((c) => csvCell(c, guard)).join(',')];
  for (const row of rows) lines.push(cols.map((c) => csvCell(row[c], guard)).join(','));
  return lines.join('\n');
}

/** A CSV request body that cannot be read as rows; the message names what is wrong. */
export class CsvBodyError extends Error {}

/** Most rows a CSV body may carry; a JSON body is bounded by the same 10 MB limit, not a row count. */
const MAX_CSV_ROWS = 100_000;
/** Widest CSV header taken: the most columns a Postgres table can have. */
const MAX_CSV_COLUMNS = 1600;
/**
 * Most values (rows x header columns) a CSV body may carry. Each one costs heap as a row property,
 * so without it 10 MB of empty fields under a wide header held hundreds of MB per request.
 */
const MAX_CSV_CELLS = 500_000;
/** Longest single CSV value (or column name), in characters after unquoting: 1 MiB. */
const MAX_CSV_FIELD_CHARS = 1024 * 1024;

const QUOTE = 0x22;
const COMMA = 0x2c;
const LF = 0x0a;
const CR = 0x0d;

const fieldTooLong = () =>
  new CsvBodyError(`CSV has a value longer than ${MAX_CSV_FIELD_CHARS} characters; send large values in a JSON body`);

/**
 * A `Content-Type: text/csv` request body as rows (#442), the way PostgREST reads one for a bulk
 * insert: RFC 4180 (quoted fields, `""` inside quotes, CRLF or LF), the first line names the
 * columns, every value is text for Postgres to cast, an empty field is an empty string and the
 * word `NULL` is SQL null. A row with more or fewer fields than the header is refused.
 *
 * One pass over the text that builds rows as it goes and stops as soon as a cap (header width,
 * rows, rows x columns, value length) is passed, so memory stays bounded whatever the body holds.
 * Values are slices of the body (a quoted value is its pieces between `""` escapes, joined once),
 * never built a character at a time: that cost tens of bytes of heap per character. Other faults
 * keep their old order: a broken quote anywhere wins, then a bad header, then a line with the
 * wrong number of fields (the first one).
 */
export function csvToRows(text: string): Record<string, unknown>[] {
  let header: string[] | null = null;
  const rows: Record<string, unknown>[] = [];
  /** A header or field-count fault, thrown once the whole body has parsed (as before). */
  let deferred: CsvBodyError | null = null;
  let headerBad = false;
  let dataRecords = 0;

  // The fields of the record being read; once a record has more fields than can be used (the
  // header cap, or the header width for a row) the rest are only counted.
  let fields: string[] = [];
  let fieldCount = 0;
  const keep = () => (header === null ? MAX_CSV_COLUMNS : headerBad || deferred ? 0 : header.length);
  const endField = (value: string) => {
    fieldCount++;
    if (fieldCount <= keep()) fields.push(value);
    else if (header === null) throw new CsvBodyError(`CSV header has more than ${MAX_CSV_COLUMNS} columns`);
  };
  const endRecord = (value: string) => {
    endField(value);
    if (header === null) {
      header = fields;
      if (header.some((h) => h === '')) deferred = new CsvBodyError('CSV header has an empty column name');
      else if (new Set(header).size !== header.length) deferred = new CsvBodyError('CSV header names a column twice');
      headerBad = deferred !== null;
    } else if (!headerBad) {
      dataRecords++;
      if (dataRecords > MAX_CSV_ROWS) throw new CsvBodyError(`CSV body has more than ${MAX_CSV_ROWS} rows`);
      if (dataRecords * header.length > MAX_CSV_CELLS) {
        throw new CsvBodyError(`CSV body has more than ${MAX_CSV_CELLS} values (rows x columns); split it into smaller inserts`);
      }
      if (!deferred) {
        if (fieldCount !== header.length) {
          deferred = new CsvBodyError(`CSV line ${dataRecords + 1} has ${fieldCount} fields, the header has ${header.length}`);
        } else {
          const row: Record<string, unknown> = {};
          header.forEach((col, j) => {
            row[col] = fields[j] === 'NULL' ? null : fields[j];
          });
          rows.push(row);
        }
      }
    }
    fields = [];
    fieldCount = 0;
  };

  // RFC 4180 records; a trailing line break does not make an empty record.
  const n = text.length;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  /** Where the current field's text starts (unquoted fields). */
  let fieldStart = i;
  /** The value of a quoted field just closed; only a separator or the end may follow it. */
  let quotedValue: string | null = null;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch === COMMA) {
      endField(quotedValue ?? text.slice(fieldStart, i));
      quotedValue = null;
      fieldStart = ++i;
    } else if (ch === LF || ch === CR) {
      endRecord(quotedValue ?? text.slice(fieldStart, i));
      quotedValue = null;
      i += ch === CR && text.charCodeAt(i + 1) === LF ? 2 : 1;
      fieldStart = i;
    } else if (ch === QUOTE) {
      if (i > fieldStart) throw new CsvBodyError('CSV has a quote inside an unquoted field');
      const parts: string[] = [];
      let length = 0;
      let from = i + 1;
      for (;;) {
        const q = text.indexOf('"', from);
        if (length + ((q === -1 ? n : q) - from) > MAX_CSV_FIELD_CHARS) throw fieldTooLong();
        if (q === -1) throw new CsvBodyError('CSV has an unterminated quoted field');
        if (text.charCodeAt(q + 1) === QUOTE) {
          // `""` is one quote: keep the text up to and including the first of the two.
          parts.push(text.slice(from, q + 1));
          length += q + 1 - from;
          from = q + 2;
          continue;
        }
        parts.push(text.slice(from, q));
        i = q + 1;
        break;
      }
      quotedValue = parts.length === 1 ? parts[0] : parts.join('');
      if (i < n) {
        const next = text.charCodeAt(i);
        if (next !== COMMA && next !== LF && next !== CR) throw new CsvBodyError('CSV has characters after a closing quote');
      }
    } else {
      i++;
      if (i - fieldStart > MAX_CSV_FIELD_CHARS) throw fieldTooLong();
    }
  }
  const last = quotedValue ?? text.slice(fieldStart, n);
  if (last !== '' || fieldCount > 0) endRecord(last);
  if (deferred) throw deferred;
  return rows;
}

/**
 * The `Range` request header (`items=0-9`) as a page. Unit-less or `items`
 * only; postgrest-js never sends it (`.range()` is `offset`/`limit` params)
 * so this is a courtesy to hand-written callers. `null` when absent or
 * malformed.
 */
export function parseRangeHeader(
  range: string | string[] | undefined,
  rangeUnit?: string | string[] | undefined,
): { offset: number; limit?: number } | null {
  const unit = first(rangeUnit).trim().toLowerCase();
  if (unit && unit !== 'items') return null;
  let raw = first(range).trim();
  if (!raw) return null;
  raw = raw.replace(/^items=/i, '');
  const m = raw.match(/^(\d+)-(\d*)$/);
  if (!m) return null;
  const offset = parseInt(m[1], 10);
  if (m[2] === '') return { offset };
  const to = parseInt(m[2], 10);
  if (to < offset) return null;
  return { offset, limit: to - offset + 1 };
}

/**
 * The `Content-Range` response header: `<from>-<to>/<total>`, `*` for an
 * empty page or an unknown total. postgrest-js reads only the part after the
 * slash, and only when it asked for a count.
 */
export function contentRange(offset: number, n: number, total: number | null | undefined): string {
  const tot = total === null || total === undefined ? '*' : String(total);
  if (n <= 0) return `*/${tot}`;
  return `${offset}-${offset + n - 1}/${tot}`;
}

/** 206 when the page is a strict subset of a known total, else 200. */
export function rangeStatus(offset: number, n: number, total: number | null | undefined): 200 | 206 {
  if (total === null || total === undefined) return 200;
  return offset > 0 || offset + n < total ? 206 : 200;
}

/** `Accept-Profile` (reads) / `Content-Profile` (writes) must be `public`. */
export function requestedProfile(
  h: IncomingHttpHeaders,
  method: string,
): string | undefined {
  const key = method === 'GET' || method === 'HEAD' ? 'accept-profile' : 'content-profile';
  const v = first(h[key]).trim();
  return v === '' ? undefined : v;
}

/** The `columns=` hint of an insert: `"a","b"` → `['a', 'b']`. */
export function parseColumnsParam(raw: string | string[] | undefined): string[] | undefined {
  const text = first(raw).trim();
  if (!text) return undefined;
  return text
    .split(',')
    .map((c) => c.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
}
