import type { PoolClient } from 'pg';

/**
 * Which columns of a table hold JSON, so a value sent for one is written as JSON.
 *
 * The driver writes a JavaScript array as a PostgreSQL array (`{1,2}`), which is right for `int[]`
 * and wrong for `jsonb`: `["a"]` was refused as invalid JSON, and `[]` was stored as `{}`.
 */

export interface ColumnTypes {
  columns: Set<string>;
  json: Set<string>;
}

type Queryable = Pick<PoolClient, 'query'>;

/** From the catalog, not information_schema: that one shows a role only what it was granted. */
export async function loadColumnTypes(client: Queryable, schema: string, table?: string): Promise<Map<string, ColumnTypes>> {
  const { rows } = await client.query<{ table_name: string; column_name: string; is_json: boolean }>(
    `SELECT c.relname AS table_name, a.attname AS column_name,
            (CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END) IN ('json'::regtype, 'jsonb'::regtype) AS is_json
       FROM pg_catalog.pg_attribute a
       JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
      WHERE n.nspname = $1 AND ($2::text IS NULL OR c.relname = $2)
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND a.attnum > 0 AND NOT a.attisdropped`,
    [schema, table ?? null],
  );
  const out = new Map<string, ColumnTypes>();
  for (const r of rows) {
    let t = out.get(r.table_name);
    if (!t) out.set(r.table_name, (t = { columns: new Set(), json: new Set() }));
    t.columns.add(r.column_name);
    if (r.is_json) t.json.add(r.column_name);
  }
  return out;
}

/**
 * A value for a JSON column or parameter. Text that already is JSON is written as the JSON it holds,
 * as it always was (many clients send `JSON.stringify(x)`); any other text becomes a JSON string.
 */
export function jsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    try {
      JSON.parse(value);
      return value;
    } catch {
      return JSON.stringify(value);
    }
  }
  return JSON.stringify(value);
}

/** `value` as it is bound for `column`. */
export function bindValue(types: ColumnTypes | undefined, column: string, value: unknown): unknown {
  return types?.json.has(column) ? jsonValue(value) : (value ?? null);
}

const TTL_MS = 60_000;

/** The column types of each project's exposed schemas, read once a minute, or sooner for a column not seen yet. */
export class ColumnTypeCache {
  private readonly entries = new Map<string, { at: number; tables: Map<string, ColumnTypes> }>();

  async get(projectId: string, client: Queryable, schema: string, table: string, columns: string[]): Promise<ColumnTypes | undefined> {
    const key = `${projectId}\u0000${schema}`;
    const hit = this.entries.get(key);
    const known = hit?.tables.get(table);
    if (hit && Date.now() - hit.at < TTL_MS && known && columns.every((c) => known.columns.has(c))) return known;
    const tables = await loadColumnTypes(client, schema);
    this.entries.set(key, { at: Date.now(), tables });
    return tables.get(table);
  }
}
