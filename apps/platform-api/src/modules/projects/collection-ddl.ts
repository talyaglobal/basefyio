import { markStrictKeysSql } from './collection-key-policy';

/** The schema every collection table lives in. */
export const COLLECTION_TABLE_SCHEMA = 'nosql';

/** `"nosql"."<name>"`; the name must already have passed the collection-name check. */
export function qualifiedCollection(name: string): string {
  return `"${COLLECTION_TABLE_SCHEMA}"."${name}"`;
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
    `CREATE INDEX "idx_${name}_data_gin" ON ${qualified} USING GIN (data)`,
    // Grant table permissions for RLS roles
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ${qualified} TO anon, authenticated, service_role`,
    // Enable RLS
    `ALTER TABLE ${qualified} ENABLE ROW LEVEL SECURITY`,
    // Default policy: service_role has full access
    `CREATE POLICY "service_role_all" ON ${qualified} FOR ALL TO service_role USING (true) WITH CHECK (true)`,
  ];
}
