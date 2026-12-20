import { isUtf8 } from 'buffer';

/**
 * MySQL column types to PostgreSQL, and MySQL values to the text COPY reads (plan: migration-sources, section
 * 2(c)). The mapping is a table, not a guess: every MySQL type is named in MYSQL_TYPE_MAP, and a type that is not
 * there becomes `text` with a warning, never a silent loss. A value that cannot be carried exactly (a NUL in
 * text, bytes that are not UTF-8 in a text column) fails its table with a reason; zero dates become NULL and are
 * counted per table.
 *
 * Values arrive as the raw bytes of MySQL's text protocol (the driver's typeCast is off), so nothing passes
 * through a JavaScript number: integers, decimals and floats keep every digit the server sent.
 */

/** A column as information_schema.COLUMNS describes it (names lower-cased where MySQL is case-insensitive). */
export interface MysqlColumn {
  name: string;
  position: number;
  /** DATA_TYPE, lower case: "int", "varchar", "enum". */
  dataType: string;
  /** COLUMN_TYPE, lower case: "int unsigned", "tinyint(1)", "enum('a','b')". */
  columnType: string;
  nullable: boolean;
  /** COLUMN_DEFAULT as the server reports it. */
  default: string | null;
  /** EXTRA, lower case: "auto_increment", "default_generated", "on update current_timestamp", "stored generated". */
  extra: string;
  charLength: number | null;
  precision: number | null;
  scale: number | null;
  datetimePrecision: number | null;
  collation: string | null;
}

/** How a value of a column is turned into COPY text. */
export type ValueKind =
  | 'integer'
  | 'decimal'
  | 'float'
  | 'boolean-int'
  | 'bit-boolean'
  | 'bits'
  | 'text'
  | 'binary'
  | 'date'
  | 'datetime'
  | 'timestamp'
  | 'interval'
  | 'json'
  | 'set'
  | 'unknown';

export interface ColumnMapping {
  column: string;
  pgType: string;
  kind: ValueKind;
  /** Read through `ST_AsText(col)` (spatial types arrive as WKT text). */
  readAsText?: boolean;
  /** enum: the allowed values, for the CHECK constraint added after the data. */
  enumValues?: string[];
  /** bit(n), n > 1. */
  bits?: number;
  /** AUTO_INCREMENT: an identity column. */
  identity?: boolean;
  /** Shown once per run for this type, in the report. */
  warning?: string;
}

/**
 * The type table, also printed in the docs. `tinyint(1)` becomes boolean only when every value at the source is
 * 0, 1 or NULL (checked at the run); otherwise smallint.
 */
export const MYSQL_TYPE_MAP: ReadonlyArray<{ mysql: string; postgres: string; note?: string }> = [
  { mysql: 'tinyint(1)', postgres: 'boolean', note: 'only when every value is 0, 1 or NULL; otherwise smallint' },
  { mysql: 'tinyint, tinyint unsigned', postgres: 'smallint' },
  { mysql: 'smallint', postgres: 'smallint' },
  { mysql: 'smallint unsigned, mediumint, mediumint unsigned, int, integer', postgres: 'integer' },
  { mysql: 'int unsigned', postgres: 'bigint' },
  { mysql: 'bigint', postgres: 'bigint' },
  { mysql: 'bigint unsigned', postgres: 'numeric(20,0)', note: 'bigint when it is AUTO_INCREMENT (an identity column)' },
  { mysql: 'decimal(p,s), numeric(p,s)', postgres: 'numeric(p,s)' },
  { mysql: 'float', postgres: 'real' },
  { mysql: 'double, real', postgres: 'double precision' },
  { mysql: 'bit(1)', postgres: 'boolean' },
  { mysql: 'bit(n)', postgres: 'bit(n)' },
  { mysql: 'char(n)', postgres: 'char(n)' },
  { mysql: 'varchar(n)', postgres: 'varchar(n)' },
  { mysql: 'tinytext, text, mediumtext, longtext', postgres: 'text' },
  { mysql: 'binary, varbinary, tinyblob, blob, mediumblob, longblob', postgres: 'bytea' },
  { mysql: 'date', postgres: 'date', note: 'zero dates become NULL and are counted' },
  { mysql: 'datetime(p)', postgres: 'timestamp(p)', note: 'zero dates become NULL and are counted' },
  { mysql: 'timestamp(p)', postgres: 'timestamptz(p)', note: 'read in UTC' },
  { mysql: 'time(p)', postgres: 'interval', note: 'MySQL TIME is a duration (-838:59:59 to 838:59:59)' },
  { mysql: 'year', postgres: 'smallint' },
  { mysql: 'json', postgres: 'jsonb' },
  { mysql: 'enum(...)', postgres: 'text', note: 'with a CHECK constraint on the allowed values' },
  { mysql: 'set(...)', postgres: 'text[]' },
  { mysql: 'geometry, point, linestring, polygon and the other spatial types', postgres: 'text', note: 'as WKT, with a warning' },
  { mysql: 'uuid (MariaDB)', postgres: 'uuid' },
  { mysql: 'inet4, inet6 (MariaDB)', postgres: 'inet' },
  { mysql: 'any other type', postgres: 'text', note: 'with a warning' },
];

const SPATIAL = new Set(['geometry', 'point', 'linestring', 'polygon', 'multipoint', 'multilinestring', 'multipolygon', 'geometrycollection', 'geomcollection']);
const TEXTS = new Set(['tinytext', 'text', 'mediumtext', 'longtext']);
const BINARIES = new Set(['binary', 'varbinary', 'tinyblob', 'blob', 'mediumblob', 'longblob']);

/** The largest enum a CHECK constraint is written for; a larger one stays plain text. */
export const MAX_ENUM_CHECK_VALUES = 4096;

const intOr = (v: number | null, fallback: number) => (v !== null && Number.isInteger(v) && v >= 0 ? v : fallback);

/** Precision 0..6 for timestamp(p) and time types. */
const fsp = (c: MysqlColumn) => Math.min(6, intOr(c.datetimePrecision, 0));

/**
 * The PostgreSQL column for a MySQL column. `tinyintIsBoolean` says the source holds only 0, 1 and NULL in this
 * tinyint(1) column (the run checks it; validate assumes it).
 */
export function mapColumn(c: MysqlColumn, opts: { tinyintIsBoolean?: boolean } = {}): ColumnMapping {
  const t = c.dataType.toLowerCase();
  const full = c.columnType.toLowerCase();
  const unsigned = /\bunsigned\b/.test(full);
  const identity = /\bauto_increment\b/.test(c.extra.toLowerCase());
  const base = { column: c.name };
  switch (t) {
    case 'tinyint':
      if (/^tinyint\(1\)(?!\s*unsigned)/.test(full) && opts.tinyintIsBoolean && !identity) return { ...base, pgType: 'boolean', kind: 'boolean-int' };
      return { ...base, pgType: 'smallint', kind: 'integer', identity };
    case 'smallint':
      return { ...base, pgType: unsigned ? 'integer' : 'smallint', kind: 'integer', identity };
    case 'mediumint':
    case 'int':
    case 'integer':
      return { ...base, pgType: t !== 'mediumint' && unsigned ? 'bigint' : 'integer', kind: 'integer', identity };
    case 'bigint':
      // An identity must be an integer type: an unsigned AUTO_INCREMENT key above 2^63-1 fails its table's copy.
      return { ...base, pgType: unsigned && !identity ? 'numeric(20,0)' : 'bigint', kind: 'integer', identity };
    case 'decimal':
    case 'numeric':
    case 'dec':
    case 'fixed': {
      const p = Math.min(1000, Math.max(1, intOr(c.precision, 10)));
      const s = Math.min(p, intOr(c.scale, 0));
      return { ...base, pgType: `numeric(${p},${s})`, kind: 'decimal' };
    }
    case 'float':
      return { ...base, pgType: 'real', kind: 'float' };
    case 'double':
    case 'double precision':
    case 'real':
      return { ...base, pgType: 'double precision', kind: 'float' };
    case 'bit': {
      const n = Math.min(64, Math.max(1, intOr(c.precision, Number(/bit\((\d+)\)/.exec(full)?.[1] ?? 1))));
      return n === 1 ? { ...base, pgType: 'boolean', kind: 'bit-boolean' } : { ...base, pgType: `bit(${n})`, kind: 'bits', bits: n };
    }
    case 'char':
      return { ...base, pgType: `char(${Math.min(10485760, Math.max(1, intOr(c.charLength, 1)))})`, kind: 'text' };
    case 'varchar':
      return { ...base, pgType: `varchar(${Math.min(10485760, Math.max(1, intOr(c.charLength, 255)))})`, kind: 'text' };
    case 'date':
      return { ...base, pgType: 'date', kind: 'date' };
    case 'datetime':
      return { ...base, pgType: `timestamp(${fsp(c)})`, kind: 'datetime' };
    case 'timestamp':
      return { ...base, pgType: `timestamptz(${fsp(c)})`, kind: 'timestamp' };
    case 'time':
      return { ...base, pgType: 'interval', kind: 'interval' };
    case 'year':
      return { ...base, pgType: 'smallint', kind: 'integer' };
    case 'json':
      return { ...base, pgType: 'jsonb', kind: 'json' };
    case 'enum': {
      const values = parseEnumValues(c.columnType);
      return {
        ...base,
        pgType: 'text',
        kind: 'text',
        ...(values && values.length <= MAX_ENUM_CHECK_VALUES ? { enumValues: values } : {}),
      };
    }
    case 'set':
      return { ...base, pgType: 'text[]', kind: 'set' };
    case 'uuid':
      return { ...base, pgType: 'uuid', kind: 'text' };
    case 'inet4':
    case 'inet6':
      return { ...base, pgType: 'inet', kind: 'text' };
  }
  if (TEXTS.has(t)) return { ...base, pgType: 'text', kind: 'text' };
  if (BINARIES.has(t)) return { ...base, pgType: 'bytea', kind: 'binary' };
  if (SPATIAL.has(t)) {
    return {
      ...base,
      pgType: 'text',
      kind: 'text',
      readAsText: true,
      warning: `Spatial columns (${t}) are copied as WKT text; a project database has no spatial type for them.`,
    };
  }
  return { ...base, pgType: 'text', kind: 'unknown', warning: `Columns of the MySQL type ${t.slice(0, 40)} are copied as text.` };
}

/** Whether a column is a tinyint(1) the run must check before it can be boolean. */
export function isBooleanCandidate(c: MysqlColumn): boolean {
  return c.dataType.toLowerCase() === 'tinyint' && /^tinyint\(1\)(?!\s*unsigned)/.test(c.columnType.toLowerCase()) && !/\bauto_increment\b/.test(c.extra.toLowerCase());
}

/**
 * The values of `enum('a','b''c')` or `set(...)` as COLUMN_TYPE writes them (a quote doubled, a backslash
 * escaped). Null when the text is not a list of quoted values.
 */
export function parseEnumValues(columnType: string): string[] | null {
  const m = /^\s*(?:enum|set)\s*\(([\s\S]*)\)\s*$/i.exec(columnType);
  if (!m) return null;
  const body = m[1];
  const out: string[] = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /[\s,]/.test(body[i])) i++;
    if (i >= body.length) break;
    if (body[i] !== "'") return null;
    i++;
    let v = '';
    for (;;) {
      if (i >= body.length) return null;
      const ch = body[i];
      if (ch === "'" && body[i + 1] === "'") {
        v += "'";
        i += 2;
      } else if (ch === "'") {
        i++;
        break;
      } else if (ch === '\\' && i + 1 < body.length) {
        v += body[i + 1];
        i += 2;
      } else {
        v += ch;
        i++;
      }
    }
    out.push(v);
  }
  return out;
}

/** A value that cannot be carried exactly: its table is not copied, and the reason is reported. */
export class MysqlValueError extends Error {
  constructor(
    readonly column: string,
    readonly reason: string,
  ) {
    super(`${reason} (column ${column.slice(0, 64)})`);
    this.name = 'MysqlValueError';
  }
}

/** Per-table counts of values the copy changed on purpose. */
export interface ValueStats {
  zeroDates: number;
}

const COPY_ESCAPES: Record<string, string> = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** Text as COPY's text format reads it. A NUL cannot be stored in PostgreSQL text: refused. */
export function copyEscape(s: string, column: string): string {
  if (s.includes('\u0000')) throw new MysqlValueError(column, 'A text value holds a NUL character, which PostgreSQL text cannot store');
  return s.replace(/[\\\n\r\t]/g, (ch) => COPY_ESCAPES[ch]);
}

function utf8(buf: Buffer, column: string): string {
  if (!isUtf8(buf)) throw new MysqlValueError(column, 'A text value is not valid UTF-8');
  return buf.toString('utf8');
}

const INTEGER = /^-?\d{1,20}$/;
const DECIMAL = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;
const FLOAT = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d{1,3})?$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const INTERVAL = /^-?\d{1,3}:\d{2}:\d{2}(?:\.\d{1,6})?$/;

/** A zero or partly zero date ('0000-00-00', '2024-00-10', year 0): PostgreSQL has none of these. */
function isZeroDate(s: string): boolean {
  const m = DATE.exec(s);
  if (!m) return false;
  return m[1] === '0000' || m[2] === '00' || m[3] === '00';
}

/** An element of a PostgreSQL array literal, quoted. */
function arrayElement(v: string): string {
  return `"${v.replace(/[\\"]/g, (ch) => `\\${ch}`)}"`;
}

/**
 * One value as COPY text. `raw` is the column's bytes in MySQL's text protocol (null for NULL). Throws
 * MysqlValueError for a value that cannot be carried exactly.
 */
export function copyValue(m: ColumnMapping, raw: Buffer | null, stats: ValueStats): string {
  if (raw === null || raw === undefined) return '\\N';
  const col = m.column;
  switch (m.kind) {
    case 'integer':
    case 'decimal':
    case 'float': {
      const s = raw.toString('latin1').trim();
      const ok = m.kind === 'integer' ? INTEGER.test(s) : m.kind === 'decimal' ? DECIMAL.test(s) : FLOAT.test(s);
      if (!ok) throw new MysqlValueError(col, 'A numeric value could not be read');
      return s;
    }
    case 'boolean-int': {
      const s = raw.toString('latin1');
      if (s === '0') return 'f';
      if (s === '1') return 't';
      throw new MysqlValueError(col, 'A tinyint(1) value is neither 0 nor 1');
    }
    case 'bit-boolean':
      return raw.some((b) => b !== 0) ? 't' : 'f';
    case 'bits': {
      const n = m.bits ?? raw.length * 8;
      let bits = '';
      for (const b of raw) bits += b.toString(2).padStart(8, '0');
      bits = bits.length >= n ? bits.slice(bits.length - n) : bits.padStart(n, '0');
      return bits;
    }
    case 'binary':
      return `\\\\x${raw.toString('hex')}`;
    case 'date':
    case 'datetime':
    case 'timestamp': {
      const s = raw.toString('latin1').trim();
      if (isZeroDate(s)) {
        stats.zeroDates++;
        return '\\N';
      }
      if (!DATE.test(s) || /[^0-9 :.\-]/.test(s)) throw new MysqlValueError(col, 'A date value could not be read');
      // The session runs in UTC (time_zone = '+00:00'), so a TIMESTAMP is read as UTC.
      return m.kind === 'timestamp' ? `${s}+00` : s;
    }
    case 'interval': {
      const s = raw.toString('latin1').trim();
      if (!INTERVAL.test(s)) throw new MysqlValueError(col, 'A time value could not be read');
      return s;
    }
    case 'set': {
      const s = utf8(raw, col);
      if (s === '') return '{}';
      return copyEscape(`{${s.split(',').map(arrayElement).join(',')}}`, col);
    }
    case 'json':
    case 'text':
    case 'unknown':
      return copyEscape(utf8(raw, col), col);
  }
}

/** One row (the columns in mapping order) as one COPY line, newline included. */
export function copyLine(mappings: readonly ColumnMapping[], row: ReadonlyArray<Buffer | null>, stats: ValueStats): string {
  if (!Array.isArray(row) || row.length !== mappings.length) throw new MysqlValueError('(row)', 'A row did not carry the expected columns');
  let line = '';
  for (let i = 0; i < mappings.length; i++) {
    if (i > 0) line += '\t';
    line += copyValue(mappings[i], row[i] ?? null, stats);
  }
  return `${line}\n`;
}
