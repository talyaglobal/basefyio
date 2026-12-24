import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient, types as pgTypes } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectsService } from './projects.service';
import { RealtimeDataService } from '../realtime-data/realtime-data.service';
import { mapRestError, parseErrorToHttp } from './pg-error.util';
import { jwtClaimSettings } from './jwt-claim-settings';
import { parseQuery } from './postgrest/parser';
import { describeRpcMismatch } from './postgrest/rpc-mismatch';
import { SelectBuilder } from './postgrest/builder';
import { SchemaCache } from './postgrest/schema-cache';
import { ColumnTypeCache, bindValue, jsonValue } from './postgrest/column-types';
import { ParsedQuery, PostgrestParseError } from './postgrest/types';
import { assertIdent } from './postgrest/parser';
import { FunctionMeta, RpcCall, chooseOverload, callShape } from './postgrest/rpc';
import { ProjectSchema, TableInfo } from './postgrest/schema-cache';
import { CountMode, Prefer, parseColumnsParam } from './postgrest/compat';
import { DEFAULT_PROFILE, qualifiedRelation } from './postgrest/exposed-schemas';
import {
  PostgrestHttpError,
  notAcceptableObject,
  parseErrorToPostgrest,
  pgToPostgrest,
  postgrestBody,
} from './postgrest/errors';
import { postgrestTypeParsers } from './postgrest/value-format';
import { OPENAPI_COLUMNS_SQL, OPENAPI_FUNCTIONS_SQL, OpenApiColumn, OpenApiFunction } from './postgrest/openapi';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { projectDbPassword } from '../../common/pg/project-password';
import { coded } from '../../common/errors/coded';

/**
 * A bigint (int8) arrives as a number while it is a safe integer, as it already
 * does inside an embedded row (json), and as a string beyond that, where a
 * number would lose digits. Without this a bigint is a string at the top level
 * and a number in an embed.
 */
const BIGINT_OID = 20;
export const bigintAsNumber = {
  getTypeParser: (oid: number, format?: any) =>
    oid === BIGINT_OID
      ? (v: string) => (Number.isSafeInteger(Number(v)) ? Number(v) : v)
      : pgTypes.getTypeParser(oid, format),
};

export type PgDbRole = 'anon' | 'authenticated' | 'service_role';

export interface RlsContext {
  role: PgDbRole;
  /** Decoded JWT payload (claims) — will be exposed to policies via auth.jwt(). */
  jwtClaims?: Record<string, unknown>;
  /**
   * The caller speaks PostgREST (supabase-js / postgrest-js). Database errors
   * are then reported with their SQLSTATE and PostgREST's status for it,
   * rather than through {@link mapPgError}'s fixed messages.
   */
  compat?: boolean;
  /**
   * Run the request in a read-only transaction. A function called over GET or HEAD
   * (a link, an image, a prefetch can send one, with the anon key in the query) must
   * not be able to write.
   */
  readOnly?: boolean;
  /**
   * The schema the request runs against: `public` when absent. Set only from
   * the project's exposed-schemas allow-list (`Accept-Profile` /
   * `Content-Profile`, #264), never straight from a header.
   */
  schema?: string;
  /**
   * The project's "PostgREST value formats" switch is on (#442): numeric as a JSON number,
   * date / timestamp / timestamptz as the text PostgREST writes. Off (absent) keeps the
   * long-standing output.
   */
  postgrestTypes?: boolean;
}

/** How a PostgREST client wants a read answered. */
export interface SelectOptions {
  /** `Prefer: count=…` — only then is the total computed. */
  count?: CountMode | null;
  /** The request was HEAD: no rows, only the total for `Content-Range`. */
  head?: boolean;
  /** `.single()` — exactly one row, or 406 PGRST116. */
  wantsObject?: boolean;
}

/** The rows of a PostgREST-shaped read, plus what `Content-Range` needs. */
export interface CompatRows {
  rows: Record<string, unknown>[];
  /** `null` when no count was asked for. */
  total: number | null;
  offset: number;
}

/** How a PostgREST client wants a write answered. */
export interface WriteOptions {
  prefer: Prefer;
  /** `.single()` after the write — exactly one row, or 406 and a rollback. */
  wantsObject?: boolean;
}

/** What a PostgREST-shaped write produced. */
export interface CompatWriteResult {
  /** The representation (through `select=` when given); empty unless asked for. */
  rows: Record<string, unknown>[];
  /** Affected rows; `null` unless `Prefer: count=` was sent. */
  total: number | null;
  representation: boolean;
}

/** How a PostgREST client calls a function. */
export interface RpcOptions {
  compat: true;
  prefer: Prefer;
}

/** A function's result, shaped as PostgREST would send it. */
export interface RpcCompatResult {
  kind: 'void' | 'scalar' | 'object' | 'array';
  value: unknown;
  /** Rows for `Content-Range`: the set's length, 1 for a single value. */
  rows: number;
}

const COMPAT_BUILDER = { nullsDefault: 'postgres' as const };
/** Column carrying the whole written row through a `select=` projection. */
const RAW_ROW = '__basefyio_raw';

const ALLOWED_ROLES: ReadonlySet<PgDbRole> = new Set<PgDbRole>([
  'anon',
  'authenticated',
  'service_role',
]);

/** Postgres "insufficient_privilege" — emitted by SET LOCAL ROLE when the
 *  connecting user lacks GRANTed membership in the target role. */
const PG_INSUFFICIENT_PRIVILEGE = '42501';

/** Postgres's ceiling on bound values in one statement. */
export const MAX_BIND_PARAMS = 65535;

/**
 * A bulk write that cannot go as one statement and cannot be split here: a
 * clear 400 with the batch size that fits, instead of the driver's 500 (#186).
 */
export function tooManyValues(rows: number, columns: number, compat = false): Error {
  const fit = Math.max(1, Math.floor(MAX_BIND_PARAMS / Math.max(1, columns)));
  const message = `This insert sends ${(rows * columns).toLocaleString('en-US')} values (${rows.toLocaleString('en-US')} rows x ${columns} columns); one statement can carry at most ${MAX_BIND_PARAMS.toLocaleString('en-US')}.`;
  const hint = `Send at most ${fit.toLocaleString('en-US')} rows of ${columns} columns per request.`;
  return compat
    ? new PostgrestHttpError(400, postgrestBody('PGRST100', message, null, hint))
    : new BadRequestException(`${message} ${hint}`);
}

/** A body row that names no column: `{}` (or null in an array). */
function isEmptyRow(row: unknown): boolean {
  return row === null || row === undefined || (typeof row === 'object' && !Array.isArray(row) && Object.keys(row as object).length === 0);
}

/**
 * `n` rows of column defaults. A zero-column SELECT fills every column with its
 * default (PostgreSQL takes "the first 0 columns"), which DEFAULT VALUES cannot
 * do for more than one row. `n` is a body length, never caller text.
 */
export function defaultValuesInsert(relation: string, n: number): string {
  const count = Math.max(1, Math.floor(n));
  return count === 1
    ? `INSERT INTO ${relation} DEFAULT VALUES RETURNING *`
    : `INSERT INTO ${relation} SELECT FROM generate_series(1, ${count}) RETURNING *`;
}

@Injectable()
export class PublicApiService {
  private readonly logger = new Logger(PublicApiService.name);

  /**
   * Tracks the last time we attempted auto-heal for a project. Used to throttle
   * repeated bootstrap calls when a project is permanently broken (e.g. dedicated
   * host, missing roles) without locking it out forever — the previous Set-based
   * implementation never cleared, so a transient failure permanently blocked
   * recovery for the lifetime of the process. With a TTL we'll retry after a
   * cooldown, giving operators a chance to fix the underlying issue.
   */
  private readonly autoHealLastAttemptMs = new Map<string, number>();
  private static readonly AUTO_HEAL_COOLDOWN_MS = 60_000;

  /** Cached connection pools per project. Reused across requests to avoid
   *  creating a new TCP connection + auth handshake on every single query. */
  private readonly poolCache = new Map<string, { pool: Pool; lastUsed: number }>();
  private static readonly POOL_IDLE_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
  private poolCleanupTimer: ReturnType<typeof setInterval> | null = null;

  /** Per-project column and foreign-key catalogue, so embeds resolve without a
   *  round trip per request. Refreshed when a request names something the cache
   *  does not know, which is how a schema change surfaces. */
  private readonly schemaCache = new SchemaCache();
  private readonly columnTypes = new ColumnTypeCache();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly projectsService: ProjectsService,
    private readonly realtimeData: RealtimeDataService,
  ) {
    // Periodically close idle pools to avoid holding connections to databases
    // that are no longer being queried.
    this.poolCleanupTimer = setInterval(() => this.evictIdlePools(), 60_000);
  }

  private evictIdlePools(): void {
    const now = Date.now();
    for (const [id, entry] of this.poolCache) {
      if (now - entry.lastUsed > PublicApiService.POOL_IDLE_TIMEOUT_MS) {
        entry.pool.end().catch((err) =>
          this.logger.warn(`Failed to close idle pool for ${id}: ${err.message}`),
        );
        this.poolCache.delete(id);
      }
    }
  }

  /**
   * The columns of every table and view of the request's schema that `ctx.role` has privileges
   * on, for the OpenAPI description at the root of the REST API (#442).
   */
  async openApiColumns(projectId: string, ctx: RlsContext): Promise<OpenApiColumn[]> {
    return this.withRls(projectId, ctx, async (client) => {
      const res = await client.query(OPENAPI_COLUMNS_SQL, [ctx.schema ?? 'public']);
      return res.rows as OpenApiColumn[];
    });
  }

  /** The functions of the request's schema that `ctx.role` may execute, for `/rpc/<name>` in the same description. */
  async openApiFunctions(projectId: string, ctx: RlsContext): Promise<OpenApiFunction[]> {
    return this.withRls(projectId, ctx, async (client) => {
      const res = await client.query(OPENAPI_FUNCTIONS_SQL, [ctx.schema ?? 'public']);
      return res.rows as OpenApiFunction[];
    });
  }

  async select(
    projectId: string,
    table: string,
    query: Record<string, string | string[]>,
    ctx: RlsContext,
    skipCount?: boolean,
  ): Promise<{ data: Record<string, unknown>[]; count: number | null }>;
  async select(
    projectId: string,
    table: string,
    query: Record<string, string | string[]>,
    ctx: RlsContext,
    opts: SelectOptions,
  ): Promise<CompatRows>;
  async select(
    projectId: string,
    table: string,
    query: Record<string, string | string[]>,
    ctx: RlsContext,
    optsOrSkip?: SelectOptions | boolean,
  ): Promise<{ data: Record<string, unknown>[]; count: number | null } | CompatRows> {
    this.validateTableName(table);
    const opts = typeof optsOrSkip === 'object' ? optsOrSkip : undefined;
    const skipCount = optsOrSkip === true;
    const parsed = this.parse(query, !!opts);
    if (opts) return this.selectCompat(projectId, table, parsed, ctx, opts);

    return this.withRls(projectId, ctx, async (client) => {
      // Resolving embeds needs the foreign keys, which the URL cannot carry.
      // If the request names a relation or column the cache has not seen, it is
      // reloaded once — a newly created table surfaces exactly this way — before
      // the request is called wrong.
      const run = async (force: boolean) => {
        const schema = await this.schemaCache.get(projectId, client, force, ctx.schema);
        const dataBuilder = new SelectBuilder(schema, this.schemaCache);
        const { sql, params } = dataBuilder.build(table, parsed);

        const count = skipCount ? null : new SelectBuilder(schema, this.schemaCache).buildCount(table, parsed);

        const [dataResult, countResult] = await Promise.all([
          client.query(sql, params),
          count ? client.query(count.sql, count.params) : Promise.resolve(null),
        ]);
        return {
          data: dataResult.rows,
          count: countResult ? (countResult.rows[0]?.total ?? 0) : null,
        };
      };

      return this.withSchemaRetry(projectId, run);
    });
  }

  /**
   * A read for a PostgREST client: a bare page of rows, the total only when
   * asked for (`Prefer: count=`), Postgres's own NULLS ordering, and `.single()`
   * enforced as PostgREST does. HEAD runs the count alone — the client reads
   * `Content-Range` and never sees a body.
   */
  private async selectCompat(
    projectId: string,
    table: string,
    parsed: ParsedQuery,
    ctx: RlsContext,
    opts: SelectOptions,
  ): Promise<CompatRows> {
    const rlsCtx: RlsContext = { ...ctx, compat: true };
    return this.withRls(projectId, rlsCtx, async (client) => {
      const run = async (force: boolean): Promise<CompatRows> => {
        const schema = await this.schemaCache.get(projectId, client, force, ctx.schema);
        const wantCount = !!opts.count || !!opts.head;
        const data = opts.head
          ? null
          : new SelectBuilder(schema, this.schemaCache, COMPAT_BUILDER).build(table, parsed);
        const count = wantCount
          ? new SelectBuilder(schema, this.schemaCache, COMPAT_BUILDER).buildCount(table, parsed)
          : null;

        const [dataResult, countResult] = await Promise.all([
          data ? client.query(data.sql, data.params) : Promise.resolve(null),
          count ? client.query(count.sql, count.params) : Promise.resolve(null),
        ]);
        const rows = (dataResult?.rows ?? []) as Record<string, unknown>[];
        if (opts.wantsObject && !opts.head && rows.length !== 1) {
          throw notAcceptableObject(rows.length);
        }
        return {
          rows,
          total: countResult ? Number(countResult.rows[0]?.total ?? 0) : null,
          offset: parsed.offset.get('') ?? 0,
        };
      };
      return this.withSchemaRetry(projectId, run, true);
    });
  }

  /**
   * Run something that reads the cached schema, and give it one more chance
   * with a fresh one.
   *
   * The URL cannot carry foreign keys or a column list, so a request naming a
   * relation or column the cache has not seen looks like a bad request and is
   * actually a stale cache — a table created a moment ago surfaces exactly
   * this way. Only the three codes that mean "not in the schema" are retried;
   * anything else is the caller's error and is reported as it is.
   */
  private async withSchemaRetry<T>(
    projectId: string,
    run: (force: boolean) => Promise<T>,
    compat = false,
  ): Promise<T> {
    try {
      return await run(false);
    } catch (err) {
      if (
        err instanceof PostgrestParseError &&
        (err.code === 'PGRST200' || err.code === 'PGRST204' || err.code === 'PGRST205' || err.code === '42703')
      ) {
        this.schemaCache.invalidate(projectId);
        try {
          return await run(true);
        } catch (retryErr) {
          throw this.toHttp(retryErr, compat);
        }
      }
      throw this.toHttp(err, compat);
    }
  }

  /**
   * Parse the query string, reporting a malformed one as a 400 in the
   * caller's dialect rather than letting the parse error escape as a 500.
   */
  private parse(query: Record<string, string | string[]>, compat: boolean): ParsedQuery {
    try {
      return parseQuery(query);
    } catch (err) {
      throw this.toHttp(err, compat);
    }
  }

  /** Map a parse failure to a 400 that keeps PostgREST's error code; anything
   *  else is left for withRls / mapPgError to classify. A PostgREST client
   *  gets the code's own status (a missing relation is 404 there). */
  private toHttp(err: unknown, compat = false): unknown {
    if (err instanceof PostgrestParseError) {
      if (compat) return parseErrorToPostgrest(err);
      return parseErrorToHttp(err);
    }
    return err;
  }

  /**
   * Call a public-schema SQL function as an API endpoint.
   *
   * Args bind by name, and the call runs under the caller's role like every
   * other data-plane request — but that is not by itself enough. A function
   * declared SECURITY DEFINER executes as whoever owns it, which here is the
   * database owner, and the owner is not subject to row-level policy. Such a
   * function is therefore a hole straight through RLS, callable with the
   * public anon key, and `prokind = 'f'` does not notice it.
   *
   * So a definer function is refused for a caller who has not signed in,
   * unless the owner opened that one function to them on purpose (#326):
   * `REVOKE EXECUTE … FROM PUBLIC` and EXECUTE granted to `anon`. A grant to
   * `anon` alone proves nothing: the project bootstrap's default privileges give
   * every new function one, next to the PUBLIC grant. The owner can always
   * reach a definer function from their server with the service key, or from an
   * app with a signed-in user. Otherwise an anonymous caller gets the
   * invoker-rights functions only, where their policies still apply.
   */
  async rpc(
    projectId: string,
    fnName: string,
    args: Record<string, unknown>,
    ctx: RlsContext,
  ): Promise<unknown[]>;
  async rpc(
    projectId: string,
    fnName: string,
    args: Record<string, unknown>,
    ctx: RlsContext,
    opts: RpcOptions,
  ): Promise<RpcCompatResult>;
  async rpc(
    projectId: string,
    fnName: string,
    args: Record<string, unknown>,
    ctx: RlsContext,
    opts?: RpcOptions,
  ): Promise<unknown[] | RpcCompatResult> {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(fnName)) {
      throw new BadRequestException('Invalid function name');
    }
    const compat = !!opts?.compat;
    const rlsCtx: RlsContext = compat ? { ...ctx, compat: true } : ctx;
    const fnSchema = ctx.schema ?? DEFAULT_PROFILE;
    return this.withRls(projectId, rlsCtx, async (client) => {
      // Every overload: the one called is the one whose input names cover
      // the keys sent. LIMIT 1 used to pick whichever came first.
      const meta = await client.query<FunctionMeta>(
        `SELECT p.oid::regprocedure AS signature,
                p.prosecdef AS definer,
                EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                          JOIN pg_roles r ON r.oid = a.grantee
                         WHERE r.rolname = 'anon' AND a.privilege_type = 'EXECUTE') AS anon_granted,
                (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                          WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')) AS public_granted,
                COALESCE(array_to_json(p.proargnames), '[]'::json) AS argnames,
                COALESCE(array_to_json(p.proargmodes), '[]'::json) AS argmodes,
                COALESCE((SELECT array_to_json(array_agg(format_type(u.o, NULL) ORDER BY u.n))
                            FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS u(o, n)), '[]'::json) AS argtypes,
                p.pronargs, p.pronargdefaults, p.proretset, p.provolatile,
                t.typtype, t.typname, t.typrelid
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           JOIN pg_type t ON t.oid = p.prorettype
          WHERE n.nspname = $2 AND p.proname = $1 AND p.prokind = 'f'
          ORDER BY p.pronargs`,
        [fnName, fnSchema],
      );
      const keys = Object.keys(args ?? {});
      const singleObject = compat && opts!.prefer.params === 'single-object';
      const chosen = chooseOverload(meta.rows, keys, { strict: compat, singleObject });
      if (!chosen) {
        if (compat) {
          const list = [...keys].sort().join(', ');
          throw new PostgrestHttpError(
            404,
            postgrestBody(
              'PGRST202',
              `Could not find the function ${fnSchema}.${fnName}(${list}) in the schema cache`,
              `Searched for the function ${fnSchema}.${fnName}${keys.length ? ` with parameters ${list}` : ' without parameters'}, but no matches were found in the schema cache.`,
              meta.rowCount
                ? `Perhaps you meant to call one of: ${meta.rows.map((m) => m.signature).join(', ')}`
                : null,
            ),
          );
        }
        // The function is there but the call does not fit it: say which argument is missing
        // or unknown, instead of "not found", which sends the caller looking for a function
        // that exists.
        if (meta.rowCount) throw new BadRequestException(describeRpcMismatch(fnName, meta.rows, keys));
        // No function of that name: 404 with PostgREST's code, which clients test for (#449).
        throw new NotFoundException({ code: 'PGRST202', message: `Function "${fnName}" not found` });
      }
      const openedToAnon = chosen.meta.anon_granted === true && chosen.meta.public_granted === false;
      if (chosen.meta.definer && ctx.role === 'anon' && !openedToAnon) {
        const message =
          `Function "${fnName}" is SECURITY DEFINER: it runs as its owner, so row-level policies do not apply inside it. ` +
          `The anon key may call it only after you restrict EXECUTE and grant it to anon: ` +
          `REVOKE EXECUTE ON FUNCTION ${fnSchema}.${fnName} FROM PUBLIC; ` +
          `GRANT EXECUTE ON FUNCTION ${fnSchema}.${fnName} TO anon; (run both over the direct database connection). ` +
          `Otherwise call it with a signed-in user's access token, or from your server with the service key.`;
        if (compat) throw new PostgrestHttpError(403, postgrestBody('42501', message));
        throw new ForbiddenException(message);
      }

      const { call, params } = this.renderRpcCall(fnName, chosen, args ?? {}, ctx.schema);
      if (ctx.readOnly) await client.query('SET TRANSACTION READ ONLY');
      if (!compat) {
        const result = await client.query(`SELECT * FROM ${call}`, params);
        return result.rows;
      }
      return this.runRpcCompat(client, call, params, chosen.meta);
    });
  }

  /** `"fn"("a" := $1, "b" := $2)` — or `"fn"($1::json)` for a single JSON argument. */
  private renderRpcCall(
    fnName: string,
    chosen: RpcCall,
    args: Record<string, unknown>,
    schema?: string,
  ): { call: string; params: unknown[] } {
    const params: unknown[] = [];
    const fn = qualifiedRelation(schema, fnName);
    if (chosen.singleJson) {
      params.push(JSON.stringify(args));
      return { call: `${fn}($1::${chosen.jsonType})`, params };
    }
    // Each value is cast to the chosen overload's own input type (from the catalog, never
    // from the request). An untyped parameter lets Postgres pick the overload itself, which
    // could be a SECURITY DEFINER one other than the overload the anonymous check looked at.
    const types = chosen.meta.argtypes ?? [];
    const named = chosen.inputs
      .filter((k) => Object.prototype.hasOwnProperty.call(args, k))
      .map((k) => {
        const type = types[chosen.inputs.indexOf(k)];
        params.push(type === 'json' || type === 'jsonb' ? jsonValue(args[k]) : args[k]);
        return `"${k}" := $${params.length}${type ? `::${type}` : ''}`;
      })
      .join(', ');
    return { call: `${fn}(${named})`, params };
  }

  /**
   * Run the call and shape the result as PostgREST does: a scalar or JSON
   * function yields its bare value, a composite yields one object, a SETOF
   * yields an array (of bare values for a scalar set), void yields nothing.
   */
  private async runRpcCompat(
    client: PoolClient,
    call: string,
    params: unknown[],
    meta: FunctionMeta,
  ): Promise<RpcCompatResult> {
    const shape = callShape(meta);
    if (shape === 'void') {
      await client.query(`SELECT ${call}`, params);
      return { kind: 'void', value: null, rows: 0 };
    }
    if (meta.proretset) {
      const result = await client.query(`SELECT * FROM ${call} AS _r`, params);
      const value = shape === 'scalar' ? result.rows.map((r: any) => r._r) : result.rows;
      return { kind: 'array', value, rows: result.rows.length };
    }
    if (shape === 'composite') {
      const result = await client.query(`SELECT * FROM ${call} AS _r`, params);
      return { kind: 'object', value: result.rows[0] ?? null, rows: result.rows.length };
    }
    const result = await client.query(`SELECT ${call} AS v`, params);
    return { kind: 'scalar', value: result.rows[0]?.v ?? null, rows: 1 };
  }

  /**
   * An insert in basefyio's own dialect. `resolution` turns it into an upsert on
   * `on_conflict` (default: the primary key); a `select` in `query` shapes the
   * returned representation the way it does on a read.
   */
  async insert(
    projectId: string,
    table: string,
    body: Record<string, unknown> | Record<string, unknown>[],
    returnRepresentation: boolean,
    ctx: RlsContext,
    query: Record<string, string | string[]> = {},
    resolution?: Prefer['resolution'],
  ) {
    this.validateTableName(table);
    const parsed = returnRepresentation && query.select !== undefined ? this.parse(query, false) : null;

    return this.withRls(projectId, ctx, async (client) => {
      const rows = Array.isArray(body) ? body : [body];
      if (!rows.length) throw new BadRequestException('Empty body');

      // `{}` (or an array of them) inserts rows made only of column defaults, as
      // PostgREST does: identity ids, now() stamps, counters (#337).
      if (!resolution && rows.every(isEmptyRow)) {
        const sql = defaultValuesInsert(qualifiedRelation(ctx.schema, table), rows.length);
        const run = async (force: boolean) => {
          if (parsed) {
            const schema = await this.schemaCache.get(projectId, client, force, ctx.schema);
            const w = await this.runCompatWrite(client, schema, table, parsed, sql, [], {
              prefer: { return: 'representation', raw: new Map() },
              wantsObject: false,
            });
            return { __raw: w.raw, __rows: w.out, __count: w.count };
          }
          const result = await client.query(sql);
          return { __raw: result.rows, __rows: result.rows, __count: result.rowCount ?? 0 };
        };
        return this.withSchemaRetry(projectId, run);
      }

      const keys = Object.keys(rows[0] ?? {});
      if (!keys.length) throw new BadRequestException('No columns provided');
      const types = await this.columnTypes.get(projectId, client, ctx.schema ?? DEFAULT_PROFILE, table, keys);
      // The columns are the first row's. A later row's value for another column of the table is stored
      // too (it used to be dropped without a word), and rows without one get the column's default. Not in
      // an upsert, where that default would overwrite the value of a row that exists.
      const known = new Set(keys);
      const extra = resolution
        ? []
        : [...new Set(rows.flatMap((row) => Object.keys(row ?? {})))].filter((k) => !known.has(k) && types?.columns.has(k));
      keys.push(...extra);

      const cols = keys.map((k) => this.quoteIdent(k, 'insert column')).join(', ');
      // The same sanitized names go into an upsert's ON CONFLICT tail, never the raw body keys.
      const colNames = keys.map((k) => this.sanitizeIdentifier(k));

      // Postgres takes at most 65,535 bound values per statement (#186). A larger
      // body is written as several INSERTs inside this request's one
      // transaction, so it still lands all at once or not at all.
      const rowsPerStatement = Math.max(1, Math.floor(MAX_BIND_PARAMS / keys.length));
      const chunks: Array<{ values: unknown[]; groups: string[] }> = [];
      for (let i = 0; i < rows.length; i += rowsPerStatement) {
        const values: unknown[] = [];
        const groups: string[] = [];
        for (const row of rows.slice(i, i + rowsPerStatement)) {
          const placeholders: string[] = [];
          for (const key of keys) {
            if (!known.has(key) && row[key] === undefined) {
              placeholders.push('DEFAULT');
              continue;
            }
            values.push(bindValue(types, key, row[key]));
            placeholders.push(`$${values.length}`);
          }
          groups.push(`(${placeholders.join(', ')})`);
        }
        chunks.push({ values, groups });
      }
      if (parsed && chunks.length > 1) {
        throw tooManyValues(rows.length, keys.length);
      }

      const run = async (force: boolean) => {
        // The schema is read only when the answer needs it: an upsert's default
        // conflict target, or a shaped representation.
        const schema = resolution || parsed ? await this.schemaCache.get(projectId, client, force, ctx.schema) : null;
        const statementFor = (groups: string[]) => {
          let sql = `INSERT INTO ${qualifiedRelation(ctx.schema, table)} (${cols}) VALUES ${groups.join(', ')}`;
          if (resolution && schema) {
            sql += this.conflictClause(this.tableInfo(schema, table), table, colNames, resolution, query.on_conflict);
          }
          // RETURNING * unconditionally: realtime needs the rows to broadcast full INSERT payloads.
          return `${sql} RETURNING *`;
        };
        if (parsed && schema) {
          const w = await this.runCompatWrite(client, schema, table, parsed, statementFor(chunks[0].groups), chunks[0].values, {
            prefer: { return: 'representation', raw: new Map() },
            wantsObject: false,
          });
          return { __raw: w.raw, __rows: w.out, __count: w.count };
        }
        const written: Record<string, unknown>[] = [];
        let count = 0;
        for (const chunk of chunks) {
          const result = await client.query(statementFor(chunk.groups), chunk.values);
          written.push(...result.rows);
          count += result.rowCount ?? 0;
        }
        return { __raw: written, __rows: written, __count: count };
      };
      return this.withSchemaRetry(projectId, run);
    }).then((r: any) => {
      for (const row of r.__raw ?? []) {
        this.publishChange(ctx, projectId, {
          type: 'INSERT', kind: 'table', entity: table, new: row,
          ...(resolution === 'merge-duplicates' ? { upsert: true } : {}),
        });
      }
      return returnRepresentation ? r.__rows : { count: r.__count };
    });
  }

  /**
   * The `ON CONFLICT` tail of an upsert. The target is `on_conflict=` or the
   * table's primary key; `merge-duplicates` rewrites the sent columns,
   * `ignore-duplicates` leaves the existing row alone.
   */
  private conflictClause(
    info: TableInfo,
    table: string,
    cols: string[],
    resolution: NonNullable<Prefer['resolution']>,
    onConflict: string | string[] | undefined,
  ): string {
    const target = parseColumnsParam(onConflict) ?? info.primaryKey;
    for (const c of target) this.assertColumn(info, c);
    // Every column written back must be a real column of the table, as the target is.
    for (const c of cols) this.assertColumn(info, c);
    if (!target.length) {
      throw new PostgrestParseError(
        `Cannot upsert into "${table}": it has no primary key`,
        'Pass on_conflict=<columns> naming a unique constraint.',
      );
    }
    const clause = ` ON CONFLICT (${target.map((c) => `"${c}"`).join(', ')})`;
    return resolution === 'ignore-duplicates'
      ? `${clause} DO NOTHING`
      : `${clause} DO UPDATE SET ${cols.map((c) => `"${c}" = EXCLUDED."${c}"`).join(', ')}`;
  }

  /* ───────────────────────── PostgREST-shaped writes ───────────────────────── */

  /**
   * An insert or upsert for a PostgREST client.
   *
   * The differences from {@link insert} are what postgrest-js relies on: the
   * column list is the union of every row's keys (or the `columns=` hint it
   * sends for arrays), a key a row lacks becomes DEFAULT under
   * `Prefer: missing=default` and NULL otherwise, `Prefer: resolution=` with
   * `on_conflict=` (or the primary key) is an upsert, and `select=` shapes
   * the returned representation. An empty array inserts nothing and is 201 [].
   */
  async insertCompat(
    projectId: string,
    table: string,
    body: Record<string, unknown> | Record<string, unknown>[],
    query: Record<string, string | string[]>,
    ctx: RlsContext,
    opts: WriteOptions,
  ): Promise<CompatWriteResult> {
    this.validateTableName(table);
    const parsed = this.parse(query, true);
    const rows = Array.isArray(body) ? body : [body];
    const rlsCtx: RlsContext = { ...ctx, compat: true };

    return this.withRls(projectId, rlsCtx, async (client) => {
      if (!rows.length) return { raw: [], out: [], count: 0 };
      const run = async (force: boolean) => {
        const schema = await this.schemaCache.get(projectId, client, force, ctx.schema);
        const info = this.tableInfo(schema, table);
        const cols = parseColumnsParam(query.columns) ?? [...new Set(rows.flatMap((r) => Object.keys(r ?? {})))];
        for (const c of cols) this.assertColumn(info, c);
        if (!cols.length && !opts.prefer.resolution) {
          // insert({}) is a row of column defaults (#337).
          const sql = defaultValuesInsert(qualifiedRelation(ctx.schema, table), rows.length);
          return this.runCompatWrite(client, schema, table, parsed, sql, [], opts);
        }
        if (!cols.length) {
          throw new PostgrestHttpError(400, postgrestBody('PGRST100', 'No columns provided'));
        }

        const types = await this.columnTypes.get(projectId, client, ctx.schema ?? DEFAULT_PROFILE, table, cols);
        const params: unknown[] = [];
        const groups = rows.map((row) => {
          const src = row ?? {};
          const cells = cols.map((c) => {
            if (!(c in src)) {
              if (opts.prefer.missing === 'default') return 'DEFAULT';
              params.push(null);
              return `$${params.length}`;
            }
            params.push(bindValue(types, c, src[c]));
            return `$${params.length}`;
          });
          return `(${cells.join(', ')})`;
        });
        if (params.length > MAX_BIND_PARAMS) throw tooManyValues(rows.length, cols.length, true);

        let sql = `INSERT INTO ${qualifiedRelation(ctx.schema, table)} (${cols.map((c) => `"${c}"`).join(', ')}) VALUES ${groups.join(', ')}`;
        if (opts.prefer.resolution) {
          sql += this.conflictClause(info, table, cols, opts.prefer.resolution, query.on_conflict);
        }
        sql += ' RETURNING *';
        return this.runCompatWrite(client, schema, table, parsed, sql, params, opts);
      };
      return this.withSchemaRetry(projectId, run, true);
    }).then((r) => {
      for (const row of r.raw) {
        this.publishChange(ctx, projectId, {
          type: 'INSERT', kind: 'table', entity: table, new: row,
          ...(opts.prefer.resolution === 'merge-duplicates' ? { upsert: true } : {}),
        });
      }
      return this.compatWriteResult(r, opts);
    });
  }

  /** An update for a PostgREST client; see {@link insertCompat} for the shape. */
  async updateCompat(
    projectId: string,
    table: string,
    query: Record<string, string | string[]>,
    body: Record<string, unknown>,
    ctx: RlsContext,
    opts: WriteOptions,
  ): Promise<CompatWriteResult> {
    this.validateTableName(table);
    const parsed = this.parse(query, true);
    const rlsCtx: RlsContext = { ...ctx, compat: true };

    return this.withRls(projectId, rlsCtx, async (client) => {
      const setCols = Object.keys(body ?? {});
      if (!setCols.length) {
        throw new PostgrestHttpError(400, postgrestBody('PGRST100', 'No data to update'));
      }
      const run = async (force: boolean) => {
        const schema = await this.schemaCache.get(projectId, client, force, ctx.schema);
        const info = this.tableInfo(schema, table);
        for (const c of setCols) this.assertColumn(info, c);
        const builder = new SelectBuilder(schema, this.schemaCache, COMPAT_BUILDER);
        const { alias, where, params } = builder.buildWriteWhere(table, parsed);
        this.assertWriteFilter(where, 'PATCH', 'updates');

        let idx = params.length;
        const setClause = setCols.map((k) => `"${k}" = $${++idx}`).join(', ');
        const types = await this.columnTypes.get(projectId, client, ctx.schema ?? DEFAULT_PROFILE, table, setCols);
        const values = [...params, ...setCols.map((k) => bindValue(types, k, body[k]))];
        const sql = `UPDATE ${qualifiedRelation(ctx.schema, table)} AS ${alias} SET ${setClause} WHERE ${where} RETURNING *`;
        return this.runCompatWrite(client, schema, table, parsed, sql, values, opts);
      };
      return this.withSchemaRetry(projectId, run, true);
    }).then((r) => {
      for (const row of r.raw) {
        this.publishChange(ctx, projectId, { type: 'UPDATE', kind: 'table', entity: table, new: row });
      }
      return this.compatWriteResult(r, opts);
    });
  }

  /** A delete for a PostgREST client; see {@link insertCompat} for the shape. */
  async deleteCompat(
    projectId: string,
    table: string,
    query: Record<string, string | string[]>,
    ctx: RlsContext,
    opts: WriteOptions,
  ): Promise<CompatWriteResult> {
    this.validateTableName(table);
    const parsed = this.parse(query, true);
    const rlsCtx: RlsContext = { ...ctx, compat: true };

    return this.withRls(projectId, rlsCtx, async (client) => {
      const run = async (force: boolean) => {
        const schema = await this.schemaCache.get(projectId, client, force, ctx.schema);
        const builder = new SelectBuilder(schema, this.schemaCache, COMPAT_BUILDER);
        const { alias, where, params } = builder.buildWriteWhere(table, parsed);
        this.assertWriteFilter(where, 'DELETE', 'deletes');
        const sql = `DELETE FROM ${qualifiedRelation(ctx.schema, table)} AS ${alias} WHERE ${where} RETURNING *`;
        return this.runCompatWrite(client, schema, table, parsed, sql, params, opts);
      };
      return this.withSchemaRetry(projectId, run, true);
    }).then((r) => {
      for (const row of r.raw) {
        this.publishChange(ctx, projectId, { type: 'DELETE', kind: 'table', entity: table, old: row });
      }
      return this.compatWriteResult(r, opts);
    });
  }

  /**
   * Execute a write that ends in `RETURNING *`, shaping what comes back.
   *
   * With `select=` and a representation wanted, the write becomes a CTE and
   * the projection reads from it, so embeds and aliases work on a write as
   * they do on a read; the whole row rides along under {@link RAW_ROW} for
   * realtime. `.single()` is checked here, inside the transaction, so a
   * write that did not touch exactly one row is rolled back with its 406.
   */
  private async runCompatWrite(
    client: PoolClient,
    schema: ProjectSchema,
    table: string,
    parsed: ParsedQuery,
    writeSql: string,
    params: unknown[],
    opts: WriteOptions,
  ): Promise<{ raw: Record<string, unknown>[]; out: Record<string, unknown>[]; count: number }> {
    const representation = opts.prefer.return === 'representation';
    const projected = representation && !(parsed.select.length === 1 && parsed.select[0].kind === 'star');

    let raw: Record<string, unknown>[];
    let out: Record<string, unknown>[];
    if (projected) {
      const proj = new SelectBuilder(schema, this.schemaCache, COMPAT_BUILDER).buildProjection(
        table,
        parsed,
        '_w',
        params,
        { rawAs: RAW_ROW },
      );
      const result = await client.query(`WITH _w AS (${writeSql}) ${proj.sql}`, proj.params);
      raw = result.rows.map((r: Record<string, unknown>) => r[RAW_ROW] as Record<string, unknown>);
      out = result.rows.map((r: Record<string, unknown>) => {
        const { [RAW_ROW]: _raw, ...rest } = r;
        return rest;
      });
    } else {
      const result = await client.query(writeSql, params);
      raw = result.rows;
      out = representation ? result.rows : [];
    }
    if (opts.wantsObject && raw.length !== 1) throw notAcceptableObject(raw.length);
    return { raw, out, count: raw.length };
  }

  private compatWriteResult(
    r: { out: Record<string, unknown>[]; count: number },
    opts: WriteOptions,
  ): CompatWriteResult {
    return {
      rows: r.out,
      total: opts.prefer.count ? r.count : null,
      representation: opts.prefer.return === 'representation',
    };
  }

  private tableInfo(schema: ProjectSchema, table: string): TableInfo {
    const info = schema.tables.get(table);
    if (!info) throw new PostgrestParseError(`Relation "${table}" not found`, undefined, 'PGRST205');
    return info;
  }

  private assertColumn(info: TableInfo, column: string): void {
    assertIdent(column, 'column');
    if (!info.columns.has(column)) {
      throw new PostgrestParseError(
        `Could not find the '${column}' column of '${info.name}' in the schema cache`,
        undefined,
        'PGRST204',
      );
    }
  }

  /** An unfiltered UPDATE or DELETE takes the whole table; refused, as it always was. */
  private assertWriteFilter(where: string, verb: string, noun: string): void {
    if (where) return;
    throw new PostgrestHttpError(
      400,
      postgrestBody(
        '21000',
        `${verb} requires at least one filter to prevent full-table ${noun}`,
        null,
        'Add a filter such as ?id=eq.1.',
      ),
    );
  }

  /** An update in basefyio's own dialect; a `select` in `query` shapes the returned rows, as in {@link insert}. */
  async update(
    projectId: string,
    table: string,
    query: Record<string, string | string[]>,
    body: Record<string, unknown>,
    returnRepresentation: boolean,
    ctx: RlsContext,
  ) {
    this.validateTableName(table);
    const parsed = this.parse(query, false);
    const projected = returnRepresentation && query.select !== undefined;

    return this.withRls(projectId, ctx, async (client) => {
      const setCols = Object.keys(body);
      if (!setCols.length) throw new BadRequestException(coded('TABLE_NOTHING_TO_UPDATE', 'No data to update'));

      const run = async (force: boolean) => {
        const schema = await this.schemaCache.get(projectId, client, force, ctx.schema);
        const builder = new SelectBuilder(schema, this.schemaCache);
        const { alias, where, params } = builder.buildWriteWhere(table, parsed);
        if (!where) {
          throw new BadRequestException(
            'PATCH requires at least one filter to prevent full-table updates',
          );
        }

        // The filter's parameters are bound first, so the assignments continue
        // the numbering from where it left off.
        let idx = params.length;
        const setClause = setCols
          .map((k) => {
            idx++;
            return `${this.quoteIdent(k, 'update column')} = $${idx}`;
          })
          .join(', ');
        const types = await this.columnTypes.get(projectId, client, ctx.schema ?? DEFAULT_PROFILE, table, setCols);
        const setValues = setCols.map((k) => bindValue(types, k, body[k]));

        const sql = `UPDATE ${qualifiedRelation(ctx.schema, table)} AS ${alias} SET ${setClause} WHERE ${where} RETURNING *`;
        if (projected) {
          const w = await this.runCompatWrite(client, schema, table, parsed, sql, [...params, ...setValues], {
            prefer: { return: 'representation', raw: new Map() },
            wantsObject: false,
          });
          return { __raw: w.raw, __rows: w.out, __count: w.count };
        }
        const result = await client.query(sql, [...params, ...setValues]);
        return { __raw: result.rows, __rows: result.rows, __count: result.rowCount };
      };

      return this.withSchemaRetry(projectId, run);
    }).then((r: any) => {
      for (const row of r.__raw ?? []) {
        this.publishChange(ctx, projectId, {
          type: 'UPDATE', kind: 'table', entity: table, new: row,
        });
      }
      return returnRepresentation ? r.__rows : { count: r.__count };
    });
  }

  /** A delete in basefyio's own dialect; `select` works as in {@link update}. */
  async delete(
    projectId: string,
    table: string,
    query: Record<string, string | string[]>,
    returnRepresentation: boolean,
    ctx: RlsContext,
  ) {
    this.validateTableName(table);
    const parsed = this.parse(query, false);
    const projected = returnRepresentation && query.select !== undefined;

    return this.withRls(projectId, ctx, async (client) => {
      const run = async (force: boolean) => {
        const schema = await this.schemaCache.get(projectId, client, force, ctx.schema);
        const builder = new SelectBuilder(schema, this.schemaCache);
        const { alias, where, params } = builder.buildWriteWhere(table, parsed);
        if (!where) {
          throw new BadRequestException(
            'DELETE requires at least one filter to prevent full-table deletes',
          );
        }

        const sql = `DELETE FROM ${qualifiedRelation(ctx.schema, table)} AS ${alias} WHERE ${where} RETURNING *`;
        if (projected) {
          const w = await this.runCompatWrite(client, schema, table, parsed, sql, params, {
            prefer: { return: 'representation', raw: new Map() },
            wantsObject: false,
          });
          return { __raw: w.raw, __rows: w.out, __count: w.count };
        }
        const result = await client.query(sql, params);
        return { __raw: result.rows, __rows: result.rows, __count: result.rowCount };
      };

      return this.withSchemaRetry(projectId, run);
    }).then((r: any) => {
      for (const row of r.__raw ?? []) {
        this.publishChange(ctx, projectId, {
          type: 'DELETE', kind: 'table', entity: table, old: row,
        });
      }
      return returnRepresentation ? r.__rows : { count: r.__count };
    });
  }

  /* ────────────────────────────── RLS core ────────────────────────────── */

  /**
   * Runs `fn` inside a transaction with SET LOCAL role and
   * request.jwt.claims populated. Any failure rolls back.
   *
   * This is what enforces RLS: the project's DB owner role (e.g. `basefyio_user_<random>`)
   * owns the tables, but we drop down to anon / authenticated / service_role
   * before running the user's query so policies apply.
   *
   * If SET LOCAL ROLE fails with insufficient_privilege (42501), we treat it
   * as "this project DB was provisioned before the RLS bootstrap landed" and
   * try to self-heal once via `ProjectsService.ensureRlsBootstrap()` before
   * retrying the original query. This makes the data API resilient against
   * legacy projects that the operator forgot to backfill.
   */
  private async withRls<T>(
    projectId: string,
    ctx: RlsContext,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (!ALLOWED_ROLES.has(ctx.role)) {
      throw new ForbiddenException(`Invalid DB role: ${ctx.role}`);
    }

    try {
      return await this.runRlsTransaction(projectId, ctx, fn);
    } catch (e: any) {
      // Only a SET ROLE membership failure means "this project predates the RLS
      // bootstrap" → try to self-heal. A query-level insufficient_privilege (an
      // RLS policy denial) or any other Postgres error is mapped to a proper
      // HTTP status instead of bubbling up as a generic 500.
      if (!(e?.code === PG_INSUFFICIENT_PRIVILEGE && e.__setRoleFailed)) {
        throw this.classify(e, ctx);
      }

      const lastAttempt = this.autoHealLastAttemptMs.get(projectId) ?? 0;
      const sinceMs = Date.now() - lastAttempt;
      if (sinceMs < PublicApiService.AUTO_HEAL_COOLDOWN_MS) {
        // Recently tried and failed. Surface the underlying error with an
        // actionable message instead of silently looping bootstrap.
        throw new InternalServerErrorException(
          `Project ${projectId} is missing RLS role membership and a recent ` +
            `auto-heal attempt failed ${Math.round(sinceMs / 1000)}s ago. ` +
            `Inspect GET /projects/${projectId}/rls-diagnose, then re-run ` +
            `POST /projects/${projectId}/ensure-rls-bootstrap or ` +
            `apps/platform-api/scripts/backfill-rls.ts.`,
        );
      }

      this.autoHealLastAttemptMs.set(projectId, Date.now());
      this.logger.warn(
        `withRls: SET LOCAL ROLE "${ctx.role}" denied for project ${projectId} ` +
          `(${e.message}). Attempting RLS bootstrap auto-heal.`,
      );

      let healResult: { bootstrappedAt: Date; sentinelPassed: boolean } | null = null;
      try {
        healResult = await this.projectsService.ensureRlsBootstrap(projectId);
      } catch (healErr: any) {
        this.logger.error(
          `withRls: auto-heal failed for project ${projectId}: ${healErr.message}`,
        );
        throw new InternalServerErrorException(
          `Project's RLS roles are not bootstrapped and auto-heal failed: ` +
            `${healErr.message}. Inspect GET /projects/${projectId}/rls-diagnose ` +
            `then re-run POST /projects/${projectId}/ensure-rls-bootstrap.`,
        );
      }

      if (!healResult.sentinelPassed) {
        // Bootstrap "succeeded" but sentinel still reports the role grants
        // are missing. Don't retry the query — would loop on the same 42501.
        throw new InternalServerErrorException(
          `RLS bootstrap completed for project ${projectId} but the SET ROLE ` +
            `sentinel failed; the connecting user is still not a member of ` +
            `anon/authenticated/service_role. ` +
            `Inspect GET /projects/${projectId}/rls-diagnose.`,
        );
      }

      this.logger.log(
        `withRls: auto-heal succeeded for project ${projectId}, retrying request.`,
      );
      // Clear the cooldown marker so a healthy project doesn't carry stale state.
      this.autoHealLastAttemptMs.delete(projectId);
      // One retry post-heal. If this also fails, map the error to a proper status.
      try {
        return await this.runRlsTransaction(projectId, ctx, fn);
      } catch (retryErr: any) {
        throw this.classify(retryErr, ctx);
      }
    }
  }

  /** The HTTP error for a failed statement, in the dialect the caller speaks. */
  private classify(e: unknown, ctx: RlsContext): unknown {
    return ctx.compat ? pgToPostgrest(e, ctx.role) : mapRestError(e);
  }


  /** Inner transaction body — extracted so withRls can retry it after auto-heal. */
  private async runRlsTransaction<T>(
    projectId: string,
    ctx: RlsContext,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const pool = await this.getPool(projectId, ctx.postgrestTypes === true);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Claims first, written as the owner; then the role. Nothing after SET
      // LOCAL ROLE calls set_config, so the database can deny it to anon and
      // authenticated (see SqlService.runWithRole).
      const claimsJson = ctx.jwtClaims
        ? JSON.stringify(ctx.jwtClaims)
        : '{}';
      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true)`,
        [claimsJson],
      );
      await client.query(
        `SELECT set_config('request.jwt.role', $1, true)`,
        [ctx.role],
      );
      // Single-claim keys for helpers written against request.jwt.claim.<name>
      // (imported schemas); see jwt-claim-settings.ts.
      for (const [key, value] of jwtClaimSettings(ctx.role, ctx.jwtClaims)) {
        await client.query(`SELECT set_config($1, $2, true)`, [key, value]);
      }
      // SET LOCAL survives only until COMMIT / ROLLBACK. Tag a failure here so
      // withRls can tell a missing-role-membership (needs bootstrap) apart from
      // a query-level RLS denial (which must surface as 403, not a bootstrap loop).
      try {
        await client.query(`SET LOCAL ROLE "${ctx.role}"`);
      } catch (roleErr: any) {
        if (roleErr && typeof roleErr === 'object') roleErr.__setRoleFailed = true;
        throw roleErr;
      }
      // An exposed schema chosen by profile (#264): its tables are named
      // schema-qualified in the generated SQL, and unqualified names inside the
      // project's own functions, triggers and defaults resolve as PostgREST
      // resolves them, the chosen schema first, then `public`. `public` requests
      // keep the connection's search_path untouched. The name comes from the
      // validated allow-list only.
      if (ctx.schema && ctx.schema !== DEFAULT_PROFILE) {
        await client.query(`SET LOCAL search_path TO "${ctx.schema}", public`);
      }

      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* noop */
      }
      throw e;
    } finally {
      client.release();
    }
  }

  /**
   * Realtime channels name `public` tables only (`table:<name>`), and their
   * policy checks read `public`. A write in another exposed schema is not
   * broadcast: a subscriber to `items` must never receive rows of `r6s.items`.
   */
  private publishChange(
    ctx: RlsContext,
    projectId: string,
    input: Parameters<RealtimeDataService['publishChange']>[1],
  ): void {
    if (ctx.schema && ctx.schema !== DEFAULT_PROFILE) return;
    this.realtimeData.publishChange(projectId, input);
  }

  private validateTableName(name: string) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
      throw new BadRequestException(coded('TABLE_NAME_INVALID', 'Invalid table name'));
    }
  }

  private sanitizeIdentifier(name: string): string {
    return name.replace(/[^a-zA-Z0-9_]/g, '');
  }

  /**
   * Strict quoter — guarantees we never emit a zero-length delimited
   * identifier (which Postgres rejects with `zero-length delimited identifier`,
   * a generic 500 that's hard to triage from the client side).
   */
  private quoteIdent(name: string, context = 'identifier'): string {
    const safe = this.sanitizeIdentifier(name);
    if (!safe) {
      throw new BadRequestException(`Invalid ${context}: "${name}"`);
    }
    return `"${safe}"`;
  }

  private async getPool(projectId: string, postgrestTypes = false): Promise<Pool> {
    // The switch changes the pool's type parsers, so each format has its own pool.
    const cacheKey = postgrestTypes ? `${projectId}:postgrest-types` : projectId;
    const cached = this.poolCache.get(cacheKey);
    if (cached) {
      cached.lastUsed = Date.now();
      return cached.pool;
    }

    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      select: { dbHost: true, dbPort: true, dbUser: true, dbPassword: true, dbName: true },
    });

    if (!project) {
      throw new ForbiddenException(coded('PROJECT_NOT_ACTIVE', 'Project not found or inactive'));
    }

    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: projectDbPassword(this.prisma, projectId, project.dbPassword),
      database: project.dbName,
      statement_timeout: 15_000,
      types: (postgrestTypes ? postgrestTypeParsers : bigintAsNumber) as any,
      max: 5,
      idleTimeoutMillis: 30_000,
    });

    this.poolCache.set(cacheKey, { pool, lastUsed: Date.now() });
    return pool;
  }
}
