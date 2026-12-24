/**
 * Security and performance advisors (#218): rules that read a project database's
 * catalogs and turn what they find into findings with a suggested fix.
 *
 * Pure: every rule is a catalog SELECT plus a function from its rows to findings.
 * The service runs the SELECTs in a read-only transaction; the fix SQL is only
 * shown to the user, never executed here. Identifiers in the fix SQL are quoted
 * in code (quoteIdent), so a table called `Order "x"` cannot break the statement.
 */

export type AdvisorSeverity = 'error' | 'warn' | 'info';
export type AdvisorCategory = 'security' | 'performance';

export const ADVISOR_CATEGORIES: readonly AdvisorCategory[] = ['security', 'performance'];

export interface AdvisorFinding {
  /** Stable per rule and entity, e.g. `rls_disabled:public.todos`. */
  id: string;
  ruleId: string;
  severity: AdvisorSeverity;
  category: AdvisorCategory;
  title: string;
  detail: string;
  /**
   * The values `title`, `detail`, `docsHint` and a comment-only `fixSql` hold besides `entity`, so that the dashboard
   * can write the finding in its own language (by `ruleId`, from messages/<locale>/advisorRules.json). A name ending
   * in `Bytes` is a size, `since` an ISO date. An API contract with the dashboard: add names, do not rename them.
   */
  params: Record<string, string | number>;
  /** `schema.table`, `schema.function(args)` or `schema.index`, unquoted, for display. */
  entity: string;
  fixSql: string;
  docsHint: string;
  /**
   * A fix the dashboard can apply with one click instead of SQL. `storage_policy`: set one of
   * `choices` as the bucket's access rule (PUT …/storage/buckets/:bucket/policy).
   */
  action?: { kind: 'storage_policy'; bucket: string; choices: string[] };
}

/**
 * (9) A private bucket with no access rule (#320). Not a catalog query: the bucket list and the
 * rules live on the platform side, so the service passes them in. With no rule, any signed-in
 * end user of the project can list, upload, overwrite and delete every file in it. New private
 * buckets start owner-only; this finds the ones created before that, which are never changed
 * silently.
 */
export const PRIVATE_BUCKET_NO_RULE = 'private_bucket_no_rule';

const bucketRuleRequest = (bucket: string) =>
  `PUT /api/projects/:projectId/storage/buckets/${bucket}/policy {"mode":"owner-only"}`;

export function privateBucketFindings(
  buckets: readonly { name: string; public: boolean }[],
  rules: readonly { bucket: string }[],
): AdvisorFinding[] {
  const covered = new Set(rules.map((r) => r.bucket));
  return buckets
    .filter((b) => !b.public && !covered.has(b.name))
    .map((b) => ({
      id: `${PRIVATE_BUCKET_NO_RULE}:${b.name}`,
      ruleId: PRIVATE_BUCKET_NO_RULE,
      severity: 'warn' as const,
      category: 'security' as const,
      title: 'Private bucket without an access rule',
      detail:
        `The private bucket "${b.name}" has no access rule, so any signed-in user of your app can list, upload, ` +
        "overwrite and delete every file in it, including other users' files. Pick a rule: Owner only limits each " +
        'file to the user who uploaded it; Signed-in read, owner write lets every signed-in user read but only the ' +
        "uploader change or delete a file; Signed-in users only keeps shared access (any signed-in user may also change " +
        "or delete any file) but refuses the public key.",
      params: { bucket: b.name, request: bucketRuleRequest(b.name) },
      entity: `storage.${b.name}`,
      fixSql:
        `-- Not SQL: set the rule in Storage → ${b.name} → settings, or with the service key:\n` +
        `-- ${bucketRuleRequest(b.name)}`,
      docsHint: 'Rules apply to API-key callers; the service key and dashboard members are never restricted.',
      action: { kind: 'storage_policy' as const, bucket: b.name, choices: ['owner-only', 'owner-write', 'authenticated-read'] },
    }));
}

export type AdvisorRow = Record<string, unknown>;

export interface AdvisorRule {
  id: string;
  category: AdvisorCategory;
  title: string;
  /** One catalog SELECT, already bounded by ADVISOR_ROW_LIMIT. */
  sql: string;
  map(rows: AdvisorRow[]): AdvisorFinding[];
}

/** Rows read per rule; a database with more problems than this shows the first ones. */
export const ADVISOR_ROW_LIMIT = 200;

/** Unused-index rule: tables smaller than this are ignored (a seq scan is the right plan there). */
export const UNUSED_INDEX_MIN_TABLE_BYTES = 1024 * 1024;
/** Unused-index rule: statistics younger than this say nothing about an index. */
export const UNUSED_INDEX_MIN_STATS_DAYS = 7;

/**
 * Schemas the platform or Postgres own. Advisors look only at the project's own schemas.
 */
export const EXCLUDED_SCHEMAS = [
  'pg_catalog',
  'information_schema',
  'pg_toast',
  'auth',
  'storage',
  'extensions',
  'realtime',
  '_realtime',
  'graphql',
  'graphql_public',
  'vault',
  'pgsodium',
  'pgsodium_masks',
  'pgbouncer',
  'cron',
  'net',
  'supabase_functions',
  'supabase_migrations',
  'basefyio',
] as const;

/** SQL predicate on a `pg_namespace` alias that keeps only the project's own schemas. */
export function userSchemaPredicate(nsAlias: string): string {
  const list = EXCLUDED_SCHEMAS.map((s) => `'${s}'`).join(', ');
  return (
    `${nsAlias}.nspname NOT IN (${list})` +
    ` AND ${nsAlias}.nspname NOT LIKE 'pg\\_%'` +
    ` AND ${nsAlias}.nspname NOT LIKE '\\_bf\\_%'`
  );
}

/** Object not created by an extension (pg_depend deptype 'e'). */
function notExtensionMember(catalog: string, oidExpr: string): string {
  return (
    `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${catalog}'::regclass` +
    ` AND d.objid = ${oidExpr} AND d.deptype = 'e')`
  );
}

// ── Identifier quoting ─────────────────────────────────────────────────────

/** Keywords that cannot stand as a bare identifier (reserved in Postgres). */
const RESERVED = new Set(
  (
    'all analyse analyze and any array as asc asymmetric authorization binary both case cast check ' +
    'collate collation column concurrently constraint create cross current_catalog current_date ' +
    'current_role current_schema current_time current_timestamp current_user default deferrable desc ' +
    'distinct do else end except false fetch for foreign freeze from full grant group having ilike in ' +
    'initially inner intersect into is isnull join lateral leading left like limit localtime ' +
    'localtimestamp natural not notnull null offset on only or order outer overlaps placing primary ' +
    'references returning right select session_user similar some symmetric system_user table tablesample ' +
    'then to trailing true union unique user using variadic verbose when where window with'
  ).split(' '),
);

/** Same result as Postgres' quote_ident(): bare when safe, otherwise double-quoted with `"` doubled. */
export function quoteIdent(name: string): string {
  if (/^[a-z_][a-z0-9_$]*$/.test(name) && !RESERVED.has(name)) return name;
  return `"${name.replace(/"/g, '""')}"`;
}

export function qualified(schema: string, name: string): string {
  return `${quoteIdent(schema)}.${quoteIdent(name)}`;
}

/** Postgres identifiers are cut at 63 bytes; cut on a character boundary. */
export function truncateIdent(name: string, maxBytes = 63): string {
  let out = '';
  for (const ch of name) {
    if (Buffer.byteLength(out + ch, 'utf8') > maxBytes) break;
    out += ch;
  }
  return out;
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

/** pg returns name[] as a JS array, or as the text `{a,b}` for some types. */
function strArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(str);
  const s = str(v);
  if (!s) return [];
  if (s.startsWith('{') && s.endsWith('}')) {
    return s
      .slice(1, -1)
      .split(',')
      .map((x) => x.replace(/^"(.*)"$/, '$1').replace(/\\"/g, '"'));
  }
  return [s];
}

function bool(v: unknown): boolean {
  return v === true || v === 't' || v === 'true';
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Which of the two API roles a list holds, as one word for `params`. */
function rolesParam(roles: readonly string[]): 'both' | 'anon' | 'authenticated' | 'none' {
  const anon = roles.includes('anon');
  const signedIn = roles.includes('authenticated');
  return anon && signedIn ? 'both' : anon ? 'anon' : signedIn ? 'authenticated' : 'none';
}

/** A date as an ISO param; left out when the database gave none, and the dashboard then shows the English text. */
function isoDate(name: string, value: string): Record<string, string> {
  const at = new Date(value);
  return value && !Number.isNaN(at.getTime()) ? { [name]: at.toISOString() } : {};
}

/** Leading columns of index `i` (1-based int2[]) as a set equal to constraint `con`'s columns. */
function indexCoversFk(indexAlias: string, conAlias: string): string {
  const lead = `(string_to_array(${indexAlias}.indkey::text, ' ')::int2[])[1:cardinality(${conAlias}.conkey)]`;
  return `${lead} @> ${conAlias}.conkey AND ${lead} <@ ${conAlias}.conkey`;
}

// ── Rules ──────────────────────────────────────────────────────────────────

/** (1) + (7) A table with row-level security off. Error when anon/authenticated may write to it. */
export const rlsDisabledRule: AdvisorRule = {
  id: 'rls_disabled',
  category: 'security',
  title: 'Row-level security is off',
  sql: `
SELECT n.nspname AS schema, c.relname AS table,
  coalesce((SELECT array_agg(DISTINCT r.rolname ORDER BY r.rolname) FROM pg_roles r
     WHERE r.rolname IN ('anon', 'authenticated')
       AND (has_table_privilege(r.oid, c.oid, 'INSERT') OR has_table_privilege(r.oid, c.oid, 'UPDATE')
         OR has_table_privilege(r.oid, c.oid, 'DELETE'))), '{}') AS writers,
  (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND NOT c.relrowsecurity
  AND ${userSchemaPredicate('n')} AND c.relname NOT LIKE '\\_bf\\_%'
  AND ${notExtensionMember('pg_class', 'c.oid')}
ORDER BY 1, 2
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const table = str(r.table);
      const writers = strArray(r.writers).filter(Boolean);
      const target = qualified(schema, table);
      const policies = num(r.policies);
      // The easiest one to miss: someone wrote the policies and believes the table is protected.
      const unused = policies
        ? ` It has ${policies} ${policies > 1 ? 'policies, but they are' : 'policy, but it is'} not applied until row-level security is turned on.`
        : '';
      const detail = writers.length
        ? `Row-level security is off on ${schema}.${table} and the ${writers.join(' and ')} role${
            writers.length > 1 ? 's' : ''
          } may insert, update or delete its rows. ${
            writers.includes('anon')
              ? "Anyone holding the project's public (anon) key can change this table through the data API."
              : 'Any signed-in user (the authenticated role) can change this table through the data API; the public (anon) key can only read it.'
          }`
        : `Row-level security is off on ${schema}.${table}, so every role with a grant on it sees every row. Turn it on and add policies before exposing the table through the data API.`;
      return {
        id: `rls_disabled:${schema}.${table}`,
        ruleId: 'rls_disabled',
        severity: writers.length ? 'error' : 'warn',
        category: 'security',
        title: writers.length ? 'Public write access without row-level security' : 'Row-level security is off',
        detail: detail + unused,
        params: { writers: rolesParam(writers), policies },
        entity: `${schema}.${table}`,
        fixSql:
          `ALTER TABLE ${target} ENABLE ROW LEVEL SECURITY;\n` +
          (policies
            ? `-- The policies the table already has apply from then on; check that they cover every role and command you need.`
            : `-- Then add policies for the rows each role may see, e.g.:\n` +
              `-- CREATE POLICY ${quoteIdent('authenticated can read')} ON ${target} FOR SELECT TO authenticated USING (true);`),
        docsHint: 'With RLS on and no policy, only the table owner can read the table. Add a policy per role and command.',
      } satisfies AdvisorFinding;
    });
  },
};

/** (2) A table with row-level security on and no policy at all. */
export const rlsNoPolicyRule: AdvisorRule = {
  id: 'rls_enabled_no_policy',
  category: 'security',
  title: 'Row-level security is on but no policy exists',
  sql: `
SELECT n.nspname AS schema, c.relname AS table
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relrowsecurity
  AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
  AND ${userSchemaPredicate('n')} AND c.relname NOT LIKE '\\_bf\\_%'
  AND ${notExtensionMember('pg_class', 'c.oid')}
ORDER BY 1, 2
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const table = str(r.table);
      const target = qualified(schema, table);
      return {
        id: `rls_enabled_no_policy:${schema}.${table}`,
        ruleId: 'rls_enabled_no_policy',
        severity: 'info',
        category: 'security',
        title: 'Row-level security is on but no policy exists',
        detail: `${schema}.${table} has row-level security on and no policy, so the data API returns no rows and refuses every write for anon and authenticated. If that is intended, nothing needs to change.`,
        params: {},
        entity: `${schema}.${table}`,
        fixSql:
          `-- Adjust the condition to the rows each role may see:\n` +
          `CREATE POLICY ${quoteIdent('authenticated can read')} ON ${target}\n` +
          `  FOR SELECT TO authenticated USING (true);`,
        docsHint: 'Policies are added per command (SELECT, INSERT, UPDATE, DELETE) and role. The Database page lists them per table.',
      } satisfies AdvisorFinding;
    });
  },
};

/** (3) A foreign key whose columns are not the leading columns of any index. */
export const unindexedForeignKeyRule: AdvisorRule = {
  id: 'unindexed_foreign_key',
  category: 'performance',
  title: 'Foreign key without an index',
  sql: `
SELECT n.nspname AS schema, c.relname AS table, con.conname AS constraint,
  (SELECT array_agg(a.attname ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
     JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS columns
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE con.contype = 'f' AND NOT c.relispartition
  AND ${userSchemaPredicate('n')} AND c.relname NOT LIKE '\\_bf\\_%'
  AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = con.conrelid AND i.indpred IS NULL
    AND ${indexCoversFk('i', 'con')})
ORDER BY 1, 2, 3
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const table = str(r.table);
      const constraint = str(r.constraint);
      const columns = strArray(r.columns).filter(Boolean);
      const indexName = truncateIdent(`${table}_${columns.join('_')}_idx`);
      return {
        id: `unindexed_foreign_key:${schema}.${table}.${constraint}`,
        ruleId: 'unindexed_foreign_key',
        severity: 'warn',
        category: 'performance',
        title: 'Foreign key without an index',
        detail: `The foreign key ${constraint} on ${schema}.${table} (${columns.join(', ')}) has no index starting with its columns. Joins on it and every delete or key update in the referenced table scan the whole of ${table}.`,
        params: { constraint, table, columns: columns.join(', ') },
        entity: `${schema}.${table}`,
        fixSql: `CREATE INDEX IF NOT EXISTS ${quoteIdent(indexName)} ON ${qualified(schema, table)} (${columns
          .map(quoteIdent)
          .join(', ')});`,
        docsHint: 'On a large, busy table run it as CREATE INDEX CONCURRENTLY (outside a transaction) so writes are not blocked while it builds.',
      } satisfies AdvisorFinding;
    });
  },
};

/** (4) A SECURITY DEFINER function without a pinned search_path. */
export const securityDefinerSearchPathRule: AdvisorRule = {
  id: 'security_definer_search_path',
  category: 'security',
  title: 'SECURITY DEFINER function without a fixed search_path',
  sql: `
SELECT n.nspname AS schema, p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.prosecdef
  AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}'::text[])) cfg WHERE cfg LIKE 'search\\_path=%')
  AND ${userSchemaPredicate('n')}
  AND ${notExtensionMember('pg_proc', 'p.oid')}
ORDER BY 1, 2, 3
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const name = str(r.name);
      // The argument list comes from pg_get_function_identity_arguments(): Postgres' own rendering.
      const args = str(r.args);
      return {
        id: `security_definer_search_path:${schema}.${name}(${args})`,
        ruleId: 'security_definer_search_path',
        severity: 'warn',
        category: 'security',
        title: 'SECURITY DEFINER function without a fixed search_path',
        detail: `${schema}.${name}(${args}) runs with its owner's rights but resolves names through the caller's search_path. A caller who can create objects in a schema on that path can make it run their code with those rights.`,
        params: {},
        entity: `${schema}.${name}(${args})`,
        fixSql: `ALTER FUNCTION ${qualified(schema, name)}(${args}) SET search_path = ${quoteIdent(schema)}, pg_temp;`,
        docsHint: 'Include every schema the function body uses without qualifying names, and keep pg_temp last.',
      } satisfies AdvisorFinding;
    });
  },
};

/** (5) A non-unique index that has never been scanned since statistics began. */
export const unusedIndexRule: AdvisorRule = {
  id: 'unused_index',
  category: 'performance',
  title: 'Unused index',
  sql: `
WITH stats AS (
  SELECT coalesce((SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()),
                  pg_postmaster_start_time()) AS since
)
SELECT s.schemaname AS schema, s.relname AS table, s.indexrelname AS index,
  pg_relation_size(s.indexrelid) AS index_bytes, stats.since AS stats_since
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
JOIN pg_namespace n ON n.nspname = s.schemaname
CROSS JOIN stats
WHERE s.idx_scan = 0 AND NOT i.indisunique AND NOT i.indisprimary AND NOT i.indisexclusion
  AND i.indisvalid
  AND ${userSchemaPredicate('n')} AND s.relname NOT LIKE '\\_bf\\_%'
  AND stats.since < now() - interval '${UNUSED_INDEX_MIN_STATS_DAYS} days'
  AND pg_relation_size(s.relid) >= ${UNUSED_INDEX_MIN_TABLE_BYTES}
  AND NOT EXISTS (SELECT 1 FROM pg_constraint ic WHERE ic.conindid = s.indexrelid)
  AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.contype = 'f' AND con.conrelid = s.relid
    AND ${indexCoversFk('i', 'con')})
  AND ${notExtensionMember('pg_class', 's.indexrelid')}
ORDER BY pg_relation_size(s.indexrelid) DESC
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const table = str(r.table);
      const index = str(r.index);
      const bytes = num(r.index_bytes);
      const since = r.stats_since instanceof Date ? r.stats_since.toISOString() : str(r.stats_since);
      return {
        id: `unused_index:${schema}.${index}`,
        ruleId: 'unused_index',
        severity: 'info',
        category: 'performance',
        title: 'Unused index',
        detail: `${schema}.${index} on ${table} (${formatBytes(bytes)}) has not been used by any query since ${
          since || 'statistics began'
        }. It still costs disk and slows every write to ${table}.`,
        params: { table, indexBytes: bytes, ...isoDate('since', since) },
        entity: `${schema}.${index}`,
        fixSql: `DROP INDEX IF EXISTS ${qualified(schema, index)};`,
        docsHint: 'Check first that no rare job (a monthly report, a replica) relies on it; statistics count this database only.',
      } satisfies AdvisorFinding;
    });
  },
};

/** (6) A table without a primary key. */
export const noPrimaryKeyRule: AdvisorRule = {
  id: 'no_primary_key',
  category: 'performance',
  title: 'Table without a primary key',
  sql: `
SELECT n.nspname AS schema, c.relname AS table,
  EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'id'
    AND a.attnum > 0 AND NOT a.attisdropped) AS has_id
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
  AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conrelid = c.oid AND con.contype = 'p')
  AND ${userSchemaPredicate('n')} AND c.relname NOT LIKE '\\_bf\\_%'
  AND ${notExtensionMember('pg_class', 'c.oid')}
ORDER BY 1, 2
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const table = str(r.table);
      const target = qualified(schema, table);
      const hasId = bool(r.has_id);
      return {
        id: `no_primary_key:${schema}.${table}`,
        ruleId: 'no_primary_key',
        severity: 'info',
        category: 'performance',
        title: 'Table without a primary key',
        detail: `${schema}.${table} has no primary key. Rows cannot be addressed one by one: the table editor, realtime updates and logical replication need one.`,
        params: {},
        entity: `${schema}.${table}`,
        fixSql: hasId
          ? `-- Fails if id has duplicates or nulls:\nALTER TABLE ${target} ADD PRIMARY KEY (id);`
          : `ALTER TABLE ${target} ADD COLUMN id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY;`,
        docsHint: 'Adding a key rewrites or scans the table; on a large table do it in a quiet hour.',
      } satisfies AdvisorFinding;
    });
  },
};

/**
 * (8) A view over a table with row-level security that runs with its owner's rights (#296).
 *
 * A view checks the underlying table's privileges and policies as the view's owner unless it was
 * created WITH (security_invoker = true). The owner of a project's tables is also the owner of
 * its views and is not subject to their policies, so such a view hands every row to whoever may
 * select from the view: an anon read through the data API sees rows the table's policies hide.
 * An error when anon may select from the view, a warning when authenticated may. A view the API
 * roles cannot read yet is still reported, as info (#409): one GRANT, or "Grant API access to new
 * tables automatically", would expose every row, and the SQL editor already warns about it.
 */
export const securityDefinerViewRule: AdvisorRule = {
  id: 'security_definer_view',
  category: 'security',
  title: 'View bypasses row-level security',
  sql: `
SELECT vn.nspname AS schema, v.relname AS view,
  array_agg(DISTINCT tn.nspname || '.' || t.relname ORDER BY tn.nspname || '.' || t.relname) AS rls_tables,
  coalesce((SELECT array_agg(DISTINCT r.rolname ORDER BY r.rolname) FROM pg_roles r
     WHERE r.rolname IN ('anon', 'authenticated') AND has_table_privilege(r.oid, v.oid, 'SELECT')), '{}') AS readers,
  current_setting('server_version_num')::int >= 150000 AS supports_invoker
FROM pg_class v
JOIN pg_namespace vn ON vn.oid = v.relnamespace
JOIN pg_rewrite rw ON rw.ev_class = v.oid
JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = rw.oid
  AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> v.oid
JOIN pg_class t ON t.oid = d.refobjid AND t.relkind IN ('r', 'p') AND t.relrowsecurity
JOIN pg_namespace tn ON tn.oid = t.relnamespace
WHERE v.relkind = 'v'
  AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(v.reloptions, '{}'::text[])) o
    WHERE lower(o) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1', 'security_invoker=yes'))
  AND ${userSchemaPredicate('vn')} AND v.relname NOT LIKE '\\_bf\\_%'
  AND ${notExtensionMember('pg_class', 'v.oid')}
GROUP BY vn.nspname, v.relname, v.oid
ORDER BY 1, 2
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const view = str(r.view);
      const tables = strArray(r.rls_tables).filter(Boolean);
      const readers = strArray(r.readers).filter(Boolean);
      const target = qualified(schema, view);
      const supportsInvoker = r.supports_invoker === undefined ? true : bool(r.supports_invoker);
      const anon = readers.includes('anon');
      const signedIn = readers.includes('authenticated');
      return {
        id: `security_definer_view:${schema}.${view}`,
        ruleId: 'security_definer_view',
        severity: anon ? 'error' : signedIn ? 'warn' : 'info',
        category: 'security',
        title: 'View bypasses row-level security',
        detail:
          `${schema}.${view} reads ${tables.join(', ')}, which ${tables.length > 1 ? 'have' : 'has'} row-level security, ` +
          `but the view runs with its owner's rights, so the policies are not applied to whoever reads it. ` +
          (anon
            ? "Anyone holding the project's public (anon) key can read every row of it through the data API."
            : signedIn
              ? 'Any signed-in user (the authenticated role) can read every row of it through the data API.'
              : 'The API roles cannot read it today, but as soon as anon or authenticated is granted SELECT on it ' +
                '(by hand, or by "Grant API access to new tables automatically" when it is recreated) every row is readable through the data API.'),
        params: { tables: tables.join(', '), tableCount: tables.length, readers: rolesParam(readers) },
        entity: `${schema}.${view}`,
        fixSql: supportsInvoker
          ? `ALTER VIEW ${target} SET (security_invoker = true);`
          : `-- This server is older than PostgreSQL 15 (no security_invoker); take the view away from the API roles:\n` +
            `REVOKE SELECT ON ${target} FROM anon, authenticated;`,
        docsHint:
          'With security_invoker = true the view checks privileges and policies as the reader, so the tables\' policies apply. ' +
          'Create new views as CREATE VIEW … WITH (security_invoker = true) AS …',
      } satisfies AdvisorFinding;
    });
  },
};

/**
 * (8b) A view that reads a row-level-security table THROUGH another view that runs with its
 * owner's rights (#608). The outer view can be created WITH (security_invoker = true) and still
 * leak: the inner view reads the table as its owner, so the policies are skipped from there down.
 * The direct rule above only lists views that touch the table themselves, so this outer view was
 * never reported. Reported on the outer view, with the fix on each owner-rights view in the chain.
 */
export const securityDefinerViewChainRule: AdvisorRule = {
  id: 'security_definer_view_chain',
  category: 'security',
  title: 'View reads row-level security through a view that bypasses it',
  sql: `
WITH RECURSIVE edges AS (
  SELECT rw.ev_class AS view_oid, d.refobjid AS ref_oid
  FROM pg_rewrite rw
  JOIN pg_class vc ON vc.oid = rw.ev_class AND vc.relkind = 'v'
  JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = rw.oid
    AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> rw.ev_class
  GROUP BY rw.ev_class, d.refobjid
),
definer AS (
  SELECT v.oid FROM pg_class v
  WHERE v.relkind = 'v'
    AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(v.reloptions, '{}'::text[])) o
      WHERE lower(o) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1', 'security_invoker=yes'))
    AND EXISTS (SELECT 1 FROM edges e JOIN pg_class t ON t.oid = e.ref_oid
      WHERE e.view_oid = v.oid AND t.relkind IN ('r', 'p') AND t.relrowsecurity)
),
chain(root, cur, depth) AS (
  SELECT e.view_oid, e.ref_oid, 1 FROM edges e JOIN pg_class c ON c.oid = e.ref_oid AND c.relkind = 'v'
  UNION
  SELECT ch.root, e.ref_oid, ch.depth + 1 FROM chain ch
  JOIN edges e ON e.view_oid = ch.cur
  JOIN pg_class c ON c.oid = e.ref_oid AND c.relkind = 'v'
  WHERE ch.depth < 8
)
SELECT vn.nspname AS schema, v.relname AS view,
  array_agg(DISTINCT dn.nspname || '.' || dv.relname ORDER BY dn.nspname || '.' || dv.relname) AS definer_views,
  coalesce((SELECT array_agg(DISTINCT r.rolname ORDER BY r.rolname) FROM pg_roles r
     WHERE r.rolname IN ('anon', 'authenticated') AND has_table_privilege(r.oid, v.oid, 'SELECT')), '{}') AS readers,
  current_setting('server_version_num')::int >= 150000 AS supports_invoker
FROM chain ch
JOIN pg_class v ON v.oid = ch.root
JOIN pg_namespace vn ON vn.oid = v.relnamespace
JOIN definer dd ON dd.oid = ch.cur
JOIN pg_class dv ON dv.oid = dd.oid
JOIN pg_namespace dn ON dn.oid = dv.relnamespace
WHERE v.oid NOT IN (SELECT oid FROM definer)
  AND ${userSchemaPredicate('vn')} AND v.relname NOT LIKE '\\_bf\\_%'
  AND ${notExtensionMember('pg_class', 'v.oid')}
GROUP BY vn.nspname, v.relname, v.oid
ORDER BY 1, 2
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const view = str(r.view);
      const inner = strArray(r.definer_views).filter(Boolean);
      const readers = strArray(r.readers).filter(Boolean);
      const supportsInvoker = r.supports_invoker === undefined ? true : bool(r.supports_invoker);
      const anon = readers.includes('anon');
      const signedIn = readers.includes('authenticated');
      const quote = (qualifiedName: string) => {
        const dot = qualifiedName.indexOf('.');
        return qualified(qualifiedName.slice(0, dot), qualifiedName.slice(dot + 1));
      };
      return {
        id: `security_definer_view_chain:${schema}.${view}`,
        ruleId: 'security_definer_view_chain',
        severity: anon ? 'error' : signedIn ? 'warn' : 'info',
        category: 'security',
        title: 'View reads row-level security through a view that bypasses it',
        detail:
          `${schema}.${view} reads ${inner.join(', ')}, which ${inner.length > 1 ? 'run' : 'runs'} with the owner's rights over a table that has row-level security, ` +
          `so the policies are not applied to whoever reads ${schema}.${view}, even if it was created with security_invoker = true. ` +
          (anon
            ? "Anyone holding the project's public (anon) key can read every row of it through the data API."
            : signedIn
              ? 'Any signed-in user (the authenticated role) can read every row of it through the data API.'
              : 'The API roles cannot read it today, but as soon as anon or authenticated is granted SELECT on it every row is readable through the data API.'),
        params: { views: inner.join(', '), viewCount: inner.length, readers: rolesParam(readers) },
        entity: `${schema}.${view}`,
        fixSql: supportsInvoker
          ? inner.map((n) => `ALTER VIEW ${quote(n)} SET (security_invoker = true);`).join('\n')
          : `-- This server is older than PostgreSQL 15 (no security_invoker); take the view away from the API roles:\n` +
            `REVOKE SELECT ON ${qualified(schema, view)} FROM anon, authenticated;`,
        docsHint:
          'Every view in the chain needs security_invoker = true; fixing only the outer view does not apply the table\'s policies.',
      } satisfies AdvisorFinding;
    });
  },
};

/**
 * (12) A table or view that an extension created in one of the project's schemas, readable by the
 * API roles (#409, #408). Extensions such as pg_stat_statements grant SELECT on their views to
 * PUBLIC, so anon and authenticated can read them through the data API like any table; the other
 * rules skip extension objects. Reference tables that are meant to be public (PostGIS) are left out.
 */
export const EXTENSION_RELATION_EXPOSED = 'extension_relation_exposed';

export const extensionRelationExposedRule: AdvisorRule = {
  id: EXTENSION_RELATION_EXPOSED,
  category: 'security',
  title: 'Extension table or view readable by API users',
  sql: `
SELECT n.nspname AS schema, c.relname AS name, e.extname AS extension,
  pg_has_role(current_user, c.relowner, 'USAGE') AS owned,
  coalesce((SELECT array_agg(r.rolname ORDER BY r.rolname) FROM pg_roles r
     WHERE r.rolname IN ('anon', 'authenticated') AND has_table_privilege(r.oid, c.oid, 'SELECT')), '{}') AS readers
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
  AND d.refclassid = 'pg_extension'::regclass
JOIN pg_extension e ON e.oid = d.refobjid
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND ${userSchemaPredicate('n')}
  AND c.relname NOT IN ('spatial_ref_sys', 'geometry_columns', 'geography_columns', 'raster_columns', 'raster_overviews')
  AND EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
    AND has_table_privilege(r.oid, c.oid, 'SELECT'))
ORDER BY 1, 2
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const name = str(r.name);
      const extension = str(r.extension);
      const readers = strArray(r.readers).filter(Boolean);
      const owned = r.owned === undefined ? true : bool(r.owned);
      const target = qualified(schema, name);
      const who = readers.length > 1 ? 'anon and authenticated' : readers[0] || 'the API roles';
      return {
        id: `${EXTENSION_RELATION_EXPOSED}:${schema}.${name}`,
        ruleId: EXTENSION_RELATION_EXPOSED,
        severity: readers.includes('anon') ? 'error' : 'warn',
        category: 'security',
        title: 'Extension table or view readable by API users',
        detail:
          `${schema}.${name} belongs to the ${extension} extension and ${who} may read it, so it is served by the data API ` +
          `like one of your tables. Extension objects carry no row-level security.`,
        params: { extension, readers: rolesParam(readers), owned: owned ? 'yes' : 'no', target },
        entity: `${schema}.${name}`,
        fixSql: owned
          ? `REVOKE SELECT ON ${target} FROM PUBLIC, anon, authenticated;`
          : `-- ${target} is owned by the platform, not by your database role, so a REVOKE from here changes nothing.\n` +
            `-- Report it to support; the platform closes it.`,
        docsHint: owned
          ? 'Keep the extension in the extensions schema where you can: CREATE EXTENSION … WITH SCHEMA extensions. That schema is not served by the data API.'
          : 'New projects get these objects closed to the API roles; an existing project is closed by the platform.',
      } satisfies AdvisorFinding;
    });
  },
};

/**
 * (10) A SECURITY DEFINER function the API roles may execute (#440). New functions get EXECUTE
 * for PUBLIC (Postgres) and for anon and authenticated (the project's default privileges, the
 * same as Supabase), so every SECURITY DEFINER function is callable as an RPC with its owner's
 * rights unless it was revoked. The API refuses public-key (anon) calls to such functions, but a
 * signed-in user (authenticated) can still call them. Trigger functions cannot be called as RPCs
 * and are left out.
 */
export const securityDefinerExposedRule: AdvisorRule = {
  id: 'security_definer_exposed',
  category: 'security',
  title: 'SECURITY DEFINER function callable by API users',
  sql: `
SELECT n.nspname AS schema, p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args,
  coalesce((SELECT array_agg(r.rolname ORDER BY r.rolname) FROM pg_roles r
     WHERE r.rolname IN ('anon', 'authenticated') AND has_function_privilege(r.oid, p.oid, 'EXECUTE')), '{}') AS callers
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.prosecdef
  AND p.prokind = 'f'
  AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
  AND ${userSchemaPredicate('n')}
  AND ${notExtensionMember('pg_proc', 'p.oid')}
  AND EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
    AND has_function_privilege(r.oid, p.oid, 'EXECUTE'))
ORDER BY 1, 2, 3
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const name = str(r.name);
      const args = str(r.args);
      const callers = strArray(r.callers).filter(Boolean);
      const signedIn = callers.includes('authenticated');
      const defaultPrivileges =
        `ALTER DEFAULT PRIVILEGES IN SCHEMA ${quoteIdent(schema)} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;`;
      const who = callers.length > 1 ? 'anon and authenticated' : callers[0] || 'the API roles';
      return {
        id: `security_definer_exposed:${schema}.${name}(${args})`,
        ruleId: 'security_definer_exposed',
        severity: 'warn',
        category: 'security',
        title: 'SECURITY DEFINER function callable by API users',
        detail:
          `${schema}.${name}(${args}) runs with its owner's rights, which bypass row-level security, and ${who} may execute it. ` +
          (signedIn
            ? 'Any signed-in user of your app can call it through /rpc. If it should only run from your server, revoke it; ' +
              'if users should call it, make sure it checks auth.uid() itself.'
            : "The API refuses calls with the public (anon) key to SECURITY DEFINER functions, but the grant still lets the anon role run it."),
        params: { callers: rolesParam(callers), sql: defaultPrivileges },
        entity: `${schema}.${name}(${args})`,
        fixSql:
          `REVOKE EXECUTE ON FUNCTION ${qualified(schema, name)}(${args}) FROM PUBLIC, anon, authenticated;\n` +
          `GRANT EXECUTE ON FUNCTION ${qualified(schema, name)}(${args}) TO service_role;`,
        docsHint:
          'New functions are executable by anon and authenticated by default. To change that for functions you create from now on: ' +
          defaultPrivileges,
      } satisfies AdvisorFinding;
    });
  },
};

/**
 * (11) The project's sign-in has no brute-force protection (#439). Not a catalog query: the
 * setting lives in the project's auth realm, so the service passes the policies in.
 */
export const AUTH_BRUTE_FORCE_DISABLED = 'auth_brute_force_disabled';

export function authPolicyFindings(policies: { bruteForceProtected: boolean } | null | undefined): AdvisorFinding[] {
  if (!policies || policies.bruteForceProtected) return [];
  return [
    {
      id: AUTH_BRUTE_FORCE_DISABLED,
      ruleId: AUTH_BRUTE_FORCE_DISABLED,
      severity: 'warn',
      category: 'security',
      title: 'Brute-force protection is off',
      detail:
        'Failed sign-ins never lock an account, so anyone can keep guessing a user\'s password. ' +
        'With the protection on, an account is locked for a while after repeated failures and sign-in answers 429 with Retry-After until then.',
      params: {},
      entity: 'auth.policies',
      fixSql: '-- Not SQL: turn it on in Authentication → Policies → Brute-force protection.',
      docsHint: 'New projects start with it on (10 failures, then a lock that grows from 60 s up to 15 min).',
    },
  ];
}

/**
 * (13) A materialized view that holds rows of a table with row-level security and that the API roles
 * may read. It stores what its owner saw at the last refresh, has no policies and knows no
 * security_invoker, so whoever may select from it gets every stored row. The tables are found through
 * any views and materialized views in between.
 */
export const materializedViewExposedRule: AdvisorRule = {
  id: 'materialized_view_exposed',
  category: 'security',
  title: 'Materialized view shows rows that policies hide',
  sql: `
WITH RECURSIVE edges AS (
  SELECT DISTINCT rw.ev_class AS view_oid, d.refobjid AS ref_oid
  FROM pg_rewrite rw
  JOIN pg_class vc ON vc.oid = rw.ev_class AND vc.relkind IN ('v', 'm')
  JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = rw.oid
    AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> rw.ev_class
),
reads(root, cur, depth) AS (
  SELECT m.oid, e.ref_oid, 1 FROM pg_class m JOIN edges e ON e.view_oid = m.oid WHERE m.relkind = 'm'
  UNION
  SELECT r.root, e.ref_oid, r.depth + 1 FROM reads r JOIN edges e ON e.view_oid = r.cur WHERE r.depth < 8
)
SELECT n.nspname AS schema, m.relname AS view,
  array_agg(DISTINCT tn.nspname || '.' || t.relname ORDER BY tn.nspname || '.' || t.relname) AS rls_tables,
  coalesce((SELECT array_agg(r.rolname ORDER BY r.rolname) FROM pg_roles r
     WHERE r.rolname IN ('anon', 'authenticated') AND has_table_privilege(r.oid, m.oid, 'SELECT')), '{}') AS readers
FROM reads
JOIN pg_class m ON m.oid = reads.root
JOIN pg_namespace n ON n.oid = m.relnamespace
JOIN pg_class t ON t.oid = reads.cur AND t.relkind IN ('r', 'p') AND t.relrowsecurity
JOIN pg_namespace tn ON tn.oid = t.relnamespace
WHERE ${userSchemaPredicate('n')} AND m.relname NOT LIKE '\\_bf\\_%'
  AND ${notExtensionMember('pg_class', 'm.oid')}
  AND EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
    AND has_table_privilege(r.oid, m.oid, 'SELECT'))
GROUP BY n.nspname, m.relname, m.oid
ORDER BY 1, 2
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const view = str(r.view);
      const tables = strArray(r.rls_tables).filter(Boolean);
      const anon = strArray(r.readers).includes('anon');
      return {
        id: `materialized_view_exposed:${schema}.${view}`,
        ruleId: 'materialized_view_exposed',
        severity: anon ? 'error' : 'warn',
        category: 'security',
        title: 'Materialized view shows rows that policies hide',
        detail:
          `${schema}.${view} stores rows of ${tables.join(', ')}, which ${tables.length > 1 ? 'have' : 'has'} row-level security. ` +
          'A materialized view has no policies of its own, so every stored row is returned to whoever reads it. ' +
          (anon
            ? "Anyone holding the project's public (anon) key can read it through the data API."
            : 'Any signed-in user (the authenticated role) can read it through the data API.'),
        params: { tables: tables.join(', '), tableCount: tables.length, readers: rolesParam(strArray(r.readers)) },
        entity: `${schema}.${view}`,
        fixSql: `REVOKE SELECT ON ${qualified(schema, view)} FROM PUBLIC, anon, authenticated;`,
        docsHint:
          'Your server can still read it with the service key. If it only holds totals that everyone may see, you can leave it as it is. ' +
          'To show users their own rows, read it through a function that filters by auth.uid().',
      } satisfies AdvisorFinding;
    });
  },
};

/**
 * (14) An index that does the same work as another one on its table: same columns in the same order,
 * same operator classes, condition and method. The one kept is the primary key, a constraint's or a
 * unique index, else the oldest; an index that backs a constraint is never suggested for removal.
 */
export const duplicateIndexRule: AdvisorRule = {
  id: 'duplicate_index',
  category: 'performance',
  title: 'Duplicate index',
  sql: `
WITH idx AS (
  SELECT i.indexrelid, i.indrelid, i.indisunique, i.indisreplident, c.relname AS name,
    to_jsonb(i) ->> 'indnullsnotdistinct' AS nulls_same,
    EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid) AS needed,
    first_value(i.indexrelid) OVER same AS keep_oid,
    first_value(c.relname) OVER same AS keep_name,
    first_value(i.indisunique) OVER same AS keep_unique,
    first_value(to_jsonb(i) ->> 'indnullsnotdistinct') OVER same AS keep_nulls_same
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
  WHERE i.indisvalid AND c.relkind IN ('i', 'I') AND NOT c.relispartition AND NOT i.indisexclusion
  WINDOW same AS (
    PARTITION BY i.indrelid, c.relam, i.indkey::text, i.indnkeyatts, i.indclass::text, i.indcollation::text,
      i.indoption::text, coalesce(pg_get_expr(i.indexprs, i.indrelid), ''), coalesce(pg_get_expr(i.indpred, i.indrelid), '')
    ORDER BY i.indisprimary DESC,
      EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid) DESC, i.indisunique DESC, i.indexrelid
  )
)
SELECT n.nspname AS schema, t.relname AS table, idx.name AS index, idx.keep_name AS keep,
  pg_relation_size(idx.indexrelid) AS index_bytes
FROM idx
JOIN pg_class t ON t.oid = idx.indrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE idx.indexrelid <> idx.keep_oid AND NOT idx.needed AND NOT idx.indisreplident
  AND (NOT idx.indisunique OR (idx.keep_unique AND idx.nulls_same IS NOT DISTINCT FROM idx.keep_nulls_same))
  AND ${userSchemaPredicate('n')} AND t.relname NOT LIKE '\\_bf\\_%'
  AND ${notExtensionMember('pg_class', 'idx.indexrelid')}
ORDER BY pg_relation_size(idx.indexrelid) DESC, 1, 2, 3
LIMIT ${ADVISOR_ROW_LIMIT}`,
  map(rows) {
    return rows.map((r) => {
      const schema = str(r.schema);
      const table = str(r.table);
      const index = str(r.index);
      const keep = str(r.keep);
      return {
        id: `duplicate_index:${schema}.${index}`,
        ruleId: 'duplicate_index',
        severity: 'warn',
        category: 'performance',
        title: 'Duplicate index',
        detail:
          `${schema}.${index} (${formatBytes(num(r.index_bytes))}) covers the same columns of ${table} as ${keep}, in the same order. ` +
          `No query needs both, and every write to ${table} updates each of them.`,
        params: { table, keep, indexBytes: num(r.index_bytes) },
        entity: `${schema}.${index}`,
        fixSql: `DROP INDEX IF EXISTS ${qualified(schema, index)};`,
        docsHint: `${keep} stays and serves the same queries. On a busy table use DROP INDEX CONCURRENTLY (outside a transaction).`,
      } satisfies AdvisorFinding;
    });
  },
};

export const ADVISOR_RULES: readonly AdvisorRule[] = [
  rlsDisabledRule,
  rlsNoPolicyRule,
  securityDefinerViewRule,
  securityDefinerViewChainRule,
  materializedViewExposedRule,
  securityDefinerSearchPathRule,
  securityDefinerExposedRule,
  extensionRelationExposedRule,
  unindexedForeignKeyRule,
  unusedIndexRule,
  duplicateIndexRule,
  noPrimaryKeyRule,
];

const SEVERITY_ORDER: Record<AdvisorSeverity, number> = { error: 0, warn: 1, info: 2 };

export function sortFindings(findings: AdvisorFinding[]): AdvisorFinding[] {
  return [...findings].sort(
    (a, b) =>
      a.category.localeCompare(b.category) ||
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.entity.localeCompare(b.entity) ||
      a.id.localeCompare(b.id),
  );
}

export interface AdvisorCounts {
  total: number;
  error: number;
  warn: number;
  info: number;
  security: number;
  performance: number;
}

export function countFindings(findings: AdvisorFinding[]): AdvisorCounts {
  const counts: AdvisorCounts = { total: 0, error: 0, warn: 0, info: 0, security: 0, performance: 0 };
  for (const f of findings) {
    counts.total++;
    counts[f.severity]++;
    counts[f.category]++;
  }
  return counts;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${bytes} B`;
}
