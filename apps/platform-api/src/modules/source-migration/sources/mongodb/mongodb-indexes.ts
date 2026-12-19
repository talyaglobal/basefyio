import { collectionFieldIndex } from '../../../projects/collection-ddl';
import { NOT_MIGRATED_ID_SAMPLE, type NotMigratedEntry } from '../../progress';

/**
 * Which of a MongoDB collection's indexes come across (plan: migration-sources, section 2(b)): single-field and
 * compound indexes become the collection API's field indexes (collection-ddl.ts: same name rule, same
 * expressions the filters use, listed and removable in the dashboard). A unique index becomes a plain one,
 * because collections do not enforce unique values, and the report says so. TTL, text, geospatial, hashed,
 * wildcard, partial and collation indexes are not migrated and are reported by name. The `_id` index needs
 * nothing: every document keeps its `_id` field and its row id is derived from it.
 */

export interface MongoIndexSpec {
  name?: unknown;
  key?: Record<string, unknown>;
  unique?: unknown;
  sparse?: unknown;
  expireAfterSeconds?: unknown;
  partialFilterExpression?: unknown;
  collation?: { locale?: unknown } | null;
}

export interface PlannedIndex {
  /** The index name at the source. */
  source: string;
  /** Field paths in key order (one for a single-field index). */
  paths: string[];
  unique: boolean;
}

export interface IndexPlan {
  create: PlannedIndex[];
  notMigrated: NotMigratedEntry[];
}

export const INDEX_REASONS = {
  wildcard: 'Wildcard indexes are not migrated.',
  text: 'Text indexes are not migrated.',
  geo: 'Geospatial indexes are not migrated; the coordinates are copied as plain values.',
  hashed: 'Hashed indexes are not migrated.',
  ttl: 'TTL indexes are not migrated: documents in basefyio do not expire on their own.',
  partial: 'Partial indexes are not migrated.',
  collation: 'Indexes with a collation are not migrated: comparisons in basefyio follow the stored text exactly.',
  path: 'Indexes on field names that cannot be indexed in basefyio (letters, digits and "_" only, at most 8 levels) are not migrated.',
  tooLong: 'Indexes whose basefyio name would be longer than 63 characters are not migrated.',
  unique: 'Unique indexes are created as plain indexes: collections do not enforce unique values.',
} as const;

const GEO = new Set(['2d', '2dsphere', 'geoHaystack']);

/** Indexes read from one collection at most: MongoDB's own limit. */
export const MAX_INDEXES_PER_COLLECTION = 64;
export const TOO_MANY_COLLECTION_INDEXES = `Only the first ${MAX_INDEXES_PER_COLLECTION} indexes of a collection are read; these were not migrated.`;

/** Add an entry, merging it with one of the same kind, name and reason (as recordNotMigrated does). */
export function mergeNotMigrated(list: NotMigratedEntry[], entry: NotMigratedEntry): void {
  const same = list.find((e) => e.kind === entry.kind && e.name === entry.name && e.reason === entry.reason);
  if (!same) {
    list.push({ ...entry, ...(entry.ids ? { ids: entry.ids.slice(0, NOT_MIGRATED_ID_SAMPLE) } : {}) });
    return;
  }
  same.count += entry.count;
  if (entry.ids?.length) same.ids = [...new Set([...(same.ids ?? []), ...entry.ids])].slice(0, NOT_MIGRATED_ID_SAMPLE);
}

function reasonFor(spec: MongoIndexSpec, keys: Array<[string, unknown]>): string | null {
  if (keys.some(([k]) => k === '$**' || k.endsWith('.$**'))) return INDEX_REASONS.wildcard;
  const kinds = keys.map(([, v]) => v).filter((v): v is string => typeof v === 'string');
  if (kinds.includes('text')) return INDEX_REASONS.text;
  if (kinds.some((k) => GEO.has(k))) return INDEX_REASONS.geo;
  if (kinds.length) return INDEX_REASONS.hashed;
  if (spec.expireAfterSeconds !== undefined && spec.expireAfterSeconds !== null) return INDEX_REASONS.ttl;
  if (spec.partialFilterExpression !== undefined && spec.partialFilterExpression !== null) return INDEX_REASONS.partial;
  const locale = spec.collation && typeof spec.collation === 'object' ? spec.collation.locale : undefined;
  if (typeof locale === 'string' && locale !== 'simple') return INDEX_REASONS.collation;
  return null;
}

/** The indexes of one collection, sorted into those created in the target collection and those reported. */
export function planIndexes(target: string, specs: readonly MongoIndexSpec[]): IndexPlan {
  const create: PlannedIndex[] = [];
  const notMigrated: NotMigratedEntry[] = [];
  const seen = new Set<string>();
  if (specs.length > MAX_INDEXES_PER_COLLECTION) {
    notMigrated.push({ kind: 'index', name: target, count: specs.length - MAX_INDEXES_PER_COLLECTION, reason: TOO_MANY_COLLECTION_INDEXES });
  }
  for (const spec of specs.slice(0, MAX_INDEXES_PER_COLLECTION)) {
    const keys = spec.key && typeof spec.key === 'object' ? Object.entries(spec.key) : [];
    if (!keys.length) continue;
    if (keys.length === 1 && keys[0][0] === '_id') continue;
    const name = String(spec.name ?? keys.map(([k]) => k).join('_')).slice(0, 120);
    const report = (reason: string) => mergeNotMigrated(notMigrated, { kind: 'index', name: target, count: 1, reason, ids: [name] });
    const reason = reasonFor(spec, keys);
    if (reason) {
      report(reason);
      continue;
    }
    const paths = keys.map(([k]) => k);
    const check = collectionFieldIndex(target, paths);
    if (!check.ok) {
      report(check.reason === 'too-long' ? INDEX_REASONS.tooLong : INDEX_REASONS.path);
      continue;
    }
    // Two source indexes on the same fields (ascending and descending) are one index here.
    const unique = spec.unique === true;
    if (seen.has(check.name)) {
      if (unique) report(INDEX_REASONS.unique);
      continue;
    }
    seen.add(check.name);
    create.push({ source: name, paths, unique });
    if (unique) report(INDEX_REASONS.unique);
  }
  return { create, notMigrated };
}
