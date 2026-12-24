import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient, QueryConfig } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import { buildConnectionDetails, ConnectionProjectFields } from './project-secrets';
import { RealtimeDataService } from '../realtime-data/realtime-data.service';
import { tableNameClash } from './name-clash';
import { bindValue, loadColumnTypes } from './postgrest/column-types';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { exactValueTypes } from '../../common/pg/exact-values';
import { databaseCallFailed } from '../../common/pg/database-unavailable';
import { escapeLike } from '../../common/utils/escape-like';
import { coded } from '../../common/errors/coded';

export interface TableInfo {
  name: string;
  schema: string;
  rowCount: number;
}

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  defaultValue: string | null;
  isPrimary: boolean;
  isUnique?: boolean;
}

export interface ForeignKeyInfo {
  constraintName: string;
  columnName: string;
  foreignTableName: string;
  foreignColumnName: string;
}

/**
 * Appends a deterministic tie-breaker to a page's ORDER BY: the primary key
 * columns, or the physical row id for tables without one.
 */
export function buildStableOrderClause(userOrder: string, pkColumns: string[]): string {
  const tie = pkColumns.length
    ? pkColumns.map((c) => `t."${c.replace(/"/g, '""')}" ASC`).join(', ')
    // A physical position repeats in every partition of a partitioned table.
    : 't.tableoid ASC, t.ctid ASC';
  return userOrder ? `${userOrder}, ${tie}` : `ORDER BY ${tie}`;
}

/** Internal name of the physical row address the data grid carries per row. */
export const ROW_ADDRESS_COLUMN = '_bf_ctid';

/**
 * The address of one stored row version: table, writing transaction, position. The position (ctid)
 * alone is not one row: every partition has its own (0,1), and a freed position is given to the next
 * row written. With the other two an outdated address finds nothing instead of another row.
 */
const rowAddressSql = (alias: string) =>
  `${alias}.tableoid::text || '/' || ${alias}.xmin::text || '/' || ${alias}.ctid::text`;

/** `address` (from {@link rowAddressSql}) as conditions whose placeholders start at `from`. */
export function rowAddressMatch(address: unknown, qualified: string, from: number): { sql: string; values: unknown[] } {
  const text = String(address);
  const full = /^(\d+)\/(\d+)\/(\(\d+,\d+\))$/.exec(text);
  if (full) {
    return {
      sql: `tableoid = $${from}::oid AND xmin::text = $${from + 1} AND ctid = $${from + 2}::tid`,
      values: [full[1], full[2], full[3]],
    };
  }
  if (!/^\(\d+,\d+\)$/.test(text)) throw new BadRequestException(coded('TABLE_ROW_ADDRESS_INVALID', 'Invalid row address'));
  // A page loaded before addresses named their table: good for the table itself, never for its partitions.
  return { sql: `tableoid = '${qualified}'::regclass AND ctid = $${from}::tid`, values: [text] };
}

/**
 * Conditions that find a row by column values. Plain equality, so the primary key's index is used:
 * the null-safe `IS NOT DISTINCT FROM` reads the whole table. A null is asked for as a null.
 */
export function columnMatch(match: Record<string, unknown>, from: number): { sql: string; values: unknown[] } {
  const values: unknown[] = [];
  const sql = Object.entries(match)
    .map(([k, v]) => {
      if (v === null || v === undefined) return `"${k}" IS NULL`;
      values.push(v);
      return `"${k}" = $${from + values.length - 1}`;
    })
    .join(' AND ');
  return { sql, values };
}

/** How long a table's exact row count may take before the estimate is shown instead. */
const EXACT_COUNT_MS = 8_000;
const rowNotFound = (match: Record<string, unknown>) =>
  new NotFoundException(
    match._bf_ctid != null
      ? coded('TABLE_ROW_GONE', 'Row not found: it was changed or removed after this page was loaded. Reload the table and try again.')
      : coded('TABLE_ROW_NOT_FOUND', 'Row not found'),
  );

@Injectable()
export class ProjectDataService {
  private readonly logger = new Logger(ProjectDataService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly realtimeData: RealtimeDataService,
  ) {}

  private async getProjectPool(
    projectId: string,
    userId?: string,
    opts?: { statementTimeoutMs?: number },
  ): Promise<{ pool: Pool; project: any }> {
    const project = await this.prisma.project.findFirst({
      // A sleeping project is still there. The dashboard may browse it while
      // it sleeps; waking is the customer's explicit choice, never a side
      // effect of a read.
      where: { id: projectId, status: { in: ['ACTIVE', 'PAUSED'] } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    if (userId) {
      const membership = await this.prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId: project.teamId, userId } },
      });
      if (!membership) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    }

    const statementTimeoutMs =
      opts?.statementTimeoutMs !== undefined ? opts.statementTimeoutMs : 15_000;

    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      ...(statementTimeoutMs > 0 ? { statement_timeout: statementTimeoutMs } : {}),
    });

    return { pool, project };
  }

  /**
   * Let a panel read see every row, including on tables that force policy on
   * their owner.
   *
   * A table with FORCE ROW LEVEL SECURITY applies its policies to the table
   * owner too, and the panel connects as exactly that owner. On a schema that
   * uses it, every count came back 0 and every grid came back empty while the
   * rows were all there — the owner could not see their own data anywhere in
   * the product, because the SQL editor and a direct connection use the same
   * role and are filtered the same way.
   *
   * service_role carries BYPASSRLS and the project's owner is a member of it,
   * so a read can borrow it for the length of one transaction. SET LOCAL
   * confines that to the transaction, and the caller is already a team member
   * proven by a dashboard session, so this grants no authority they did not
   * have — it shows them their own rows.
   *
   * Deliberately reads only. Writes stay as the owner: bypassing policy on a
   * write would also bypass every WITH CHECK the schema relies on, and would
   * change what current_user reports to the customer's own triggers.
   *
   * Returns whether the elevation took, so the answer can say so rather than
   * quietly showing rows a policy would have hidden. Projects whose database
   * predates service_role simply keep the old behaviour.
   */
  /**
   * Borrow service_role for the length of a read, so row-level security does
   * not hide rows from the dashboard.
   *
   * When `target` is given, the elevation is only kept if the borrowed role
   * can actually read that relation. An imported database may hold tables
   * service_role was never granted — Supabase keeps its own `auth` schema for
   * its internal admin role, and the project owner owns those tables while
   * service_role has nothing on them. Elevating regardless turned opening one
   * into "permission denied", which reached the dashboard as an internal
   * server error; and in the table list the refused COUNT aborted the
   * transaction, so every table after it silently fell back to an estimate.
   *
   * Dropping back to the session user is safe: it is the project's own owner,
   * which owns the imported tables and so is not bound by their policies
   * either, unless a table forces them.
   */
  private async elevateForRead(client: PoolClient, target?: string): Promise<boolean> {
    // Every step runs inside a savepoint. A statement that fails aborts the
    // whole transaction, and both of these can fail on an imported database:
    // the role may not exist, and resolving a table name needs USAGE on its
    // schema — asking about `supabase_migrations.schema_migrations` raises
    // "permission denied for schema" before the privilege is even considered.
    // Without the savepoint the enquiry would poison the read it was meant to
    // protect.
    await client.query('SAVEPOINT elevate_for_read');
    try {
      await client.query('SET LOCAL ROLE service_role');
    } catch (err: any) {
      await client.query('ROLLBACK TO SAVEPOINT elevate_for_read');
      this.logger.debug(
        `Reading as the project owner without elevation: ${err?.message ?? err}`,
      );
      return false;
    }

    if (!target) {
      await client.query('RELEASE SAVEPOINT elevate_for_read');
      return true;
    }

    let allowed = false;
    try {
      const { rows } = await client.query<{ allowed: boolean }>(
        `SELECT has_table_privilege(current_user, $1::regclass, 'SELECT') AS allowed`,
        [target],
      );
      allowed = rows[0]?.allowed === true;
      await client.query('RELEASE SAVEPOINT elevate_for_read');
    } catch {
      // Could not even resolve it as the borrowed role, which answers the
      // question: it cannot read it.
      await client.query('ROLLBACK TO SAVEPOINT elevate_for_read');
    }
    if (allowed) return true;

    await client.query('SET LOCAL ROLE NONE');
    return false;
  }

  async listTables(projectId: string, ownerId?: string): Promise<TableInfo[]> {
    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      // A transaction so the read can borrow service_role for its length.
      // Without it, a schema that forces policy on the table owner counts
      // every table as empty — see elevateForRead.
      await client.query('BEGIN');
      await this.elevateForRead(client);

      // First pass: cheap n_live_tup read for every table. This populates the
      // sidebar instantly even on schemas with hundreds of tables.
      const result = await client.query(`
        SELECT
          t.tablename AS name,
          t.schemaname AS schema,
          COALESCE(s.n_live_tup, 0)::int AS "rowCount"
        FROM pg_catalog.pg_tables t
        LEFT JOIN pg_stat_user_tables s
          ON s.relname = t.tablename AND s.schemaname = t.schemaname
        WHERE t.schemaname NOT IN ('pg_catalog', 'information_schema')
        ORDER BY t.schemaname, t.tablename
      `);
      const rows = result.rows as TableInfo[];

      // Which of them the role doing the reading may actually count. One
      // query, and one that cannot fail: it passes each relation's oid rather
      // than a name, so nothing has to be resolved, and it asks about schema
      // USAGE first. Asking per table instead — with a name — raises
      // "permission denied for schema" on an imported database, and a failed
      // statement aborts the transaction, which cost every table after the
      // first unreadable one its real count.
      const readable = new Set<string>();
      const readableRows = await client.query<{ schema: string; name: string }>(`
        SELECT n.nspname AS schema, c.relname AS name
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r', 'p')
           AND n.nspname NOT IN ('pg_catalog', 'information_schema')
           AND has_schema_privilege(current_user, n.nspname, 'USAGE')
           AND has_table_privilege(current_user, c.oid, 'SELECT')
      `);
      for (const r of readableRows.rows) readable.add(`${r.schema}.${r.name}`);

      // Second pass: refine with an exact COUNT(*) for small-to-medium
      // tables (<200k rows). n_live_tup is an autovacuum-maintained estimate
      // that lags real inserts, which made the sidebar disagree with the
      // header (header runs its own COUNT). Doing COUNT(*) on every table
      // would be expensive for million-row tables, so we cap it.
      //
      // Why 200k: a parallel seq scan on a million-row table takes ~100ms
      // typically; 200k tables resolve in tens of ms. With ~30 small tables
      // in a project the total overhead is well under 500ms and the sidebar
      // numbers match the header for everything that's reasonably sized.
      const COUNT_THRESHOLD = 200_000;
      const refinements = await Promise.all(
        rows.map(async (r) => {
          if (r.rowCount > COUNT_THRESHOLD) return r;
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(r.schema) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(r.name)) {
            return r;
          }
          if (!readable.has(`${r.schema}.${r.name}`)) return r;
          try {
            const c = await client.query(
              `SELECT COUNT(*)::int AS total FROM "${r.schema}"."${r.name}"`,
            );
            return { ...r, rowCount: c.rows[0].total as number };
          } catch {
            // Anything else about this one table — keep the estimate rather
            // than losing the whole listing.
            return r;
          }
        }),
      );
      await client.query('COMMIT');
      return refinements;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
      await pool.end();
    }
  }

  async getColumns(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    schemaName?: string,
  ): Promise<ColumnInfo[]> {
    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      const schema = await this.resolveSchema(client, tableName, schemaName);
      const result = await client.query(
        `
        SELECT
          c.column_name AS name,
          c.data_type AS type,
          c.udt_name AS "udtName",
          (c.is_generated = 'ALWAYS' OR (c.is_identity = 'YES' AND c.identity_generation = 'ALWAYS')) AS "isGenerated",
          (c.is_identity = 'YES') AS "isIdentity",
          (c.is_nullable = 'YES') AS nullable,
          c.column_default AS "defaultValue",
          EXISTS (
            SELECT 1 FROM pg_index i
            JOIN pg_class pt ON pt.oid = i.indrelid
            JOIN pg_namespace pn ON pn.oid = pt.relnamespace
            JOIN pg_attribute pa ON pa.attrelid = pt.oid AND pa.attnum = ANY (i.indkey)
            WHERE pn.nspname = c.table_schema AND pt.relname = c.table_name
              AND pa.attname = c.column_name AND i.indisprimary
          ) AS "isPrimary",
          EXISTS (
            SELECT 1 FROM pg_index i
            JOIN pg_class pt ON pt.oid = i.indrelid
            JOIN pg_namespace pn ON pn.oid = pt.relnamespace
            JOIN pg_attribute pa ON pa.attrelid = pt.oid AND pa.attnum = i.indkey[0]
            WHERE pn.nspname = c.table_schema AND pt.relname = c.table_name
              AND pa.attname = c.column_name
              AND i.indisunique AND NOT i.indisprimary AND i.indnatts = 1
          ) AS "isUnique"
        FROM information_schema.columns c
        WHERE c.table_name = $1
          AND c.table_schema = $2
        ORDER BY c.ordinal_position
        `,
        [tableName, schema],
      );
      return result.rows;
    } finally {
      client.release();
      await pool.end();
    }
  }

  async getRows(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    page = 1,
    limit = 50,
    schemaName?: string,
    search?: string,
    orderBy?: string,
    orderDir?: 'asc' | 'desc',
    /** Values without the driver's losses (see common/pg/exact-values.ts). */
    exactValues = false,
  ) {
    // Allow longer timeout for search queries on large tables
    const { pool, project } = await this.getProjectPool(projectId, ownerId, {
      statementTimeoutMs: search?.trim() ? 60_000 : 15_000,
    });
    // Cap the page size at the project's configured per-table row limit
    // (plan-gated). Never below 1 — a misconfigured 0 would break the grid.
    const cap = Math.max(1, (project as { maxRowsPerTable?: number }).maxRowsPerTable ?? 1000);
    if (!Number.isFinite(limit) || limit < 1) limit = 1;
    if (limit > cap) limit = cap;
    if (!Number.isFinite(page) || page < 1) page = 1;
    const client = await pool.connect();
    const offset = (page - 1) * limit;

    try {
      // Wrap in explicit transaction so SET LOCAL takes effect
      await client.query('BEGIN');
      // Resolved before elevating: information_schema only shows a role the
      // relations it has privileges on, so a borrowed role can fail to find a
      // table the project owner can see perfectly well.
      const schema = await this.resolveSchema(client, tableName, schemaName);
      const qualified = `"${schema}"."${tableName}"`;
      const rlsBypassed = await this.elevateForRead(client, qualified);

      const trimmedSearch = (search ?? '').trim();
      // The filter input in the Table Editor used to slice the already-loaded
      // page client-side, which on a 1.5M-row table meant 99.99% of rows were
      // never even considered. Now we push the query to Postgres so it scans
      // the whole table — but smartly.
      //
      // First attempt used `to_jsonb(t) + jsonb_each_text` to search every
      // column without enumerating names. Correct, but on 1.5M+ rows it
      // tripped the 15s statement_timeout because building the jsonb per row
      // is expensive. New approach: pre-fetch the column list and build a
      // direct OR-of-ILIKEs against the text-shaped columns. Postgres can
      // plan this against indexes when present, and even without indexes the
      // seq scan is dramatically cheaper than the jsonb path.
      let where = '';
      const params: any[] = [];
      if (trimmedSearch) {
        // Find text-ish columns (cheap meta query). Anything we can cast to
        // text — i.e. everything except blobs/json — is fair game. We accept
        // text/character_varying/character/citext directly, and CAST other
        // types to text so the user can also find numbers, dates, etc.
        const colMeta = await client.query<{ column_name: string; data_type: string }>(
          `SELECT column_name, data_type
             FROM information_schema.columns
             WHERE table_schema = $1 AND table_name = $2
             ORDER BY ordinal_position`,
          [schema, tableName],
        );
        const TEXT_TYPES = new Set([
          'text', 'character varying', 'character', 'citext', 'name',
        ]);
        // uuid has no ILIKE operator (`uuid ~~* unknown` is a 42883 error that
        // surfaced as a 500 on every table with a uuid column), so it is cast
        // to text like the other non-text scalar types.
        const NUMERIC_TYPES = new Set([
          'uuid', 'integer', 'bigint', 'smallint', 'numeric', 'real', 'double precision',
          'date', 'timestamp without time zone', 'timestamp with time zone',
          'time without time zone', 'time with time zone',
          'boolean',
        ]);
        // `_` and `%` are part of real names and values (`order_items`, `50%`): search for them as typed.
        params.push(`%${escapeLike(trimmedSearch)}%`);
        const orClauses: string[] = [];
        for (const c of colMeta.rows) {
          const safe = c.column_name.replace(/"/g, '""');
          if (TEXT_TYPES.has(c.data_type)) {
            orClauses.push(`t."${safe}" ILIKE $${params.length}`);
          } else if (NUMERIC_TYPES.has(c.data_type)) {
            // CAST is fast; the planner can still parallelise the seq scan.
            orClauses.push(`t."${safe}"::text ILIKE $${params.length}`);
          }
          // Skip jsonb / bytea / arrays — these are expensive and rarely the
          // target of a user's free-text search.
        }
        if (orClauses.length > 0) {
          where = `WHERE (${orClauses.join(' OR ')})`;
        } else {
          // No searchable columns — return empty result rather than scanning.
          where = 'WHERE FALSE';
        }
      }

      const fromClause = `FROM ${qualified} t`;

      // Counting filtered rows on a multi-million-row table is the part that
      // makes the user wait, and they almost never care about the exact total
      // when searching ("there are 4,321 matches" vs "many matches" is the
      // same UX). We skip COUNT for search and just signal "approx" so the UI
      // can render "X+ rows" or "many rows". For unfiltered listings we still
      // do an exact COUNT — that's the number the sidebar badge needs.
      let total: number;
      let totalIsApprox: boolean;
      if (trimmedSearch) {
        // Quick bounded count: only count up to 1000 matches. If we hit 1000,
        // it's "1000+". This stays well below the timeout even on huge tables.
        const boundedCountSql = `SELECT COUNT(*)::int AS total FROM (SELECT 1 ${fromClause} ${where} LIMIT 1001) sub`;
        // Bump per-statement timeout for this query — searches are exploratory.
        await client.query(`SET LOCAL statement_timeout = '60s'`);
        const c = await client.query(boundedCountSql, params);
        const raw = c.rows[0].total as number;
        totalIsApprox = raw > 1000;
        total = totalIsApprox ? 1000 : raw;
      } else {
        const counted = await this.countRows(client, qualified);
        total = counted.total;
        totalIsApprox = counted.approximate;
      }

      // For searches we already raised statement_timeout to 60s above; the
      // SET LOCAL persists for the rest of the transaction (the pg pool gives
      // us an implicit transaction per checkout). For unfiltered listings the
      // default 15s timeout is plenty.

      // Sort: if the caller requested a column-level sort, validate the
      // column name against the actual table columns (to block injection)
      // and append ORDER BY. We resolve columns via information_schema once
      // per request — cheap, and we already opened a client.
      let orderClause = '';
      if (orderBy) {
        const colCheck = await client.query(
          `SELECT column_name FROM information_schema.columns
             WHERE table_schema = $1 AND table_name = $2 AND column_name = $3
             LIMIT 1`,
          [schema, tableName, orderBy],
        );
        if (colCheck.rowCount && colCheck.rowCount > 0) {
          const dir = orderDir === 'desc' ? 'DESC' : 'ASC';
          // NULLS LAST keeps the same intent for both directions: real values
          // first, empties at the end. Postgres defaults differ per direction.
          orderClause = `ORDER BY t."${orderBy}" ${dir} NULLS LAST`;
        }
      }

      // Without an ORDER BY, Postgres returns rows in whatever order the scan
      // produces (synchronized seqscans on big tables), so LIMIT/OFFSET pages
      // overlap and skip rows. Always finish the ordering with the primary
      // key (or the physical row id when there is none) so a page is stable.
      const pkResult = await client.query(
        `SELECT a.attname AS column_name
           FROM pg_index i
           JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
          WHERE i.indrelid = $1::regclass AND i.indisprimary
          ORDER BY array_position(i.indkey::int2[], a.attnum)`,
        [qualified],
      );
      orderClause = buildStableOrderClause(
        orderClause,
        (pkResult.rows ?? []).map((r: { column_name: string }) => r.column_name),
      );

      // Raise timeout for filtered queries — ILIKE on 1M+ rows needs more than 15s
      if (trimmedSearch) {
        await client.query(`SET LOCAL statement_timeout = '60s'`);
      }

      const limitParamIdx = params.length + 1;
      const offsetParamIdx = params.length + 2;
      // Carry the physical row id so the UI can edit/delete rows on tables that
      // have no primary key (legacy DBs). It's not in the columns metadata, so
      // the grid never renders it.
      const dataSql = `SELECT t.*, ${rowAddressSql('t')} AS "_bf_ctid" ${fromClause} ${where} ${orderClause} LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx}`;
      const dataParams = [...params, limit, offset];
      const dataResult = exactValues
        ? await client.query({ text: dataSql, values: dataParams, types: exactValueTypes } as QueryConfig)
        : await client.query(dataSql, dataParams);

      await client.query('COMMIT');
      // An estimate never says less than what is on the page.
      if (totalIsApprox && !trimmedSearch) total = Math.max(total, offset + dataResult.rows.length);

      return {
        rows: dataResult.rows,
        // The row-address column rides in `rows` for the UI's edit/delete, but it is
        // not a column of the table, so it is never listed as one.
        fields: dataResult.fields
          ?.filter((f) => f.name !== ROW_ADDRESS_COLUMN)
          .map((f) => ({
            name: f.name,
            dataTypeId: f.dataTypeID,
          })),
        total,
        totalIsApprox,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        // Reported rather than assumed, so the grid can say that what it
        // shows is not what a policy-bound caller would see.
        rlsBypassed,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
      await pool.end();
    }
  }

  /**
   * The table's exact row count, or the planner's estimate when counting takes too long: a table of
   * tens of millions of rows could not be opened at all, because the count ran into the time limit.
   */
  private async countRows(client: PoolClient, qualified: string): Promise<{ total: number; approximate: boolean }> {
    await client.query('SAVEPOINT count_rows');
    try {
      await client.query(`SET LOCAL statement_timeout = ${EXACT_COUNT_MS}`);
      const c = await client.query(`SELECT COUNT(*)::int AS total FROM ${qualified} t`);
      await client.query(`SET LOCAL statement_timeout = '15s'`);
      await client.query('RELEASE SAVEPOINT count_rows');
      return { total: c.rows[0].total as number, approximate: false };
    } catch (err: any) {
      if (err?.code !== '57014') throw err;
      await client.query('ROLLBACK TO SAVEPOINT count_rows');
      const c = await client.query(
        `SELECT COALESCE(sum(GREATEST(reltuples, 0)), 0)::float8 AS total FROM pg_class
          WHERE CASE WHEN EXISTS (SELECT 1 FROM pg_partition_tree($1::regclass) WHERE isleaf)
                     THEN oid IN (SELECT relid FROM pg_partition_tree($1::regclass) WHERE isleaf)
                     ELSE oid = $1::regclass END`,
        [qualified],
      );
      return { total: Math.round(Number(c.rows[0]?.total ?? 0)), approximate: true };
    }
  }

  async createTable(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    columns: { name: string; type: string; nullable: boolean; isPrimary: boolean; isUnique?: boolean; defaultValue?: string }[],
  ) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tableName)) {
      throw new BadRequestException(coded('TABLE_NAME_INVALID', 'Invalid table name'));
    }
    // PostgreSQL cuts an identifier to 63 bytes without saying so: the table was
    // created under a shorter name than the one the caller then asked for.
    if (Buffer.byteLength(tableName) > 63) {
      throw new BadRequestException(coded('TABLE_NAME_TOO_LONG', 'Table name must be at most 63 characters'));
    }

    if (!columns.length) {
      throw new BadRequestException(coded('TABLE_COLUMNS_REQUIRED', 'At least one column is required'));
    }

    const ALLOWED_TYPES = [
      'uuid', 'serial', 'bigserial',
      'integer', 'bigint', 'smallint',
      'text', 'varchar(255)', 'char(1)',
      'boolean',
      'timestamp', 'timestamptz', 'date', 'time',
      'numeric', 'decimal', 'real', 'double precision',
      'jsonb', 'json',
      'bytea',
    ];

    const primaryCols = columns.filter((c) => c.isPrimary);

    const colDefs = columns.map((col) => {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(col.name)) {
        throw new BadRequestException(coded('TABLE_COLUMN_NAME_INVALID', `Invalid column name: ${col.name}`, { column: col.name }));
      }
      if (Buffer.byteLength(col.name) > 63) {
        throw new BadRequestException(coded('TABLE_COLUMN_NAME_TOO_LONG', `Column name must be at most 63 characters: ${col.name.slice(0, 20)}…`, { column: col.name.slice(0, 20) }));
      }
      if (!ALLOWED_TYPES.includes(col.type)) {
        throw new BadRequestException(coded('TABLE_COLUMN_TYPE_UNSUPPORTED', `Unsupported column type: ${col.type}`, { type: col.type }));
      }

      let def = `"${col.name}" ${col.type}`;
      if (!col.nullable) def += ' NOT NULL';
      if (col.defaultValue) {
        const safe = col.defaultValue.replace(/'/g, "''");
        if (['gen_random_uuid()', 'now()', 'true', 'false', 'CURRENT_TIMESTAMP'].includes(col.defaultValue)) {
          def += ` DEFAULT ${col.defaultValue}`;
        } else {
          def += ` DEFAULT '${safe}'`;
        }
      }
      if (col.isUnique && !col.isPrimary) def += ' UNIQUE';
      return def;
    });

    if (primaryCols.length > 0) {
      const pkNames = primaryCols.map((c) => `"${c.name}"`).join(', ');
      colDefs.push(`PRIMARY KEY (${pkNames})`);
    }

    const sql = `CREATE TABLE "${tableName}" (\n  ${colDefs.join(',\n  ')}\n)`;

    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      const clash = await tableNameClash(client, tableName);
      if (clash) throw new ConflictException(coded('TABLE_NAME_USED_BY_COLLECTION', clash, { name: tableName }));
      await client.query(sql);
      return { message: `Table "${tableName}" created`, sql };
    } catch (err: any) {
      if (err instanceof BadRequestException || err instanceof ConflictException) throw err;
      throw databaseCallFailed('Failed to create table', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async dropTable(projectId: string, ownerId: string | undefined, tableName: string) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tableName)) {
      throw new BadRequestException(coded('TABLE_NAME_INVALID', 'Invalid table name'));
    }

    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      await client.query(`DROP TABLE "${tableName}" CASCADE`);
      return { message: `Table "${tableName}" dropped` };
    } catch (err: any) {
      // It used to answer "dropped" for a table that is not there, or is in another schema.
      if (err?.code === '42P01') throw new NotFoundException(coded('TABLE_NOT_FOUND', `Table "${tableName}" not found`, { table: tableName }));
      throw databaseCallFailed('Failed to drop table', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async renameTable(projectId: string, ownerId: string | undefined, tableName: string, newName: string) {
    this.validateTableName(tableName);
    this.validateTableName(newName);
    if (Buffer.byteLength(newName) > 63) {
      throw new BadRequestException(coded('TABLE_NAME_TOO_LONG', 'Table name must be at most 63 characters'));
    }
    if (newName === tableName) return { message: `Table "${tableName}" unchanged` };

    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();
    try {
      await client.query(`ALTER TABLE "${tableName}" RENAME TO "${newName}"`);
      return { message: `Table "${tableName}" renamed to "${newName}"` };
    } catch (err: any) {
      if (err?.code === '42P07') throw new BadRequestException(coded('TABLE_EXISTS', `A table named "${newName}" already exists`, { table: newName }));
      if (err?.code === '42P01') throw new BadRequestException(coded('TABLE_DOES_NOT_EXIST', `Table "${tableName}" does not exist`, { table: tableName }));
      throw databaseCallFailed('Failed to rename table', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async insertRow(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    data: Record<string, unknown>,
    schemaName?: string,
  ) {
    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      const schema = await this.resolveSchema(client, tableName, schemaName);
      const qualified = `"${schema}"."${tableName}"`;
      const keys = Object.keys(data).filter((k) => k !== ROW_ADDRESS_COLUMN && data[k] !== undefined && data[k] !== '');
      if (!keys.length) throw new BadRequestException(coded('TABLE_NO_DATA', 'No data provided'));
      for (const k of keys) this.validateColumnName(k);

      const cols = keys.map((k) => `"${k}"`).join(', ');
      const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
      const types = (await loadColumnTypes(client, schema, tableName)).get(tableName);
      const values = keys.map((k) => (data[k] === 'NULL' ? null : bindValue(types, k, data[k])));

      await client.query('SET LOCAL row_security = off');
      const result = await client.query(
        `INSERT INTO ${qualified} (${cols}) VALUES (${placeholders}) RETURNING *`,
        values,
      );
      this.publishRowChange(schema, projectId, {
        type: 'INSERT', kind: 'table', entity: tableName, new: result.rows[0],
      });
      return result.rows[0];
    } catch (err: any) {
      throw databaseCallFailed('Insert failed', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async updateRow(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    pkWhere: Record<string, unknown>,
    data: Record<string, unknown>,
    schemaName?: string,
    /**
     * Optional compare-and-set: the values the editor last saw for the columns it is changing. When one
     * has changed meanwhile the update is refused with 409 instead of silently overwriting the other edit.
     * Compared as text, so the caller sends only columns whose text form is stable (not timestamps).
     */
    expected?: Record<string, unknown>,
  ) {
    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      const schema = await this.resolveSchema(client, tableName, schemaName);
      const qualified = `"${schema}"."${tableName}"`;
      // The row address only identifies a row (in pkWhere); it is never a value to write.
      const setCols = Object.keys(data).filter((k) => k !== ROW_ADDRESS_COLUMN);
      if (!setCols.length) throw new BadRequestException(coded('TABLE_NOTHING_TO_UPDATE', 'No data to update'));
      for (const k of setCols) this.validateColumnName(k);

      let paramIdx = 1;
      const setClause = setCols
        .map((k) => `"${k}" = $${paramIdx++}`)
        .join(', ');
      const types = (await loadColumnTypes(client, schema, tableName)).get(tableName);
      const setValues = setCols.map((k) => (data[k] === 'NULL' ? null : bindValue(types, k, data[k])));

      // The UPDATE numbers the row's conditions after the SET columns; the existence check below runs
      // on its own and numbers them from $1.
      if (pkWhere._bf_ctid == null) {
        const whereCols = Object.keys(pkWhere);
        if (!whereCols.length) throw new BadRequestException(coded('TABLE_PRIMARY_KEY_MISSING', 'No primary key provided'));
        for (const k of whereCols) this.validateColumnName(k);
      }
      const buildWhere = (from: number) =>
        pkWhere._bf_ctid != null ? rowAddressMatch(pkWhere._bf_ctid, qualified, from) : columnMatch(pkWhere, from);
      const { sql: whereClause, values: whereValues } = buildWhere(paramIdx);
      paramIdx += whereValues.length;

      const expectedCols = Object.keys(expected ?? {}).filter((k) => k !== ROW_ADDRESS_COLUMN);
      for (const k of expectedCols) this.validateColumnName(k);
      const expectedClause = expectedCols
        .map((k) => ` AND "${k}"::text IS NOT DISTINCT FROM $${paramIdx++}::text`)
        .join('');
      const expectedValues = expectedCols.map((k) => {
        const v = (expected as Record<string, unknown>)[k];
        return v === null || v === undefined ? null : String(v);
      });

      await client.query('SET LOCAL row_security = off');
      const result = await client.query(
        `UPDATE ${qualified} SET ${setClause} WHERE ${whereClause}${expectedClause} RETURNING *`,
        [...setValues, ...whereValues, ...expectedValues],
      );

      if (result.rowCount === 0) {
        if (expectedCols.length) {
          // Tell "someone changed it" from "someone deleted it".
          const exists = await client.query(`SELECT 1 FROM ${qualified} WHERE ${buildWhere(1).sql} LIMIT 1`, whereValues);
          if (exists.rowCount) {
            throw new ConflictException(
              coded('TABLE_ROW_CHANGED', 'This row was changed by someone else since you opened it. Reload the row and apply your edit again.'),
            );
          }
        }
        throw rowNotFound(pkWhere);
      }
      this.publishRowChange(schema, projectId, {
        type: 'UPDATE', kind: 'table', entity: tableName, new: result.rows[0], old: pkWhere,
      });
      return result.rows[0];
    } catch (err: any) {
      if (err instanceof NotFoundException || err instanceof ConflictException) throw err;
      throw databaseCallFailed('Update failed', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async deleteRow(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    pkWhere: Record<string, unknown>,
    schemaName?: string,
  ) {
    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      const schema = await this.resolveSchema(client, tableName, schemaName);
      const qualified = `"${schema}"."${tableName}"`;

      // Dashboard is an admin surface — bypass RLS so deletes always work
      // even when the table has no DELETE policy for the project DB role.
      await client.query('SET LOCAL row_security = off');

      let result;
      if (pkWhere._bf_ctid != null) {
        const { sql, values } = rowAddressMatch(pkWhere._bf_ctid, qualified, 1);
        result = await client.query(`DELETE FROM ${qualified} WHERE ${sql} RETURNING *`, values);
      } else {
        const whereCols = Object.keys(pkWhere);
        if (!whereCols.length) throw new BadRequestException(coded('TABLE_ROW_IDENTIFIER_MISSING', 'No row identifier provided'));
        for (const k of whereCols) this.validateColumnName(k);
        const { sql, values } = columnMatch(pkWhere, 1);

        // Exactly one matching row. The position alone would also take the rows at the same position
        // in the table's other partitions.
        result = await client.query(
          `DELETE FROM ${qualified} WHERE (tableoid, ctid) = (SELECT tableoid, ctid FROM ${qualified} WHERE ${sql} LIMIT 1) RETURNING *`,
          values,
        );
      }

      if (result.rowCount === 0) throw rowNotFound(pkWhere);
      this.publishRowChange(schema, projectId, {
        type: 'DELETE', kind: 'table', entity: tableName, old: result.rows?.[0] ?? pkWhere,
      });
      return { message: 'Row deleted' };
    } catch (err: any) {
      // A row other rows point at, a trigger that refuses: the database's reason, not an internal error.
      throw databaseCallFailed('Delete failed', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  /**
   * Removes duplicate rows by a user-chosen key (same values on all key columns
   * = duplicate). Uses ctid so a primary key is not required. Keeps one row per
   * duplicate group (the one with the lexicographically largest ctid).
   */
  async deduplicateTableRows(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    keyColumns: string[],
    schemaName: string | undefined,
    previewOnly: boolean,
  ): Promise<{
    preview: boolean;
    rowsToDelete?: number;
    previewCapped?: boolean;
    deleted?: number;
    partial?: boolean;
    batchesRun?: number;
  }> {
    if (!Array.isArray(keyColumns) || keyColumns.length === 0) {
      throw new BadRequestException(coded('TABLE_KEY_COLUMN_REQUIRED', 'Provide at least one key column'));
    }
    if (keyColumns.length > 24) {
      throw new BadRequestException(coded('TABLE_KEY_COLUMN_LIMIT', 'At most 24 key columns'));
    }
    if (new Set(keyColumns).size !== keyColumns.length) {
      throw new BadRequestException(coded('TABLE_KEY_COLUMN_DUPLICATE', 'Duplicate column names in key set'));
    }
    for (const c of keyColumns) {
      this.validateColumnName(c);
    }
    this.validateTableName(tableName);

    /** No driver-level cap; per-statement limit disabled on the session below. */
    const { pool } = await this.getProjectPool(projectId, ownerId, {
      statementTimeoutMs: 0,
    });
    const client = await pool.connect();

    const PREVIEW_CAP = 100_000;
    const BATCH_SIZE = 8_000;
    const MAX_BATCHES_PER_REQUEST = 2_000;

    try {
      // Disable the per-statement timeout entirely for this connection — dedup
      // on million-row tables can run for minutes when there's no supporting
      // index. The connection is dedicated to this request and the pool is
      // closed below, so this can't leak to other queries.
      await client.query(`SET statement_timeout = 0`);

      const schema = await this.resolveSchema(client, tableName, schemaName);
      const qualified = `"${schema}"."${tableName}"`;

      // Build the key-equality predicate. PARTITION BY uses normal equality
      // (NULLs are treated as equal in PARTITION semantics, which matches our
      // documented "NULL values match each other" behaviour).
      const partitionCols = keyColumns.map((k) => `"${k}"`).join(', ');

      if (previewOnly) {
        // How many rows would the dedup delete? Use ROW_NUMBER() over the
        // partitioning keys — every row with rn > 1 is a duplicate of an
        // earlier row in its group. This is a single scan, way cheaper than
        // the self-join EXISTS approach we had before (O(n) vs O(n²)).
        const countSql = `
          SELECT COUNT(*)::bigint AS c FROM (
            SELECT 1 FROM (
              SELECT ROW_NUMBER() OVER (PARTITION BY ${partitionCols} ORDER BY tableoid, ctid) AS rn
              FROM ${qualified}
            ) ranked
            WHERE rn > 1
            LIMIT ${PREVIEW_CAP + 1}
          ) sub
        `;
        const r = await client.query(countSql);
        const c = Number(r.rows[0]?.c ?? 0);
        const previewCapped = c > PREVIEW_CAP;
        return { preview: true, rowsToDelete: c, previewCapped };
      }

      // Batched delete: same window-function trick, but materialise the next
      // BATCH_SIZE duplicate ctids and delete them in one round. Looping until
      // a batch returns 0 rows means we converge naturally.
      const deleteBatchSql = `
        DELETE FROM ${qualified}
        WHERE (tableoid, ctid) IN (
          SELECT part, ctid FROM (
            SELECT tableoid AS part, ctid, ROW_NUMBER() OVER (PARTITION BY ${partitionCols} ORDER BY tableoid, ctid) AS rn
            FROM ${qualified}
          ) ranked
          WHERE rn > 1
          LIMIT ${BATCH_SIZE}
        )
      `;

      let totalDeleted = 0;
      let batches = 0;
      let lastN = 0;

      while (batches < MAX_BATCHES_PER_REQUEST) {
        const result = await client.query(deleteBatchSql);
        lastN = result.rowCount ?? 0;
        totalDeleted += lastN;
        batches += 1;
        if (lastN === 0) {
          break;
        }
      }

      let partial = false;
      if (lastN > 0 && batches >= MAX_BATCHES_PER_REQUEST) {
        const peek = await client.query(deleteBatchSql);
        const extra = peek.rowCount ?? 0;
        totalDeleted += extra;
        partial = extra > 0;
        if (extra > 0) {
          batches += 1;
        }
      }

      return {
        preview: false,
        deleted: totalDeleted,
        partial,
        batchesRun: batches,
      };
    } catch (err: any) {
      if (err instanceof BadRequestException || err instanceof NotFoundException) {
        throw err;
      }
      throw databaseCallFailed('Deduplicate failed', err, true);
    } finally {
      try {
        await client.query('RESET statement_timeout');
      } catch {
        // ignore
      }
      client.release();
      await pool.end();
    }
  }

  /**
   * Realtime channels name `public` tables only (`table:<name>`), and the
   * delivery checks read `public`. A Table editor write in another schema is
   * not published: subscribers of `items` must never receive rows of
   * `private.items` (#429).
   */
  private publishRowChange(
    schema: string,
    projectId: string,
    input: Parameters<RealtimeDataService['publishChange']>[1],
  ): void {
    if (schema !== 'public') return;
    this.realtimeData.publishChange(projectId, input);
  }

  /**
   * Resolves the schema a table lives in. Required because listTables() surfaces
   * tables across every non-system schema (public, auth, …) but the row/column
   * endpoints used to issue unqualified `"<table>"` queries that only resolve
   * against the connection's search_path. The Table Editor would then list a
   * table successfully and 500 with `relation does not exist` on click.
   *
   * If `schemaName` is provided, validates and returns it (after confirming the
   * table exists there). Otherwise, looks up pg_tables for the unique schema
   * containing this table — throws if zero or multiple matches.
   */
  private async resolveSchema(
    client: import('pg').PoolClient,
    tableName: string,
    schemaName?: string,
  ): Promise<string> {
    this.validateTableName(tableName);

    if (schemaName !== undefined && schemaName !== null && schemaName !== '') {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schemaName)) {
        throw new BadRequestException(coded('TABLE_SCHEMA_INVALID', 'Invalid schema name'));
      }
      if (['pg_catalog', 'information_schema'].includes(schemaName)) {
        throw new BadRequestException(coded('TABLE_SCHEMA_RESERVED', 'System schemas are not addressable'));
      }
      const exists = await client.query(
        `SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = $1 AND tablename = $2`,
        [schemaName, tableName],
      );
      if (exists.rowCount === 0) {
        throw new NotFoundException(coded('TABLE_NOT_FOUND_IN_SCHEMA', `Table "${schemaName}"."${tableName}" not found`, { schema: schemaName, table: tableName }));
      }
      return schemaName;
    }

    const lookup = await client.query(
      `SELECT schemaname FROM pg_catalog.pg_tables
       WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
         AND tablename = $1`,
      [tableName],
    );
    if (lookup.rowCount === 0) {
      throw new NotFoundException(coded('TABLE_NOT_FOUND', `Table "${tableName}" not found`, { table: tableName }));
    }
    if ((lookup.rowCount ?? 0) > 1) {
      const schemas = lookup.rows.map((r) => r.schemaname).join(', ');
      throw new BadRequestException(
        coded('TABLE_AMBIGUOUS', `Table "${tableName}" exists in multiple schemas (${schemas}). ` +
          `Pass ?schema= to disambiguate.`, { table: tableName, schemas }),
      );
    }
    return lookup.rows[0].schemaname;
  }

  private validateTableName(name: string) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
      throw new BadRequestException(coded('TABLE_NAME_INVALID', 'Invalid table name'));
    }
  }

  private validateColumnName(name: string) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
      throw new BadRequestException(coded('TABLE_COLUMN_NAME_INVALID', `Invalid column name: ${name}`, { column: name }));
    }
  }

  private validateColumnType(type: string) {
    const ALLOWED_TYPES = [
      'uuid', 'serial', 'bigserial',
      'integer', 'bigint', 'smallint',
      'text', 'varchar(255)', 'char(1)',
      'boolean',
      'timestamp', 'timestamptz', 'date', 'time',
      'numeric', 'decimal', 'real', 'double precision',
      'jsonb', 'json',
      'bytea',
    ];
    if (!ALLOWED_TYPES.includes(type)) {
      throw new BadRequestException(coded('TABLE_COLUMN_TYPE_UNSUPPORTED', `Unsupported column type: ${type}`, { type }));
    }
  }

  async addColumn(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    column: { name: string; type: string; nullable: boolean; defaultValue?: string; isUnique?: boolean },
  ) {
    this.validateTableName(tableName);
    this.validateColumnName(column.name);
    this.validateColumnType(column.type);

    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      let sql = `ALTER TABLE "${tableName}" ADD COLUMN "${column.name}" ${column.type}`;
      if (!column.nullable) sql += ' NOT NULL';
      if (column.defaultValue) {
        const SAFE_DEFAULTS = ['gen_random_uuid()', 'now()', 'true', 'false', 'CURRENT_TIMESTAMP'];
        if (SAFE_DEFAULTS.includes(column.defaultValue)) {
          sql += ` DEFAULT ${column.defaultValue}`;
        } else {
          const safe = column.defaultValue.replace(/'/g, "''");
          sql += ` DEFAULT '${safe}'`;
        }
      }
      if (column.isUnique) sql += ' UNIQUE';

      await client.query(sql);
      return { message: `Column "${column.name}" added to "${tableName}"` };
    } catch (err: any) {
      throw databaseCallFailed('Failed to add column', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async editColumn(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    columnName: string,
    changes: { name?: string; type?: string; nullable?: boolean; defaultValue?: string | null; isUnique?: boolean },
  ) {
    this.validateTableName(tableName);
    this.validateColumnName(columnName);
    if (changes.name) this.validateColumnName(changes.name);
    if (changes.type) this.validateColumnType(changes.type);

    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      const statements: string[] = [];
      // All or nothing: a refused NOT NULL used to leave the type changed all the same.
      await client.query('BEGIN');

      if (changes.type) {
        statements.push(
          `ALTER TABLE "${tableName}" ALTER COLUMN "${columnName}" TYPE ${changes.type} USING "${columnName}"::${changes.type}`,
        );
      }

      if (changes.nullable === true) {
        statements.push(`ALTER TABLE "${tableName}" ALTER COLUMN "${columnName}" DROP NOT NULL`);
      } else if (changes.nullable === false) {
        statements.push(`ALTER TABLE "${tableName}" ALTER COLUMN "${columnName}" SET NOT NULL`);
      }

      if (changes.defaultValue !== undefined) {
        if (changes.defaultValue === null || changes.defaultValue === '') {
          statements.push(`ALTER TABLE "${tableName}" ALTER COLUMN "${columnName}" DROP DEFAULT`);
        } else {
          const SAFE_DEFAULTS = ['gen_random_uuid()', 'now()', 'true', 'false', 'CURRENT_TIMESTAMP'];
          const defaultExpr = SAFE_DEFAULTS.includes(changes.defaultValue)
            ? changes.defaultValue
            : `'${changes.defaultValue.replace(/'/g, "''")}'`;
          statements.push(
            `ALTER TABLE "${tableName}" ALTER COLUMN "${columnName}" SET DEFAULT ${defaultExpr}`,
          );
        }
      }

      if (changes.isUnique === true) {
        statements.push(`ALTER TABLE "${tableName}" ADD UNIQUE ("${columnName}")`);
      } else if (changes.isUnique === false) {
        const found = await client.query(
          `SELECT con.conname FROM pg_constraint con
             JOIN pg_class t ON t.oid = con.conrelid
             JOIN pg_namespace n ON n.oid = t.relnamespace
             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = $2
            WHERE con.contype = 'u' AND t.relname = $1 AND n.nspname = ANY (current_schemas(false))
              AND con.conkey = ARRAY[a.attnum]`,
          [tableName, columnName],
        );
        if (found.rows.length === 0) {
          throw new Error('this column is unique through a plain index, not a constraint; drop that index under Database > Indexes');
        }
        for (const row of found.rows) {
          statements.push(`ALTER TABLE "${tableName}" DROP CONSTRAINT "${String(row.conname).replace(/"/g, '""')}"`);
        }
      }

      if (changes.name && changes.name !== columnName) {
        statements.push(
          `ALTER TABLE "${tableName}" RENAME COLUMN "${columnName}" TO "${changes.name}"`,
        );
      }

      for (const sql of statements) {
        await client.query(sql);
      }
      await client.query('COMMIT');

      return { message: `Column "${columnName}" updated` };
    } catch (err: any) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw databaseCallFailed('Failed to edit column', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async deleteColumn(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    columnName: string,
  ) {
    this.validateTableName(tableName);
    this.validateColumnName(columnName);

    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      await client.query(`ALTER TABLE "${tableName}" DROP COLUMN "${columnName}" CASCADE`);
      return { message: `Column "${columnName}" deleted from "${tableName}"` };
    } catch (err: any) {
      throw databaseCallFailed('Failed to delete column', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async getForeignKeys(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    /** Without it: the table in `public`, or the only one of that name elsewhere. */
    schemaName?: string,
  ): Promise<ForeignKeyInfo[]> {
    this.validateTableName(tableName);
    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      // From the catalog: information_schema matches constraints by name, which repeats between tables,
      // and pairs every column of a composite key with every other.
      const result = await client.query(
        `SELECT con.conname AS "constraintName", a.attname AS "columnName",
                ft.relname AS "foreignTableName", fa.attname AS "foreignColumnName"
           FROM pg_constraint con
           JOIN pg_class ft ON ft.oid = con.confrelid
          CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(col, fcol, pos)
           JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.col
           JOIN pg_attribute fa ON fa.attrelid = con.confrelid AND fa.attnum = k.fcol
          WHERE con.contype = 'f' AND con.conrelid = (
                  SELECT t.oid FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
                   WHERE t.relname = $1 AND t.relkind IN ('r', 'p')
                     AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                     AND ($2::text IS NULL OR n.nspname = $2)
                   ORDER BY (n.nspname = 'public') DESC, n.nspname LIMIT 1)
          ORDER BY con.conname, k.pos`,
        [tableName, schemaName || null],
      );
      return result.rows;
    } finally {
      client.release();
      await pool.end();
    }
  }

  async addForeignKey(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    body: { columnName: string; foreignTableName: string; foreignColumnName: string },
  ) {
    this.validateTableName(tableName);
    this.validateColumnName(body.columnName);
    this.validateTableName(body.foreignTableName);
    this.validateColumnName(body.foreignColumnName);

    const constraintName = `fk_${tableName}_${body.columnName}_${body.foreignTableName}`.slice(0, 63);
    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      await client.query(
        `ALTER TABLE "${tableName}" ADD CONSTRAINT "${constraintName}" ` +
          `FOREIGN KEY ("${body.columnName}") REFERENCES "${body.foreignTableName}" ("${body.foreignColumnName}")`,
      );
      return { message: 'Foreign key added' };
    } catch (err: any) {
      throw databaseCallFailed('Failed to add foreign key', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async deleteForeignKey(
    projectId: string,
    ownerId: string | undefined,
    tableName: string,
    constraintName: string,
  ) {
    this.validateTableName(tableName);
    const { pool } = await this.getProjectPool(projectId, ownerId);
    const client = await pool.connect();

    try {
      await client.query(
        `ALTER TABLE "${tableName}" DROP CONSTRAINT "${constraintName.replace(/"/g, '""')}"`,
      );
      return { message: `Foreign key "${constraintName}" dropped` };
    } finally {
      client.release();
      await pool.end();
    }
  }

  /**
   * Connection details for the Connection page. Masked unless `reveal` is set: passwords and
   * the service key are null and the URIs carry a placeholder (#14). Only the reveal endpoint
   * passes `reveal: true`.
   */
  getConnectionStrings(project: ConnectionProjectFields, opts: { reveal?: boolean } = {}) {
    return buildConnectionDetails(project, this.config, opts);
  }

}
