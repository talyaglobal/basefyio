/** Schemas the platform creates in a project database; their tables are not the customer's (#282). */
const PLATFORM_SCHEMAS = new Set([
  'auth',
  'storage',
  'realtime',
  'basefyio_internal',
  'extensions',
  'graphql',
  'graphql_public',
  'pgbouncer',
  'vault',
  'cron',
]);

/** Table count and approximate rows of the customer's own tables. */
export function userTableSnapshot(
  tables: Array<{ schema?: string | null; rowCount?: number | string | null }>,
): { count: number; rows: number } {
  const own = tables.filter((t) => !PLATFORM_SCHEMAS.has(t.schema ?? 'public'));
  return {
    count: own.length,
    rows: own.reduce((sum, t) => sum + Math.max(0, Number(t.rowCount) || 0), 0),
  };
}
