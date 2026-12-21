import { createHash } from 'crypto';
import type { NotMigratedEntry } from '../../progress';
import { quoteIdent } from '../postgres/postgres-source';
import { ExactNumber, exactJsonText } from './exact-json';

/**
 * The PostgreSQL schema and the COPY text for a source reached over a REST API whose collections have typed fields
 * (PocketBase, Appwrite). The source module turns its collection definitions into `RestTable`s (which column type
 * each field gets, the primary key, the indexes and foreign keys it can carry); this module writes the statements in
 * the form a dump writes them (`public."name"`, `ALTER TABLE ONLY ... ADD CONSTRAINT ... FOREIGN KEY`), so the shared
 * schema steps apply them, hold the foreign keys back until the data is in and honour the index and foreign-key
 * choice. Every name is only ever written as a quoted identifier; nothing the source sends is pasted as SQL.
 *
 * Values arrive as JSON (records or documents). Each column says how its JSON value becomes COPY text; a value that
 * cannot be carried exactly (a NUL in text, a number where text was declared, a date that cannot be read) fails its
 * table with a reason, never silently.
 */

/** How a JSON value of a column is written. Arrays hold elements of the named kind. */
export type RestValueKind =
  | 'text'
  | 'integer'
  | 'float'
  | 'boolean'
  | 'timestamptz'
  | 'jsonb'
  | 'text[]'
  | 'integer[]'
  | 'float[]'
  | 'boolean[]'
  | 'timestamptz[]';

export interface RestColumn {
  /** The column name in PostgreSQL. */
  name: string;
  /** The key of the value in a record. */
  source: string;
  pgType: string;
  kind: RestValueKind;
  /** An empty string is written as NULL (a date or a reference the source keeps as ""). */
  emptyIsNull?: boolean;
  notNull?: boolean;
  /** DEFAULT CURRENT_TIMESTAMP (a creation time the source fills in). */
  defaultNow?: boolean;
}

export interface RestIndex {
  name: string;
  unique: boolean;
  columns: Array<{ name: string; desc?: boolean }>;
  /** A partial index on "column <> ''" (the only filter carried). */
  whereNotEmpty?: string;
}

export interface RestForeignKey {
  name: string;
  column: string;
  /** The target table's name in `public`. */
  refTable: string;
  refColumn: string;
  onDelete: 'CASCADE' | 'SET NULL' | 'NO ACTION' | 'RESTRICT';
}

export interface RestTable {
  /** The table name in `public`. */
  name: string;
  /** Where it comes from (a collection name, or "database/collection"). */
  source: string;
  columns: RestColumn[];
  primaryKey: string[];
  indexes: RestIndex[];
  foreignKeys: RestForeignKey[];
  /** What of its definition does not come across (named in "Not migrated"); `name` is "table.field". */
  notes?: Array<{ kind: string; name: string; reason: string }>;
  /** Shown once per run in the report (a field type copied as jsonb). */
  warnings?: string[];
}

export interface RestSchemaPlan {
  /** Tables, indexes and foreign keys, in apply order. */
  statements: string[];
  /** The tables that can be copied, with how each column is written. */
  mappings: Map<string, RestColumn[]>;
  skippedTables: Array<{ name: string; reason: string }>;
  notMigrated: NotMigratedEntry[];
  warnings: string[];
}

/** The longest identifier PostgreSQL keeps (NAMEDATALEN - 1 bytes); a longer one would be cut silently. */
export const MAX_PG_IDENT_BYTES = 63;
export const MAX_PG_COLUMNS = 1600;
/** Entries named in "Not migrated" by the schema plan; the rest of each kind are counted. */
export const SCHEMA_NOT_MIGRATED_NAMED = 200;

// eslint-disable-next-line no-control-regex
export const plausiblePgName = (v: string) => typeof v === 'string' && v.length > 0 && !/[\u0000-\u001f\u007f]/.test(v) && Buffer.byteLength(v) <= MAX_PG_IDENT_BYTES;

function cutBytes(s: string, max: number): string {
  let out = '';
  for (const ch of s) {
    if (Buffer.byteLength(out + ch) > max) break;
    out += ch;
  }
  return out;
}

/** A schema-unique name for an index or constraint: the source's own when free, else `<table>_<suffix>`, hashed when long. */
export function uniqueName(used: Set<string>, table: string, suffix: string, own?: string): string {
  const plain = `${table}_${suffix}`;
  for (const candidate of own ? [own, plain] : [plain]) {
    if (plausiblePgName(candidate) && !used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  for (let n = 0; ; n++) {
    const hash = createHash('sha1').update(`${plain}\u0000${n}`).digest('hex').slice(0, 8);
    const name = `${cutBytes(plain, MAX_PG_IDENT_BYTES - 9)}_${hash}`;
    if (!used.has(name)) {
      used.add(name);
      return name;
    }
  }
}

/** A small "named, then counted" list for one kind of not-migrated object. */
export class NotMigratedList {
  private named = 0;
  private readonly rest = new Map<string, { count: number; reason: string }>();
  constructor(private readonly out: NotMigratedEntry[]) {}

  add(kind: string, name: string, reason: string): void {
    if (this.named < SCHEMA_NOT_MIGRATED_NAMED) {
      this.named++;
      this.out.push({ kind, name: name.slice(0, 160), count: 1, reason });
      return;
    }
    const key = `${kind}\u0000${reason}`;
    const r = this.rest.get(key) ?? { count: 0, reason };
    r.count++;
    this.rest.set(key, r);
  }

  flush(): void {
    for (const [key, r] of this.rest) {
      const kind = key.split('\u0000')[0];
      this.out.push({ kind, count: r.count, reason: `${r.reason} (beyond the first ${SCHEMA_NOT_MIGRATED_NAMED} objects, which are listed by name)` });
    }
    this.rest.clear();
  }
}

/** The schema for `tables` (already the pick). */
export function buildRestSchema(tables: readonly RestTable[]): RestSchemaPlan {
  const notMigrated: NotMigratedEntry[] = [];
  const list = new NotMigratedList(notMigrated);
  const statements: string[] = [];
  const indexStatements: string[] = [];
  const fkStatements: string[] = [];
  const mappings = new Map<string, RestColumn[]>();
  const skippedTables: Array<{ name: string; reason: string }> = [];
  const used = new Set<string>();
  const created = new Set<string>();
  const warnings = new Set<string>();

  for (const t of tables) {
    for (const w of t.warnings ?? []) warnings.add(w);
    for (const n of t.notes ?? []) list.add(n.kind, n.name, n.reason);
    if (!plausiblePgName(t.name)) {
      skippedTables.push({ name: t.name.slice(0, 128), reason: 'Its name is longer than PostgreSQL allows (63 bytes) or holds a control character.' });
      continue;
    }
    if (t.columns.length === 0) {
      skippedTables.push({ name: t.name, reason: 'It has no fields that can be copied.' });
      continue;
    }
    if (t.columns.length > MAX_PG_COLUMNS) {
      skippedTables.push({ name: t.name, reason: `It has ${t.columns.length} fields; a PostgreSQL table holds at most ${MAX_PG_COLUMNS}.` });
      continue;
    }
    if (t.columns.some((c) => !plausiblePgName(c.name))) {
      skippedTables.push({ name: t.name, reason: 'A field name is longer than PostgreSQL allows (63 bytes) or holds a control character.' });
      continue;
    }
    if (new Set(t.columns.map((c) => c.name)).size !== t.columns.length) {
      skippedTables.push({ name: t.name, reason: 'Two of its fields have the same name.' });
      continue;
    }
    const table = `public.${quoteIdent(t.name)}`;
    const has = (name: string) => t.columns.some((c) => c.name === name);
    const defs = t.columns.map((c) => {
      let def = `${quoteIdent(c.name)} ${c.pgType}`;
      if (c.defaultNow) def += ' DEFAULT CURRENT_TIMESTAMP';
      if (c.notNull) def += ' NOT NULL';
      return def;
    });
    if (t.primaryKey.length && t.primaryKey.every(has)) {
      defs.push(`CONSTRAINT ${quoteIdent(uniqueName(used, t.name, 'pkey'))} PRIMARY KEY (${t.primaryKey.map(quoteIdent).join(', ')})`);
    }
    statements.push(`CREATE TABLE ${table} (${defs.join(', ')})`);
    mappings.set(t.name, t.columns);
    created.add(t.name);

    for (const ix of t.indexes) {
      if (!ix.columns.length || !ix.columns.every((k) => has(k.name)) || (ix.whereNotEmpty && !has(ix.whereNotEmpty))) {
        list.add('index', `${t.name}.${ix.name}`, 'It names a field that is not copied, so it is not migrated.');
        continue;
      }
      const name = quoteIdent(uniqueName(used, t.name, 'idx', plausiblePgName(ix.name) ? ix.name : undefined));
      const keys = ix.columns.map((k) => `${quoteIdent(k.name)}${k.desc ? ' DESC' : ''}`).join(', ');
      const where = ix.whereNotEmpty ? ` WHERE (${quoteIdent(ix.whereNotEmpty)} <> '')` : '';
      indexStatements.push(`CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${name} ON ${table} USING btree (${keys})${where}`);
    }
  }

  // Foreign keys once every table is known: a key to a table this plan does not create is left out.
  for (const t of tables) {
    if (!created.has(t.name)) continue;
    for (const fk of t.foreignKeys) {
      if (!created.has(fk.refTable) || !plausiblePgName(fk.column) || !plausiblePgName(fk.refColumn)) {
        list.add('foreign key', `${t.name}.${fk.column}`, 'The collection it references is not part of this migration, so the reference is kept as text without a foreign key.');
        continue;
      }
      const name = quoteIdent(uniqueName(used, t.name, `${fk.column}_fkey`, plausiblePgName(fk.name) ? fk.name : undefined));
      fkStatements.push(
        `ALTER TABLE ONLY public.${quoteIdent(t.name)} ADD CONSTRAINT ${name} FOREIGN KEY (${quoteIdent(fk.column)}) ` +
          `REFERENCES public.${quoteIdent(fk.refTable)}(${quoteIdent(fk.refColumn)}) ON DELETE ${fk.onDelete}`,
      );
    }
  }
  for (const s of skippedTables) list.add('table', s.name, s.reason);
  list.flush();
  return { statements: [...statements, ...indexStatements, ...fkStatements], mappings, skippedTables, notMigrated, warnings: [...warnings] };
}

// ── Values ──

/** A value that cannot be carried exactly: its table is not copied, and the reason is reported. */
export class RestValueError extends Error {
  constructor(
    readonly column: string,
    readonly reason: string,
  ) {
    super(`${reason} (field ${column.slice(0, 64)})`);
    this.name = 'RestValueError';
  }
}

const COPY_ESCAPES: Record<string, string> = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function checkText(s: string, column: string): string {
  if (s.includes('\u0000')) throw new RestValueError(column, 'A text value holds a NUL character, which PostgreSQL text cannot store');
  if (LONE_SURROGATE.test(s)) throw new RestValueError(column, 'A text value is not valid Unicode (a lone UTF-16 surrogate)');
  return s;
}

/** Text as COPY's text format reads it. */
export function copyEscape(s: string, column: string): string {
  return checkText(s, column).replace(/[\\\n\r\t]/g, (ch) => COPY_ESCAPES[ch]);
}

const INTEGER = /^-?\d{1,19}$/;
const FLOAT = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
/** "2024-05-06 07:08:09.123Z" (PocketBase), "2024-05-06T07:08:09.123+00:00" (Appwrite), a date alone. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;

type Scalar = 'text' | 'integer' | 'float' | 'boolean' | 'timestamptz';

/** One scalar as text (not yet escaped for COPY); null for a NULL. */
function scalarText(kind: Scalar, v: unknown, col: string, emptyIsNull: boolean): string | null {
  if (v === null || v === undefined) return null;
  switch (kind) {
    case 'text':
      if (typeof v === 'string') return checkText(v, col);
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
      if (v instanceof ExactNumber) return v.text;
      throw new RestValueError(col, 'A text field holds a value that is not text');
    case 'integer': {
      const s = v instanceof ExactNumber ? v.text : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : null;
      if (s === null || !INTEGER.test(s) || BigInt(s) > 9223372036854775807n || BigInt(s) < -9223372036854775808n) {
        throw new RestValueError(col, 'An integer value could not be read');
      }
      return s;
    }
    case 'float': {
      if (v instanceof ExactNumber) {
        if (!FLOAT.test(v.text)) throw new RestValueError(col, 'A number value could not be read');
        return v.text;
      }
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new RestValueError(col, 'A number value could not be read');
      return Object.is(v, -0) ? '-0' : String(v);
    }
    case 'boolean':
      if (typeof v === 'boolean') return v ? 't' : 'f';
      throw new RestValueError(col, 'A boolean value could not be read');
    case 'timestamptz': {
      if (typeof v !== 'string') throw new RestValueError(col, 'A date value could not be read');
      const s = v.trim();
      if (s === '' && emptyIsNull) return null;
      if (!TIMESTAMP.test(s)) throw new RestValueError(col, 'A date value could not be read');
      return s;
    }
  }
}

/** A PostgreSQL array literal ({"a","b",NULL}) for a JSON array, every element quoted. */
function arrayLiteral(kind: Scalar, v: unknown, col: string): string {
  if (!Array.isArray(v)) throw new RestValueError(col, 'A list field holds a value that is not a list');
  const parts = v.map((e) => {
    const s = scalarText(kind, e, col, kind === 'timestamptz');
    return s === null ? 'NULL' : `"${s.replace(/[\\"]/g, (ch) => `\\${ch}`)}"`;
  });
  return `{${parts.join(',')}}`;
}

function checkJsonStrings(v: unknown, col: string, depth: number): void {
  if (depth > 256) throw new RestValueError(col, 'A JSON value is nested too deeply');
  if (typeof v === 'string') {
    checkText(v, col);
    return;
  }
  if (Array.isArray(v)) {
    for (const e of v) checkJsonStrings(e, col, depth + 1);
    return;
  }
  if (v && typeof v === 'object' && !(v instanceof ExactNumber)) {
    for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
      checkText(k, col);
      checkJsonStrings(e, col, depth + 1);
    }
  }
}

/** One value as COPY text (`\N` for NULL). */
export function restCopyValue(c: RestColumn, v: unknown): string {
  if (v === null || v === undefined) return '\\N';
  if (c.emptyIsNull && v === '') return '\\N';
  const col = c.name;
  switch (c.kind) {
    case 'jsonb':
      // jsonb refuses \u0000 and a lone surrogate in a string (key or value).
      checkJsonStrings(v, col, 0);
      return copyEscape(exactJsonText(v), col);
    case 'text[]':
    case 'integer[]':
    case 'float[]':
    case 'boolean[]':
    case 'timestamptz[]':
      return copyEscape(arrayLiteral(c.kind.slice(0, -2) as Scalar, v, col), col);
    default: {
      const s = scalarText(c.kind, v, col, !!c.emptyIsNull);
      return s === null ? '\\N' : copyEscape(s, col);
    }
  }
}

/** One record as one COPY line (the columns in mapping order), newline included. */
export function restCopyLine(columns: readonly RestColumn[], record: Record<string, unknown>): string {
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new RestValueError('(record)', 'A record is not an object');
  let line = '';
  for (let i = 0; i < columns.length; i++) {
    if (i > 0) line += '\t';
    line += restCopyValue(columns[i], Object.prototype.hasOwnProperty.call(record, columns[i].source) ? record[columns[i].source] : null);
  }
  return `${line}\n`;
}
