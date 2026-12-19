/**
 * Schemas the platform, its extensions or an imported Supabase database create in a project database; their
 * tables are not the customer's (#282, #29). Mirrors the advisor's EXCLUDED_SCHEMAS in platform-api.
 */
const PLATFORM_SCHEMAS = new Set([
  'auth',
  'storage',
  'realtime',
  '_realtime',
  'basefyio_internal',
  'basefyio',
  'bf_hooks',
  'nosql',
  'extensions',
  'graphql',
  'graphql_public',
  'pgbouncer',
  'vault',
  'cron',
  'net',
  'pgsodium',
  'pgsodium_masks',
  'supabase_functions',
  'supabase_migrations',
  'information_schema',
  'topology',
  'tiger',
  'tiger_data',
]);

/** Tables an extension installs into `public` (PostGIS reference table), not the customer's. */
const EXTENSION_TABLES = new Set(['spatial_ref_sys']);

/** True for a table the customer made: not in a platform, extension or system schema, and not an extension's own table. */
export function isUserTable(t: { schema?: string | null; name?: string | null }): boolean {
  const schema = t.schema ?? 'public';
  if (PLATFORM_SCHEMAS.has(schema)) return false;
  if (schema.startsWith('pg_') || schema.startsWith('_bf_')) return false;
  if (schema === 'public' && t.name && EXTENSION_TABLES.has(t.name)) return false;
  return true;
}

/** Table count and approximate rows of the customer's own tables. */
export function userTableSnapshot(
  tables: Array<{ schema?: string | null; name?: string | null; rowCount?: number | string | null }>,
): { count: number; rows: number } {
  const own = tables.filter(isUserTable);
  return {
    count: own.length,
    rows: own.reduce((sum, t) => sum + Math.max(0, Number(t.rowCount) || 0), 0),
  };
}
