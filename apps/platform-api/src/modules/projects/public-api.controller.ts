import { ProjectRateLimitGuard } from '../../common/throttling/project-rate-limit.guard';
import {
  Controller,
  Get,
  Post,
  HttpCode,
  Patch,
  Delete,
  Param,
  Body,
  Req,
  Res,
  Headers,
  UseGuards,
  UseFilters,
  BadRequestException,
  ForbiddenException,
  NotAcceptableException,
  PreconditionFailedException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { SkipThrottle } from '@nestjs/throttler';
import { CompatWriteResult, PublicApiService, RlsContext } from './public-api.service';
import { ApiKeyGuard, ApiKeyPayload } from '../../common/guards/api-key.guard';
import { restCsvFormulaGuardOn } from '../../common/csv/formula-guard';
import { DataApiGuard } from '../../common/guards/data-api.guard';
import {
  CsvBodyError,
  acceptSupported,
  contentRange,
  csvToRows,
  isSupabaseCompat,
  parsePrefer,
  parseRangeHeader,
  rangeStatus,
  requestedProfile,
  rowsToCsv,
  wantsCsv,
  wantsObject,
} from './postgrest/compat';
import { PostgrestCompatFilter } from './postgrest/compat.filter';
import { PostgrestHttpError, notAcceptableObject, postgrestBody } from './postgrest/errors';
import { MAX_REST_ROWS } from './postgrest/parser';
import { chooseProfile, exposedProfiles } from './postgrest/exposed-schemas';
import { buildOpenApi } from './postgrest/openapi';
import { etagOfJson, etagOfText, ifMatchSatisfied, ifNoneMatchHit, parseIfMatchTags } from './postgrest/etag';
import { PlanGate } from '../../common/decorators/plan-gate.decorator';

/** Query keys of a GET rpc that are never function arguments. */
const RPC_QUERY_RESERVED = new Set(['select', 'order', 'limit', 'offset', 'apikey', 'columns', 'on_conflict']);

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A PostgREST-shaped rpc result as CSV rows: objects as they are, a bare value under the function's name. */
export function rpcCsvRows(fn: string, kind: 'array' | 'object' | 'scalar', value: unknown): Record<string, unknown>[] {
  if (kind === 'array') return (value as unknown[]).map((v) => (isRecord(v) ? v : { [fn]: v }));
  if (kind === 'object') return isRecord(value) ? [value] : [];
  return [{ [fn]: value }];
}

/** Whether the request body is CSV (`Content-Type: text/csv`), which a POST to a table may send (#442). */
function isCsvBody(req: Request): boolean {
  const raw = req.headers['content-type'];
  return (typeof raw === 'string' ? raw : '').split(';')[0].trim().toLowerCase() === 'text/csv';
}

// High-volume anonymous data API (server-to-server from the website + SDK
// clients): exempt from the global IP rate limiter so legitimate traffic from a
// single origin IP isn't throttled. Access is still gated by the API-key guard.
//
// Two dialects are spoken here. basefyio's own SDKs get `{data, count}` and
// `{count}`; a supabase-js / postgrest-js client — recognised by its headers,
// see postgrest/compat.ts — gets PostgREST's wire format so it runs unchanged.
// The filter renders errors in whichever dialect the caller speaks.
@SkipThrottle()
@Controller('rest/v1')
// DataApiGuard: a project that turned its Data API off answers 403 here.
@UseGuards(ApiKeyGuard, DataApiGuard, ProjectRateLimitGuard)
@UseFilters(PostgrestCompatFilter)
export class PublicApiController {
  constructor(private readonly publicApi: PublicApiService) {}

  /**
   * `GET /rest/v1/`: the OpenAPI (Swagger 2.0) description of the tables and views, as PostgREST
   * serves it (#442). Secret key only: it lists every table, so a public (anon) key does not get it.
   */
  @Get()
  async openApi(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const payload = this.getPayload(req);
    if (payload.role !== 'service') {
      const message = 'The OpenAPI description of the REST API is served to the secret (service) key only.';
      if (this.compat(req)) throw new PostgrestHttpError(403, postgrestBody('42501', message, null, 'Send the secret key as apikey.'));
      throw new ForbiddenException(message);
    }
    const choice = this.profile(req);
    if (!choice.ok) {
      throw new PostgrestHttpError(406, postgrestBody('PGRST106', choice.message, null, null));
    }
    const ctx = this.buildCtx(payload, false, req);
    if (choice.schema !== 'public') ctx.schema = choice.schema;
    const columns = await this.publicApi.openApiColumns(payload.projectId, ctx);
    const functions = await this.publicApi.openApiFunctions(payload.projectId, ctx);
    const forwardedHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim();
    const host = forwardedHost || String(req.headers.host ?? '');
    const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'https').split(',')[0].trim();
    const basePath = (req.originalUrl || req.url || '/').split('?')[0].replace(/\/+$/, '') || '/';
    res.type('application/openapi+json; charset=utf-8');
    return buildOpenApi(columns, { host: host || undefined, basePath, schemes: [proto === 'http' ? 'http' : 'https'], functions });
  }

  @Get(':table')
  async select(
    @Param('table') table: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('prefer') prefer?: string,
    @Headers('accept') accept?: string,
  ) {
    const payload = this.getPayload(req);
    // Said on every read so a client that asked for more learns the ceiling.
    res.setHeader('X-Max-Rows', String(MAX_REST_ROWS));
    // `Accept: text/csv` reads the rows as CSV in both dialects (#442).
    const csv = wantsCsv(accept) && req.method !== 'HEAD';
    if (!this.compat(req)) {
      // JSON or CSV; the rest is refused, not answered in JSON.
      if (!acceptSupported(accept, { csv: true })) {
        throw new NotAcceptableException(
          `None of these media types are available: ${accept}. Only application/json and text/csv are served.`,
        );
      }
      // `Prefer: count=none` skips the total, which on a large table costs more than the page (#186).
      const skipCount = /(^|[\s,;])count=none\b/i.test(prefer ?? '') || csv;
      const out = await this.publicApi.select(payload.projectId, table, this.queryWithRange(req), this.buildCtx(payload, false, req), skipCount);
      if (!csv) return this.notModified(req, res, out) ? undefined : out;
      res.type('text/csv; charset=utf-8');
      const text = this.csv(req, out.data);
      return this.notModified(req, res, text) ? undefined : text;
    }

    this.assertCompatHeaders(req, accept, { csv: true });
    const p = parsePrefer(prefer);
    const single = !csv && wantsObject(accept);
    const head = req.method === 'HEAD';
    const r = await this.publicApi.select(
      payload.projectId,
      table,
      this.queryWithRange(req),
      this.buildCtx(payload, true, req),
      { count: p.count ?? null, head, wantsObject: single },
    );
    // HEAD carries no rows, so the page is the window the paging would have
    // cut out of the total; postgrest-js reads only the total anyway.
    const n = head ? this.headPageSize(req, r.total, r.offset) : r.rows.length;
    res.setHeader('Content-Range', contentRange(r.offset, n, r.total));
    res.status(single ? 200 : rangeStatus(r.offset, n, r.total));
    if (csv) {
      res.type('text/csv; charset=utf-8');
      const text = this.csv(req, r.rows);
      return !head && this.notModified(req, res, text) ? undefined : text;
    }
    const body = single ? r.rows[0] : r.rows;
    return !head && this.notModified(req, res, body) ? undefined : body;
  }

  /**
   * A conditional GET (#577): when `If-None-Match` names the ETag of the answer, send 304 and no body.
   * Only a 200 is answered this way; the ETag is the one Express would have set, so a client can pass it
   * back on the next read whether or not it ever saw a 304.
   */
  private notModified(req: Request, res: Response, body: unknown): boolean {
    const header = req.headers['if-none-match'] as string | undefined;
    if (!header || res.statusCode !== 200) return false;
    const etag = typeof body === 'string' ? etagOfText(req.app, body) : etagOfJson(req.app, body);
    if (!etag || !ifNoneMatchHit(header, etag)) return false;
    res.setHeader('ETag', etag);
    res.status(304);
    return true;
  }

  /** PostgREST-style RPC: POST body's JSON keys map to named function args. A call, not a create: 200. */
  @Post('rpc/:fn')
  @HttpCode(200)
  async rpc(
    @Param('fn') fn: string,
    @Body() args: Record<string, unknown>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('prefer') prefer?: string,
    @Headers('accept') accept?: string,
  ) {
    const payload = this.getPayload(req);
    if (!this.compat(req)) {
      const rows = await this.publicApi.rpc(payload.projectId, fn, args ?? {}, this.buildCtx(payload, false, req));
      return this.rpcRowsOrCsv(req, res, rows, accept);
    }
    return this.rpcCompat(req, res, payload, fn, args ?? {}, prefer, accept);
  }

  /** Rows as CSV; formula cells are neutralised when the project (#622) or the installation asks for it. */
  private csv(req: Request, rows: Record<string, unknown>[]): string {
    return rowsToCsv(rows, { neutraliseFormulas: (req as any).restCsvFormulaGuard === true || restCsvFormulaGuardOn() });
  }

  /** basefyio's own rpc answer: the rows, or the same rows as CSV for `Accept: text/csv` (#442). */
  private rpcRowsOrCsv(req: Request, res: Response, rows: unknown[], accept?: string) {
    if (!wantsCsv(accept)) return rows;
    res.type('text/csv; charset=utf-8');
    return this.csv(req, rows as Record<string, unknown>[]);
  }

  /**
   * The same function over GET (and HEAD, which Express routes here): the
   * arguments are the query parameters. postgrest-js sends this for
   * `.rpc(fn, args, { get: true })`, meant for stable, read-only functions.
   */
  @Get('rpc/:fn')
  async rpcGet(
    @Param('fn') fn: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('prefer') prefer?: string,
    @Headers('accept') accept?: string,
  ) {
    const payload = this.getPayload(req);
    const args: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(req.query as Record<string, string | string[]>)) {
      if (RPC_QUERY_RESERVED.has(k)) continue;
      args[k] = Array.isArray(v) ? v[v.length - 1] : v;
    }
    if (!this.compat(req)) {
      const rows = await this.publicApi.rpc(payload.projectId, fn, args, { ...this.buildCtx(payload, false, req), readOnly: true });
      return this.rpcRowsOrCsv(req, res, rows, accept);
    }
    return this.rpcCompat(req, res, payload, fn, args, prefer, accept, true);
  }

  private async rpcCompat(
    req: Request,
    res: Response,
    payload: ApiKeyPayload,
    fn: string,
    args: Record<string, unknown>,
    prefer?: string,
    accept?: string,
    readOnly = false,
  ) {
    this.assertCompatHeaders(req, accept, { csv: true });
    const csv = wantsCsv(accept);
    const p = parsePrefer(prefer);
    const r = await this.publicApi.rpc(payload.projectId, fn, args, { ...this.buildCtx(payload, true, req), readOnly }, {
      compat: true,
      prefer: p,
    });
    if (r.kind === 'void') {
      res.status(204);
      return undefined;
    }
    if (csv) {
      // `Accept: text/csv` (#442): rows as they are; a bare value becomes one column named after the function.
      res.setHeader('Content-Range', contentRange(0, r.rows, p.count ? r.rows : null));
      res.status(200);
      res.type('text/csv; charset=utf-8');
      return this.csv(req, rpcCsvRows(fn, r.kind, r.value));
    }
    let value = r.value;
    if (wantsObject(accept) && r.kind === 'array') {
      const rows = r.value as unknown[];
      if (rows.length !== 1) throw notAcceptableObject(rows.length);
      value = rows[0];
    }
    res.setHeader('Content-Range', contentRange(0, r.rows, p.count ? r.rows : null));
    res.status(200);
    // Nest sends a non-object body as text; a scalar result must still be JSON.
    res.type('application/json');
    return JSON.stringify(value === undefined ? null : value);
  }

  @PlanGate('db_write')
  @Post(':table')
  async insert(
    @Param('table') table: string,
    @Body() body: Record<string, unknown> | Record<string, unknown>[],
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('prefer') prefer?: string,
    @Headers('accept') accept?: string,
  ) {
    const payload = this.getPayload(req);
    if (isCsvBody(req)) body = this.csvRows(req, body);
    if (!this.compat(req)) {
      const returnRep = prefer?.includes('return=representation') ?? false;
      const r = await this.publicApi.insert(
        payload.projectId,
        table,
        body,
        returnRep,
        this.buildCtx(payload, false, req),
        req.query as Record<string, string>,
        parsePrefer(prefer).resolution,
      );
      return this.minimalOr(res, prefer, 201, r);
    }

    this.assertCompatHeaders(req, accept);
    const r = await this.publicApi.insertCompat(
      payload.projectId,
      table,
      body,
      req.query as Record<string, string>,
      this.buildCtx(payload, true, req),
      { prefer: parsePrefer(prefer), wantsObject: wantsObject(accept) },
    );
    return this.replyWrite(res, r, 201, accept);
  }

  @PlanGate('db_write')
  @Patch(':table')
  async update(
    @Param('table') table: string,
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('prefer') prefer?: string,
    @Headers('accept') accept?: string,
  ) {
    const payload = this.getPayload(req);
    await this.assertIfMatch(req, table, payload);
    if (!this.compat(req)) {
      const returnRep = prefer?.includes('return=representation') ?? false;
      const r = await this.publicApi.update(
        payload.projectId,
        table,
        req.query as Record<string, string>,
        body,
        returnRep,
        this.buildCtx(payload, false, req),
      );
      return this.minimalOr(res, prefer, 204, r);
    }

    this.assertCompatHeaders(req, accept);
    const r = await this.publicApi.updateCompat(
      payload.projectId,
      table,
      req.query as Record<string, string>,
      body,
      this.buildCtx(payload, true, req),
      { prefer: parsePrefer(prefer), wantsObject: wantsObject(accept) },
    );
    return this.replyWrite(res, r, 200, accept);
  }

  @Delete(':table')
  async remove(
    @Param('table') table: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('prefer') prefer?: string,
    @Headers('accept') accept?: string,
  ) {
    const payload = this.getPayload(req);
    await this.assertIfMatch(req, table, payload);
    if (!this.compat(req)) {
      const returnRep = prefer?.includes('return=representation') ?? false;
      const r = await this.publicApi.delete(
        payload.projectId,
        table,
        req.query as Record<string, string>,
        returnRep,
        this.buildCtx(payload, false, req),
      );
      return this.minimalOr(res, prefer, 204, r);
    }

    this.assertCompatHeaders(req, accept);
    const r = await this.publicApi.deleteCompat(
      payload.projectId,
      table,
      req.query as Record<string, string>,
      this.buildCtx(payload, true, req),
      { prefer: parsePrefer(prefer), wantsObject: wantsObject(accept) },
    );
    return this.replyWrite(res, r, 200, accept);
  }

  /**
   * `If-Match` on a PATCH or DELETE (#577): the write runs only while the rows its filter selects still
   * read as the ETag the client holds; a stale tag answers 412 and nothing is written. Without the header
   * (or with `*`) this does nothing, so such requests behave as they always did. The rows are re-read
   * just before the write, as a GET with the same query would render them, so the tag a GET returned is
   * the tag that matches (the JSON body, the one-object body of a PostgREST client, or CSV).
   */
  private async assertIfMatch(req: Request, table: string, payload: ApiKeyPayload): Promise<void> {
    const sent = parseIfMatchTags(req.headers['if-match'] as string | undefined);
    if (!sent) return;
    const app = req.app;
    const current: Array<string | null> = [];
    if (!this.compat(req)) {
      const out = await this.publicApi.select(payload.projectId, table, this.queryWithRange(req), this.buildCtx(payload, false, req), false);
      current.push(etagOfJson(app, out), etagOfJson(app, { data: out.data, count: null }), etagOfText(app, this.csv(req, out.data)));
    } else {
      const r = await this.publicApi.select(payload.projectId, table, this.queryWithRange(req), this.buildCtx(payload, true, req), {
        count: null,
        head: false,
        wantsObject: false,
      });
      current.push(etagOfJson(app, r.rows), etagOfText(app, this.csv(req, r.rows)));
      if (r.rows.length === 1) current.push(etagOfJson(app, r.rows[0]));
    }
    if (ifMatchSatisfied(sent, current)) return;
    const message = 'The rows changed since the ETag you sent in If-Match was issued. Read them again and retry.';
    if (this.compat(req)) {
      throw new PostgrestHttpError(412, postgrestBody('PRECONDITION_FAILED', message, null, 'Send the ETag of a fresh read as If-Match.'));
    }
    throw new PreconditionFailedException(message);
  }

  /**
   * A `Content-Type: text/csv` insert body as rows (#442). main.ts reads such a body as text for a
   * POST to a table only; anything else that arrives here as CSV could not be read.
   */
  private csvRows(req: Request, body: unknown): Record<string, unknown>[] {
    const fail = (message: string) =>
      this.compat(req) ? new PostgrestHttpError(400, postgrestBody('PGRST102', message, null, null)) : new BadRequestException(message);
    if (typeof body !== 'string') throw fail('The CSV body could not be read');
    try {
      return csvToRows(body);
    } catch (e) {
      if (e instanceof CsvBodyError) throw fail(e.message);
      throw e;
    }
  }

  /** `Prefer: return=minimal` means no body: the status alone says it worked. */
  private minimalOr<T>(res: Response, prefer: string | undefined, status: 201 | 204, result: T): T | undefined {
    if (parsePrefer(prefer).return !== 'minimal') return result;
    res.status(status);
    return undefined;
  }

  private getPayload(req: Request): ApiKeyPayload {
    const payload = (req as any).apiKeyPayload as ApiKeyPayload | undefined;
    if (!payload) throw new ForbiddenException('API key required');
    return payload;
  }

  /**
   * The RLS context of a request. A PostgREST request also carries the schema its
   * profile header chose (#264); `assertCompatHeaders` has already refused one that
   * is not exposed. `public` is left implicit, so those requests run exactly as before.
   * The project's PostgREST value-format switch rides along on every request, compat or not.
   */
  private buildCtx(payload: ApiKeyPayload, compat = false, req?: Request): RlsContext {
    const ctx: RlsContext = { role: payload.dbRole, jwtClaims: payload.jwtClaims, ...(compat ? { compat } : {}) };
    // Per-project switch (#442), set by DataApiGuard: numeric and date values as PostgREST writes them.
    if (req && (req as any).restPostgrestTypes === true) ctx.postgrestTypes = true;
    if (compat && req) {
      const choice = this.profile(req);
      if (choice.ok && choice.schema !== 'public') ctx.schema = choice.schema;
    }
    return ctx;
  }

  /** The schema a PostgREST request asked for, checked against the project's exposed schemas. */
  private profile(req: Request) {
    return chooseProfile(requestedProfile(req.headers, req.method), exposedProfiles((req as any).restExposedSchemas));
  }

  /**
   * PostgREST's answer to a write: 201 for POST; 200 with the rows when a
   * representation was asked for, otherwise 204 for PATCH and DELETE and an
   * empty 201 for POST. `Content-Range` carries the affected count when
   * `Prefer: count=` was sent, which is where postgrest-js reads it.
   */
  private replyWrite(res: Response, r: CompatWriteResult, okStatus: 200 | 201, accept?: string) {
    const n = r.representation ? r.rows.length : (r.total ?? 0);
    res.setHeader('Content-Range', contentRange(0, n, r.total));
    if (!r.representation) {
      res.status(okStatus === 201 ? 201 : 204);
      return undefined;
    }
    res.status(okStatus);
    return wantsObject(accept) ? r.rows[0] : r.rows;
  }

  /** The guard decided when it admitted the request; recompute if it did not. */
  private compat(req: Request): boolean {
    const decided = (req as any).supabaseCompat;
    return typeof decided === 'boolean' ? decided : isSupabaseCompat(req.headers);
  }

  /**
   * `public` and the project's exposed schemas are served (#264), and only JSON
   * comes out. A client asking for another profile or for CSV / GeoJSON / a plan
   * is told so with PostgREST's codes instead of getting JSON it will not parse.
   */
  private assertCompatHeaders(req: Request, accept?: string, opts: { csv?: boolean } = {}): void {
    const choice = this.profile(req);
    if (!choice.ok) {
      throw new PostgrestHttpError(
        406,
        postgrestBody(
          'PGRST106',
          choice.message,
          null,
          'Add the schema to the project\'s exposed REST schemas, or send one of the listed schemas in Accept-Profile / Content-Profile.',
        ),
      );
    }
    if (!acceptSupported(accept, opts)) {
      throw new PostgrestHttpError(
        406,
        postgrestBody(
          'PGRST107',
          `None of these media types are available: ${accept}`,
          null,
          opts.csv
            ? 'Only application/json, application/vnd.pgrst.object+json, application/vnd.pgrst.array+json and text/csv are served.'
            : 'Only application/json, application/vnd.pgrst.object+json and application/vnd.pgrst.array+json are served; text/csv on table reads and function calls only.',
        ),
      );
    }
  }

  /**
   * A `Range: 0-9` header is PostgREST's other way of paging. postgrest-js
   * uses `offset`/`limit` params, which win when both are present.
   */
  private queryWithRange(req: Request): Record<string, string> {
    const query = { ...(req.query as Record<string, string>) };
    const range = parseRangeHeader(req.headers['range'], req.headers['range-unit']);
    if (range) {
      if (query.offset === undefined) query.offset = String(range.offset);
      if (query.limit === undefined && range.limit !== undefined) query.limit = String(range.limit);
    }
    return query;
  }

  private headPageSize(req: Request, total: number | null, offset: number): number {
    if (total === null) return 0;
    const q = req.query as Record<string, string>;
    const limit = q.limit !== undefined ? parseInt(q.limit, 10) : NaN;
    const page = Number.isNaN(limit) ? MAX_REST_ROWS : Math.min(limit, MAX_REST_ROWS);
    return Math.max(0, Math.min(page, total - offset));
  }
}
