import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ProjectDatabaseService } from '../projects/project-database.service';

/**
 * The project schema the assistant is told about (#159, #160).
 *
 * The dashboard used to send the table names it happened to have loaded, which
 * was nothing on the Overview page and a partial list on the Data page, with no
 * columns at all. The model then guessed. This reads the real schema from the
 * project database instead: tables, columns with their types, keys, indexes and
 * row-level security, as one compact text block with a hard size cap.
 *
 * Catalog reads only, through ProjectDatabaseService.withProjectDb (which checks
 * that the project is active and that the caller is on its team), inside a
 * READ ONLY transaction that is always rolled back, with short statement and
 * lock timeouts. No customer SQL is ever run here.
 */

/** Characters of schema text the model is given; past this, tables are named only. */
export const AI_SCHEMA_MAX_CHARS = 12_000;
/** Extra room for the names of tables that did not fit. */
const AI_SCHEMA_OVERFLOW_NAMES_CHARS = 1_500;
const MAX_TABLES = 300;
const MAX_COLUMNS_PER_TABLE = 60;
const MAX_EXPR_CHARS = 160;
const STATEMENT_TIMEOUT_MS = 3_000;
/** A schema changes when the person changes it; this only spares repeated reads in one exchange. */
export const AI_SCHEMA_CACHE_MS = 15_000;

export interface SchemaTableRow {
  oid: string;
  schema: string;
  name: string;
  kind: string;
  rls: boolean;
  force_rls: boolean;
}
export interface SchemaColumnRow {
  oid: string;
  name: string;
  type: string;
  not_null: boolean;
  default_expr: string | null;
  identity: string;
  generated: string;
}
export interface SchemaConstraintRow {
  oid: string;
  type: string;
  name: string;
  def: string;
}
export interface SchemaIndexRow {
  oid: string;
  name: string;
  def: string;
}
export interface SchemaPolicyRow {
  oid: string;
  name: string;
  cmd: string;
  permissive: boolean;
  roles: string | null;
  using_expr: string | null;
  check_expr: string | null;
}

export interface SchemaCatalog {
  tables: SchemaTableRow[];
  columns: SchemaColumnRow[];
  constraints: SchemaConstraintRow[];
  indexes: SchemaIndexRow[];
  policies: SchemaPolicyRow[];
}

export interface ProjectSchemaSummary {
  /** Qualified names of every table and view read, including those cut by the cap. */
  tables: string[];
  /** The block given to the model. */
  text: string;
  /** True when some tables were named only, without their detail. */
  truncated: boolean;
}

const SYSTEM_SCHEMA_FILTER = `
  n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
  AND n.nspname NOT LIKE 'pg\\_temp\\_%'
  AND n.nspname NOT LIKE 'pg\\_toast\\_temp\\_%'`;

const TABLES_SQL = `
SELECT c.oid::text AS oid, n.nspname AS schema, c.relname AS name, c.relkind::text AS kind,
       c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
   AND NOT c.relispartition
   AND ${SYSTEM_SCHEMA_FILTER}
   AND NOT EXISTS (
     SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
 ORDER BY (n.nspname = 'public') DESC, n.nspname, c.relname
 LIMIT ${MAX_TABLES}`;

const COLUMNS_SQL = `
SELECT a.attrelid::text AS oid, a.attname AS name,
       pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
       a.attnotnull AS not_null,
       pg_catalog.pg_get_expr(ad.adbin, ad.adrelid) AS default_expr,
       a.attidentity::text AS identity, a.attgenerated::text AS generated
  FROM pg_catalog.pg_attribute a
  LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
 WHERE a.attrelid = ANY($1::oid[]) AND a.attnum > 0 AND NOT a.attisdropped
 ORDER BY a.attrelid, a.attnum`;

const CONSTRAINTS_SQL = `
SELECT k.conrelid::text AS oid, k.contype::text AS type, k.conname AS name,
       pg_catalog.pg_get_constraintdef(k.oid) AS def
  FROM pg_catalog.pg_constraint k
 WHERE k.conrelid = ANY($1::oid[]) AND k.contype IN ('p', 'f', 'u')
 ORDER BY k.conrelid, k.contype DESC, k.conname`;

const INDEXES_SQL = `
SELECT i.indrelid::text AS oid, ic.relname AS name, pg_catalog.pg_get_indexdef(i.indexrelid) AS def
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
 WHERE i.indrelid = ANY($1::oid[])
   AND NOT EXISTS (
     SELECT 1 FROM pg_catalog.pg_constraint k
      WHERE k.conindid = i.indexrelid AND k.conrelid = i.indrelid AND k.contype IN ('p', 'u', 'x'))
 ORDER BY i.indrelid, ic.relname`;

const POLICIES_SQL = `
SELECT p.polrelid::text AS oid, p.polname AS name,
       CASE p.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE'
                     WHEN 'd' THEN 'DELETE' ELSE 'ALL' END AS cmd,
       p.polpermissive AS permissive,
       CASE WHEN p.polroles = '{0}'::oid[] THEN 'public'
            ELSE (SELECT string_agg(r.rolname, ', ' ORDER BY r.rolname)
                    FROM pg_catalog.pg_roles r WHERE r.oid = ANY(p.polroles)) END AS roles,
       pg_catalog.pg_get_expr(p.polqual, p.polrelid) AS using_expr,
       pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
  FROM pg_catalog.pg_policy p
 WHERE p.polrelid = ANY($1::oid[])
 ORDER BY p.polrelid, p.polname`;

/** Read the catalog in one READ ONLY transaction that is always rolled back. */
export async function readSchemaCatalog(client: PoolClient): Promise<SchemaCatalog> {
  await client.query('BEGIN READ ONLY');
  try {
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    await client.query(`SET LOCAL lock_timeout = 1000`);
    const tables = (await client.query<SchemaTableRow>(TABLES_SQL)).rows;
    if (!tables.length) return { tables, columns: [], constraints: [], indexes: [], policies: [] };
    const oids = tables.map((t) => t.oid);
    const columns = (await client.query<SchemaColumnRow>(COLUMNS_SQL, [oids])).rows;
    const constraints = (await client.query<SchemaConstraintRow>(CONSTRAINTS_SQL, [oids])).rows;
    const indexes = (await client.query<SchemaIndexRow>(INDEXES_SQL, [oids])).rows;
    const policies = (await client.query<SchemaPolicyRow>(POLICIES_SQL, [oids])).rows;
    return { tables, columns, constraints, indexes, policies };
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
  }
}

const clip = (s: string, max = MAX_EXPR_CHARS) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

function groupBy<T extends { oid: string }>(rows: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const list = m.get(r.oid);
    if (list) list.push(r);
    else m.set(r.oid, [r]);
  }
  return m;
}

function describeColumn(c: SchemaColumnRow): string {
  let s = `${c.name} ${c.type}`;
  if (c.not_null) s += ' not null';
  if (c.identity === 'a' || c.identity === 'd') s += ' identity';
  else if (c.generated === 's') s += ' generated';
  else if (c.default_expr) s += ` default ${clip(oneLine(c.default_expr), 60)}`;
  return s;
}

function describeConstraint(k: SchemaConstraintRow): string {
  return clip(oneLine(k.def).replace(/^FOREIGN KEY /, 'FK ').replace(/ REFERENCES /, ' -> '));
}

function describeIndex(i: SchemaIndexRow): string {
  const unique = /^CREATE UNIQUE INDEX/i.test(i.def) ? 'unique ' : '';
  const m = / USING (\w+) (.*)$/i.exec(i.def);
  return clip(`${i.name} ${unique}${m ? `${m[1]} ${m[2]}` : i.def}`);
}

function describePolicy(p: SchemaPolicyRow): string {
  let s = `"${p.name}" ${p.cmd}${p.permissive ? '' : ' restrictive'} to ${p.roles ?? 'public'}`;
  if (p.using_expr) s += ` USING (${clip(oneLine(p.using_expr))})`;
  if (p.check_expr) s += ` CHECK (${clip(oneLine(p.check_expr))})`;
  return s;
}

const KIND_LABEL: Record<string, string> = { v: 'view', m: 'materialized view', f: 'foreign table' };

/** Turn catalog rows into the compact block the model reads, never longer than `maxChars` (+ overflow names). */
export function formatSchema(cat: SchemaCatalog, maxChars = AI_SCHEMA_MAX_CHARS): ProjectSchemaSummary {
  const columns = groupBy(cat.columns);
  const constraints = groupBy(cat.constraints);
  const indexes = groupBy(cat.indexes);
  const policies = groupBy(cat.policies);
  const names = cat.tables.map((t) => `${t.schema}.${t.name}`);

  if (!cat.tables.length) {
    return { tables: [], text: 'The project database has no tables or views yet.', truncated: false };
  }

  let text = '';
  let shown = 0;
  for (const t of cat.tables) {
    const lines: string[] = [];
    const label = KIND_LABEL[t.kind];
    const rls = label ? '' : t.rls ? (t.force_rls ? ' [RLS on, forced]' : ' [RLS on]') : ' [RLS off]';
    lines.push(`${t.schema}.${t.name}${label ? ` (${label})` : ''}${rls}`);
    const cols = columns.get(t.oid) ?? [];
    const colText = cols.slice(0, MAX_COLUMNS_PER_TABLE).map(describeColumn).join(', ');
    lines.push(`  columns: ${colText || '(none)'}${cols.length > MAX_COLUMNS_PER_TABLE ? `, … ${cols.length - MAX_COLUMNS_PER_TABLE} more` : ''}`);
    const keys = constraints.get(t.oid);
    if (keys?.length) lines.push(`  keys: ${keys.map(describeConstraint).join('; ')}`);
    const idx = indexes.get(t.oid);
    if (idx?.length) lines.push(`  indexes: ${idx.map(describeIndex).join('; ')}`);
    const pol = policies.get(t.oid);
    if (pol?.length) lines.push(`  policies: ${pol.map(describePolicy).join('; ')}`);
    else if (t.rls) lines.push('  policies: none (RLS on with no policy denies every row to non-owners)');
    const block = lines.join('\n') + '\n';
    if (text.length + block.length > maxChars) break;
    text += block;
    shown++;
  }

  const rest = names.slice(shown);
  if (rest.length) {
    let list = '';
    let listed = 0;
    for (const n of rest) {
      if (list.length + n.length + 2 > AI_SCHEMA_OVERFLOW_NAMES_CHARS) break;
      list += (list ? ', ' : '') + n;
      listed++;
    }
    text += `… ${rest.length} more table(s), detail not shown: ${list}${listed < rest.length ? `, and ${rest.length - listed} more` : ''}\n`;
  }
  if (cat.tables.length >= MAX_TABLES) text += `(Only the first ${MAX_TABLES} tables were read.)\n`;
  return { tables: names, text: text.trimEnd(), truncated: rest.length > 0 };
}

@Injectable()
export class AiSchemaService {
  private readonly logger = new Logger(AiSchemaService.name);
  private readonly cache = new Map<string, { at: number; value: ProjectSchemaSummary }>();

  constructor(private readonly db: ProjectDatabaseService) {}

  /**
   * The project's schema, or null when it cannot be read (a paused project, an
   * unreachable database, a timeout). Null means "fall back to what the
   * dashboard sent", never an error for the chat.
   */
  async describe(projectId: string, userId: string): Promise<ProjectSchemaSummary | null> {
    const key = `${projectId}:${userId}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < AI_SCHEMA_CACHE_MS) return hit.value;
    try {
      const catalog = await this.db.withProjectDb(projectId, userId, (client) => readSchemaCatalog(client));
      const value = formatSchema(catalog);
      this.evictStale();
      this.cache.set(key, { at: Date.now(), value });
      return value;
    } catch (err: any) {
      this.logger.warn(`Schema read for the assistant failed on project ${projectId}: ${err?.message ?? err}`);
      return null;
    }
  }

  private evictStale(): void {
    const now = Date.now();
    for (const [k, v] of this.cache) if (now - v.at >= AI_SCHEMA_CACHE_MS) this.cache.delete(k);
  }
}
