import { aiEnabled } from '../../common/utils/ai-switch';
import {
  Injectable,
  Logger,
  Optional,
  NotFoundException,
  BadRequestException,
  OnModuleDestroy,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { Pool, QueryResult } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import { exactValueTypes } from '../../common/pg/exact-values';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from '../projects/project-activity.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { ProjectsService } from '../projects/projects.service';
import { jwtClaimSettings } from '../projects/jwt-claim-settings';
import { findForbiddenSqlPattern, findNonReadStatement, nonReadKind, SqlCallerRole } from './sql-guard';
import {
  ANON_DEFINER_FUNCTIONS_SQL,
  ANON_SQL_DEFINER_CHECK_ENV,
  anonDefinerRefusal,
  anonSqlDefinerCheckMode,
  referencedNames,
} from './sql-definer-guard';
import {
  blankStatements,
  createExtensionIfNotExistsStatements,
  extensionAlreadyEnabledNotice,
  extensionNotEnabledMessage,
  forbiddenOperationHint,
  migrationErrorHint,
  viewSecurityNotice,
  viewsWithoutSecurityInvoker,
} from './sql-migration-hints';
import { splitStatements } from './sql-lexer';
import {
  InvokerRewrite,
  originalPosition,
  SECURITY_INVOKER_MIN_VERSION,
  viewInvokerAppliedNotice,
  withSecurityInvoker,
} from './sql-view-security';
import { planSeparateRun } from './sql-separate-plan';
import { findTransactionControl } from './sql-transaction-control';
import { writeTargetOf } from './sql-write-target';
import { RealtimeDataService } from '../realtime-data/realtime-data.service';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { coded } from '../../common/errors/coded';
import { DATA_API_DISABLED } from '../../common/guards/data-api.guard';

/**
 * The application_name a dashboard run carries while it runs (#41), so
 * POST /sql/cancel can find its backend in pg_stat_activity on any API replica.
 * 7 + 36 characters, inside Postgres' 63-character limit.
 */
export function sqlRunTag(runId: string): string {
  return `bf-sql:${runId}`;
}

/** Postgres "query_canceled" — what a cancelled statement fails with. */
const PG_QUERY_CANCELED = '57014';

/** Postgres "insufficient_privilege" — SET LOCAL ROLE raises this when the
 *  connecting db user was never granted membership in the target role. */
const PG_INSUFFICIENT_PRIVILEGE = '42501';

/**
 * How an API-key call must run against the project database.
 *
 * A dashboard editor (a team member, proven by JWT) runs as the owner — that is
 * the SQL editor, and it is meant to see everything. A call authenticated by an
 * API key does not: it runs under the key's database role so that row-level
 * security applies. `anon` has SELECT only, so the public key can read what
 * policy allows and write nothing; `authenticated` carries the user's claims;
 * `service_role` is the secret server key and bypasses RLS by design.
 */
export interface SqlRlsContext {
  role: 'anon' | 'authenticated' | 'service_role';
  jwtClaims?: Record<string, unknown>;
}

/** Whether every executed statement is queued for semantic indexing; on unless switched off. */
const publicKeysBlocked = () => (process.env.SQL_PUBLIC_KEYS_BLOCKED ?? 'off').toLowerCase() === 'on';
const SQL_QUERY_EMBEDDING = aiEnabled() && (process.env.SQL_QUERY_EMBEDDING ?? 'on').toLowerCase() !== 'off';

/** Rows returned per result set when a statement cannot be paged. */
const MAX_UNPAGED_ROWS = 1000;
const MAX_NOTICES = 200;
/** Upper bound of a "run statements separately" script (#325). */
const MAX_SEPARATE_STATEMENTS = 500;

interface SeparateStatementResult {
  index: number;
  statement: string;
  ok: boolean;
  rowCount: number | null;
  fields?: { name: string; dataTypeId: number }[];
  rows?: Record<string, unknown>[];
  capped?: boolean;
  error?: string;
  /** Not sent to the database: the SQL guard refuses it (#24); `error` says why. */
  skipped?: true;
  line?: number;
  duration: number;
}

/** The first line of a statement, short enough for a result list. */
function previewStatement(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 160 ? `${one.slice(0, 159)}…` : one;
}

/** The guard's refusal as the caller reads it, with the next step where there is one. */
function forbiddenMessage(pattern: string, role: SqlCallerRole): string {
  if (role !== 'owner' && role !== 'service_role') {
    return `Forbidden SQL operation: ${pattern}. Schema and policy changes need the service key and must be made from your server, not over the anon key.`;
  }
  const hint = forbiddenOperationHint(pattern);
  return `Forbidden SQL operation: ${pattern}${hint ? `. ${hint}` : ''}`;
}

/** 1-based line of a character offset in the script. */
function lineOf(script: string, offset: number): number {
  return script.slice(0, offset).split('\n').length;
}
/** What a paged SELECT is wrapped in; an error position counts from the start of it. */
const PAGED_PREFIX = 'SELECT * FROM (';

export interface SqlNotice {
  severity: string;
  message: string;
  detail?: string;
  hint?: string;
}

/**
 * Where in the caller's SQL Postgres found the problem. `position` is a
 * 1-based character offset into the text it was sent; `shift` removes any
 * wrapper this service added in front of the caller's statement. Returns only
 * what the driver gave, so a failure with no position (a constraint, say) has
 * no line either.
 */
export function sqlErrorDetails(
  err: { code?: string; message?: string; position?: string | number; detail?: string; hint?: string; where?: string; routine?: string },
  query: string,
  shift = 0,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (err.code) out.code = err.code;
  if (err.detail) out.detail = err.detail;
  // A step that fixes the common migration errors beats Postgres' generic "add a cast".
  const hint = migrationErrorHint(err) ?? err.hint;
  if (hint) out.hint = hint;
  if (err.where) out.where = err.where;
  const raw = err.position !== undefined ? Number(err.position) : NaN;
  const pos = raw - shift;
  if (Number.isFinite(pos) && pos >= 1 && pos <= query.length + 1) {
    const before = query.slice(0, pos - 1);
    const lines = before.split('\n');
    out.position = pos;
    out.line = lines.length;
    out.column = lines[lines.length - 1].length + 1;
  }
  return out;
}

@Injectable()
export class SqlService implements OnModuleDestroy {
  private readonly logger = new Logger(SqlService.name);

  /**
   * One connection pool per project, reused across queries (previously a new
   * Pool was opened and closed on every execute — which defeated pooling and
   * risked connection exhaustion under load). Keyed by projectId; if the
   * project's connection params change (e.g. password reset), the stale pool is
   * closed and replaced.
   */
  private readonly pools = new Map<string, { pool: Pool; hash: string; lastUsedAt: number }>();

  /**
   * A pool that has not run a query for this long is closed and forgotten.
   * `pg` already drops idle connections after 30 s, so this is about the
   * objects themselves: a deactivated project, or one nobody queries from the
   * dashboard any more, should not keep a pool around for the life of the
   * process.
   */
  private static readonly POOL_IDLE_MS = 10 * 60_000;
  /** Run before a keyed connection goes back to the shared pool (see runWithRls). */
  static readonly SESSION_RESET_SQL =
    'SET SESSION AUTHORIZATION DEFAULT; RESET ALL; DISCARD TEMP; SELECT pg_advisory_unlock_all()';
  private evictTimer?: NodeJS.Timeout;

  /** Which of `names` are installed in the project database (pg_extension). */
  private async installedExtensions(
    project: { id: string; dbHost: string; dbPort: number; dbUser: string; dbPassword: string; dbName: string },
    names: string[],
  ): Promise<Set<string>> {
    const res = await this.getPool(project).query<{ extname: string }>(
      'SELECT extname FROM pg_extension WHERE extname = ANY($1::text[])',
      [Array.from(new Set(names))],
    );
    return new Set(res.rows.map((r) => r.extname));
  }

  private getPool(project: {
    id: string;
    dbHost: string;
    dbPort: number;
    dbUser: string;
    dbPassword: string;
    dbName: string;
  }): Pool {
    const hash = createHash('sha1')
      .update(
        `${project.dbHost}:${project.dbPort}:${project.dbUser}:${project.dbPassword}:${project.dbName}`,
      )
      .digest('hex');
    const existing = this.pools.get(project.id);
    if (existing && existing.hash === hash) {
      existing.lastUsedAt = Date.now();
      return existing.pool;
    }
    if (existing) {
      // Connection params changed — drop the stale pool.
      existing.pool.end().catch(() => undefined);
      this.pools.delete(project.id);
    }
    this.ensureEviction();
    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      statement_timeout: 30_000,
      max: 5,
      idleTimeoutMillis: 30_000,
      allowExitOnIdle: true,
    });
    pool.on('error', (e) => {
      this.logger.warn(`Project DB pool error (${project.id}): ${e.message}`);
      this.pools.delete(project.id);
      pool.end().catch(() => undefined);
    });
    this.pools.set(project.id, { pool, hash, lastUsedAt: Date.now() });
    return pool;
  }

  /** Started with the first pool; never keeps the process alive on its own. */
  private ensureEviction(): void {
    if (this.evictTimer) return;
    this.evictTimer = setInterval(() => this.evictIdlePools(), 60_000);
    this.evictTimer.unref?.();
  }

  private evictIdlePools(): void {
    const cutoff = Date.now() - SqlService.POOL_IDLE_MS;
    for (const [projectId, entry] of this.pools) {
      if (entry.lastUsedAt > cutoff) continue;
      this.pools.delete(projectId);
      entry.pool.end().catch(() => undefined);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.evictTimer) clearInterval(this.evictTimer);
    await Promise.all(
      [...this.pools.values()].map(({ pool }) => pool.end().catch(() => undefined)),
    );
    this.pools.clear();
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly activity: ProjectActivityService,
    private readonly embeddingService: EmbeddingService,
    private readonly projectsService: ProjectsService,
    @Optional() private readonly realtimeData?: RealtimeDataService,
  ) {}

  async execute(
    projectId: string,
    query: string,
    userId?: string,
    opts?: {
      page?: number;
      limit?: number;
      countTotal?: boolean;
      /** Values for `$1 … $n`; see `ExecuteSqlDto.params` for why they travel apart. */
      params?: unknown[];
      /**
       * Present when the caller authenticated with an API key rather than a
       * dashboard login. The statement then runs under this database role, so
       * RLS applies. Absent for a dashboard team member, who keeps owner access
       * (the SQL editor) exactly as before.
       */
      rls?: SqlRlsContext;
      /**
       * Read-only SQL (the MCP `sql:read` scope): one read statement, sent over
       * the extended protocol (which carries one statement only), inside a
       * READ ONLY transaction that is rolled back. Owner access only.
       */
      readOnly?: boolean;
      /** Each statement on its own, continuing past errors (#325); see ExecuteSqlDto. */
      separateStatements?: boolean;
      /** Client-made id that lets the dashboard cancel this run (#41); owner access only. */
      runId?: string;
      /** Values without the driver's losses (see common/pg/exact-values.ts). */
      exactValues?: boolean;
    },
  ) {
    // Containment switch (security report 2026-12-02): when SQL_PUBLIC_KEYS_BLOCKED=on a
    // browser-shippable key (anon / authenticated) may not use this endpoint at all.
    // Refused before the statement is read or a connection is taken. Off by default.
    if (opts?.rls && opts.rls.role !== 'service_role' && publicKeysBlocked()) {
      throw new ForbiddenException(
        'Public API keys cannot run raw SQL. Use the REST API (/rest/v1) or a server-side secret key.',
      );
    }
    const project = await this.prisma.project.findFirst({
      // A sleeping project is still there. The dashboard's SQL editor may use
      // it while it sleeps (a keyed request wakes it before reaching here);
      // waking is the customer's explicit choice, never a side effect.
      where: { id: projectId, status: { in: ['ACTIVE', 'PAUSED'] } },
    });

    if (!project) {
      throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    }

    // A project that turned its Data API off closes raw SQL to API keys too, the
    // same 403 the REST API (DataApiGuard) and realtime answer (#315): otherwise
    // a public anon key could still SELECT through this endpoint after the owner
    // believed the data surface was shut. A dashboard team member (JWT, no rls)
    // keeps the SQL editor regardless, since they administer the project.
    if (opts?.rls && project.dataApiEnabled === false) {
      throw new ForbiddenException(coded('DATA_API_DISABLED', DATA_API_DISABLED));
    }

    if (userId) {
      const membership = await this.prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId: project.teamId, userId } },
      });
      if (!membership) {
        throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
      }
    }

    // A migration written for another host starts with CREATE EXTENSION IF NOT
    // EXISTS for an extension this project already has (#295). That statement
    // would change nothing, so it is skipped with a notice; one for an extension
    // that is not on yet is refused with the way to turn it on. Every other
    // CREATE EXTENSION still meets the guard below unchanged.
    const callerRole: SqlCallerRole = opts?.rls ? opts.rls.role : 'owner';
    // Only a dashboard run can be cancelled by id; an API-key call never tags its connection.
    const runId = opts?.rls ? undefined : opts?.runId;
    const leadNotices: SqlNotice[] = [];
    if ((callerRole === 'owner' || callerRole === 'service_role') && opts?.readOnly !== true) {
      const found = createExtensionIfNotExistsStatements(query);
      if (found.length) {
        const installed = await this.installedExtensions(project, found.map((f) => f.name));
        const missing = found.find((f) => !installed.has(f.name));
        if (missing) throw new BadRequestException(coded('SQL_EXTENSION_NOT_ENABLED', extensionNotEnabledMessage(missing.name), { extension: missing.name }));
        query = blankStatements(query, found);
        for (const name of new Set(found.map((f) => f.name))) leadNotices.push(extensionAlreadyEnabledNotice(name));
        if (!query.trim()) {
          return {
            rows: [],
            fields: [],
            rowCount: null,
            duration: 0,
            page: 1,
            limit: MAX_UNPAGED_ROWS,
            paginated: false,
            capped: false,
            total: null,
            totalIsApprox: false,
            resultSets: [],
            notices: leadNotices,
          };
        }
      }
    }

    // "Run statements separately" is the dashboard editor's mode only, refused before the
    // guard reads anything: it is the one path that may skip a refused statement (#24).
    const separate = opts?.separateStatements === true;
    if (separate && (opts?.rls || opts?.readOnly === true || opts?.params?.length)) {
      throw new BadRequestException(
        'Running statements separately is only for the dashboard SQL editor, without parameters or read-only mode.',
      );
    }

    // A dashboard team member is the owner in the SQL editor and keeps DDL; a
    // key-authed caller is only as privileged as the role it runs under.
    // A separate run is guarded statement by statement in executeSeparately (same guard).
    if (!separate) this.validateQuery(query, callerRole);
    const readOnly = opts?.readOnly === true;
    if (readOnly) {
      if (opts?.rls) throw new BadRequestException(coded('SQL_READ_ONLY_OWNER', 'Read-only SQL runs with owner access only.'));
      const notRead = findNonReadStatement(query);
      if (notRead) {
        throw new BadRequestException(
          coded('SQL_READ_ONLY_STATEMENT', `Read-only SQL accepts one SELECT, WITH, VALUES, TABLE or EXPLAIN statement (found ${notRead}).`, { found: notRead, kind: nonReadKind(notRead) }),
        );
      }
    }

    // Bound values are never part of the statement, so `validateQuery` never
    // sees them — which is the point rather than a gap. The guard scans the SQL
    // that will run, literals included, because a literal is where a smuggled
    // COPY would hide; the cost was that an ordinary value written into the SQL
    // ("page load", "grant access") was refused as the operation it names.
    // Sent apart, a value cannot be read as an operation and cannot become
    // syntax. Every character of the statement is still scanned.
    const values = opts?.params?.length ? opts.params : undefined;

    if (separate) {
      return this.executeSeparately(project, projectId, query, userId, leadNotices, runId, opts?.exactValues);
    }

    const trimmed = query.replace(/--[^\r\n]*/g, '').trim();
    const leading = trimmed.toUpperCase();
    // A WITH that writes (INSERT/UPDATE/DELETE/MERGE in a CTE) must run once: the
    // pager re-runs the statement for every page, which would repeat the write.
    const writesInCte = leading.startsWith('WITH') && /\b(INSERT|UPDATE|DELETE|MERGE)\b/.test(leading);
    const isSelectShape = (leading.startsWith('SELECT') || leading.startsWith('WITH')) && !writesInCte;
    const page = Math.max(1, opts?.page ?? 1);
    const limit = Math.min(Math.max(1, opts?.limit ?? 100), 1000);
    const offset = (page - 1) * limit;
    const stripped = query.replace(/;\s*$/, '');
    // Pagination wraps the query in a subselect, which only works for a single
    // SELECT. A multi-statement script (e.g. "CREATE TEMP ...; SELECT ...;")
    // must run as-is — we then surface the last result that returns rows.
    const multi = this.isMultiStatement(query);

    // The extended protocol carries one statement, so a parameterised script
    // cannot go out in one round trip. Said in a sentence here rather than left
    // to the driver, whose "cannot insert multiple commands into a prepared
    // statement" reads like a syntax error in the caller's own SQL.
    if (values && multi) {
      throw new BadRequestException(
        coded('SQL_PARAMETERS_SINGLE_STATEMENT', 'Parameters can only be used with a single statement. Send one statement per call.'),
      );
    }
    // Postgres binds at most 65535 parameters per statement; past that the
    // driver raises a protocol error with no advice in it.
    if (values && values.length > 65535) {
      throw new BadRequestException(
        coded('SQL_TOO_MANY_PARAMETERS', `Too many parameters (${values.length}); Postgres binds at most 65535 per statement. Send the rows in batches.`, { count: values.length }),
      );
    }

    const canPaginate = isSelectShape && !multi;
    let runQuery: string;
    let total: number | null = null;
    let totalIsApprox = false;
    if (canPaginate) {
      runQuery = `SELECT * FROM (${stripped}) AS _bf_paged LIMIT ${limit} OFFSET ${offset}`;
    } else {
      runQuery = query;
    }

    // A view the script creates runs as its reader unless it says otherwise (#576): the
    // statement goes out with security_invoker = true written in. Not on a server older
    // than Postgres 15, which has no such option (the warning below still names the view).
    const invokerRewrite: InvokerRewrite | null = readOnly || canPaginate ? null : withSecurityInvoker(query);
    let invokerApplied = false;

    const startTime = Date.now();
    const notices: SqlNotice[] = [...leadNotices];
    const countSql =
      canPaginate && opts?.countTotal
        ? `SELECT COUNT(*)::int AS total FROM (SELECT 1 FROM (${stripped}) AS _bf_paged_count LIMIT 10001) sub`
        : null;

    try {
      // A dashboard editor runs as owner; an API-key caller runs under its DB
      // role so RLS applies. runWithRole owns the connection either way.
      // `queryMode` is in pg 8.18 but not in @types/pg.
      // Result rows come back as arrays: pg builds an object row by column name,
      // so two columns of one name would collapse into one (see objectRows).
      const send = (client: import('pg').PoolClient, text: string, asArrays = false) => {
        const config = {
          text,
          values,
          ...(asArrays ? { rowMode: 'array' } : {}),
          ...(opts?.exactValues ? { types: exactValueTypes } : {}),
        };
        return readOnly
          ? client.query({ ...config, queryMode: 'extended' } as import('pg').QueryConfig)
          : client.query(config as import('pg').QueryConfig);
      };
      // #534: the anon key may not reach a SECURITY DEFINER function here that the REST rpc
      // route would refuse it (see sql-definer-guard.ts). Names are read before the connection.
      const definerNames = callerRole === 'anon' ? referencedNames(query) : null;
      const { rawResult, countRaw, duration } = await this.runWithRole(
        project,
        projectId,
        opts?.rls,
        async (client) => {
          if (definerNames?.length) await this.refuseAnonDefinerCall(client, projectId, definerNames);
          if (invokerRewrite?.views.length && (await this.supportsSecurityInvoker(client, projectId))) {
            runQuery = invokerRewrite.sql;
            invokerApplied = true;
          }
          const t0 = Date.now();
          // RAISE NOTICE / WARNING arrive as asynchronous messages on the
          // connection; collect them for this statement so PL/pgSQL can be
          // debugged from the editor.
          const onNotice = (n: { severity?: string; message?: string; detail?: string; hint?: string }) => {
            if (notices.length < MAX_NOTICES) {
              notices.push({
                severity: n.severity ?? 'NOTICE',
                message: n.message ?? '',
                ...(n.detail ? { detail: n.detail } : {}),
                ...(n.hint ? { hint: n.hint } : {}),
              });
            }
          };
          client.on('notice', onNotice);
          let main: QueryResult | QueryResult[];
          try {
            main = await this.tagged(client, runId, () => send(client, runQuery, true));
          } finally {
            client.removeListener('notice', onNotice);
          }
          const dur = Date.now() - t0;
          if (!opts?.rls && !readOnly) await this.refuseOpenTransaction(client, query);
          let count: QueryResult | null = null;
          if (countSql) {
            try {
              // The count wraps the same statement, so it carries the same
              // placeholders.
              count = (await send(client, countSql)) as QueryResult;
            } catch {
              count = null;
            }
          }
          return { rawResult: main, countRaw: count, duration: dur };
        },
        readOnly,
      );

      // node-postgres returns an array of results for a multi-statement query.
      // Show the last statement that returned rows (the final SELECT); fall back
      // to the last statement so non-SELECT scripts still report success.
      const allResults: QueryResult[] = (
        Array.isArray(rawResult) ? (rawResult as QueryResult[]) : [rawResult as QueryResult]
      ).map((r) => this.objectRows(r));
      // A script that cannot be paged (several statements, a write) still must
      // not ship an unbounded result: cap each result set, and say so.
      let capped = false;
      if (!canPaginate) {
        for (const r of allResults) {
          if (r.rows && r.rows.length > MAX_UNPAGED_ROWS) {
            r.rows = r.rows.slice(0, MAX_UNPAGED_ROWS);
            capped = true;
          }
        }
      }
      // Each statement in a multi-statement script gets its own result set so
      // the UI can show every query's output, not just the last one.
      const resultSets = allResults.map((r) => ({
        fields: r.fields?.map((f) => ({ name: f.name, dataTypeId: f.dataTypeID })),
        rows: r.rows,
        rowCount: r.rowCount,
      }));
      // Primary result (used for the toolbar/pagination of single queries): the
      // last statement that returned rows, falling back to the last statement.
      const result: QueryResult =
        allResults.slice().reverse().find((r) => r.fields?.length) ??
        allResults[allResults.length - 1];

      if (countRaw) {
        const raw = Number(countRaw.rows[0]?.total ?? 0);
        totalIsApprox = raw > 10000;
        total = totalIsApprox ? 10000 : raw;
      }

      const auditLog = await this.prisma.sqlAuditLog.create({
        data: {
          projectId,
          userId: userId || (opts?.rls ? `sdk:${opts.rls.role}` : 'sdk'),
          query,
          rowCount: result.rowCount,
          duration,
        },
        select: { id: true },
      });

      // Asynchronously index the query for semantic search — fire and forget.
      // Only index non-trivial queries (>20 chars) to avoid noise. One job
      // per statement is a lot of queue traffic for a feature few use, so an
      // operator can switch it off (SQL_QUERY_EMBEDDING=off) without losing
      // anything else.
      if (SQL_QUERY_EMBEDDING && query.trim().length > 20) {
        const normalizedQuery = query
          .replace(/\/\*[\s\S]*?\*\//g, ' ')
          .replace(/--[^\r\n]*/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 1000);

        this.embeddingService.enqueueJob(
          [{
            entityType: 'sql_audit_log',
            entityId: auditLog.id,
            content: normalizedQuery,
            projectId,
            teamId: project.teamId,
            extraMeta: { rowCount: result.rowCount ?? null, duration },
          }],
          10, // low priority
          2000, // 2s delay — let the audit log settle first
        );
      }

      // Log every successful SQL execution. The Project logs page lives or
      // dies by this — previously only failures showed up, which made the
      // feed look misleadingly empty during normal heavy SQL usage.
      // Quoted values are replaced, so data a statement writes is not kept in the log (#27).
      const qPreview = query.replace(/'(?:[^']|'')*'/g, "'…'").replace(/\s+/g, ' ').trim().slice(0, 240);
      // A script reports every statement's rows, not only the last one's (#27).
      const statementCount = allResults.length;
      const rowsTotal = allResults.reduce((n, r) => n + (typeof r.rowCount === 'number' ? r.rowCount : 0), 0);
      const rowsLabel = `${rowsTotal.toLocaleString('en-US')} ${rowsTotal === 1 ? 'row' : 'rows'}`;
      await this.activity.append(projectId, {
        userId: userId || undefined,
        // Anything but a single plain read may have changed rows or schema: say
        // so, so the Data editor in other tabs reloads (#149).
        kind: readOnly || !findNonReadStatement(query) ? ProjectActivityKind.SQL_EXECUTED : ProjectActivityKind.SQL_CHANGED,
        title:
          statementCount > 1
            ? `SQL executed (${statementCount} statements, ${rowsLabel}, ${duration}ms)`
            : result.rowCount != null
              ? `SQL executed (${result.rowCount} ${result.rowCount === 1 ? 'row' : 'rows'}, ${duration}ms)`
              : `SQL executed (${duration}ms)`,
        detail: `${qPreview}${query.length > 240 ? '…' : ''}`,
        metadata: { rowCount: result.rowCount ?? null, statements: statementCount, rowsTotal, duration },
      });

      // A view that now runs as its reader says so (#576); one that still runs with its
      // owner's rights (security_invoker = false, or an older server) bypasses its tables'
      // RLS (#296): say that too.
      if (!readOnly) {
        if (invokerApplied && invokerRewrite) {
          for (const view of invokerRewrite.views) {
            if (notices.length < MAX_NOTICES) notices.push(viewInvokerAppliedNotice(view));
          }
        }
        for (const view of viewsWithoutSecurityInvoker(invokerApplied ? runQuery : query)) {
          if (notices.length < MAX_NOTICES) notices.push(viewSecurityNotice(view));
        }
      }
      if (!readOnly && !multi) this.publishWrittenRows(projectId, query, result);

      return {
        rows: result.rows,
        fields: result.fields?.map((f) => ({
          name: f.name,
          dataTypeId: f.dataTypeID,
        })),
        rowCount: result.rowCount,
        duration,
        page,
        limit,
        paginated: canPaginate,
        capped,
        total,
        totalIsApprox,
        resultSets,
        notices,
      };
    } catch (err: any) {
      const duration = Date.now() - startTime;
      const refused = err instanceof ForbiddenException;

      await this.prisma.sqlAuditLog.create({
        data: {
          projectId,
          userId: userId || (opts?.rls ? `sdk:${opts.rls.role}` : 'sdk'),
          query,
          error: err.message,
          duration,
        },
      });

      // Quoted values are replaced, so data a statement writes is not kept in the log (#27).
      const qPreview = query.replace(/'(?:[^']|'')*'/g, "'…'").replace(/\s+/g, ' ').trim().slice(0, 240);
      await this.activity.append(projectId, {
        userId: userId || undefined,
        kind: ProjectActivityKind.SQL_FAILED,
        title: 'SQL execution failed',
        detail: `${qPreview}${query.length > 240 ? '…' : ''} — ${err.message}`,
      });

      // A refusal of this service (#534) is not an SQL error and keeps its 403.
      if (refused) throw err;
      if (runId && err?.code === PG_QUERY_CANCELED) {
        throw new BadRequestException(coded('SQL_CANCELLED', 'Query cancelled.', { cancelled: true }));
      }
      // An error position counts in the statement sent; give it in the caller's own text.
      const posErr =
        invokerApplied && invokerRewrite && err?.position !== undefined && Number.isFinite(Number(err.position))
          ? { ...err, message: err.message, position: originalPosition(Number(err.position), invokerRewrite.insertions) }
          : err;
      throw new BadRequestException(
        coded('SQL_ERROR', `SQL error: ${err.message}`, {
          ...sqlErrorDetails(posErr, query, canPaginate ? PAGED_PREFIX.length : 0),
          reason: err.message,
        }),
      );
    }
  }

  /**
   * "Run statements separately" (#325): every statement of the script runs on its own,
   * in order, on one owner connection, and commits by itself; a failing statement is
   * reported and the next one still runs. The answer has one entry per statement. A
   * transaction the script opened and did not close is rolled back at the end, so the
   * pooled connection goes back clean.
   */
  private async executeSeparately(
    project: { id: string; teamId: string; dbHost: string; dbPort: number; dbUser: string; dbPassword: string; dbName: string },
    projectId: string,
    query: string,
    userId?: string,
    leadNotices: SqlNotice[] = [],
    runId?: string,
    exactValues = false,
  ) {
    const plan = planSeparateRun(query);
    const statements = plan.entries.map((e) => e.statement);
    if (statements.length === 0) throw new BadRequestException(coded('SQL_SCRIPT_EMPTY', 'The script has no statements to run.'));
    if (statements.length > MAX_SEPARATE_STATEMENTS) {
      throw new BadRequestException(
        coded('SQL_TOO_MANY_STATEMENTS', `At most ${MAX_SEPARATE_STATEMENTS} statements can be run separately in one go. Split the script into smaller parts.`, { max: MAX_SEPARATE_STATEMENTS }),
      );
    }
    if (plan.refuseScript) this.refuseForbidden(plan.refuseScript, 'owner');
    const skippedResult = (i: number, pattern: string): SeparateStatementResult => ({
      index: i + 1,
      statement: previewStatement(statements[i].text),
      ok: false,
      skipped: true,
      rowCount: null,
      error: forbiddenMessage(pattern, 'owner'),
      line: lineOf(query, statements[i].start),
      duration: 0,
    });
    const notices: SqlNotice[] = [...leadNotices];
    const t0 = Date.now();
    const runSkipped = (): SeparateStatementResult[] => plan.entries.map((e, i) => skippedResult(i, e.skipped as string));
    // Nothing left to send: no connection is opened.
    const results = plan.entries.every((e) => e.skipped) ? runSkipped() : await this.runWithRole(project, projectId, undefined, async (client) => {
      const onNotice = (n: { severity?: string; message?: string; detail?: string; hint?: string }) => {
        if (notices.length < MAX_NOTICES) {
          notices.push({
            severity: n.severity ?? 'NOTICE',
            message: n.message ?? '',
            ...(n.detail ? { detail: n.detail } : {}),
            ...(n.hint ? { hint: n.hint } : {}),
          });
        }
      };
      client.on('notice', onNotice);
      const out: SeparateStatementResult[] = [];
      let cancelled = false;
      try {
        if (runId) await client.query(`SELECT set_config('application_name', $1, false)`, [sqlRunTag(runId)]);
        // Views run as their readers here too (#576); see execute.
        const rewrites = statements.map((st, i) => (plan.entries[i].skipped ? null : withSecurityInvoker(st.text)));
        const invoker =
          rewrites.some((r) => r?.views.length) && (await this.supportsSecurityInvoker(client, projectId));
        for (let i = 0; i < statements.length; i++) {
          const refused = plan.entries[i].skipped;
          if (refused) {
            out.push(skippedResult(i, refused));
            continue;
          }
          if (cancelled) {
            out.push({
              index: i + 1,
              statement: previewStatement(statements[i].text),
              ok: false,
              rowCount: null,
              error: 'Not run: the script was cancelled.',
              line: lineOf(query, statements[i].start),
              duration: 0,
            });
            continue;
          }
          const st = statements[i];
          const rewrite = invoker ? rewrites[i] : null;
          const text = rewrite?.views.length ? rewrite.sql : st.text;
          const started = Date.now();
          try {
            const r = this.objectRows(
              (await client.query({
                text,
                rowMode: 'array',
                ...(exactValues ? { types: exactValueTypes } : {}),
              } as import('pg').QueryConfig)) as QueryResult,
            );
            for (const view of rewrite?.views ?? []) {
              if (notices.length < MAX_NOTICES) notices.push(viewInvokerAppliedNotice(view));
            }
            for (const view of viewsWithoutSecurityInvoker(text)) {
              if (notices.length < MAX_NOTICES) notices.push(viewSecurityNotice(view));
            }
            const rows = r.rows ?? [];
            out.push({
              index: i + 1,
              statement: previewStatement(st.text),
              ok: true,
              rowCount: r.rowCount ?? null,
              fields: r.fields?.map((f) => ({ name: f.name, dataTypeId: f.dataTypeID })),
              rows: rows.slice(0, MAX_UNPAGED_ROWS),
              capped: rows.length > MAX_UNPAGED_ROWS,
              duration: Date.now() - started,
            });
          } catch (err: any) {
            // A cancel stops the script: the statements after it are reported, not run.
            if (runId && err?.code === PG_QUERY_CANCELED) cancelled = true;
            const hint = migrationErrorHint(err);
            out.push({
              index: i + 1,
              statement: previewStatement(st.text),
              ok: false,
              rowCount: null,
              error: `${err?.message ?? err}${hint ? ` ${hint}` : ''}`,
              line: lineOf(query, st.start),
              duration: Date.now() - started,
            });
          }
        }
      } finally {
        client.removeListener('notice', onNotice);
      }
      // A BEGIN with no COMMIT, or one a failed statement aborted: runWithRole rolls it back,
      // and the statements above that report success inside it kept nothing.
      await this.refuseOpenTransaction(client, query).catch(() => {
        notices.push({
          severity: 'WARNING',
          message: 'The script left a transaction open, so the statements after its BEGIN were rolled back. End it with COMMIT to keep them.',
        });
      });
      return out;
    });
    const duration = Date.now() - t0;
    const skipped = results.filter((r) => r.skipped).length;
    const failed = results.filter((r) => !r.ok && !r.skipped).length;
    const succeeded = results.length - failed - skipped;
    const skippedNote = skipped ? `, ${skipped} skipped by the SQL guard` : '';

    await this.prisma.sqlAuditLog.create({
      data: {
        projectId,
        userId: userId || 'sdk',
        query,
        rowCount: results.reduce((n, r) => n + (r.rowCount ?? 0), 0),
        duration,
        ...(failed || skipped ? { error: `${failed} of ${results.length} statements failed${skippedNote}` } : {}),
      },
    });
    const qPreview = query.replace(/'(?:[^']|'')*'/g, "'…'").replace(/\s+/g, ' ').trim().slice(0, 240);
    await this.activity.append(projectId, {
      userId: userId || undefined,
      kind: succeeded === 0 ? ProjectActivityKind.SQL_FAILED : ProjectActivityKind.SQL_CHANGED,
      title: `SQL executed separately (${succeeded} of ${results.length} statements succeeded${skippedNote}, ${duration}ms)`,
      detail: `${qPreview}${query.length > 240 ? '…' : ''}`,
      metadata: { statements: results.length, failed, skipped, duration },
    });

    const last = results.slice().reverse().find((r) => r.ok && r.fields?.length) ?? null;
    return {
      rows: last?.rows ?? [],
      fields: last?.fields ?? [],
      rowCount: last?.rowCount ?? null,
      duration,
      page: 1,
      limit: MAX_UNPAGED_ROWS,
      paginated: false,
      capped: results.some((r) => r.capped),
      total: null,
      totalIsApprox: false,
      resultSets: results
        .filter((r) => r.ok)
        .map((r) => ({ fields: r.fields, rows: r.rows, rowCount: r.rowCount })),
      notices,
      mode: 'separate' as const,
      statements: results.map(({ rows: _rows, fields: _fields, ...rest }) => rest),
      succeeded,
      failed,
      skipped,
    };
  }

  /**
   * Dry run of migration scripts (#330): every script, in order, inside ONE transaction
   * on an owner connection that is always rolled back, so a later script sees what an
   * earlier one created and nothing is kept. The same guard as `execute` applies to each
   * script, and a script that opens or ends a transaction itself is refused before
   * anything runs (its COMMIT would make the dry run write). Stops at the first failing
   * script; the ones after it are reported as not run. Dashboard team members only.
   */
  async dryRunScripts(
    projectId: string,
    scripts: { name: string; sql: string }[],
    userId: string,
  ): Promise<{
    ok: boolean;
    results: { name: string; ok: boolean; skipped?: boolean; error?: string; duration?: number; notices?: SqlNotice[] }[];
  }> {
    const project = await this.prisma.project.findFirst({ where: { id: projectId, status: 'ACTIVE' } });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!membership) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    // Checked up front, for every script, before a connection is opened.
    const prepared: { name: string; sql: string; notices: SqlNotice[] }[] = [];
    for (const script of scripts) {
      let sql = script.sql;
      const notices: SqlNotice[] = [];
      const tx = findTransactionControl(sql);
      if (tx) {
        throw new BadRequestException(
          coded('SQL_FILE_TRANSACTION', `${script.name}: remove the ${tx} statement. Each file runs in its own transaction already; a file that opens or ends one cannot be dry-run.`, {
            file: script.name,
            statement: tx,
          }),
        );
      }
      const found = createExtensionIfNotExistsStatements(sql);
      if (found.length) {
        const installed = await this.installedExtensions(project, found.map((f) => f.name));
        const missing = found.find((f) => !installed.has(f.name));
        if (missing) throw new BadRequestException(`${script.name}: ${extensionNotEnabledMessage(missing.name)}`);
        sql = blankStatements(sql, found);
        for (const name of new Set(found.map((f) => f.name))) notices.push(extensionAlreadyEnabledNotice(name));
      }
      try {
        this.validateQuery(sql, 'owner');
      } catch (err: any) {
        throw new BadRequestException(coded('SQL_FILE_ERROR', `${script.name}: ${err?.message ?? err}`, { file: script.name, reason: String(err?.message ?? err) }));
      }
      prepared.push({ name: script.name, sql, notices });
    }

    const results: { name: string; ok: boolean; skipped?: boolean; error?: string; duration?: number; notices?: SqlNotice[] }[] = [];
    const client = await this.getPool(project).connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL statement_timeout = '120s'`);
      // The dry run's transaction id. If anything ends the transaction (a COMMIT the
      // checks above missed), the next statement runs in a new one without this id.
      const xidOf = async () =>
        (await client.query('SELECT txid_current_if_assigned()::text AS x')).rows[0]?.x ?? null;
      const xid = (await client.query('SELECT txid_current()::text AS x')).rows[0]?.x ?? null;
      let failed = false;
      for (const script of prepared) {
        if (failed) {
          results.push({ name: script.name, ok: false, skipped: true });
          continue;
        }
        const t0 = Date.now();
        try {
          // One statement per round trip over the extended protocol, which refuses a
          // string holding more than one command: a statement the splitter failed to
          // separate errors out instead of running unseen.
          for (const st of splitStatements(script.sql)) {
            if (!st.text.trim()) continue;
            const tx = findTransactionControl(st.text);
            if (tx) throw new Error(`remove the ${tx} statement; a dry run cannot end its transaction.`);
            await client.query({ text: st.text, queryMode: 'extended' } as import('pg').QueryConfig);
            if (xid === null || (await xidOf()) !== xid) {
              broken = true;
              this.logger.error(`dry run transaction ended inside ${script.name} (project ${projectId})`);
              throw new Error('the dry run transaction ended inside this script; the dry run was stopped.');
            }
          }
          results.push({ name: script.name, ok: true, duration: Date.now() - t0, notices: script.notices });
        } catch (err: any) {
          failed = true;
          const hint = migrationErrorHint(err);
          results.push({
            name: script.name,
            ok: false,
            duration: Date.now() - t0,
            error: `${err?.message ?? err}${hint ? ` ${hint}` : ''}`,
          });
        }
      }
    } finally {
      // Always rolled back; a connection that cannot be put back clean is destroyed.
      try {
        await client.query('ROLLBACK');
        await client.query('SET SESSION AUTHORIZATION DEFAULT; RESET ALL');
      } catch {
        broken = true;
      }
      client.release(broken);
    }
    return { ok: results.every((r) => r.ok), results };
  }

  /**
   * A script that opened a transaction and never closed it has saved nothing: its
   * connection is rolled back before anyone else uses it. Reported as an error, because
   * "success" would tell the caller that the changes are there.
   */
  private async refuseOpenTransaction(client: import('pg').PoolClient, query: string): Promise<void> {
    if (!findTransactionControl(query)) return;
    // Outside a transaction block both are the start of this very statement.
    const { rows } = await client.query<{ open: boolean }>('SELECT now() <> statement_timestamp() AS open');
    if (rows[0]?.open !== true) return;
    throw new Error(
      'the script opened a transaction and did not end it, so its changes were rolled back. Add COMMIT at the end to keep them, or ROLLBACK to discard them.',
    );
  }

  /** Postgres 15 or later (views take security_invoker), remembered per project once seen. */
  private readonly invokerSupport = new Map<string, boolean>();

  private async supportsSecurityInvoker(client: import('pg').PoolClient, projectId: string): Promise<boolean> {
    const known = this.invokerSupport.get(projectId);
    if (known !== undefined) return known;
    try {
      const r = await client.query(`SELECT current_setting('server_version_num', true) AS v`);
      const v = Number(r?.rows?.[0]?.v);
      if (!Number.isFinite(v) || v <= 0) return false;
      const ok = v >= SECURITY_INVOKER_MIN_VERSION;
      // Only a yes is kept: an older server may be upgraded while this process runs.
      if (ok) this.invokerSupport.set(projectId, true);
      return ok;
    } catch {
      return false;
    }
  }

  /**
   * Run `fn` with the connection tagged as this dashboard run (#41), and put the
   * name back afterwards so the pooled connection carries no stale tag. With no
   * runId nothing is sent: the statement goes out exactly as before.
   */
  private async tagged<T>(
    client: import('pg').PoolClient,
    runId: string | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (!runId) return fn();
    await client.query(`SELECT set_config('application_name', $1, false)`, [sqlRunTag(runId)]);
    try {
      return await fn();
    } finally {
      // Fails only inside an aborted transaction, whose ROLLBACK undoes the tag anyway.
      await client.query('RESET application_name').catch(() => undefined);
    }
  }

  /**
   * Cancel a dashboard run that is still going (#41). The run's connection is
   * tagged with its runId, so its backend is found in pg_stat_activity, on this
   * database and under this project's own login only, whichever API replica
   * started it. Postgres itself lets a role cancel only its own backends.
   * `cancelled: false` means nothing was running under that id (it had finished).
   */
  async cancelRun(projectId: string, runId: string, userId: string): Promise<{ cancelled: boolean }> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { in: ['ACTIVE', 'PAUSED'] } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!membership) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const res = await this.getPool(project).query<{ cancelled: boolean }>(
      `SELECT pg_cancel_backend(pid) AS cancelled
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND usename = current_user
          AND application_name = $1
          AND pid <> pg_backend_pid()`,
      [sqlRunTag(runId)],
    );
    return { cancelled: res.rows.some((r) => r.cancelled === true) };
  }

  /**
   * Realtime events for a single INSERT / UPDATE / DELETE that returned its
   * rows (#167). The SDK's builder writes all go through here with
   * `RETURNING *`, so `bf.from('t').insert(...)` broadcasts like a REST write.
   * A statement without RETURNING returns no rows and publishes nothing; a
   * table without a realtime binding is filtered out by `publishChange`, and
   * row-level security is applied per subscriber at delivery.
   */
  private publishWrittenRows(projectId: string, query: string, result: QueryResult): void {
    if (!this.realtimeData || !result?.rows?.length) return;
    const command = (result.command ?? '').toUpperCase();
    if (command !== 'INSERT' && command !== 'UPDATE' && command !== 'DELETE') return;
    const target = writeTargetOf(query);
    if (!target || target.type !== command) return;
    try {
      for (const row of result.rows as Record<string, unknown>[]) {
        this.realtimeData.publishChange(projectId, {
          type: target.type,
          kind: 'table',
          entity: target.table,
          ...(target.type === 'DELETE' ? { old: row, new: null } : { new: row }),
          ...(target.upsert ? { upsert: true } : {}),
        });
      }
    } catch (err: any) {
      // Never let realtime break a write that already committed.
      this.logger.warn(`realtime publish after SQL write failed: ${err?.message}`);
    }
  }

  /**
   * Run `fn` against the project database under the right authority.
   *
   * With no RLS context the caller is a dashboard team member: the statement
   * runs as the database owner, on a pooled connection, with no transaction of
   * ours; the session is put back to how it logged in afterwards.
   *
   * With an RLS context the caller authenticated by API key. The work runs in a
   * transaction that first switches to the key's role and publishes the JWT
   * claims policies read, so RLS governs the statement. Owner access is never
   * the fallback: if the role switch fails because this project predates the
   * grants, the project is bootstrapped once and the transaction retried; a
   * second failure is surfaced, never downgraded to owner.
   */
  private async runWithRole<T>(
    project: {
      id: string;
      dbHost: string;
      dbPort: number;
      dbUser: string;
      dbPassword: string;
      dbName: string;
    },
    projectId: string,
    rls: SqlRlsContext | undefined,
    fn: (client: import('pg').PoolClient) => Promise<T>,
    readOnly = false,
  ): Promise<T> {
    const pool = this.getPool(project);

    if (!rls) {
      const client = await pool.connect();
      let broken = false;
      try {
        if (!readOnly) {
          try {
            return await fn(client);
          } finally {
            // The pool is shared: a transaction the script left open (no COMMIT, or a
            // statement that failed after its BEGIN) would refuse the next caller's
            // statements, or take in their writes and lose them. A SET or a temp table
            // would change what the next caller's statement means. So the connection goes
            // back as it logged in, and one that cannot be put back is destroyed.
            await client.query(`ROLLBACK; ${SqlService.SESSION_RESET_SQL}`).catch(() => {
              broken = true;
            });
          }
        }
        // Postgres refuses every write in this transaction, and it is never
        // committed. A connection whose ROLLBACK failed is destroyed, not reused.
        await client.query('BEGIN READ ONLY');
        try {
          return await fn(client);
        } finally {
          await client.query('ROLLBACK').catch(() => {
            broken = true;
          });
        }
      } finally {
        client.release(broken);
      }
    }

    const attempt = async (): Promise<T> => {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        // The claims are written while the connection is still the owner, and
        // only then is the role dropped. Nothing the platform does after SET
        // LOCAL ROLE needs set_config, so EXECUTE on it can be revoked from
        // anon and authenticated in the database (see sql-guard.ts).
        await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
          rls.jwtClaims ? JSON.stringify(rls.jwtClaims) : '{}',
        ]);
        await client.query(`SELECT set_config('request.jwt.role', $1, true)`, [
          rls.role,
        ]);
        // Single-claim keys for helpers written against request.jwt.claim.<name>
        // (imported schemas); see jwt-claim-settings.ts.
        for (const [key, value] of jwtClaimSettings(rls.role, rls.jwtClaims)) {
          await client.query(`SELECT set_config($1, $2, true)`, [key, value]);
        }
        try {
          await client.query(`SET LOCAL ROLE "${rls.role}"`);
        } catch (roleErr: any) {
          if (roleErr && typeof roleErr === 'object') roleErr.__setRoleFailed = true;
          throw roleErr;
        }
        const out = await fn(client);
        await client.query('COMMIT');
        return out;
      } catch (e) {
        try {
          await client.query('ROLLBACK');
        } catch {
          broken = true;
        }
        throw e;
      } finally {
        // The connection goes back to a pool the dashboard's owner-level SQL
        // editor shares. A session-level setting written during the call (a
        // role, search_path or statement_timeout set through some function the
        // guard missed) would outlive the transaction and apply to the next
        // borrower, so the session is put back to how it logged in. Temp
        // tables go too: `SELECT … INTO TEMP users` (or INTO pg_temp.users)
        // from a public key would otherwise stay on the connection and, since
        // pg_temp is searched first, shadow the real table for every later
        // borrower (N2); session advisory locks are released as well. Not
        // DISCARD ALL: its DEALLOCATE ALL would break node-pg's named
        // statements. A connection that cannot be reset is destroyed, never reused.
        if (!broken) {
          try {
            await client.query(SqlService.SESSION_RESET_SQL);
          } catch {
            broken = true;
          }
        }
        client.release(broken);
      }
    };

    try {
      return await attempt();
    } catch (err: any) {
      // Only a failed SET ROLE means the project is missing the role grants and
      // can be healed. A query-level privilege error (the role is in place but
      // the statement is not allowed — e.g. the anon key attempting a write)
      // must surface as itself, not trigger a bootstrap loop.
      if (!(err?.code === PG_INSUFFICIENT_PRIVILEGE && err.__setRoleFailed)) {
        throw err;
      }
      this.logger.warn(
        `SET ROLE "${rls.role}" denied for project ${projectId}; bootstrapping RLS and retrying once.`,
      );
      await this.projectsService.ensureRlsBootstrap(projectId);
      return await attempt();
    }
  }

  /**
   * Turn array rows into objects keyed by column name. A repeated name gets a
   * suffix (count, count_1, ...) so `select count(*), count(*) filter (...)`
   * keeps both values instead of the second overwriting the first.
   */
  private objectRows(r: QueryResult): QueryResult {
    if (!r.fields?.length) return r;
    const seen = new Set<string>();
    const names = r.fields.map((f) => {
      let name = f.name;
      for (let i = 1; seen.has(name); i++) name = `${f.name}_${i}`;
      seen.add(name);
      return name;
    });
    return {
      ...r,
      fields: r.fields.map((f, i) => ({ ...f, name: names[i] })),
      rows: (r.rows as unknown as unknown[][]).map((row) =>
        Object.fromEntries(names.map((n, i) => [n, row[i]])),
      ),
    };
  }

  /**
   * Best-effort detection of a multi-statement script: strip comments, string
   * literals and dollar-quoted blocks, then look for a semicolon before the end.
   */
  private isMultiStatement(query: string): boolean {
    let s = query
      .replace(/\/\*[\s\S]*?\*\//g, ' ') // block comments
      .replace(/--[^\r\n]*/g, ' '); // line comments
    s = s.replace(/\$([A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, ' '); // dollar-quoted
    s = s.replace(/'(?:[^']|'')*'/g, ' '); // single-quoted strings
    s = s.replace(/"(?:[^"]|"")*"/g, ' '); // quoted identifiers
    s = s.replace(/;\s*$/g, '').trim(); // drop trailing semicolon(s)
    // The regex pass is a heuristic; the lexer is what the guard reads, so a
    // script it splits into several statements is multi-statement here too.
    return s.includes(';') || splitStatements(query).length > 1;
  }

  /**
   * #534: refuse an anon-key statement that names a SECURITY DEFINER function the anon role may
   * execute and the owner did not open to it. Runs on the caller's connection after SET LOCAL ROLE
   * anon, so the privilege check is the anon role's own. ANON_SQL_DEFINER_CHECK=log only logs.
   */
  private async refuseAnonDefinerCall(
    client: import('pg').PoolClient,
    projectId: string,
    names: string[],
  ): Promise<void> {
    const { rows } = await client.query<{ schema: string; name: string }>(ANON_DEFINER_FUNCTIONS_SQL, [names]);
    if (!rows.length) return;
    const message = anonDefinerRefusal(rows);
    if (anonSqlDefinerCheckMode(process.env[ANON_SQL_DEFINER_CHECK_ENV]) === 'log') {
      this.logger.warn(
        `ANON SQL DEFINER: project ${projectId} ran a statement naming ${rows.map((r) => `${r.schema}.${r.name}`).join(', ')} on the anon key — allowed because ${ANON_SQL_DEFINER_CHECK_ENV}=log`,
      );
      return;
    }
    this.logger.warn(
      `Refused anon key of project ${projectId}: SQL names SECURITY DEFINER ${rows.map((r) => `${r.schema}.${r.name}`).join(', ')}`,
    );
    throw new ForbiddenException(message);
  }

  private validateQuery(query: string, role: SqlCallerRole) {
    const pattern = findForbiddenSqlPattern(query, role);
    if (pattern) this.refuseForbidden(pattern, role);
  }

  private refuseForbidden(pattern: string, role: SqlCallerRole): never {
    // The hint after the operation is English prose of many kinds: only the plain refusal has a code.
    const message = forbiddenMessage(pattern, role);
    const plain = message === `Forbidden SQL operation: ${pattern}`;
    throw new BadRequestException(plain ? coded('SQL_FORBIDDEN_OPERATION', `Forbidden SQL operation: ${pattern}`, { operation: pattern }) : message);
  }
}
