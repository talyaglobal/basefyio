/**
 * Which source tables a migration copies.
 *
 * The dashboard lets the person pick tables instead of moving everything. The
 * pick arrives as "schema.table" strings; no list means every table, which is
 * what clients that predate the pick still get. The import reads the `public`
 * schema only, so that is the only schema a pick may name.
 */

/** Upper bound on one pick: far above any real project, low enough to bound the work. */
export const MAX_SELECTED_TABLES = 5000;

/**
 * One "schema.table" entry. Each half is a Postgres identifier of at most 63
 * characters: a letter or underscore first, then letters, digits, `_`, `$` or
 * `-` (a dash appears in names created through the Supabase table editor).
 */
export const TABLE_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_$-]{0,62}\.[A-Za-z_][A-Za-z0-9_$-]{0,62}$/;

export const SUPPORTED_SOURCE_SCHEMA = 'public';

/**
 * The picked table names (within `public`), or null for "every table".
 * Throws on an entry the import cannot honour, so a pick is never half applied.
 */
export function parseTableSelection(list: readonly string[] | null | undefined): Set<string> | null {
  if (list == null) return null;
  if (!Array.isArray(list)) throw new Error('tables must be a list of "schema.table" names');
  if (list.length === 0) throw new Error('Select at least one table to migrate');
  if (list.length > MAX_SELECTED_TABLES) {
    throw new Error(`At most ${MAX_SELECTED_TABLES} tables can be selected`);
  }
  const names = new Set<string>();
  for (const entry of list) {
    if (typeof entry !== 'string' || !TABLE_REF_PATTERN.test(entry)) {
      throw new Error(`"${String(entry).slice(0, 80)}" is not a schema.table name`);
    }
    const dot = entry.indexOf('.');
    const schema = entry.slice(0, dot);
    if (schema !== SUPPORTED_SOURCE_SCHEMA) {
      throw new Error(`Only tables in the ${SUPPORTED_SOURCE_SCHEMA} schema can be migrated (got "${entry}")`);
    }
    names.add(entry.slice(dot + 1));
  }
  return names;
}

// An identifier as pg_dump writes it: bare, or double quoted with "" for a quote. Bounded (Postgres
// names are at most 63 bytes), so no pattern built from it can run long.
const IDENT = String.raw`(?:"(?:[^"]|""){1,128}"|[A-Za-z_][A-Za-z0-9_$]{0,127})`;
const PUBLIC_REL = String.raw`public\.(${IDENT})`;

function unquote(ident: string): string {
  return ident.startsWith('"') ? ident.slice(1, -1).replace(/""/g, '"') : ident;
}

/** An identifier as Postgres resolves it: quoted names as written, bare names folded to lower case. */
function resolveIdent(ident: string): string {
  return ident.startsWith('"') ? unquote(ident) : ident.toLowerCase();
}

/**
 * How much of a statement is classified. Every pattern below is anchored at the
 * start, and a statement's kind and names (key columns included) always sit in
 * its first few kilobytes, so reading only this much keeps classification
 * cheap and linear whatever the statement's size.
 */
export const CLASSIFY_HEAD_CHARS = 8192;

/** The part of a statement the classifiers read. */
export function statementHead(statement: string): string {
  return statement.length > CLASSIFY_HEAD_CHARS ? statement.slice(0, CLASSIFY_HEAD_CHARS) : statement;
}

const QUALIFIED = String.raw`${IDENT}(?:\s*\.\s*${IDENT})?`;
// pg_dump writes every foreign key as its own `ALTER TABLE [ONLY] t ADD CONSTRAINT name FOREIGN KEY (cols) REFERENCES t2(cols)`,
// the tokens adjacent. A key column list holds at most 32 names.
const ADD_FOREIGN_KEY_HEAD = String.raw`^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${QUALIFIED}\s+ADD\s+CONSTRAINT\s+(${IDENT})\s+FOREIGN\s+KEY\b`;
const ADD_FOREIGN_KEY = new RegExp(ADD_FOREIGN_KEY_HEAD, 'i');
const FOREIGN_KEY_TARGET = new RegExp(
  ADD_FOREIGN_KEY_HEAD +
    String.raw`\s*\(\s*${IDENT}(?:\s*,\s*${IDENT}){0,31}\s*\)\s*REFERENCES\s+(?:(${IDENT})\s*\.\s*)?(${IDENT})`,
  'i',
);

/** A foreign-key statement's constraint name, or null for any other statement. */
export function foreignKeyName(statement: string): string | null {
  const m = statementHead(statement).match(ADD_FOREIGN_KEY);
  return m ? unquote(m[1]) : null;
}

/** The table a foreign-key statement points at (schema null when unqualified), or null. */
export function foreignKeyReference(statement: string): { schema: string | null; table: string; raw: string } | null {
  const m = statementHead(statement).match(FOREIGN_KEY_TARGET);
  if (!m) return null;
  return { schema: m[2] ? resolveIdent(m[2]) : null, table: resolveIdent(m[3]), raw: unquote(m[3]) };
}

const TABLE_STATEMENT_PATTERNS: RegExp[] = [
  new RegExp(String.raw`^\s*CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${PUBLIC_REL}`, 'i'),
  new RegExp(String.raw`^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${PUBLIC_REL}`, 'i'),
  new RegExp(String.raw`^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+[\s\S]*?\bON\s+(?:ONLY\s+)?${PUBLIC_REL}`, 'i'),
  new RegExp(String.raw`^\s*CREATE\s+POLICY\s+${IDENT}\s+ON\s+${PUBLIC_REL}`, 'i'),
  new RegExp(String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+[\s\S]*?\bON\s+${PUBLIC_REL}`, 'i'),
  new RegExp(String.raw`^\s*ALTER\s+SEQUENCE\s+[\s\S]*?\bOWNED\s+BY\s+${PUBLIC_REL}\.`, 'i'),
];

/**
 * The `public` table a dumped statement belongs to (its definition, a key, an
 * index, a policy, a trigger, a sequence it owns), or null for statements that
 * belong to no single table (functions, types, views, extensions).
 */
export function schemaStatementTable(statement: string): string | null {
  const head = statementHead(statement);
  for (const pattern of TABLE_STATEMENT_PATTERNS) {
    const m = head.match(pattern);
    if (m) return unquote(m[1]);
  }
  return null;
}

/** The `public` table a foreign-key statement points at, or null. */
export function foreignKeyTarget(statement: string): string | null {
  const ref = foreignKeyReference(statement);
  return ref && ref.schema === 'public' ? ref.raw : null;
}

export interface SchemaSelectionResult {
  kept: string[];
  /** Statements of tables that were not picked. */
  skipped: number;
  /** Keys from a picked table to one that was not picked: left out rather than failing. */
  droppedForeignKeys: Array<{ from: string; to: string }>;
}

/**
 * Keep the statements a pick needs: everything that belongs to no single table,
 * and every statement of a picked table, except a foreign key whose target was
 * not picked (it could never attach, and the reason is reported instead).
 */
export function filterSchemaStatements(
  statements: readonly string[],
  selected: ReadonlySet<string> | null,
): SchemaSelectionResult {
  if (!selected) return { kept: [...statements], skipped: 0, droppedForeignKeys: [] };
  const kept: string[] = [];
  const droppedForeignKeys: Array<{ from: string; to: string }> = [];
  let skipped = 0;
  for (const statement of statements) {
    const table = schemaStatementTable(statement);
    if (table === null) {
      kept.push(statement);
      continue;
    }
    if (!selected.has(table)) {
      skipped++;
      continue;
    }
    const target = foreignKeyTarget(statement);
    if (target !== null && !selected.has(target)) {
      droppedForeignKeys.push({ from: table, to: target });
      continue;
    }
    kept.push(statement);
  }
  return { kept, skipped, droppedForeignKeys };
}

/**
 * Which schema objects the person chose to carry. Primary keys and unique
 * constraints (and unique indexes) are not optional: they define the data.
 */
export interface SchemaObjectOptions {
  includeIndexes: boolean;
  includeForeignKeys: boolean;
}

/** The options a request asked for; an absent field means "copy it", as clients that predate the choice expect. */
export function schemaObjectOptions(body: { includeIndexes?: boolean; includeForeignKeys?: boolean } | null | undefined): SchemaObjectOptions {
  return {
    includeIndexes: body?.includeIndexes !== false,
    includeForeignKeys: body?.includeForeignKeys !== false,
  };
}

/** The `notMigrated` reason for an object the person chose not to carry (the console reads "12 indexes not copied (by choice)"). */
export const NOT_COPIED_BY_CHOICE = 'not copied (by choice)';

export interface SchemaObjectsResult {
  kept: string[];
  /** Non-unique indexes left out by choice. */
  skippedIndexes: number;
  /** Foreign keys left out by choice. */
  skippedForeignKeys: number;
}

// A plain (non-unique) index; `CREATE UNIQUE INDEX` does not match.
const PLAIN_INDEX = new RegExp(
  String.raw`^\s*CREATE\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${IDENT})\s+ON\s`,
  'i',
);
// A statement about an existing index by name: a partition attach, a comment, a setting.
const INDEX_FOLLOW_UP = new RegExp(
  String.raw`^\s*(?:ALTER\s+INDEX\s+(?:IF\s+EXISTS\s+)?|COMMENT\s+ON\s+INDEX\s+)(?:${IDENT}\s*\.\s*)?(${IDENT})`,
  'i',
);
const CONSTRAINT_COMMENT = new RegExp(String.raw`^\s*COMMENT\s+ON\s+CONSTRAINT\s+(${IDENT})\s+ON\s`, 'i');

/**
 * Leave out the schema objects the person chose not to carry: non-unique
 * indexes, foreign keys, or both. Statements that only make sense with a
 * left-out object (an index's partition attach or comment, a key's comment)
 * go with it, so they are not reported as failures. Primary keys, unique
 * constraints and unique indexes always stay.
 */
export function filterSchemaObjects(statements: readonly string[], options: SchemaObjectOptions): SchemaObjectsResult {
  if (options.includeIndexes && options.includeForeignKeys) {
    return { kept: [...statements], skippedIndexes: 0, skippedForeignKeys: 0 };
  }
  const droppedIndexes = new Set<string>();
  const droppedKeys = new Set<string>();
  const firstPass: string[] = [];
  let skippedIndexes = 0;
  let skippedForeignKeys = 0;
  for (const statement of statements) {
    const head = statementHead(statement);
    if (!options.includeIndexes) {
      const m = head.match(PLAIN_INDEX);
      if (m) {
        droppedIndexes.add(unquote(m[1]));
        skippedIndexes++;
        continue;
      }
    }
    if (!options.includeForeignKeys) {
      const name = foreignKeyName(statement);
      if (name !== null) {
        droppedKeys.add(name);
        skippedForeignKeys++;
        continue;
      }
    }
    firstPass.push(statement);
  }
  // Follow-ups can come before or after their object in a dump, so they are matched once every name is known.
  const kept = firstPass.filter((statement) => {
    const index = droppedIndexes.size > 0 ? statementHead(statement).match(INDEX_FOLLOW_UP) : null;
    if (index && droppedIndexes.has(unquote(index[1]))) return false;
    const key = droppedKeys.size > 0 ? statementHead(statement).match(CONSTRAINT_COMMENT) : null;
    if (key && droppedKeys.has(unquote(key[1]))) return false;
    return true;
  });
  return { kept, skippedIndexes, skippedForeignKeys };
}

/** One source table as the migration screen lists it. */
export interface SourceTableInfo {
  schema: string;
  name: string;
  /** Estimated rows from the catalogue; null when unknown (no direct connection, or never analysed). */
  rows: number | null;
  /** Indexes on the table, the primary key's included; null when unknown. */
  indexes: number | null;
  primaryKey: boolean | null;
  /** Unique constraints; null when unknown. */
  uniques: number | null;
  /** Tables this one references ("schema.table"), one entry per foreign key. */
  references: string[];
}

const FK_TAG_RE = /<fk\s+table='([^']+)'/i;
const FK_NOTE_RE = /Foreign Key to `([^`.]+)\.[^`]+`/i;

/**
 * Tables from the PostgREST schema description, for a source reached through
 * its API only: names, primary keys and the foreign keys the description notes.
 * Indexes and row counts are not in the description, so they stay unknown.
 */
export function sourceTablesFromOpenApi(
  openApi: any,
  isPrimaryKeyNote: (description: unknown) => boolean,
): SourceTableInfo[] {
  const paths = openApi?.paths && typeof openApi.paths === 'object' ? openApi.paths : {};
  const definitions = openApi?.definitions && typeof openApi.definitions === 'object' ? openApi.definitions : {};
  const out: SourceTableInfo[] = [];
  for (const path of Object.keys(paths)) {
    const name = path.replace(/^\//, '');
    if (!name || name.startsWith('rpc/') || !paths[path]?.post) continue;
    const properties = definitions[name]?.properties ?? {};
    let primaryKey = false;
    const references: string[] = [];
    for (const spec of Object.values<any>(properties)) {
      const description = typeof spec?.description === 'string' ? spec.description : '';
      if (isPrimaryKeyNote(description)) primaryKey = true;
      const fk = description.match(FK_TAG_RE) ?? description.match(FK_NOTE_RE);
      if (fk) references.push(`public.${fk[1]}`);
    }
    out.push({ schema: 'public', name, rows: null, indexes: null, primaryKey, uniques: null, references });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Read the source catalogue over a direct connection: every base table of `public` with its keys and indexes. */
export const SOURCE_CATALOG_SQL = `
  select n.nspname as schema,
         c.relname as name,
         case when c.reltuples < 0 then null else c.reltuples::bigint end as rows,
         (select count(*) from pg_index i where i.indrelid = c.oid)::int as indexes,
         exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'p') as primary_key,
         (select count(*) from pg_constraint k where k.conrelid = c.oid and k.contype = 'u')::int as uniques,
         coalesce((
           select array_agg(fn.nspname || '.' || fc.relname order by k.conname)
             from pg_constraint k
             join pg_class fc on fc.oid = k.confrelid
             join pg_namespace fn on fn.oid = fc.relnamespace
            where k.conrelid = c.oid and k.contype = 'f'
         ), '{}') as "references"
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
   order by c.relname`;

export function sourceTablesFromCatalogRows(rows: any[]): SourceTableInfo[] {
  return rows.map((r) => ({
    schema: String(r.schema),
    name: String(r.name),
    rows: r.rows == null ? null : Number(r.rows),
    indexes: Number(r.indexes ?? 0),
    primaryKey: !!r.primary_key,
    uniques: Number(r.uniques ?? 0),
    references: Array.isArray(r.references) ? r.references.map(String) : [],
  }));
}
