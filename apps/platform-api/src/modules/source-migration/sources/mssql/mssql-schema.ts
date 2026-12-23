import { createHash } from 'crypto';
import type { NotMigratedEntry } from '../../progress';
import { quoteIdent } from '../postgres/postgres-source';
import { mapColumn, type ColumnMapping, type MssqlColumn } from './mssql-types';

/**
 * The PostgreSQL schema for the picked SQL Server tables, written by us from the catalogue views (no dump tool reads
 * SQL Server): tables with their columns, simple defaults, identity and primary key; unique and plain indexes;
 * foreign keys. Statements are in the form a dump writes them (`public."name"`, `ALTER TABLE ONLY ... ADD
 * CONSTRAINT ...`), so the shared schema steps apply them, defer the foreign keys and honour the index and
 * foreign-key choice.
 *
 * Every table lands in `public` under its target name (mssql-source.ts: the table's own name, or schema_table
 * when two schemas hold the same name). Every name from the source is only ever written as a quoted identifier;
 * every default is a literal we quote or one of a few expressions we name. Nothing the source sends is pasted as
 * SQL.
 */

export interface MssqlIndexColumn {
  name: string;
  desc: boolean;
  included: boolean;
}

export interface MssqlIndex {
  name: string;
  unique: boolean;
  primaryKey: boolean;
  /** sys.indexes.type: 1 clustered, 2 nonclustered, 3 XML, 4 spatial, 5/6 columnstore, 7 hash. */
  type: number;
  filtered: boolean;
  disabled: boolean;
  columns: MssqlIndexColumn[];
}

export interface MssqlForeignKey {
  name: string;
  columns: string[];
  /** The referenced table's target name; null when it is not a table this migration knows. */
  refTable: string | null;
  refColumns: string[];
  /** sys.foreign_keys.*_referential_action: 0 NO ACTION, 1 CASCADE, 2 SET NULL, 3 SET DEFAULT. */
  onUpdate: number;
  onDelete: number;
  disabled: boolean;
}

export interface MssqlTable {
  /** The target name in `public`. */
  name: string;
  /** Where it comes from. */
  sourceSchema: string;
  sourceName: string;
  rows: number | null;
  bytes: number | null;
  columns: MssqlColumn[];
  indexes: MssqlIndex[];
  foreignKeys: MssqlForeignKey[];
}

export interface MssqlSchemaPlan {
  /** Tables, indexes and foreign keys, in apply order (the shared steps hold the keys back until the data is in). */
  statements: string[];
  /** The tables that can be copied, with how each column is read and written. */
  mappings: Map<string, ColumnMapping[]>;
  /** Tables left out, with the reason. */
  skippedTables: Array<{ name: string; reason: string }>;
  /** Identity columns, for aligning their sequences with the source's last identity value. */
  identities: Array<{ table: string; column: string; last: string }>;
  notMigrated: NotMigratedEntry[];
  warnings: string[];
}

/** The longest identifier PostgreSQL keeps (NAMEDATALEN - 1 bytes); a longer one would be cut silently. */
export const MAX_PG_IDENT_BYTES = 63;
/** The most columns a PostgreSQL table holds. */
export const MAX_PG_COLUMNS = 1600;
/** Entries named in "Not migrated" by the schema plan; the rest of each kind are counted. */
export const SCHEMA_NOT_MIGRATED_NAMED = 200;

// eslint-disable-next-line no-control-regex
export const plausiblePgName = (v: string) => v.length > 0 && !/[\u0000-\u001f\u007f]/.test(v) && Buffer.byteLength(v) <= MAX_PG_IDENT_BYTES;

/** `s` cut to at most `max` UTF-8 bytes, never inside a character. */
function cutBytes(s: string, max: number): string {
  let out = '';
  for (const ch of s) {
    if (Buffer.byteLength(out + ch) > max) break;
    out += ch;
  }
  return out;
}

/**
 * A schema-unique name for an index or constraint: the source's own name when it is free, else
 * `<table>_<suffix>`, shortened with a hash when needed (SQL Server index names are per table, PostgreSQL's per
 * schema).
 */
function uniqueName(used: Set<string>, table: string, suffix: string, own?: string): string {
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

/**
 * A string literal for PostgreSQL: '…' with the quote doubled; a value with a line break or a backslash is written
 * E'…' with escapes, so no statement ever spans a line that a dump reader could take for a meta-command.
 */
export function pgLiteral(s: string): string {
  if (s.includes('\u0000')) throw new Error('NUL in a literal');
  if (!/[\\\n\r]/.test(s)) return `'${s.replace(/'/g, "''")}'`;
  return `E'${s.replace(/[\\'\n\r]/g, (ch) => (ch === '\\' ? '\\\\' : ch === "'" ? "''" : ch === '\n' ? '\\n' : '\\r'))}'`;
}

const NUMERIC_LITERAL = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d{1,3})?$/;
const NOW_EXPR = /^(?:getdate|sysdatetime|current_timestamp|sysdatetimeoffset)(?:\(\s*\))?$/i;
const UTC_NOW_EXPR = /^(?:getutcdate|sysutcdatetime)\(\s*\)$/i;
const NEW_ID_EXPR = /^(?:newid|newsequentialid)\(\s*\)$/i;

/** The default definition without the parentheses SQL Server wraps it in ("((0))" → "0"). */
export function unwrapDefault(definition: string): string {
  let s = String(definition ?? '').trim();
  for (let i = 0; i < 16 && s.startsWith('(') && s.endsWith(')'); i++) {
    // Only when the outer pair encloses the whole text: "(1)+(2)" is not unwrapped.
    let depth = 0;
    let closesAtEnd = true;
    for (let j = 0; j < s.length; j++) {
      if (s[j] === "'") {
        const end = s.indexOf("'", j + 1);
        j = end < 0 ? s.length : end;
        continue;
      }
      if (s[j] === '(') depth++;
      else if (s[j] === ')') depth--;
      if (depth === 0 && j < s.length - 1) {
        closesAtEnd = false;
        break;
      }
    }
    if (!closesAtEnd) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

/** A quoted T-SQL string literal ('x', N'x', with '' for a quote), or null. */
function stringLiteral(s: string): string | null {
  const m = /^N?'((?:[^']|'')*)'$/s.exec(s);
  return m ? m[1].replace(/''/g, "'") : null;
}

const DATE_LITERAL = /^\d{4}-?\d{2}-?\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?)?(?: ?[+-]\d{2}:\d{2}|Z)?$/;

const DROPPED_UNREADABLE = 'Its default could not be read, so the column has no default.';
const DROPPED_EXPRESSION = 'Its default is an expression, which is not migrated; the column has no default.';

/** The DEFAULT clause for a column, or why its default is not migrated. */
export function defaultClause(c: MssqlColumn, m: ColumnMapping): { sql: string } | { dropped: string } | null {
  if (m.identity || c.computed) return null;
  if (c.default === null || c.default === undefined) return null;
  const d = unwrapDefault(c.default);
  if (/^null$/i.test(d)) return null;
  const lit = stringLiteral(d);
  if (lit === null) {
    // An expression: only the clock and new ids are carried.
    if ((NOW_EXPR.test(d) || UTC_NOW_EXPR.test(d)) && (m.kind === 'timestamp' || m.kind === 'timestamptz')) {
      if (UTC_NOW_EXPR.test(d) && m.kind === 'timestamp') return { sql: "(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')" };
      return { sql: 'CURRENT_TIMESTAMP' };
    }
    if ((NOW_EXPR.test(d) || UTC_NOW_EXPR.test(d)) && m.kind === 'date') return { sql: 'CURRENT_DATE' };
    if (NEW_ID_EXPR.test(d) && m.kind === 'uuid') return { sql: 'gen_random_uuid()' };
    if (NUMERIC_LITERAL.test(d)) {
      if (m.kind === 'integer' || m.kind === 'decimal' || m.kind === 'float') return { sql: d.replace(/^\+/, '') };
      if (m.kind === 'boolean') return d === '0' ? { sql: 'false' } : d === '1' ? { sql: 'true' } : { dropped: DROPPED_UNREADABLE };
      return { dropped: DROPPED_UNREADABLE };
    }
    return { dropped: DROPPED_EXPRESSION };
  }
  switch (m.kind) {
    case 'text':
      return lit.includes('\u0000') ? { dropped: DROPPED_UNREADABLE } : { sql: pgLiteral(lit) };
    case 'integer':
    case 'decimal':
    case 'float':
      return NUMERIC_LITERAL.test(lit.trim()) ? { sql: lit.trim().replace(/^\+/, '') } : { dropped: DROPPED_UNREADABLE };
    case 'boolean': {
      const v = lit.trim().toLowerCase();
      return v === '1' || v === 'true' ? { sql: 'true' } : v === '0' || v === 'false' ? { sql: 'false' } : { dropped: DROPPED_UNREADABLE };
    }
    case 'date':
    case 'timestamp':
    case 'timestamptz':
      return DATE_LITERAL.test(lit.trim()) ? { sql: pgLiteral(lit.trim()) } : { dropped: DROPPED_UNREADABLE };
    case 'time':
      return /^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?$/.test(lit.trim()) ? { sql: pgLiteral(lit.trim()) } : { dropped: DROPPED_UNREADABLE };
    case 'uuid':
      return /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(lit.trim())
        ? { sql: pgLiteral(lit.trim().toLowerCase()) }
        : { dropped: DROPPED_UNREADABLE };
    default:
      return { dropped: 'Its default is not migrated for this type; the column has no default.' };
  }
}

/** A small "named, then counted" list for one kind of not-migrated object. */
class NotMigratedList {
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
  }
}

const FK_ACTIONS = ['NO ACTION', 'CASCADE', 'SET NULL', 'SET DEFAULT'];
const fkAction = (v: number) => FK_ACTIONS[v] ?? 'NO ACTION';

const IDENTITY_NUMBER = /^-?\d{1,20}$/;

/** The schema for `tables` (already the pick). */
export function buildSchema(tables: readonly MssqlTable[]): MssqlSchemaPlan {
  const notMigrated: NotMigratedEntry[] = [];
  const list = new NotMigratedList(notMigrated);
  const warnings = new Set<string>();
  const statements: string[] = [];
  const indexStatements: string[] = [];
  const fkStatements: string[] = [];
  const mappings = new Map<string, ColumnMapping[]>();
  const skippedTables: Array<{ name: string; reason: string }> = [];
  const identities: MssqlSchemaPlan['identities'] = [];
  const used = new Set<string>();
  let caseInsensitive = 0;

  for (const t of tables) {
    if (!plausiblePgName(t.name)) {
      skippedTables.push({ name: t.name.slice(0, 128), reason: 'Its name is longer than PostgreSQL allows (63 bytes) or holds a control character.' });
      continue;
    }
    const cols = [...t.columns].sort((a, b) => a.position - b.position);
    if (cols.length === 0) {
      skippedTables.push({ name: t.name, reason: 'It has no columns that can be read.' });
      continue;
    }
    if (cols.length > MAX_PG_COLUMNS) {
      skippedTables.push({ name: t.name, reason: `It has ${cols.length} columns; a PostgreSQL table holds at most ${MAX_PG_COLUMNS}.` });
      continue;
    }
    if (cols.some((c) => !plausiblePgName(c.name))) {
      skippedTables.push({ name: t.name, reason: 'A column name is longer than PostgreSQL allows (63 bytes) or holds a control character.' });
      continue;
    }
    const table = `public.${quoteIdent(t.name)}`;
    const maps = cols.map((c) => mapColumn(c));
    const defs: string[] = [];
    let identityTaken = false;
    for (const [i, c] of cols.entries()) {
      const m = maps[i];
      if (m.identity && identityTaken) m.identity = false;
      if (m.identity) identityTaken = true;
      if (c.identity && !m.identity) {
        list.add('column behaviour', `${t.name}.${c.name}`, 'Its identity is on a type PostgreSQL identities do not take; the column is copied without one.');
      }
      if (m.warning) warnings.add(m.warning);
      let def = `${quoteIdent(c.name)} ${m.pgType}`;
      if (m.identity) {
        const seed = c.identitySeed && IDENTITY_NUMBER.test(c.identitySeed) ? c.identitySeed : '1';
        const step = c.identityIncrement && IDENTITY_NUMBER.test(c.identityIncrement) && c.identityIncrement !== '0' ? c.identityIncrement : '1';
        const options = seed === '1' && step === '1' ? '' : ` (START WITH ${seed} INCREMENT BY ${step})`;
        def += ` GENERATED BY DEFAULT AS IDENTITY${options}`;
        if (c.identityLast && IDENTITY_NUMBER.test(c.identityLast)) identities.push({ table: t.name, column: c.name, last: c.identityLast });
      }
      const dc = defaultClause(c, m);
      if (dc && 'sql' in dc) def += ` DEFAULT ${dc.sql}`;
      if (dc && 'dropped' in dc) list.add('default', `${t.name}.${c.name}`, dc.dropped);
      // A computed or rowversion column gets its values from the source only: new rows in the project leave it empty.
      const generated = c.computed || c.dataType === 'timestamp' || c.dataType === 'rowversion';
      if (!c.nullable && !generated) def += ' NOT NULL';
      defs.push(def);
      if (c.computed) {
        list.add('computed column', `${t.name}.${c.name}`, 'Copied as a plain column with its values; the computing expression is not migrated.');
      }
      if (c.generatedAlways === 1 || c.generatedAlways === 2) {
        list.add('column behaviour', `${t.name}.${c.name}`, 'A period column of a system-versioned (temporal) table: copied with its values; system versioning is not migrated.');
      }
      if (c.dataType === 'timestamp' || c.dataType === 'rowversion') {
        list.add('column behaviour', `${t.name}.${c.name}`, 'A rowversion column: its values are copied as bytes and no longer change when a row is updated.');
      }
      if (c.userType) {
        list.add('column type', `${t.name}.${c.name}`, `Its type ${c.userType.slice(0, 80)} is user-defined; the column is created as ${m.pgType}.`);
      }
      if (c.collation && /_CI(?:_|$)/i.test(c.collation) && m.kind === 'text') caseInsensitive++;
    }
    const pk = t.indexes.find((x) => x.primaryKey);
    if (pk && pk.columns.some((k) => !k.included) && pk.columns.filter((k) => !k.included).every((k) => cols.some((c) => c.name === k.name))) {
      const keys = pk.columns.filter((k) => !k.included).map((k) => quoteIdent(k.name)).join(', ');
      defs.push(`CONSTRAINT ${quoteIdent(uniqueName(used, t.name, 'pkey'))} PRIMARY KEY (${keys})`);
    } else if (pk) {
      list.add('primary key', t.name, 'It could not be read completely.');
    }
    statements.push(`CREATE TABLE ${table} (${defs.join(', ')})`);
    mappings.set(t.name, maps);

    for (const ix of t.indexes) {
      if (ix.primaryKey) continue;
      const label = `${t.name}.${ix.name}`;
      if (ix.type === 3) {
        list.add('index', label, 'XML indexes are not migrated.');
        continue;
      }
      if (ix.type === 4) {
        list.add('index', label, 'Spatial indexes are not migrated.');
        continue;
      }
      if (ix.type === 5 || ix.type === 6) {
        list.add('index', label, 'Columnstore indexes are not migrated.');
        continue;
      }
      if (ix.filtered) {
        list.add('index', label, 'Filtered indexes (with a WHERE clause) are not migrated; their filter is T-SQL.');
        continue;
      }
      if (ix.disabled) {
        list.add('index', label, 'The index is disabled at the source, so it is not migrated.');
        continue;
      }
      const keys = ix.columns.filter((k) => !k.included);
      const included = ix.columns.filter((k) => k.included);
      if (!keys.length || ![...keys, ...included].every((k) => cols.some((c) => c.name === k.name))) continue;
      const name = quoteIdent(uniqueName(used, t.name, plausiblePgName(ix.name) ? ix.name : 'idx', plausiblePgName(ix.name) ? ix.name : undefined));
      const keySql = keys.map((k) => `${quoteIdent(k.name)}${k.desc ? ' DESC' : ''}`).join(', ');
      const include = included.length ? ` INCLUDE (${included.map((k) => quoteIdent(k.name)).join(', ')})` : '';
      indexStatements.push(`CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${name} ON ${table} USING btree (${keySql})${include}`);
    }

    for (const fk of t.foreignKeys) {
      if (fk.disabled) {
        list.add('foreign key', `${t.name}.${fk.name}`, 'The foreign key is disabled at the source, so it is not migrated.');
        continue;
      }
      if (fk.refTable === null || !plausiblePgName(fk.refTable) || !fk.columns.length || fk.columns.length !== fk.refColumns.length || ![...fk.columns, ...fk.refColumns].every(plausiblePgName)) {
        list.add('foreign key', `${t.name}.${fk.name}`, 'It could not be read completely.');
        continue;
      }
      const name = quoteIdent(uniqueName(used, t.name, 'fkey', plausiblePgName(fk.name) ? fk.name : undefined));
      fkStatements.push(
        `ALTER TABLE ONLY ${table} ADD CONSTRAINT ${name} FOREIGN KEY (${fk.columns.map(quoteIdent).join(', ')}) ` +
          `REFERENCES public.${quoteIdent(fk.refTable)}(${fk.refColumns.map(quoteIdent).join(', ')}) ON UPDATE ${fkAction(fk.onUpdate)} ON DELETE ${fkAction(fk.onDelete)}`,
      );
    }
  }
  for (const s of skippedTables) list.add('table', s.name, s.reason);
  list.flush();
  if (caseInsensitive > 0) {
    notMigrated.push({
      kind: 'collation',
      count: caseInsensitive,
      reason: 'Text columns with a case-insensitive collation: in PostgreSQL their comparisons, unique keys and sorting are case-sensitive.',
    });
  }
  return {
    statements: [...statements, ...indexStatements, ...fkStatements],
    mappings,
    skippedTables,
    identities,
    notMigrated,
    warnings: [...warnings],
  };
}
