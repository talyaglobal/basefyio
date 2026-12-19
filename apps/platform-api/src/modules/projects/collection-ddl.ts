import { createHash } from 'crypto';
import { markStrictKeysSql } from './collection-key-policy';

/** The schema every collection table lives in. */
export const COLLECTION_TABLE_SCHEMA = 'nosql';

/** `"nosql"."<name>"`; the name must already have passed the collection-name check. */
export function qualifiedCollection(name: string): string {
  return `"${COLLECTION_TABLE_SCHEMA}"."${name}"`;
}

/** Postgres cuts identifiers at 63 bytes; two long collection names must not end up with one index name. */
const MAX_IDENTIFIER = 63;

/** `name` when it fits in 63 bytes; else its first 54 characters, "_" and 8 hex digits of a hash of the whole. */
export function fitIdentifier(name: string): string {
  if (Buffer.byteLength(name, 'utf8') <= MAX_IDENTIFIER) return name;
  const hash = createHash('sha1').update(name).digest('hex').slice(0, 8);
  return `${name.slice(0, MAX_IDENTIFIER - 9)}_${hash}`;
}

/**
 * The GIN index of a collection: `idx_<name>_data_gin`, as always, when that fits in 63 characters; a longer one
 * keeps the first 41 characters of the name and adds 8 hex digits of a hash of the whole name.
 */
export function collectionGinIndexName(name: string): string {
  const plain = `idx_${name}_data_gin`;
  if (Buffer.byteLength(plain, 'utf8') <= MAX_IDENTIFIER) return plain;
  const hash = createHash('sha1').update(name).digest('hex').slice(0, 8);
  return `idx_${name.slice(0, 41)}_${hash}_data_gin`;
}

/**
 * The statements that make a collection: the table the REST API, the SDK (`db.<name>.findOne/findMany/on`)
 * and realtime read, the strict-keys marker (#446), the GIN index, the grants for the API roles, row-level
 * security on, and full access for service_role only. One list, used by the dashboard's "create collection"
 * and by migrations that create collections, so both make the same thing.
 */
export function collectionTableStatements(name: string): string[] {
  const qualified = qualifiedCollection(name);
  return [
    `
        CREATE TABLE ${qualified} (
          id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
          data JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
    // Refuses "a.b" and "$x" keys on every write; collections made before this keep accepting them (#446).
    markStrictKeysSql(qualified),
    // GIN index for fast JSONB queries
    `CREATE INDEX "${collectionGinIndexName(name)}" ON ${qualified} USING GIN (data)`,
    // Grant table permissions for RLS roles
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ${qualified} TO anon, authenticated, service_role`,
    // Enable RLS
    `ALTER TABLE ${qualified} ENABLE ROW LEVEL SECURITY`,
    // Default policy: service_role has full access
    `CREATE POLICY "service_role_all" ON ${qualified} FOR ALL TO service_role USING (true) WITH CHECK (true)`,
  ];
}

/** Segments a nested index path may have (`a.b.c`). */
export const MAX_INDEX_PATH_DEPTH = 8;
const INDEX_SEGMENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export type CollectionFieldIndex =
  | { ok: true; name: string; sql: string }
  | { ok: false; reason: 'invalid' | 'too-long'; path?: string };

/**
 * The field index the collection API makes (`POST …/collections/:name/indexes`), for one field path or, for a
 * migration, several (a compound index): `idx_<collection>_<a$b>` on the same expressions the filters use
 * (`data->>'a'`, `data #>> '{a,b}'`), so the planner can use it, and so the dashboard lists it and may remove it.
 * Paths of a compound index are joined with "$$" ("$" never occurs in a segment). Plain, never unique: the
 * collection API does not offer unique indexes (#446).
 */
export function collectionFieldIndex(collection: string, paths: readonly string[]): CollectionFieldIndex {
  if (!paths.length) return { ok: false, reason: 'invalid' };
  const segmentsOf: string[][] = [];
  for (const path of paths) {
    const segments = typeof path === 'string' ? path.split('.') : [];
    if (segments.length === 0 || segments.length > MAX_INDEX_PATH_DEPTH || !segments.every((s) => INDEX_SEGMENT_RE.test(s))) {
      return { ok: false, reason: 'invalid', path: String(path) };
    }
    segmentsOf.push(segments);
  }
  const full = `idx_${collection}_${segmentsOf.map((s) => s.join('$')).join('$$')}`;
  // A nested or compound one must fit. A plain field on a long collection name used to be cut by Postgres, so two
  // such indexes could share a name and the second was skipped by IF NOT EXISTS; it is now cut here, to 54
  // characters plus "_" and 8 hex digits of a hash of the whole name (the rule of long collection names).
  const plain = segmentsOf.length === 1 && segmentsOf[0].length === 1;
  if (!plain && Buffer.byteLength(full, 'utf8') > MAX_IDENTIFIER) return { ok: false, reason: 'too-long' };
  const name = fitIdentifier(full);
  const expressions = segmentsOf.map((s) => (s.length === 1 ? `(data->>'${s[0]}')` : `(data #>> '{${s.join(',')}}')`));
  return { ok: true, name, sql: `CREATE INDEX IF NOT EXISTS "${name}" ON ${qualifiedCollection(collection)} (${expressions.join(', ')})` };
}
