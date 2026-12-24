/**
 * Database management: Indexes / Triggers / Functions /
 * Extensions for a project database, plus the metadata the RPC endpoint
 * needs. DDL runs as the project's own DB user (owner of its objects);
 * extensions install via the platform admin connection because
 * CREATE EXTENSION needs superuser, gated by an explicit allowlist.
 */

import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import { mapPgError } from './pg-error.util';
import { LOCK_STATEMENT_STATS_SQL } from './statement-stats-access';
import { restrictSqlExecFunctionsSql } from './restrict-sql-exec';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { DEDICATED_ADMIN_SELECT, ProjectHostRef, projectAdminLogin } from './admin-login';
import { coded } from '../../common/errors/coded';

/**
 * A rejected statement in the project's own DDL (a trigger on a function that
 * does not exist, a bad type, a duplicate name) is the caller's mistake and
 * Postgres words it well, so it is a 400 with that message rather than a bare
 * "Internal server error". Anything outside the syntax/definition classes keeps
 * its 500.
 */
export function mapDdlError(e: any): unknown {
  const mapped = mapPgError(e);
  if (mapped !== e) return mapped;
  const code: unknown = e?.code;
  if (typeof code === 'string' && /^(42|22|23|2B|0A|44)[0-9A-Z]{3}$/.test(code) && e.message) {
    return new BadRequestException(e.message);
  }
  return e;
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Schemas the project made, not the ones Postgres keeps for itself. */
const USER_SCHEMA_FILTER = `n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND n.nspname NOT LIKE 'pg\\_temp\\_%' AND n.nspname NOT LIKE 'pg\\_toast\\_temp\\_%'`;

/** The Columns tab lists at most this many columns; past it the answer says the list is partial. */
export const COLUMNS_LIMIT = 5000;

/** Safe, commonly-useful extensions (mirrors Supabase's curated list). */
export const ALLOWED_EXTENSIONS = new Set([
  'uuid-ossp', 'pgcrypto', 'pg_trgm', 'citext', 'hstore', 'unaccent',
  'fuzzystrmatch', 'btree_gin', 'btree_gist', 'intarray', 'ltree',
  'tablefunc', 'cube', 'earthdistance', 'vector', 'postgis', 'pg_stat_statements',
]);

@Injectable()
export class ProjectDatabaseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private ident(name: string, what: string): string {
    if (!IDENT_RE.test(name)) throw new BadRequestException(coded('DATABASE_NAME_INVALID', `Invalid ${what} name`, { what }));
    return `"${name}"`;
  }

  /** Shared with ProjectPoliciesService, which manages RLS policies the same way. */
  async withProjectDb<T>(
    projectId: string,
    userId: string | undefined,
    fn: (client: import('pg').PoolClient) => Promise<T>,
    asAdmin = false,
  ): Promise<T> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      ...(asAdmin ? { include: { infrastructure: DEDICATED_ADMIN_SELECT } } : {}),
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    if (userId) {
      const m = await this.prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId: project.teamId, userId } },
      });
      if (!m) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    }
    // The admin login of the server the project lives on: the platform's on the shared cluster,
    // the dedicated instance's own otherwise (admin-login.ts). On a host with neither, the
    // platform login is tried as before and the server refuses it.
    const admin = asAdmin
      ? projectAdminLogin(project as ProjectHostRef, {
          host: this.config.get<string>('database.host') || 'localhost',
          port: Number(this.config.get<number>('database.port') ?? 5432),
          user: this.config.get<string>('database.user') || '',
          password: this.config.get<string>('database.password') || '',
        })
      : null;
    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: asAdmin ? (admin?.user ?? this.config.get<string>('database.user')) : project.dbUser,
      password: asAdmin
        ? (admin?.password ?? this.config.get<string>('database.password'))
        : project.dbPassword,
      database: project.dbName,
      statement_timeout: 30_000,
    });
    const client = await pool.connect();
    try {
      return await fn(client);
    } catch (e) {
      throw mapDdlError(e);
    } finally {
      client.release();
      await pool.end();
    }
  }

  // ── Indexes ──────────────────────────────────────────────

  async listIndexes(projectId: string, userId?: string) {
    return this.withProjectDb(projectId, userId, async (c) => {
      const r = await c.query(`
        SELECT i.indexname AS name, i.tablename AS table, i.indexdef AS definition,
               idx.indisunique AS "isUnique", idx.indisprimary AS "isPrimary",
               pg_size_pretty(pg_relation_size(quote_ident(i.indexname)::regclass)) AS size
        FROM pg_indexes i
        JOIN pg_class cls ON cls.relname = i.indexname
        JOIN pg_index idx ON idx.indexrelid = cls.oid
        WHERE i.schemaname = 'public'
        ORDER BY i.tablename, i.indexname`);
      return r.rows;
    });
  }

  async createIndex(
    projectId: string,
    userId: string | undefined,
    body: { table: string; columns: string[]; unique?: boolean; method?: string; name?: string },
  ) {
    const table = this.ident(body.table, 'table');
    if (!body.columns?.length) throw new BadRequestException(coded('DATABASE_COLUMN_REQUIRED', 'At least one column required'));
    const cols = body.columns.map((col) => this.ident(col, 'column')).join(', ');
    const method = (body.method || 'btree').toLowerCase();
    if (!['btree', 'hash', 'gin', 'gist', 'brin'].includes(method)) {
      throw new BadRequestException(coded('DATABASE_INDEX_METHOD_INVALID', 'Invalid index method'));
    }
    const name = body.name?.trim()
      ? this.ident(body.name.trim(), 'index')
      : this.ident(`idx_${body.table}_${body.columns.join('_')}`.slice(0, 60), 'index');
    const unique = body.unique ? 'UNIQUE ' : '';
    return this.withProjectDb(projectId, userId, async (c) => {
      await c.query(`CREATE ${unique}INDEX ${name} ON ${table} USING ${method} (${cols})`);
      return { message: 'Index created' };
    });
  }

  async dropIndex(projectId: string, userId: string | undefined, name: string) {
    const ident = this.ident(name, 'index');
    return this.withProjectDb(projectId, userId, async (c) => {
      await c.query(`DROP INDEX ${ident}`);
      return { message: 'Index dropped' };
    });
  }

  // ── Triggers ─────────────────────────────────────────────

  async listTriggers(projectId: string, userId?: string) {
    return this.withProjectDb(projectId, userId, async (c) => {
      const r = await c.query(`
        SELECT t.tgname AS name, cls.relname AS table,
               pg_get_triggerdef(t.oid) AS definition, t.tgenabled != 'D' AS enabled
        FROM pg_trigger t
        JOIN pg_class cls ON cls.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = cls.relnamespace
        WHERE n.nspname = 'public' AND NOT t.tgisinternal
        ORDER BY cls.relname, t.tgname`);
      return r.rows;
    });
  }

  async createTrigger(
    projectId: string,
    userId: string | undefined,
    body: {
      name: string; table: string; timing: 'BEFORE' | 'AFTER';
      events: ('INSERT' | 'UPDATE' | 'DELETE')[]; functionName: string;
      forEach?: 'ROW' | 'STATEMENT';
    },
  ) {
    const name = this.ident(body.name, 'trigger');
    const table = this.ident(body.table, 'table');
    const fn = this.ident(body.functionName, 'function');
    if (!['BEFORE', 'AFTER'].includes(body.timing)) throw new BadRequestException(coded('DATABASE_TRIGGER_TIMING_INVALID', 'Invalid timing'));
    const events = (body.events || []).filter((e) => ['INSERT', 'UPDATE', 'DELETE'].includes(e));
    if (!events.length) throw new BadRequestException(coded('DATABASE_TRIGGER_EVENT_REQUIRED', 'At least one event required'));
    const forEach = body.forEach === 'STATEMENT' ? 'STATEMENT' : 'ROW';
    return this.withProjectDb(projectId, userId, async (c) => {
      await c.query(
        `CREATE TRIGGER ${name} ${body.timing} ${events.join(' OR ')} ON ${table} FOR EACH ${forEach} EXECUTE FUNCTION ${fn}()`,
      );
      return { message: 'Trigger created' };
    });
  }

  async toggleTrigger(
    projectId: string, userId: string | undefined,
    body: { name: string; table: string; enabled: boolean },
  ) {
    const name = this.ident(body.name, 'trigger');
    const table = this.ident(body.table, 'table');
    return this.withProjectDb(projectId, userId, async (c) => {
      await c.query(`ALTER TABLE ${table} ${body.enabled ? 'ENABLE' : 'DISABLE'} TRIGGER ${name}`);
      return { message: `Trigger ${body.enabled ? 'enabled' : 'disabled'}` };
    });
  }

  async dropTrigger(
    projectId: string, userId: string | undefined,
    body: { name: string; table: string },
  ) {
    const name = this.ident(body.name, 'trigger');
    const table = this.ident(body.table, 'table');
    return this.withProjectDb(projectId, userId, async (c) => {
      await c.query(`DROP TRIGGER ${name} ON ${table}`);
      return { message: 'Trigger dropped' };
    });
  }

  // ── Functions ────────────────────────────────────────────

  async listFunctions(projectId: string, userId?: string) {
    return this.withProjectDb(projectId, userId, async (c) => {
      const r = await c.query(`
        SELECT p.proname AS name,
               pg_get_function_identity_arguments(p.oid) AS args,
               pg_get_function_result(p.oid) AS returns,
               l.lanname AS language,
               CASE WHEN p.prosecdef THEN 'DEFINER' ELSE 'INVOKER' END AS security,
               pg_get_functiondef(p.oid) AS definition
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_language l ON l.oid = p.prolang
        WHERE n.nspname = 'public' AND p.prokind = 'f'
          AND l.lanname IN ('sql', 'plpgsql')
        ORDER BY p.proname`);
      return r.rows;
    });
  }

  /** Raw CREATE [OR REPLACE] FUNCTION DDL, validated to be exactly that. */
  async createFunction(projectId: string, userId: string | undefined, sql: string) {
    const trimmed = (sql || '').trim();
    if (!/^CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s/i.test(trimmed)) {
      throw new BadRequestException(coded('DATABASE_FUNCTION_BODY_INVALID', 'Body must be a single CREATE [OR REPLACE] FUNCTION statement'));
    }
    return this.withProjectDb(projectId, userId, async (c) => {
      await c.query(trimmed);
      return { message: 'Function created' };
    });
  }

  async dropFunction(projectId: string, userId: string | undefined, name: string, args?: string) {
    const ident = this.ident(name, 'function');
    // args comes from pg_get_function_identity_arguments — already canonical.
    const safeArgs = (args || '').replace(/[;'"\\]/g, '');
    return this.withProjectDb(projectId, userId, async (c) => {
      await c.query(`DROP FUNCTION ${ident}(${safeArgs})`);
      return { message: 'Function dropped' };
    });
  }

  // ── Schemas / enums / columns / roles (read-only, #41) ──

  async listSchemas(projectId: string, userId?: string) {
    return this.withProjectDb(projectId, userId, async (c) => {
      const r = await c.query(`
        SELECT n.nspname AS name,
               pg_get_userbyid(n.nspowner) AS owner,
               (SELECT count(*)::int FROM pg_class t
                 WHERE t.relnamespace = n.oid AND t.relkind IN ('r', 'p')) AS tables,
               (SELECT count(*)::int FROM pg_class v
                 WHERE v.relnamespace = n.oid AND v.relkind IN ('v', 'm')) AS views,
               (SELECT count(*)::int FROM pg_proc f WHERE f.pronamespace = n.oid) AS functions,
               has_schema_privilege(n.oid, 'USAGE') AS "canUse",
               obj_description(n.oid, 'pg_namespace') AS comment
        FROM pg_namespace n
        WHERE ${USER_SCHEMA_FILTER}
        ORDER BY n.nspname = 'public' DESC, n.nspname`);
      return r.rows;
    });
  }

  async listEnums(projectId: string, userId?: string) {
    return this.withProjectDb(projectId, userId, async (c) => {
      const r = await c.query(`
        SELECT n.nspname AS schema, t.typname AS name,
               array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS "values",
               obj_description(t.oid, 'pg_type') AS comment
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE t.typtype = 'e' AND ${USER_SCHEMA_FILTER}
        GROUP BY n.nspname, t.typname, t.oid
        ORDER BY n.nspname, t.typname`);
      return r.rows;
    });
  }

  /** Every column of every table and view in the user schemas, at most COLUMNS_LIMIT of them. */
  async listColumns(projectId: string, userId?: string) {
    return this.withProjectDb(projectId, userId, async (c) => {
      const r = await c.query(
        `
        SELECT n.nspname AS schema, cls.relname AS table,
               CASE cls.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view'
                                WHEN 'f' THEN 'foreign table' ELSE 'table' END AS "tableType",
               a.attname AS name, a.attnum AS position,
               format_type(a.atttypid, a.atttypmod) AS type,
               NOT a.attnotnull AS nullable,
               pg_get_expr(d.adbin, d.adrelid) AS "default",
               EXISTS (SELECT 1 FROM pg_constraint pk
                        WHERE pk.conrelid = cls.oid AND pk.contype = 'p'
                          AND a.attnum = ANY(pk.conkey)) AS "isPrimaryKey",
               col_description(cls.oid, a.attnum) AS comment
        FROM pg_attribute a
        JOIN pg_class cls ON cls.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = cls.relnamespace
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attnum > 0 AND NOT a.attisdropped
          AND cls.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND ${USER_SCHEMA_FILTER}
        ORDER BY n.nspname = 'public' DESC, n.nspname, cls.relname, a.attnum
        LIMIT $1`,
        [COLUMNS_LIMIT + 1],
      );
      const partial = r.rows.length > COLUMNS_LIMIT;
      return { columns: partial ? r.rows.slice(0, COLUMNS_LIMIT) : r.rows, partial };
    });
  }

  /**
   * The Postgres roles this project works with. The roles catalog is shared by
   * every database on the server, so the list is a closed set, never the whole
   * catalog: the project's own login, the API roles, roles that login is a
   * member of (its group roles), and this project's extra roles. Attributes
   * and memberships only; no password or secret is read.
   */
  async listRoles(projectId: string, userId?: string) {
    const extra = await this.prisma.projectExtraRole.findMany({
      where: { projectId },
      select: { roleName: true },
    });
    const extraNames = extra.map((x) => x.roleName);
    return this.withProjectDb(projectId, userId, async (c) => {
      const r = await c.query(
        `
        WITH visible AS (
          SELECT r.oid, r.rolname, r.rolcanlogin, r.rolsuper, r.rolcreaterole, r.rolcreatedb,
                 r.rolbypassrls, r.rolinherit, r.rolconnlimit
          FROM pg_roles r
          WHERE r.rolname = current_user
             OR r.rolname IN ('anon', 'authenticated', 'service_role')
             OR r.rolname = ANY($1::text[])
             OR (pg_has_role(current_user, r.oid, 'MEMBER') AND r.rolname NOT LIKE 'pg\\_%')
        )
        SELECT v.rolname AS name,
               v.rolname = current_user AS "isProjectOwner",
               v.rolname = ANY($1::text[]) AS "isExtraRole",
               v.rolcanlogin AS "canLogin",
               v.rolsuper AS "isSuperuser",
               v.rolcreaterole AS "canCreateRole",
               v.rolcreatedb AS "canCreateDb",
               v.rolbypassrls AS "bypassRls",
               v.rolinherit AS inherit,
               v.rolconnlimit AS "connectionLimit",
               ARRAY(SELECT g.rolname::text FROM pg_auth_members m
                       JOIN visible g ON g.oid = m.roleid
                      WHERE m.member = v.oid ORDER BY g.rolname) AS "memberOf"
        FROM visible v
        ORDER BY v.rolname = current_user DESC, v.rolcanlogin, v.rolname`,
        [extraNames],
      );
      return r.rows;
    });
  }

  // ── Extensions ───────────────────────────────────────────

  async listExtensions(projectId: string, userId?: string) {
    return this.withProjectDb(projectId, userId, async (c) => {
      const r = await c.query(`
        SELECT name, default_version AS "defaultVersion", installed_version AS "installedVersion", comment
        FROM pg_available_extensions ORDER BY name`);
      return r.rows
        .filter((row) => ALLOWED_EXTENSIONS.has(row.name))
        .map((row) => ({ ...row, enabled: row.installedVersion !== null }));
    });
  }

  async setExtension(
    projectId: string, userId: string | undefined,
    body: { name: string; enabled: boolean },
  ) {
    if (!ALLOWED_EXTENSIONS.has(body.name)) {
      throw new BadRequestException(coded('DATABASE_EXTENSION_NOT_ALLOWED', 'Extension is not in the allowed list'));
    }
    const ident = `"${body.name}"`;
    // tablefunc's crosstab()/connectby() run query text; browser roles lose them in the same transaction (N1).
    const tablefuncOwner = body.enabled && body.name === 'tablefunc'
      ? (await this.prisma.project.findFirst({ where: { id: projectId }, select: { dbUser: true } }))?.dbUser
      : null;
    // CREATE EXTENSION needs superuser → run via the platform admin connection.
    return this.withProjectDb(
      projectId,
      userId,
      async (c) => {
        if (body.enabled) {
          const create = `CREATE EXTENSION IF NOT EXISTS ${ident}`;
          // pg_stat_statements opens itself to PUBLIC; close it in the same transaction (#408).
          await c.query(
            body.name === 'pg_stat_statements'
              ? `${create};\n${LOCK_STATEMENT_STATS_SQL}`
              : tablefuncOwner
                ? `${create};\n${restrictSqlExecFunctionsSql(tablefuncOwner)}`
                : create,
          );
        } else {
          await c.query(`DROP EXTENSION IF EXISTS ${ident}`);
        }
        return { message: `Extension ${body.enabled ? 'enabled' : 'disabled'}` };
      },
      true,
    );
  }
}
