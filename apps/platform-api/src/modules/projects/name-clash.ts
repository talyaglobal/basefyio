/**
 * One name, one thing (#300). A SQL table in `public` and a NoSQL collection (a table in
 * the `nosql` schema) with the same name could coexist, and the REST path, realtime
 * switches and notifications then name both the same way. Creating either one checks the
 * other side first; the comparison ignores case, since the dashboard shows names as typed.
 */

interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows?: any[] } | undefined>;
}

export const COLLECTION_SCHEMA = 'nosql';

async function relationExists(client: Queryable, schema: string, name: string): Promise<boolean> {
  const res = await client.query(
    `SELECT 1 FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND lower(c.relname) = lower($2)
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      LIMIT 1`,
    [schema, name],
  );
  return (res?.rows?.length ?? 0) > 0;
}

/** The message for a collection whose name a table already uses, or null when it is free. */
export async function collectionNameClash(client: Queryable, name: string): Promise<string | null> {
  if (await relationExists(client, 'public', name)) {
    return `A table named "${name}" already exists in this project. Choose another name for the collection: the REST API, realtime and notifications address tables and collections by name.`;
  }
  return null;
}

/** The message for a table whose name a collection already uses, or null when it is free. */
export async function tableNameClash(client: Queryable, name: string): Promise<string | null> {
  if (await relationExists(client, COLLECTION_SCHEMA, name)) {
    return `A collection named "${name}" already exists in this project. Choose another name for the table: the REST API, realtime and notifications address tables and collections by name.`;
  }
  return null;
}
