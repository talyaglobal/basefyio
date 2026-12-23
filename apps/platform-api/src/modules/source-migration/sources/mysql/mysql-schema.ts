import { createHash } from 'crypto';
import type { NotMigratedEntry } from '../../progress';
import { quoteIdent } from '../postgres/postgres-source';
import { isBooleanCandidate, mapColumn, type ColumnMapping, type MysqlColumn } from './mysql-types';

/**
 * The PostgreSQL schema for the picked MySQL tables, written by us from information_schema (no dump tool reads
 * MySQL): tables with their columns, defaults, identity and primary key; unique and plain indexes; foreign keys.
 * Statements are in the form a dump writes them (`public."name"`, `ALTER TABLE ONLY ... ADD CONSTRAINT ...`), so
 * the shared schema steps apply them, defer the foreign keys and honour the index and foreign-key choice.
 *
 * Every name comes from the source and is only ever written as a quoted identifier; every default is either a
 * literal we quote or one of a few expressions we name. Nothing the source sends is pasted as SQL.
 */

export interface MysqlIndexColumn {
  /** Null for a functional key part (MySQL 8.0.13+). */
  name: string | null;
  /** A prefix length (`KEY (title(20))`). */
  subPart: number | null;
  desc: boolean;
}

export interface MysqlIndex {
  name: string;
  unique: boolean;
  /** INDEX_TYPE: BTREE, HASH, FULLTEXT, SPATIAL. */
  type: string;
  columns: MysqlIndexColumn[];
}

export interface MysqlForeignKey {
  name: string;
  columns: string[];
  refSchema: string;
  refTable: string;
  refColumns: string[];
  onUpdate: string;
  onDelete: string;
}

export interface MysqlTable {
  name: string;
  rows: number | null;
  bytes: number | null;
  /** The next AUTO_INCREMENT value the source would hand out, as digits. */
  autoIncrement: string | null;
  columns: MysqlColumn[];
  indexes: MysqlIndex[];
  foreignKeys: MysqlForeignKey[];
}

export interface MysqlSchemaPlan {
  /** Tables, indexes and foreign keys, in apply order (the shared steps hold the keys back until the data is in). */
  statements: string[];
  /** Applied after the data: enum CHECK constraints and NOT NULL on date columns (zero dates become NULL). */
  afterData: Array<{ table: string; sql: string }>;
  /** The tables that can be copied, with how each column is read and written. */
  mappings: Map<string, ColumnMapping[]>;
  /** Tables left out, with the reason. */
  skippedTables: Array<{ name: string; reason: string }>;
  /** Identity columns, for aligning their sequences with the source's AUTO_INCREMENT. */
  identities: Array<{ table: string; column: string; next: string }>;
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
const plausibleName = (v: string) => v.length > 0 && !/[\u0000-\u001f\u007f]/.test(v) && Buffer.byteLength(v) <= MAX_PG_IDENT_BYTES;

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
 * `<table>_<suffix>`, shortened with a hash when needed (MySQL index names are per table, PostgreSQL's per schema).
 */
function uniqueName(used: Set<string>, table: string, suffix: string, own?: string): string {
  const plain = `${table}_${suffix}`;
  for (const candidate of own ? [own, plain] : [plain]) {
    if (plausibleName(candidate) && !used.has(candidate)) {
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

const NUMERIC_LITERAL = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d{1,3})?$/;
const NOW_EXPR = /^(?:current_timestamp|now|localtimestamp|localtime)(?:\(\s*\d?\s*\))?$/i;
const TODAY_EXPR = /^(?:curdate|current_date)(?:\(\s*\))?$/i;

/** The default as a literal value, or as an expression (MySQL 8 DEFAULT_GENERATED, MariaDB unquoted text). */
function readDefault(c: MysqlColumn, mariadb: boolean): { literal: string } | { expression: string } | null {
  const raw = c.default;
  if (raw === null || raw === undefined) return null;
  if (mariadb) {
    // MariaDB 10.2.7+ quotes literals, writes NULL as the word, and leaves expressions bare.
    if (raw === 'NULL') return null;
    const q = /^'([\s\S]*)'$/.exec(raw);
    if (q) return { literal: q[1].replace(/''/g, "'").replace(/\\\\/g, '\\') };
    if (NUMERIC_LITERAL.test(raw)) return { literal: raw };
    return { expression: raw };
  }
  if (/\bdefault_generated\b/.test(c.extra) || NOW_EXPR.test(raw.trim())) return { expression: raw };
  return { literal: raw };
}

/** The DEFAULT clause for a column, or why its default is not migrated. */
export function defaultClause(c: MysqlColumn, m: ColumnMapping, mariadb: boolean): { sql: string } | { dropped: string } | null {
  if (m.identity) return null;
  const d = readDefault(c, mariadb);
  if (!d) return null;
  if ('expression' in d) {
    const e = d.expression.trim();
    if (NOW_EXPR.test(e) && (m.kind === 'datetime' || m.kind === 'timestamp')) return { sql: 'CURRENT_TIMESTAMP' };
    if (TODAY_EXPR.test(e) && m.kind === 'date') return { sql: 'CURRENT_DATE' };
    return { dropped: 'Its default is an expression, which is not migrated; the column has no default.' };
  }
  const v = d.literal;
  switch (m.kind) {
    case 'integer':
    case 'decimal':
    case 'float':
      return NUMERIC_LITERAL.test(v.trim()) ? { sql: v.trim() } : { dropped: 'Its default could not be read, so the column has no default.' };
    case 'boolean-int':
      return v === '0' ? { sql: 'false' } : v === '1' ? { sql: 'true' } : { dropped: 'Its default is neither 0 nor 1, so the column has no default.' };
    case 'bit-boolean':
    case 'bits': {
      const b = /^b'([01]{1,64})'$/i.exec(v.trim());
      if (!b) return { dropped: 'Its default could not be read, so the column has no default.' };
      if (m.kind === 'bit-boolean') return { sql: /1/.test(b[1]) ? 'true' : 'false' };
      const n = m.bits ?? b[1].length;
      const bits = b[1].length >= n ? b[1].slice(b[1].length - n) : b[1].padStart(n, '0');
      return { sql: `B'${bits}'` };
    }
    case 'text':
    case 'interval':
      return v.includes('\u0000') ? { dropped: 'Its default could not be read, so the column has no default.' } : { sql: pgLiteral(v) };
    case 'date':
    case 'datetime':
    case 'timestamp':
      if (/^0000-|-00-|-00(?:\s|$)/.test(v)) return { dropped: 'Its default is a zero date, which PostgreSQL does not have; the column has no default.' };
      return /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)?$/.test(v.trim())
        ? { sql: pgLiteral(v.trim()) }
        : { dropped: 'Its default could not be read, so the column has no default.' };
    case 'set':
      if (v === '') return { sql: `'{}'` };
      return { sql: pgLiteral(`{${v.split(',').map((e) => `"${e.replace(/[\\"]/g, (ch) => `\\${ch}`)}"`).join(',')}}`) };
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

const FK_ACTIONS = new Set(['CASCADE', 'SET NULL', 'SET DEFAULT', 'RESTRICT', 'NO ACTION']);
const fkAction = (v: string) => {
  const a = String(v ?? '').trim().toUpperCase();
  return FK_ACTIONS.has(a) ? a : 'NO ACTION';
};

/** Date-like columns get NOT NULL after the data: a zero date at the source arrives as NULL. */
const DATE_KINDS = new Set(['date', 'datetime', 'timestamp']);

/**
 * The schema for `tables` (already the pick). `booleans` names, per table, the tinyint(1) columns that hold only 0,
 * 1 and NULL; `database` is the source database (a foreign key into another one is not migrated).
 */
export function buildSchema(
  tables: readonly MysqlTable[],
  opts: { database: string; mariadb: boolean; booleans?: ReadonlyMap<string, ReadonlySet<string>> },
): MysqlSchemaPlan {
  const notMigrated: NotMigratedEntry[] = [];
  const list = new NotMigratedList(notMigrated);
  const warnings = new Set<string>();
  const statements: string[] = [];
  const indexStatements: string[] = [];
  const fkStatements: string[] = [];
  const afterData: MysqlSchemaPlan['afterData'] = [];
  const mappings = new Map<string, ColumnMapping[]>();
  const skippedTables: Array<{ name: string; reason: string }> = [];
  const identities: MysqlSchemaPlan['identities'] = [];
  const used = new Set<string>();
  let caseInsensitive = 0;

  for (const t of tables) {
    if (!plausibleName(t.name)) {
      skippedTables.push({ name: t.name.slice(0, 64), reason: 'Its name is longer than PostgreSQL allows (63 bytes) or holds a control character.' });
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
    const longColumn = cols.find((c) => !plausibleName(c.name));
    if (longColumn) {
      skippedTables.push({ name: t.name, reason: 'A column name is longer than PostgreSQL allows (63 bytes) or holds a control character.' });
      continue;
    }
    const table = `public.${quoteIdent(t.name)}`;
    const booleans = opts.booleans?.get(t.name);
    const maps = cols.map((c) => mapColumn(c, { tinyintIsBoolean: booleans?.has(c.name) === true }));
    const defs: string[] = [];
    let identityTaken = false;
    for (const [i, c] of cols.entries()) {
      const m = maps[i];
      // PostgreSQL has one identity per table; MySQL has one AUTO_INCREMENT per table too.
      if (m.identity && identityTaken) m.identity = false;
      if (m.identity) identityTaken = true;
      if (m.warning) warnings.add(m.warning);
      let def = `${quoteIdent(c.name)} ${m.pgType}`;
      if (m.identity) {
        def += ' GENERATED BY DEFAULT AS IDENTITY';
        if (t.autoIncrement && /^\d{1,20}$/.test(t.autoIncrement)) identities.push({ table: t.name, column: c.name, next: t.autoIncrement });
      }
      const dc = defaultClause(c, m, opts.mariadb);
      if (dc && 'sql' in dc) def += ` DEFAULT ${dc.sql}`;
      if (dc && 'dropped' in dc) list.add('default', `${t.name}.${c.name}`, dc.dropped);
      if (!c.nullable) {
        if (DATE_KINDS.has(m.kind)) afterData.push({ table: t.name, sql: `ALTER TABLE ONLY ${table} ALTER COLUMN ${quoteIdent(c.name)} SET NOT NULL` });
        else def += ' NOT NULL';
      }
      defs.push(def);
      if (/\bon update current_timestamp\b/.test(c.extra)) {
        list.add('column behaviour', `${t.name}.${c.name}`, 'ON UPDATE CURRENT_TIMESTAMP is not migrated; set the column in your application or with a trigger.');
      }
      if (/\b(?:virtual|stored) generated\b/.test(c.extra)) {
        list.add('generated column', `${t.name}.${c.name}`, 'Copied as a plain column with its values; the generating expression is not migrated.');
      }
      if (c.collation && /_ci$/i.test(c.collation) && m.kind === 'text') caseInsensitive++;
      if (m.enumValues && m.enumValues.length > 0 && !m.enumValues.some((v) => v.includes('\u0000'))) {
        afterData.push({
          table: t.name,
          sql: `ALTER TABLE ONLY ${table} ADD CONSTRAINT ${quoteIdent(uniqueName(used, t.name, `${c.name}_check`))} CHECK (${quoteIdent(c.name)} IN (${m.enumValues.map(pgLiteral).join(', ')}))`,
        });
      }
    }
    const pk = t.indexes.find((x) => x.name === 'PRIMARY');
    if (pk && pk.columns.length && pk.columns.every((k) => k.name && k.subPart === null && cols.some((c) => c.name === k.name))) {
      defs.push(`CONSTRAINT ${quoteIdent(uniqueName(used, t.name, 'pkey'))} PRIMARY KEY (${pk.columns.map((k) => quoteIdent(k.name!)).join(', ')})`);
    } else if (pk) {
      list.add('primary key', t.name, 'It uses a column prefix or an expression, which PostgreSQL keys do not take.');
    }
    statements.push(`CREATE TABLE ${table} (${defs.join(', ')})`);
    mappings.set(t.name, maps);

    for (const ix of t.indexes) {
      if (ix.name === 'PRIMARY') continue;
      const type = ix.type.toUpperCase();
      if (type === 'FULLTEXT' || type === 'SPATIAL') {
        list.add('index', `${t.name}.${ix.name}`, `${type === 'FULLTEXT' ? 'Full-text' : 'Spatial'} indexes are not migrated.`);
        continue;
      }
      if (ix.columns.some((k) => k.name === null)) {
        list.add('index', `${t.name}.${ix.name}`, 'Functional indexes (on expressions) are not migrated.');
        continue;
      }
      if (ix.columns.some((k) => k.subPart !== null)) {
        list.add('index', `${t.name}.${ix.name}`, 'Indexes on a column prefix are not migrated.');
        continue;
      }
      if (!ix.columns.length || !ix.columns.every((k) => cols.some((c) => c.name === k.name))) continue;
      const name = quoteIdent(uniqueName(used, t.name, ix.name, ix.name));
      const keys = ix.columns.map((k) => `${quoteIdent(k.name!)}${k.desc ? ' DESC' : ''}`).join(', ');
      indexStatements.push(`CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${name} ON ${table} USING btree (${keys})`);
    }

    for (const fk of t.foreignKeys) {
      if (fk.refSchema !== opts.database) {
        list.add('foreign key', `${t.name}.${fk.name}`, 'It references a table in another database, which is not migrated.');
        continue;
      }
      if (!plausibleName(fk.refTable) || !fk.columns.length || fk.columns.length !== fk.refColumns.length || ![...fk.columns, ...fk.refColumns].every(plausibleName)) {
        list.add('foreign key', `${t.name}.${fk.name}`, 'It could not be read completely.');
        continue;
      }
      const name = quoteIdent(uniqueName(used, t.name, `${fk.name}_fkey`, fk.name));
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
    afterData,
    mappings,
    skippedTables,
    identities,
    notMigrated,
    warnings: [...warnings],
  };
}

/** The tinyint(1) columns of a table the run checks before calling them boolean. */
export function booleanCandidates(t: MysqlTable): string[] {
  return t.columns.filter(isBooleanCandidate).map((c) => c.name);
}
