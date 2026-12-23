/**
 * The `public` schema of a database, read once from the Postgres catalog and written out as SQL
 * (`db pull`, `db dump`) or as TypeScript types (`gen types`).
 */
import { quoteIdent } from './inspect-rows.js';
import { createPool } from './pg.js';

export interface SchemaColumn {
  name: string;
  /** As Postgres writes it in DDL, e.g. `character varying(20)` or `public.mood[]`. */
  type: string;
  /** pg_type name of the value sent to a client: a domain counts as the type below it. */
  wire: string;
  notNull: boolean;
  /** The column or its domain refuses NULL. */
  neverNull: boolean;
  default: string | null;
  /** '' none, 'a' always, 'd' by default. */
  identity: string;
  /** '' none, 's' stored, 'v' virtual. */
  generated: string;
  collation: string | null;
  enumValues: string[] | null;
  /** False when the column only comes from a parent table. */
  local: boolean;
}

export interface SchemaTable {
  oid: string;
  name: string;
  /** pg_class.relkind: r, p, v or m. */
  kind: string;
  columns: SchemaColumn[];
  /** `PARTITION BY` key of a partitioned table. */
  partitionKey: string | null;
  /** `FOR VALUES …` of a partition. */
  partitionBound: string | null;
  parents: string[];
  constraints: { name: string; type: string; def: string }[];
  rls: boolean;
  forceRls: boolean;
  unlogged: boolean;
  options: string[] | null;
  viewDef: string | null;
  dependsOn: string[];
}

export interface DatabaseSchema {
  extensions: string[];
  types: { name: string; kind: string; def: string }[];
  sequences: { name: string; def: string; ownedBy: string | null }[];
  tables: SchemaTable[];
  /** `early`: a column default or a constraint calls it, so it comes before the tables. */
  functions: { def: string; early: boolean; usesView: boolean }[];
  indexes: { name: string; def: string }[];
  triggers: { name: string; table: string; def: string }[];
  policies: { name: string; table: string; def: string }[];
  /** Objects a script cannot recreate from here, named so nobody finds out later. */
  skipped: string[];
}

export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: any[] }>;
}

/** True for an object an extension created: the extension brings it back. */
const fromExtension = (catalog: string, oid: string) =>
  `EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = '${catalog}'::regclass AND e.objid = ${oid} AND e.deptype = 'e')`;

const TYPES_SQL = `
  SELECT t.oid::text, t.typname AS name, t.typtype AS kind,
    CASE t.typtype
      WHEN 'e' THEN 'CREATE TYPE ' || t.oid::regtype || ' AS ENUM ('
        || (SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = t.oid) || ')'
      WHEN 'd' THEN 'CREATE DOMAIN ' || t.oid::regtype || ' AS ' || format_type(t.typbasetype, t.typtypmod)
        || coalesce(' DEFAULT ' || t.typdefault, '') || CASE WHEN t.typnotnull THEN ' NOT NULL' ELSE '' END
        || coalesce((SELECT string_agg(' CONSTRAINT ' || quote_ident(conname) || ' ' || pg_get_constraintdef(oid), '' ORDER BY conname)
                     FROM pg_constraint WHERE contypid = t.oid AND contype = 'c'), '')
      WHEN 'c' THEN 'CREATE TYPE ' || t.oid::regtype || ' AS ('
        || (SELECT string_agg(quote_ident(attname) || ' ' || format_type(atttypid, atttypmod), ', ' ORDER BY attnum)
            FROM pg_attribute WHERE attrelid = t.typrelid AND attnum > 0 AND NOT attisdropped) || ')'
    END AS def
  FROM pg_type t
  LEFT JOIN pg_class c ON c.oid = t.typrelid
  WHERE t.typnamespace = 'public'::regnamespace
    AND (t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND c.relkind = 'c'))
    AND NOT ${fromExtension('pg_type', 't.oid')}
  ORDER BY CASE t.typtype WHEN 'e' THEN 0 WHEN 'd' THEN 1 ELSE 2 END, t.oid`;

const SEQUENCES_SQL = `
  SELECT c.relname AS name,
    'CREATE SEQUENCE IF NOT EXISTS ' || c.oid::regclass || ' AS ' || format_type(s.seqtypid, NULL)
      || ' INCREMENT BY ' || s.seqincrement || ' MINVALUE ' || s.seqmin || ' MAXVALUE ' || s.seqmax
      || ' START WITH ' || s.seqstart || ' CACHE ' || s.seqcache || CASE WHEN s.seqcycle THEN ' CYCLE' ELSE '' END AS def,
    (SELECT 'ALTER SEQUENCE ' || c.oid::regclass || ' OWNED BY ' || d.refobjid::regclass || '.' || quote_ident(a.attname)
     FROM pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
     WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'a' LIMIT 1) AS owned_by
  FROM pg_class c JOIN pg_sequence s ON s.seqrelid = c.oid
  WHERE c.relnamespace = 'public'::regnamespace
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('i', 'e'))
  ORDER BY c.relname`;

const TABLES_SQL = `
  SELECT c.oid::text, c.relname AS name, c.relkind AS kind, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
    c.relpersistence = 'u' AS unlogged, c.reloptions AS options,
    CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END AS partition_key,
    CASE WHEN c.relispartition THEN pg_get_expr(c.relpartbound, c.oid) END AS partition_bound,
    CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid) END AS view_def,
    ARRAY(SELECT i.inhparent::text FROM pg_inherits i WHERE i.inhrelid = c.oid ORDER BY i.inhseqno) AS parents,
    ARRAY(SELECT DISTINCT d.refobjid::text FROM pg_rewrite r JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
          WHERE r.ev_class = c.oid AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> c.oid) AS depends_on
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
    AND NOT ${fromExtension('pg_class', 'c.oid')}
  ORDER BY c.relname`;

const COLUMNS_SQL = `
  SELECT a.attrelid::text AS table_oid, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
    coalesce(b.typname, t.typname) AS wire, a.attnotnull AS not_null,
    a.attnotnull OR (t.typtype = 'd' AND t.typnotnull) AS never_null,
    pg_get_expr(d.adbin, d.adrelid) AS "default", a.attidentity AS identity, a.attgenerated AS generated, a.attislocal AS local,
    CASE WHEN a.attcollation <> 0 AND a.attcollation <> t.typcollation THEN a.attcollation::regcollation::text END AS collation,
    (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = coalesce(b.oid, t.oid)) AS enum_values
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_type t ON t.oid = a.atttypid
  LEFT JOIN pg_type b ON t.typtype = 'd' AND b.oid = t.typbasetype
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm') AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY a.attrelid, a.attnum`;

const CONSTRAINTS_SQL = `
  SELECT conrelid::text AS table_oid, quote_ident(conname) AS name, contype AS type, pg_get_constraintdef(oid) AS def
  FROM pg_constraint
  WHERE connamespace = 'public'::regnamespace AND conrelid <> 0 AND contype IN ('p', 'u', 'c', 'x', 'f')
    AND conparentid = 0 AND conislocal
  ORDER BY conrelid, CASE contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 ELSE 2 END, conname`;

const FUNCTIONS_SQL = `
  SELECT p.proname AS name, p.prokind AS kind, CASE WHEN p.prokind <> 'a' THEN pg_get_functiondef(p.oid) END AS def,
    EXISTS (SELECT 1 FROM pg_depend d WHERE d.refclassid = 'pg_proc'::regclass AND d.refobjid = p.oid
            AND d.classid IN ('pg_attrdef'::regclass, 'pg_constraint'::regclass)) AS early,
    EXISTS (SELECT 1 FROM pg_depend d
            LEFT JOIN pg_type t ON d.refclassid = 'pg_type'::regclass AND t.oid = d.refobjid
            JOIN pg_class c ON c.oid = CASE WHEN d.refclassid = 'pg_class'::regclass THEN d.refobjid ELSE t.typrelid END
            WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND c.relkind IN ('v', 'm')) AS uses_view
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND NOT ${fromExtension('pg_proc', 'p.oid')}
  ORDER BY p.oid`;

const INDEXES_SQL = `
  SELECT quote_ident(i.relname) AS name, pg_get_indexdef(x.indexrelid) AS def
  FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid
  WHERE t.relnamespace = 'public'::regnamespace AND NOT i.relispartition
    AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.oid AND c.contype IN ('p', 'u', 'x'))
    AND NOT ${fromExtension('pg_class', 't.oid')}
  ORDER BY t.relname, i.relname`;

const TRIGGERS_SQL = `
  SELECT quote_ident(t.tgname) AS name, t.tgrelid::regclass::text AS "table", pg_get_triggerdef(t.oid) AS def
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal AND t.tgparentid = 0
    AND NOT ${fromExtension('pg_class', 'c.oid')}
  ORDER BY c.relname, t.tgname`;

const POLICIES_SQL = `
  SELECT quote_ident(p.polname) AS name, p.polrelid::regclass::text AS "table",
    'CREATE POLICY ' || quote_ident(p.polname) || ' ON ' || p.polrelid::regclass
      || CASE WHEN p.polpermissive THEN '' ELSE ' AS RESTRICTIVE' END
      || ' FOR ' || CASE p.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END
      || ' TO ' || (SELECT string_agg(CASE WHEN r = 0 THEN 'PUBLIC' ELSE r::regrole::text END, ', ') FROM unnest(p.polroles) r)
      || coalesce(' USING (' || pg_get_expr(p.polqual, p.polrelid) || ')', '')
      || coalesce(' WITH CHECK (' || pg_get_expr(p.polwithcheck, p.polrelid) || ')', '') AS def
  FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
  WHERE c.relnamespace = 'public'::regnamespace
  ORDER BY c.relname, p.polname`;

/** Reads the schema on one connection, in a read-only transaction. */
export async function readSchema(db: Queryable): Promise<DatabaseSchema> {
  const rows = async (sql: string) => (await db.query(sql)).rows;
  await db.query('BEGIN READ ONLY');
  try {
    // With nothing on the search path Postgres writes every name with its schema.
    await db.query(`SET LOCAL search_path = ''`);
    const extensions = await rows(
      `SELECT extname AS name FROM pg_catalog.pg_extension WHERE extname <> 'plpgsql' ORDER BY extname`,
    );
    const types = await rows(TYPES_SQL);
    const sequences = await rows(SEQUENCES_SQL);
    const tables = await rows(TABLES_SQL);
    const columns = await rows(COLUMNS_SQL);
    const constraints = await rows(CONSTRAINTS_SQL);
    const functions = await rows(FUNCTIONS_SQL);
    const indexes = await rows(INDEXES_SQL);
    const triggers = await rows(TRIGGERS_SQL);
    const policies = await rows(POLICIES_SQL);

    return {
      extensions: extensions.map((e) => e.name),
      types: types.filter((t) => t.kind !== 'r').map(({ name, kind, def }) => ({ name, kind, def })),
      sequences: sequences.map((s) => ({ name: s.name, def: s.def, ownedBy: s.owned_by })),
      tables: tables.map((t) => ({
        oid: t.oid,
        name: t.name,
        kind: t.kind,
        rls: t.rls,
        forceRls: t.force_rls,
        unlogged: t.unlogged,
        options: t.options,
        partitionKey: t.partition_key,
        partitionBound: t.partition_bound,
        viewDef: t.view_def,
        parents: t.parents,
        dependsOn: t.depends_on,
        columns: columns
          .filter((c) => c.table_oid === t.oid)
          .map((c) => ({
            name: c.name,
            type: c.type,
            wire: c.wire,
            notNull: c.not_null,
            neverNull: c.never_null,
            default: c.default,
            identity: c.identity,
            generated: c.generated,
            collation: c.collation,
            enumValues: c.enum_values,
            local: c.local,
          })),
        constraints: constraints
          .filter((c) => c.table_oid === t.oid)
          .map(({ name, type, def }) => ({ name, type, def })),
      })),
      functions: functions
        .filter((f) => f.def)
        .map((f) => ({ def: f.def.trimEnd(), early: f.early, usesView: f.uses_view })),
      indexes,
      triggers,
      policies,
      skipped: [
        ...types.filter((t) => t.kind === 'r').map((t) => `range type ${t.name}`),
        ...functions.filter((f) => !f.def).map((f) => `aggregate ${f.name}`),
      ],
    };
  } finally {
    await db.query('ROLLBACK').catch(() => undefined);
  }
}

/** `readSchema` over a connection of its own. */
export async function loadSchema(connectionString: string): Promise<DatabaseSchema> {
  const pool = await createPool(connectionString);
  try {
    const client = await pool.connect();
    try {
      return await readSchema(client);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

/** Parents before partitions, and a view after the views it reads. */
function inOrder(tables: SchemaTable[], needs: (t: SchemaTable) => string[]): SchemaTable[] {
  const byOid = new Map(tables.map((t) => [t.oid, t]));
  const done = new Set<string>();
  const out: SchemaTable[] = [];
  const visit = (t: SchemaTable) => {
    if (done.has(t.oid)) return;
    done.add(t.oid);
    for (const oid of needs(t)) {
      const other = byOid.get(oid);
      if (other) visit(other);
    }
    out.push(t);
  };
  tables.forEach(visit);
  return out;
}

const qualified = (name: string) => `public.${quoteIdent(name)}`;

function columnSql(c: SchemaColumn): string {
  let def = `${quoteIdent(c.name)} ${c.type}`;
  if (c.collation) def += ` COLLATE ${c.collation}`;
  if (c.generated) def += ` GENERATED ALWAYS AS (${c.default}) ${c.generated === 'v' ? 'VIRTUAL' : 'STORED'}`;
  else if (c.identity) def += ` GENERATED ${c.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`;
  else if (c.default !== null) def += ` DEFAULT ${c.default}`;
  if (c.notNull) def += ' NOT NULL';
  return def;
}

function tableSql(t: SchemaTable, byOid: Map<string, SchemaTable>): string {
  const head = `CREATE ${t.unlogged ? 'UNLOGGED ' : ''}TABLE IF NOT EXISTS ${qualified(t.name)}`;
  const partitionBy = t.partitionKey ? ` PARTITION BY ${t.partitionKey}` : '';
  const parents = t.parents.map((oid) => byOid.get(oid)).filter((p): p is SchemaTable => !!p);
  if (t.partitionBound && parents[0]) {
    return `${head} PARTITION OF ${qualified(parents[0].name)} ${t.partitionBound}${partitionBy};`;
  }
  const lines = [
    ...t.columns.filter((c) => c.local || !parents.length).map(columnSql),
    ...t.constraints.filter((c) => c.type !== 'f').map((c) => `CONSTRAINT ${c.name} ${c.def}`),
  ];
  const inherits = parents.length ? ` INHERITS (${parents.map((p) => qualified(p.name)).join(', ')})` : '';
  return `${head} (${lines.length ? `\n${lines.map((l) => `  ${l}`).join(',\n')}\n` : ''})${inherits}${partitionBy};`;
}

/** For statements without `IF NOT EXISTS`: running the file again leaves what is there alone. */
function unlessExists(statement: string): string {
  let tag = '$bf$';
  for (let i = 1; statement.includes(tag); i++) tag = `$bf${i}$`;
  return `DO ${tag} BEGIN\n  ${statement};\nEXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;\nEND ${tag};`;
}

function viewSql(t: SchemaTable): string {
  // security_invoker is an option, not part of the definition: without it the view would read past row-level security.
  const options = t.options?.length ? ` WITH (${t.options.join(', ')})` : '';
  const body = (t.viewDef ?? '').trim().replace(/;$/, '');
  return t.kind === 'm'
    ? `CREATE MATERIALIZED VIEW IF NOT EXISTS ${qualified(t.name)}${options} AS\n${body};`
    : `CREATE OR REPLACE VIEW ${qualified(t.name)}${options} AS\n${body};`;
}

/** The schema as SQL that can be applied to an empty project, and again to the same one. */
export function schemaToSql(s: DatabaseSchema): string {
  const byOid = new Map(s.tables.map((t) => [t.oid, t]));
  const tables = inOrder(s.tables.filter((t) => t.kind === 'r' || t.kind === 'p'), (t) => t.parents);
  const views = inOrder(s.tables.filter((t) => t.kind === 'v' || t.kind === 'm'), (t) => t.dependsOn);
  const out: string[] = ['-- basefyio schema: the objects of the "public" schema, without data, roles or grants'];
  if (s.extensions.length) out.push(`-- Extensions in use (enable them on the target first): ${s.extensions.join(', ')}`);
  if (s.skipped.length) out.push(`-- Not included: ${s.skipped.join(', ')}`);

  const section = (title: string, statements: string[]) => {
    if (statements.length) out.push(`\n-- ${title}\n`, statements.join('\n\n'));
  };
  section('Types', s.types.map((t) => unlessExists(t.def)));
  section('Sequences', s.sequences.map((q) => `${q.def};`));
  section('Functions used by the tables', s.functions.filter((f) => f.early).map((f) => `${f.def};`));
  section('Tables', tables.map((t) => tableSql(t, byOid)));
  section('Sequence owners', s.sequences.filter((q) => q.ownedBy).map((q) => `${q.ownedBy};`));
  section(
    'Foreign keys',
    tables.flatMap((t) =>
      t.constraints
        .filter((c) => c.type === 'f')
        .map((c) => unlessExists(`ALTER TABLE ${qualified(t.name)} ADD CONSTRAINT ${c.name} ${c.def}`)),
    ),
  );
  section('Functions', s.functions.filter((f) => !f.early && !f.usesView).map((f) => `${f.def};`));
  section('Views', views.map(viewSql));
  section('Functions used with the views', s.functions.filter((f) => !f.early && f.usesView).map((f) => `${f.def};`));
  section(
    'Indexes',
    s.indexes.map((i) => {
      // Postgres writes the index of a partitioned table with ONLY, which would leave its partitions without one.
      const [, unique = ''] = /^CREATE (UNIQUE )?INDEX /.exec(i.def) ?? [];
      const rest = i.def.slice(`CREATE ${unique}INDEX ${i.name} ON `.length).replace(/^ONLY /, '');
      return `CREATE ${unique}INDEX IF NOT EXISTS ${i.name} ON ${rest};`;
    }),
  );
  section('Triggers', s.triggers.map((t) => unlessExists(t.def)));
  section(
    'Row-level security',
    tables.flatMap((t) => [
      ...(t.rls ? [`ALTER TABLE ${qualified(t.name)} ENABLE ROW LEVEL SECURITY;`] : []),
      ...(t.forceRls ? [`ALTER TABLE ${qualified(t.name)} FORCE ROW LEVEL SECURITY;`] : []),
    ]),
  );
  section('Policies', s.policies.map((p) => unlessExists(p.def)));
  return `${out.join('\n')}\n`;
}

// ── TypeScript ─────────────────────────────────────────────

/** What a value looks like in the API's JSON answer. bigint and numeric arrive as text, so no digit is lost. */
const TS_TYPES: Record<string, string> = {
  int2: 'number', int4: 'number', oid: 'number', float4: 'number', float8: 'number',
  bool: 'boolean', json: 'Json', jsonb: 'Json',
  bytea: "{ type: 'Buffer'; data: number[] }",
  point: '{ x: number; y: number }',
  circle: '{ x: number; y: number; radius: number }',
  interval:
    '{ years?: number; months?: number; days?: number; hours?: number; minutes?: number; seconds?: number; milliseconds?: number }',
};

/** Array types the API sends as arrays; any other one arrives as Postgres text (`{a,b}`). */
const TS_ARRAYS: Record<string, string> = {
  _int2: 'number', _int4: 'number', _oid: 'number', _float4: 'number', _float8: 'number', _numeric: 'number',
  _int8: 'string', _bool: 'boolean', _json: 'Json', _jsonb: 'Json',
  _text: 'string', _varchar: 'string', _bpchar: 'string', _uuid: 'string', _inet: 'string', _cidr: 'string', _macaddr: 'string',
  _macaddr8: 'string', _numrange: 'string', _date: 'string', _timestamp: 'string', _timestamptz: 'string', _time: 'string', _timetz: 'string',
};

function tsType(c: SchemaColumn): string {
  if (c.enumValues?.length) return c.enumValues.map((v) => JSON.stringify(v)).join(' | ');
  if (['_bytea', '_point', '_interval'].includes(c.wire)) return `(${TS_TYPES[c.wire.slice(1)]} | null)[]`;
  if (TS_ARRAYS[c.wire]) return `(${TS_ARRAYS[c.wire]} | null)[]`;
  return TS_TYPES[c.wire] ?? 'string';
}

const key = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));

/** `order-items` -> `OrderItems`; a name that is no identifier, or is taken, is made one. */
function interfaceNames(tables: SchemaTable[]): Map<string, string> {
  const taken = new Set(['Database', 'Json']);
  const names = new Map<string, string>();
  for (const t of tables) {
    let base = t.name
      .split(/[^\p{L}\p{N}$]+/u)
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join('');
    if (!/^[\p{L}_$]/u.test(base)) base = `Table${base}`;
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
    taken.add(name);
    names.set(t.oid, name);
  }
  return names;
}

export function schemaToTypes(s: DatabaseSchema): string {
  const names = interfaceNames(s.tables);
  const out = [
    '// Generated by basefyio CLI',
    '// Do not edit manually',
    '',
    'export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];',
    '',
    'export interface Database {',
    ...s.tables.map((t) => `  ${key(t.name)}: ${names.get(t.oid)};`),
    '}',
  ];
  for (const t of s.tables) {
    out.push('', `export interface ${names.get(t.oid)} {`);
    for (const c of t.columns) {
      const optional = !c.neverNull || c.default !== null || c.identity ? '?' : '';
      out.push(`  ${key(c.name)}${optional}: ${tsType(c)}${c.neverNull ? '' : ' | null'};`);
    }
    out.push('}');
  }
  return `${out.join('\n')}\n`;
}
