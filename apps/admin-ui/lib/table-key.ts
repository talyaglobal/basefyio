/** Sidebar keys of the table editor: `name` for public tables, `schema.name` for the rest (#263). */

export type TableId = { schema: string; name: string };

/** Schemas the platform creates itself; none of them is opened unasked. */
const PLATFORM_SCHEMAS = ['auth', 'storage', 'nosql'];

/**
 * Splits a sidebar key into schema and name. Used when the table list in state does not hold the
 * key yet (the first load opens a table before the list has been stored), so `storage.buckets`
 * is never sent to the API as one table name (#373).
 */
export function tableFromKey(key: string): { schema?: string; name: string } {
  const dot = key.indexOf('.');
  return dot > 0 ? { schema: key.slice(0, dot), name: key.slice(dot + 1) } : { name: key };
}

/** The table to open when nothing is chosen: a public one first, never a platform table. */
export function defaultTable<T extends TableId>(tables: T[]): T | undefined {
  return (
    tables.find((t) => t.schema === 'public') ??
    tables.find((t) => !PLATFORM_SCHEMAS.includes(t.schema))
  );
}
