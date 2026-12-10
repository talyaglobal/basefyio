/**
 * Schema diff between a preview branch and its parent (#178). Read-only: each
 * side is described by catalog queries run in a READ ONLY transaction, and the
 * two descriptions are compared here. Nothing is applied; the answer names
 * what the branch added, what it lacks and what differs, with the definition
 * of each object so a change can be carried over by hand.
 */

/** Schemas the project made, not the ones Postgres keeps for itself (same rule as ProjectDatabaseService). */
const USER_SCHEMAS = `n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
  AND n.nspname NOT LIKE 'pg\\_temp\\_%' AND n.nspname NOT LIKE 'pg\\_toast\\_temp\\_%'`;

/** One object of a category: a stable key and the text that must match for the two sides to be equal. */
export interface SchemaObject {
  key: string;
  definition: string;
}

export const DIFF_CATEGORIES = [
  'tables',
  'columns',
  'constraints',
  'indexes',
  'views',
  'functions',
  'triggers',
  'policies',
  'enums',
  'extensions',
] as const;
export type DiffCategory = (typeof DIFF_CATEGORIES)[number];

export type SchemaSnapshot = Record<DiffCategory, SchemaObject[]>;

/** The catalog query for each category; every row has `key` and `definition`. */
export const SNAPSHOT_QUERIES: Record<DiffCategory, string> = {
  tables: `
    SELECT format('%I.%I', n.nspname, c.relname) AS key,
           CASE WHEN c.relrowsecurity THEN 'row level security on' ELSE 'row level security off' END AS definition
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND ${USER_SCHEMAS}`,
  columns: `
    SELECT format('%I.%I.%I', n.nspname, c.relname, a.attname) AS key,
           format_type(a.atttypid, a.atttypmod)
             || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
             || COALESCE(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '') AS definition
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p') AND ${USER_SCHEMAS}`,
  constraints: `
    SELECT format('%I.%I.%I', n.nspname, c.relname, k.conname) AS key,
           pg_get_constraintdef(k.oid) AS definition
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${USER_SCHEMAS}`,
  indexes: `
    SELECT format('%I.%I', i.schemaname, i.indexname) AS key, i.indexdef AS definition
    FROM pg_indexes i JOIN pg_namespace n ON n.nspname = i.schemaname
    WHERE ${USER_SCHEMAS}`,
  views: `
    SELECT format('%I.%I', n.nspname, c.relname) AS key,
           CASE c.relkind WHEN 'm' THEN 'MATERIALIZED VIEW: ' ELSE 'VIEW: ' END || pg_get_viewdef(c.oid) AS definition
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('v', 'm') AND ${USER_SCHEMAS}`,
  functions: `
    SELECT format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS key,
           pg_get_functiondef(p.oid) AS definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prokind IN ('f', 'p') AND ${USER_SCHEMAS}
      AND NOT EXISTS (SELECT 1 FROM pg_depend dep WHERE dep.objid = p.oid AND dep.deptype = 'e')`,
  triggers: `
    SELECT format('%I.%I.%I', n.nspname, c.relname, t.tgname) AS key, pg_get_triggerdef(t.oid) AS definition
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal AND ${USER_SCHEMAS}`,
  policies: `
    SELECT format('%I.%I.%I', p.schemaname, p.tablename, p.policyname) AS key,
           concat_ws(' ', p.permissive, 'FOR', p.cmd, 'TO', array_to_string(p.roles, ', '),
                     'USING (' || p.qual || ')', 'WITH CHECK (' || p.with_check || ')') AS definition
    FROM pg_policies p JOIN pg_namespace n ON n.nspname = p.schemaname
    WHERE ${USER_SCHEMAS}`,
  enums: `
    SELECT format('%I.%I', n.nspname, t.typname) AS key,
           string_agg(quote_literal(e.enumlabel), ', ' ORDER BY e.enumsortorder) AS definition
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE ${USER_SCHEMAS}
    GROUP BY n.nspname, t.typname`,
  extensions: `
    SELECT extname AS key, extversion AS definition FROM pg_extension WHERE extname <> 'plpgsql'`,
};

/** Reads one side. The caller supplies a client already inside a READ ONLY transaction. */
export async function readSchemaSnapshot(client: {
  query: (sql: string) => Promise<{ rows: Array<{ key: string; definition: string | null }> }>;
}): Promise<SchemaSnapshot> {
  const out = {} as SchemaSnapshot;
  for (const cat of DIFF_CATEGORIES) {
    const r = await client.query(SNAPSHOT_QUERIES[cat]);
    out[cat] = r.rows.map((row) => ({ key: row.key, definition: row.definition ?? '' }));
  }
  return out;
}

/** At most this many entries per list; `truncated` says when more were left out. */
export const DIFF_LIST_LIMIT = 200;

export interface CategoryDiff {
  /** In the branch only. */
  added: SchemaObject[];
  /** In the parent only. */
  removed: SchemaObject[];
  /** In both, defined differently. */
  changed: Array<{ key: string; parent: string; branch: string }>;
  truncated: boolean;
}

export interface SchemaDiff {
  identical: boolean;
  summary: { added: number; removed: number; changed: number };
  categories: Record<DiffCategory, CategoryDiff>;
}

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();

export function diffSchemas(parent: SchemaSnapshot, branch: SchemaSnapshot): SchemaDiff {
  const categories = {} as Record<DiffCategory, CategoryDiff>;
  const summary = { added: 0, removed: 0, changed: 0 };
  for (const cat of DIFF_CATEGORIES) {
    const p = new Map((parent[cat] ?? []).map((o) => [o.key, o.definition]));
    const b = new Map((branch[cat] ?? []).map((o) => [o.key, o.definition]));
    const added: SchemaObject[] = [];
    const removed: SchemaObject[] = [];
    const changed: CategoryDiff['changed'] = [];
    for (const [key, def] of b) {
      if (!p.has(key)) added.push({ key, definition: def });
      else if (normalize(p.get(key)!) !== normalize(def)) changed.push({ key, parent: p.get(key)!, branch: def });
    }
    for (const [key, def] of p) if (!b.has(key)) removed.push({ key, definition: def });
    const byKey = (x: { key: string }, y: { key: string }) => x.key.localeCompare(y.key);
    added.sort(byKey);
    removed.sort(byKey);
    changed.sort(byKey);
    summary.added += added.length;
    summary.removed += removed.length;
    summary.changed += changed.length;
    categories[cat] = {
      added: added.slice(0, DIFF_LIST_LIMIT),
      removed: removed.slice(0, DIFF_LIST_LIMIT),
      changed: changed.slice(0, DIFF_LIST_LIMIT),
      truncated: added.length > DIFF_LIST_LIMIT || removed.length > DIFF_LIST_LIMIT || changed.length > DIFF_LIST_LIMIT,
    };
  }
  return {
    identical: summary.added + summary.removed + summary.changed === 0,
    summary,
    categories,
  };
}
