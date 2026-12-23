import type { RestColumn, RestForeignKey, RestIndex } from '../rest-collections/rest-schema';

/**
 * Appwrite collections, attributes and indexes as the Databases API lists them (`/v1/databases/{id}/collections`,
 * `/attributes`), and the PostgreSQL column each attribute gets. Every document has `$id` (the primary key here),
 * `$createdAt` and `$updatedAt`; those come across as `id`, `created_at` and `updated_at` (or under their `$` names
 * when an attribute already holds the plain one). An attribute type that is not known becomes jsonb with a warning,
 * never a silent loss.
 */

export interface AwAttribute {
  key: string;
  type: string;
  /** "available" once Appwrite has created it; anything else is not copied. */
  status: string;
  array: boolean;
  required: boolean;
  /** Strings: the most characters. */
  size: number | null;
  /** Strings: "email", "url", "ip" or "enum". */
  format: string | null;
  // Relationships.
  relatedCollection: string | null;
  relationType: string | null;
  side: string | null;
  onDelete: string | null;
}

export interface AwIndex {
  key: string;
  type: string;
  status: string;
  attributes: string[];
  orders: Array<string | null>;
}

export interface AwCollection {
  id: string;
  databaseId: string;
  name: string;
  attributes: AwAttribute[];
  indexes: AwIndex[];
  /** Collection permissions plus document security, for "Not migrated". */
  permissions: number;
  documentSecurity: boolean;
}

/** The type table, also printed in the docs. */
export const APPWRITE_TYPE_MAP: ReadonlyArray<{ appwrite: string; postgres: string; note?: string }> = [
  { appwrite: '$id', postgres: 'text PRIMARY KEY (id)' },
  { appwrite: '$createdAt, $updatedAt', postgres: 'timestamptz (created_at, updated_at)' },
  { appwrite: 'string (size n)', postgres: 'varchar(n)', note: 'text above 10485760 characters' },
  { appwrite: 'string with format email, url, ip or enum', postgres: 'varchar(n) / text' },
  { appwrite: 'integer', postgres: 'bigint' },
  { appwrite: 'double (float)', postgres: 'double precision' },
  { appwrite: 'boolean', postgres: 'boolean' },
  { appwrite: 'datetime', postgres: 'timestamptz' },
  { appwrite: 'any of these as an array', postgres: 'the same type as an array (text[], bigint[], ...)' },
  { appwrite: 'relationship to one document', postgres: 'text', note: 'with a foreign key when the related collection is migrated too' },
  { appwrite: 'relationship to several documents', postgres: 'text[]', note: 'the document ids, without a foreign key' },
  { appwrite: 'point, line, polygon', postgres: 'jsonb' },
  { appwrite: 'any other type', postgres: 'jsonb', note: 'with a warning' },
];

/** The longest string PostgreSQL's varchar(n) takes. */
export const MAX_VARCHAR = 10_485_760;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : v && typeof v === 'object' && 'text' in v ? Number((v as { text: string }).text) : null);

/** One attribute as the API lists it; null when it is not one. */
export function readAttribute(raw: unknown): AwAttribute | null {
  if (!isObject(raw) || typeof raw.key !== 'string' || typeof raw.type !== 'string') return null;
  return {
    key: raw.key,
    type: raw.type,
    status: str(raw.status) ?? 'available',
    array: raw.array === true,
    required: raw.required === true,
    size: num(raw.size),
    format: str(raw.format) || null,
    relatedCollection: str(raw.relatedCollection),
    relationType: str(raw.relationType),
    side: str(raw.side),
    onDelete: str(raw.onDelete),
  };
}

export function readIndex(raw: unknown): AwIndex | null {
  if (!isObject(raw) || typeof raw.key !== 'string' || typeof raw.type !== 'string') return null;
  return {
    key: raw.key,
    type: raw.type,
    status: str(raw.status) ?? 'available',
    attributes: Array.isArray(raw.attributes) ? raw.attributes.filter((a): a is string => typeof a === 'string') : [],
    orders: Array.isArray(raw.orders) ? raw.orders.map((o) => (typeof o === 'string' ? o : null)) : [],
  };
}

/** One collection as the API lists it (attributes and indexes when the listing carries them); null when it is not one. */
export function readCollection(raw: unknown, databaseId: string): (Omit<AwCollection, 'attributes'> & { attributes: AwAttribute[] | null }) | null {
  if (!isObject(raw) || typeof raw.$id !== 'string' || !raw.$id) return null;
  const attrs = Array.isArray(raw.attributes) ? raw.attributes.map(readAttribute) : null;
  if (attrs && attrs.some((a) => a === null)) return null;
  const indexes = Array.isArray(raw.indexes) ? raw.indexes.map(readIndex) : [];
  if (indexes.some((i) => i === null)) return null;
  return {
    id: raw.$id,
    databaseId,
    name: typeof raw.name === 'string' ? raw.name : raw.$id,
    attributes: attrs as AwAttribute[] | null,
    indexes: indexes as AwIndex[],
    permissions: Array.isArray(raw.$permissions) ? raw.$permissions.length : 0,
    documentSecurity: raw.documentSecurity === true,
  };
}

/** Whether a relationship attribute holds one related document (else a list). */
export function relationIsSingle(a: Pick<AwAttribute, 'relationType' | 'side'>): boolean {
  const child = a.side === 'child';
  switch (a.relationType) {
    case 'oneToOne':
      return true;
    case 'manyToOne':
      return !child;
    case 'oneToMany':
      return child;
    default:
      return false;
  }
}

export interface AttributeMapping {
  column?: RestColumn;
  foreignKey?: RestForeignKey;
  note?: { kind: string; reason: string };
  warning?: string;
}

/** The PostgreSQL type of a scalar attribute, or null for a type this mapping does not know. */
function scalar(a: AwAttribute): { pgType: string; kind: 'text' | 'integer' | 'float' | 'boolean' | 'timestamptz' } | null {
  switch (a.type) {
    case 'string': {
      const size = a.size !== null && Number.isInteger(a.size) && a.size > 0 && a.size <= MAX_VARCHAR ? a.size : null;
      return { pgType: size ? `varchar(${size})` : 'text', kind: 'text' };
    }
    case 'integer':
      return { pgType: 'bigint', kind: 'integer' };
    case 'double':
    case 'float':
      return { pgType: 'double precision', kind: 'float' };
    case 'boolean':
      return { pgType: 'boolean', kind: 'boolean' };
    case 'datetime':
      return { pgType: 'timestamptz', kind: 'timestamptz' };
  }
  return null;
}

/**
 * The column for one attribute. `targets` maps a collection id (in the same database) to the table its documents land
 * in and that table's id column (only collections this migration copies), for the foreign key of a relationship to
 * one document.
 */
export function mapAppwriteAttribute(a: AwAttribute, targets: ReadonlyMap<string, { table: string; idColumn: string }>): AttributeMapping {
  const col = (pgType: string, kind: RestColumn['kind'], extra: Partial<RestColumn> = {}): RestColumn => ({ name: a.key, source: a.key, pgType, kind, ...extra });
  if (a.status !== 'available') {
    return { note: { kind: 'attribute', reason: `Its status in Appwrite is "${a.status.slice(0, 20)}", not "available", so it is not migrated.` } };
  }
  if (a.type === 'relationship') {
    if (!relationIsSingle(a)) {
      return {
        column: col('text[]', 'text[]'),
        note: { kind: 'foreign key', reason: 'A relationship to several documents is copied as a list of document ids (text[]) without a foreign key.' },
      };
    }
    const ref = a.relatedCollection ? targets.get(a.relatedCollection) : undefined;
    // Appwrite's onDelete says what happens to the related (child) documents when the parent is deleted: it maps onto
    // the foreign key held by the child side. The parent side's key lets the child go (SET NULL).
    const onDelete: RestForeignKey['onDelete'] =
      a.side === 'child' ? (a.onDelete === 'cascade' ? 'CASCADE' : a.onDelete === 'restrict' ? 'RESTRICT' : 'SET NULL') : 'SET NULL';
    return {
      column: col('text', 'text', { emptyIsNull: true }),
      ...(ref
        ? { foreignKey: { name: '', column: a.key, refTable: ref.table, refColumn: ref.idColumn, onDelete } }
        : { note: { kind: 'foreign key', reason: 'The collection it refers to is not part of this migration, so the reference is kept as text without a foreign key.' } }),
    };
  }
  if (a.type === 'point' || a.type === 'line' || a.type === 'polygon') return { column: col('jsonb', 'jsonb') };
  const s = scalar(a);
  if (s) {
    if (!a.array) return { column: col(s.pgType, s.kind) };
    return { column: col(`${s.pgType}[]`, `${s.kind}[]` as RestColumn['kind']) };
  }
  return {
    column: col('jsonb', 'jsonb'),
    warning: `Attributes of the Appwrite type ${a.type.slice(0, 40) || '(none)'} are copied as jsonb.`,
  };
}

/**
 * An Appwrite index as an index we write ourselves, or why it is not migrated. `columns` maps an attribute key
 * (or `$id`, `$createdAt`, `$updatedAt`) to its column; a key that is not copied leaves the index out.
 */
export function mapAppwriteIndex(ix: AwIndex, columns: ReadonlyMap<string, string>): { index: RestIndex } | { name: string; reason: string } {
  const name = ix.key.slice(0, 80);
  if (ix.status !== 'available') return { name, reason: `Its status in Appwrite is "${ix.status.slice(0, 20)}", not "available", so it is not migrated.` };
  if (ix.type === 'fulltext') return { name, reason: 'Full-text indexes are not migrated; add a PostgreSQL text search index in basefyio.' };
  if (ix.type !== 'key' && ix.type !== 'unique') return { name, reason: `Indexes of the type ${ix.type.slice(0, 20)} are not migrated.` };
  if (!ix.attributes.length) return { name, reason: 'It lists no attributes, so it is not migrated.' };
  const cols: RestIndex['columns'] = [];
  for (let i = 0; i < ix.attributes.length; i++) {
    const c = columns.get(ix.attributes[i]);
    if (!c) return { name, reason: 'It names an attribute that is not copied, so it is not migrated.' };
    cols.push({ name: c, ...(String(ix.orders[i] ?? '').toUpperCase() === 'DESC' ? { desc: true } : {}) });
  }
  return { index: { name: ix.key, unique: ix.type === 'unique', columns: cols } };
}

/** A relationship value as the id(s) it names: a string, a related document ({ $id }), or a list of either. */
export function relationIds(v: unknown, single: boolean): string | string[] | null {
  const one = (x: unknown): string | null => (typeof x === 'string' ? x : isObject(x) && typeof x.$id === 'string' ? x.$id : null);
  if (v === null || v === undefined) return null;
  if (single) {
    if (Array.isArray(v)) {
      if (v.length > 1) throw new Error('a relationship to one document holds several');
      return v.length ? one(v[0]) : null;
    }
    const id = one(v);
    if (id === null) throw new Error('a relationship value could not be read');
    return id;
  }
  const list = Array.isArray(v) ? v : [v];
  return list.map((x) => {
    const id = one(x);
    if (id === null) throw new Error('a relationship value could not be read');
    return id;
  });
}
