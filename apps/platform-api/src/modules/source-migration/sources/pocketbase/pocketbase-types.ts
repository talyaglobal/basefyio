import type { RestColumn, RestForeignKey, RestIndex } from '../rest-collections/rest-schema';

/**
 * PocketBase collections and fields as the migration reads them, and how each field becomes a PostgreSQL column.
 *
 * Two API shapes are read: PocketBase 0.23 and newer (`fields`, every option on the field, `id`/`created`/`updated`
 * as ordinary fields) and the versions before it (`schema`, options under `options`, the system fields implied).
 * Both are turned into the same `PbCollection`. The mapping is a table (POCKETBASE_TYPE_MAP, printed in the docs): a
 * field type that is not there becomes jsonb with a warning, never a silent loss.
 */

export interface PbField {
  name: string;
  type: string;
  system: boolean;
  hidden: boolean;
  required: boolean;
  /** select, file and relation: more than 1 means a list. */
  maxSelect: number | null;
  /** relation: the target collection's id. */
  collectionId: string | null;
  cascadeDelete: boolean;
  /** autodate */
  onCreate: boolean;
  onUpdate: boolean;
  primaryKey: boolean;
}

export interface PbCollection {
  id: string;
  name: string;
  type: 'base' | 'auth' | 'view' | string;
  system: boolean;
  fields: PbField[];
  /** The collection's index definitions, as PocketBase keeps them (SQLite CREATE INDEX statements). */
  indexes: string[];
  /** API rules that are set (not null). */
  rules: number;
}

/** The type table, also printed in the docs. */
export const POCKETBASE_TYPE_MAP: ReadonlyArray<{ pocketbase: string; postgres: string; note?: string }> = [
  { pocketbase: 'id (text, primary key)', postgres: 'text PRIMARY KEY' },
  { pocketbase: 'text, editor, email, url', postgres: 'text' },
  { pocketbase: 'number', postgres: 'double precision' },
  { pocketbase: 'bool', postgres: 'boolean' },
  { pocketbase: 'date', postgres: 'timestamptz', note: 'an empty date becomes NULL' },
  { pocketbase: 'autodate (created, updated)', postgres: 'timestamptz', note: 'set on create: DEFAULT CURRENT_TIMESTAMP; the update-time refresh is not migrated' },
  { pocketbase: 'select (one value)', postgres: 'text' },
  { pocketbase: 'select (several values)', postgres: 'text[]' },
  { pocketbase: 'json', postgres: 'jsonb' },
  { pocketbase: 'file (one / several)', postgres: 'text / text[]', note: 'the file names only; the files are not copied' },
  { pocketbase: 'relation (one)', postgres: 'text', note: 'with a foreign key to the target collection when it is migrated too; an empty relation becomes NULL' },
  { pocketbase: 'relation (several)', postgres: 'text[]', note: 'the record ids, without a foreign key' },
  { pocketbase: 'geoPoint', postgres: 'jsonb', note: '{"lon": ..., "lat": ...}' },
  { pocketbase: 'password (auth collections)', postgres: 'not migrated' },
  { pocketbase: 'any other type', postgres: 'jsonb', note: 'with a warning' },
];

const bool = (v: unknown) => v === true;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A collection or field name PocketBase allows (letters, digits, "_"), and so a safe path segment and column name. */
export const PB_NAME_RE = /^\w{1,255}$/;

function field(raw: Record<string, unknown>, opts: Record<string, unknown>): PbField {
  return {
    name: str(raw.name),
    type: str(raw.type),
    system: bool(raw.system),
    hidden: bool(raw.hidden),
    required: bool(raw.required),
    maxSelect: num(opts.maxSelect),
    collectionId: str(opts.collectionId) || null,
    cascadeDelete: bool(opts.cascadeDelete),
    onCreate: bool(opts.onCreate),
    onUpdate: bool(opts.onUpdate),
    primaryKey: bool(raw.primaryKey),
  };
}

const implied = (name: string, type: string, extra: Partial<PbField> = {}): PbField => ({
  name, type, system: true, hidden: false, required: false, maxSelect: null, collectionId: null, cascadeDelete: false, onCreate: false, onUpdate: false, primaryKey: false, ...extra,
});

/**
 * A collection from either API shape. Before 0.23 the system fields are not listed: id, created and updated (and on
 * an auth collection username, email, emailVisibility and verified) are added as the server has them; a relation
 * without maxSelect holds several ids.
 */
export function readCollection(raw: unknown): PbCollection | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const name = str(c.name);
  const type = str(c.type) || 'base';
  const rules = ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule'].filter((k) => typeof c[k] === 'string').length;
  const indexes = Array.isArray(c.indexes) ? c.indexes.filter((x): x is string => typeof x === 'string').slice(0, 200) : [];
  if (Array.isArray(c.fields)) {
    const fields = c.fields.filter((f): f is Record<string, unknown> => !!f && typeof f === 'object').map((f) => field(f, f));
    return { id: str(c.id), name, type, system: bool(c.system), fields, indexes, rules };
  }
  if (!Array.isArray(c.schema)) return null;
  const declared = c.schema
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
    .map((f) => {
      const opts = (f.options && typeof f.options === 'object' ? f.options : {}) as Record<string, unknown>;
      const out = field(f, opts);
      // Before 0.23 a relation, file or select without maxSelect could hold several values.
      if ((out.type === 'relation' || out.type === 'file') && out.maxSelect === null) out.maxSelect = 2;
      return out;
    });
  const fields: PbField[] = [implied('id', 'text', { primaryKey: true, required: true })];
  if (type === 'auth') {
    fields.push(implied('username', 'text'), implied('email', 'email'), implied('emailVisibility', 'bool'), implied('verified', 'bool'));
  }
  fields.push(...declared, implied('created', 'autodate', { onCreate: true }), implied('updated', 'autodate', { onCreate: true, onUpdate: true }));
  return { id: str(c.id), name, type, system: bool(c.system), fields, indexes, rules };
}

/** Fields that never leave PocketBase: passwords and an auth collection's token key. */
export function isSecretField(c: Pick<PbCollection, 'type'>, f: PbField): boolean {
  return f.type === 'password' || (c.type === 'auth' && f.name === 'tokenKey');
}

export interface FieldMapping {
  column?: RestColumn;
  foreignKey?: RestForeignKey;
  /** Something about the field that does not come across, for "Not migrated". */
  note?: { kind: string; reason: string };
  warning?: string;
}

const many = (f: PbField) => f.maxSelect !== null && f.maxSelect > 1;

/**
 * The column for one field. `targets` maps a collection id to the table its records land in (only collections this
 * migration copies), for the foreign key of a single relation.
 */
export function mapPocketbaseField(f: PbField, targets: ReadonlyMap<string, string>): FieldMapping {
  const col = (pgType: string, kind: RestColumn['kind'], extra: Partial<RestColumn> = {}): RestColumn => ({ name: f.name, source: f.name, pgType, kind, ...extra });
  if (f.primaryKey || (f.name === 'id' && f.system)) return { column: col('text', 'text', { notNull: true }) };
  switch (f.type) {
    case 'text':
    case 'editor':
    case 'email':
    case 'url':
      return { column: col('text', 'text') };
    case 'number':
      return { column: col('double precision', 'float') };
    case 'bool':
      return { column: col('boolean', 'boolean') };
    case 'date':
      return { column: col('timestamptz', 'timestamptz', { emptyIsNull: true }) };
    case 'autodate':
      return {
        column: col('timestamptz', 'timestamptz', { emptyIsNull: true, ...(f.onCreate ? { defaultNow: true } : {}) }),
        ...(f.onUpdate
          ? { note: { kind: 'column behaviour', reason: 'PocketBase sets it on every update; in basefyio it keeps its value unless you add an update trigger.' } }
          : {}),
      };
    case 'select':
      return { column: many(f) ? col('text[]', 'text[]') : col('text', 'text') };
    case 'json':
      return { column: col('jsonb', 'jsonb') };
    case 'geoPoint':
      return { column: col('jsonb', 'jsonb') };
    case 'file':
      // The file names only; "Not migrated" says once that the files themselves stay behind.
      return { column: many(f) ? col('text[]', 'text[]') : col('text', 'text') };
    case 'relation': {
      if (many(f)) {
        return {
          column: col('text[]', 'text[]'),
          note: { kind: 'foreign key', reason: 'A relation to several records is copied as a list of record ids (text[]) without a foreign key.' },
        };
      }
      const ref = f.collectionId ? targets.get(f.collectionId) : undefined;
      return {
        column: col('text', 'text', { emptyIsNull: true }),
        ...(ref
          ? { foreignKey: { name: '', column: f.name, refTable: ref, refColumn: 'id', onDelete: f.cascadeDelete ? 'CASCADE' : f.required ? 'NO ACTION' : 'SET NULL' } }
          : { note: { kind: 'foreign key', reason: 'The collection it references is not part of this migration, so the reference is kept as text without a foreign key.' } }),
      };
    }
  }
  return {
    column: col('jsonb', 'jsonb'),
    warning: `Fields of the PocketBase type ${f.type.slice(0, 40) || '(none)'} are copied as jsonb.`,
  };
}

// ── Indexes ──

const IDENT = String.raw`(?:\x60([^\x60]{1,255})\x60|"([^"]{1,255})"|\[([^\]]{1,255})\]|(\w{1,255}))`;
const INDEX_RE = new RegExp(
  String.raw`^\s*CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?${IDENT}\s+ON\s+${IDENT}\s*\(([^()]*)\)\s*(?:WHERE\s+([\s\S]*?))?\s*;?\s*$`,
  'i',
);
const COLUMN_RE = new RegExp(String.raw`^\s*${IDENT}(\s+COLLATE\s+\w+)?(?:\s+(ASC|DESC))?\s*$`, 'i');
const NOT_EMPTY_RE = new RegExp(String.raw`^\s*\(?\s*${IDENT}\s*(?:!=|<>)\s*''\s*\)?\s*$`, 'i');

const ident = (m: RegExpExecArray, at: number) => m[at] ?? m[at + 1] ?? m[at + 2] ?? m[at + 3];

/**
 * A PocketBase index definition (SQLite) as an index we write ourselves, or why it is not migrated. Only plain
 * column lists come across (ASC/DESC kept), with no filter or the one PocketBase writes for auth emails
 * (`WHERE email != ''`); a case-insensitive collation, an expression or another filter is reported.
 */
export function parsePocketbaseIndex(sql: string): { index: RestIndex } | { name: string; reason: string } {
  const m = INDEX_RE.exec(String(sql ?? '').slice(0, 4096));
  if (!m) {
    // Name it by its index name when that can be read, not by its whole statement.
    const named = /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?([^`"\]\s(]{1,255})/i.exec(String(sql ?? ''));
    return { name: (named?.[1] ?? String(sql ?? '')).slice(0, 80), reason: 'Its definition is not a plain column index (an expression), so it is not migrated.' };
  }
  const name = ident(m, 2)!;
  const cols: RestIndex['columns'] = [];
  for (const part of m[10].split(',')) {
    const c = COLUMN_RE.exec(part);
    if (!c) return { name, reason: 'It indexes an expression, which is not migrated.' };
    if (c[5] && !/\bBINARY\b/i.test(c[5])) return { name, reason: 'It uses a case-insensitive collation (COLLATE NOCASE), which is not migrated; PostgreSQL compares text case-sensitively.' };
    cols.push({ name: ident(c, 1)!, ...(c[6] && /desc/i.test(c[6]) ? { desc: true } : {}) });
  }
  let whereNotEmpty: string | undefined;
  if (m[11] && m[11].trim()) {
    const w = NOT_EMPTY_RE.exec(m[11]);
    if (!w) return { name, reason: 'It is a partial index (WHERE ...) with a SQLite condition, which is not migrated.' };
    whereNotEmpty = ident(w, 1)!;
  }
  return { index: { name, unique: !!m[1], columns: cols, ...(whereNotEmpty ? { whereNotEmpty } : {}) } };
}
