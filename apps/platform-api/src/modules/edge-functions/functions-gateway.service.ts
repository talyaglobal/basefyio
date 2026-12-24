import { BeforeApplicationShutdown, ExecutionContext, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'crypto';
import { isIP } from 'net';
import { Readable } from 'stream';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiKeyGuard, ApiKeyPayload } from '../../common/guards/api-key.guard';
import { PROJECT_ACTIVATING_RETRY_SECONDS, ProjectActivatingException, ProjectDeactivatedException } from '../../common/project-hold';
import { CustomDomainsService } from '../custom-domains/custom-domains.service';
import { StorageService } from '../storage/storage.service';
import { ConcurrencyGate } from '../admission/concurrency-gate';
import { decryptRequired, encryptRequired } from '../../common/crypto/field-crypto';
import { ASYNC_MAX_BODY_BYTES, ASYNC_MAX_HEADER_BYTES } from './function-triggers.constants';
import { mintEgressToken, sha256Hex } from '../../common/net/fn-wire';
import { EdgeFunctionsGatesService, FUNCTIONS_SUSPENDED_MESSAGE } from './edge-functions-gates.service';
import { FUNCTION_RUNTIME, FunctionRuntime } from './function-runtime';
import { FunctionLimits, FunctionLimitsService } from './function-limits';
import { FUNCTIONS_BUCKET, FUNCTION_SLUG_RE, isAllowedSecretName } from './edge-functions.constants';
import { FunctionUsageService } from './function-usage.service';
import { FunctionInvocationsService, InvocationStatus } from './function-invocations.service';
import { egressAllowList } from './function-egress';
import { dbPathSetting, FunctionDbService, functionDbUrl } from './function-db.service';
import { readCapped, readJsonCapped, RELAY_BODY_MAX } from './router-function-runtime';
import { MetricsService } from '../health/metrics.service';
import { recordColdStart, recordFunctionCall, recordRelayError } from './functions-metrics';
import { RedisService } from '../redis/redis.service';
import { FunctionEnvStampService } from './function-env-stamp.service';
import { CLIENT_LIBRARY_HEADERS, CORS_METHODS, deniedAppScheme, FunctionCorsOptions, FunctionInvokeOptions, invokeOptionsOf, originAllowed } from './function-invoke-options';

/** Machine codes of relay errors (client contract v1). */
export type RelayCode =
  | 'function_not_found'
  | 'functions_disabled'
  | 'unauthorized'
  | 'forbidden'
  | 'payload_too_large'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'function_crashed'
  | 'runtime_unavailable'
  | 'function_timeout'
  | 'project_deactivated'
  | 'project_activating';

export class RelayError extends Error {
  constructor(
    readonly status: number,
    readonly code: RelayCode | string,
    message: string,
    /** Seconds for `Retry-After` (rate limits). */
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

/** Request headers never forwarded to a function. */
const DROP_INBOUND = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authorization',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'content-length',
  'x-region',
  'forwarded',
  'x-real-ip',
]);
/** Response headers never passed back from a function. */
const DROP_OUTBOUND = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'content-length', 'x-bf-relay-error', 'x-relay-error', 'sb-error-code']);
/** Media types a browser would render as a page or run as script on our origin. */
/** Response headers a function may not send on the shared API origin (they act on the whole origin). */
const SHARED_ORIGIN_DROP = new Set([
  'clear-site-data',
  'refresh',
  'link',
  'service-worker-allowed',
  'content-security-policy-report-only',
  'reporting-endpoints',
  'report-to',
  'nel',
  'origin-agent-cluster',
  'access-control-allow-credentials',
  // LOW-2: these act on the whole API origin in the visitor's browser (HSTS reset, other transports).
  'strict-transport-security',
  'alt-svc',
  'set-cookie',
]);
/** A redirect a function may send on the shared origin: a path on the same origin only (no open redirect, LOW-2). */
const SAME_ORIGIN_PATH = /^\/(?![/\\])[^\s\x00-\x1f\\]*$/;
/**
 * An app link a 3xx may send on the shared origin (M6b, the OAuth callback returning to a mobile app): a custom URL
 * scheme such as `myapp://auth/callback` or `com.example.app:/oauth2redirect`, and only one the function's owner listed
 * in its `redirectSchemes` invoke option. Never a scheme a browser or the operating system handles itself (web,
 * script, data, file, browser launchers such as `googlechromes:` or `x-safari-https:`, `ms-*` and other OS handlers:
 * that would be an open redirect on our origin), whatever the list says, and nothing with white space, control
 * characters or backslashes. Nothing is allowed by default: a dotted scheme is not proof of an app's own scheme
 * (`microsoft.windows.camera:` is an OS handler).
 */
const APP_LINK = /^([a-z][a-z0-9+.-]{0,63}):[^\s\x00-\x1f\x7f\\]{1,2048}$/i;
export function isAppLink(value: string, allowed: readonly string[] | null | undefined): boolean {
  const m = APP_LINK.exec(value);
  if (!m || !allowed?.length) return false;
  const scheme = m[1].toLowerCase();
  return allowed.includes(scheme) && !deniedAppScheme(scheme);
}
/** Request headers a preflight handed to its function never carries (it was not authenticated). */
const PREFLIGHT_STRIP = new Set(['authorization', 'apikey', 'cookie']);
/**
 * Preflights one address may send to one function a minute when the function answers its own (cors.mode "function"),
 * in every auth mode: a preflight runs the function without a key. Browsers cache a preflight answer (5 s without
 * Access-Control-Max-Age), so a real page stays far below this.
 */
export const PREFLIGHT_PER_MINUTE = 120;
/** Headers the event queue itself sets on a database event (FunctionEventsService.deliver); never a caller's. */
const EVENT_QUEUE_HEADERS = new Set(['x-bf-event-table']);
/** CORS headers the platform's middleware sets; removed when a function's own CORS options apply. */
const CORS_RESPONSE_HEADERS = ['access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers', 'access-control-max-age', 'access-control-expose-headers', 'access-control-allow-credentials'];
/** Response headers a browser page may read on a function's answer under custom CORS options. */
const FUNCTION_EXPOSE_HEADERS = ['x-relay-error', 'x-bf-relay-error', 'sb-error-code', 'x-bf-invocation-id', 'content-length', 'content-disposition', 'location', 'retry-after'];
/** Reloads (need_bundle) of one function on this API process per minute; past it the call is refused (HIGH-1). */
const MAX_RELOADS_PER_MINUTE = 6;
/** Egress grants of running functions are valid for one window plus one, and renewed through the environment digest. */
const EGRESS_GRANT_WINDOW_MS = 12 * 3_600_000;
const ACTIVE_CONTENT = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript|application\/x-javascript|text\/xsl)\b/i;

interface FunctionRow {
  id: string;
  slug: string;
  authMode: string;
  enabled: boolean;
  activeVersionId: string | null;
  invokeOptions?: unknown;
}

const FUNCTION_SELECT = { id: true, slug: true, authMode: true, enabled: true, activeVersionId: true, invokeOptions: true } as const;

interface ProjectRow {
  id: string;
  anonKey: string | null;
  serviceKey: string | null;
  supabaseCompat: boolean;
  modules: unknown;
  teamId?: string;
  /** The team's first owner (the account), for the router's per-account cap. */
  accountId?: string;
}


/**
 * The invocation gateway: `ALL /api/functions/v1/<slug>[/sub]` (plan 3.4, client contract v1).
 *
 * Order: server switch and kill flag (an ordinary 404 while either is off), caller and project (key, path
 * form or custom domain), project switch and plan, function lookup, auth mode, monthly quota, the gateway's
 * own concurrency budget, body size, then relay to the runtime through the router. A runtime that does not
 * hold the active version answers `need_bundle`; the gateway then pushes bundle and environment and retries
 * once. Request bodies are read in full (at most the plan's body cap) so that the retry is possible; response
 * bodies stream. Every relay error carries `x-bf-relay-error: true`, `x-relay-error: true` and `sb-error-code`.
 *
 * Service key and secrets reach only the runtime (in the load call, signed, never in a response or a log).
 */
@Injectable()
export class FunctionsGatewayService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(FunctionsGatewayService.name);
  private readonly gate: ConcurrencyGate;
  private readonly maxInflight: number;
  /** Calls in flight per project on this API process (F7: one project cannot take the whole pool). */
  private readonly inflight = new Map<string, number>();
  private totalInflight = 0;
  /** Calls of Free-plan projects in flight on this process, and the most they may hold together (pool-fill rule). */
  private freeInflight = 0;
  private readonly maxFreeInflight: number;
  private readonly projectCache = new Map<string, { at: number; stamp: string | null; project: ProjectRow; secrets: Array<{ name: string; digest: string }> }>();
  /** Per-address counters of public functions when Redis cannot be reached (this process only). */
  private readonly localRate = new Map<string, { window: number; n: number }>();
  /** Scheduled (cron) runs in flight on this process: not HTTP requests, so the server's close does not wait for them. */
  private scheduledInflight = 0;
  /** Recent reloads per function on this process (HIGH-1): a function cannot make every call a reload. */
  private readonly reloads = new Map<string, number[]>();
  /** Event and asynchronous deliveries in flight on this process (Stage 16): the shutdown drain waits for them too. */
  private eventInflight = 0;
  /** The queue behind `Prefer: respond-async` (FunctionEventsService registers itself; absent = calls stay synchronous). */
  private asyncSink?: AsyncInvokeSink;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly storage: StorageService,
    private readonly limits: FunctionLimitsService,
    private readonly apiKeyGuard: ApiKeyGuard,
    @Inject(FUNCTION_RUNTIME) private readonly runtime: FunctionRuntime,
    @Optional() private readonly usage?: FunctionUsageService,
    @Optional() private readonly invocations?: FunctionInvocationsService,
    @Optional() private readonly customDomains?: CustomDomainsService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly envStamp?: FunctionEnvStampService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly dbPath?: FunctionDbService,
  ) {
    this.maxInflight = Math.max(1, this.config.get<number>('edgeFunctions.gatewayMaxInflight') ?? 200);
    this.gate = new ConcurrencyGate({ maxInflight: this.maxInflight, maxWaiting: 100, maxWaitMs: 2000 });
    const share = Number(this.config.get<number>('edgeFunctions.gatewayFreeShare') ?? 0.5);
    this.maxFreeInflight = Math.max(1, Math.floor(this.maxInflight * (Number.isFinite(share) ? Math.min(1, Math.max(0.05, share)) : 0.5)));
  }

  /** Limits and tier of the project (tier: Free-plan projects share part of the pool only). */
  private async planOf(projectId: string): Promise<{ limits: FunctionLimits; freeTier: boolean }> {
    if (typeof this.limits.planForProject === 'function') return this.limits.planForProject(projectId);
    return { limits: await this.limits.forProject(projectId), freeTier: false };
  }

  /** Entry point of the controller. Never throws once the server gates are open: every failure is a relay answer. */
  async handle(req: any, res: any, slugRaw: string, subpath: string): Promise<void> {
    const preflight = isPreflight(req);
    // Gates 1 and 2: closed means the route does not exist (the API's ordinary 404, not a relay error). A browser
    // preflight gets the platform's CORS answer, as on any other path.
    if (await this.gates.platformOpen()) {
      if (preflight) {
        endPreflight(res);
        return;
      }
      throw new NotFoundException('Cannot ' + req.method + ' ' + String(req.originalUrl ?? req.url).split('?')[0]);
    }
    // A preflight carries no key: the platform answers it unless the function asked to answer its own (Stage 15).
    let preflightProject: string | null = null;
    if (preflight) {
      const p = await this.preflight(req, res, String(slugRaw ?? ''));
      if (!p) return;
      preflightProject = p;
    }
    const started = Date.now();
    const invocationId = randomUUID();
    let ctx: { projectId: string; functionId: string; slug: string; versionId: string | null } | null = null;
    try {
      const slug = String(slugRaw ?? '');
      if (!FUNCTION_SLUG_RE.test(slug)) throw new RelayError(404, 'function_not_found', 'No function with this name.');
      // A preflight handed to the function is anonymous: whatever credentials it carries are never checked, used or
      // forwarded (relay strips them), so its project is the one the URL or custom domain named.
      if (!preflightProject) this.refusePlatformCredentials(req);
      const caller = preflightProject ? { projectId: preflightProject, payload: null } : await this.identify(req);
      const projectId = caller.projectId;

      // Gates 3 and 4 read the database on every call: a root suspension or a switch turned off applies at once.
      const state = await this.gates.projectState(projectId);
      if (state.suspension) throw new RelayError(403, 'functions_disabled', FUNCTIONS_SUSPENDED_MESSAGE);
      if (!state.switchOn) throw new RelayError(403, 'functions_disabled', 'Functions are not enabled for this project.');
      if (!(await this.gates.planIncluded(projectId))) throw new RelayError(403, 'functions_disabled', "Functions are not included in this team's plan.");

      const fn = (await this.prisma.edgeFunction.findFirst({
        where: { projectId, slug, deletedAt: null },
        select: FUNCTION_SELECT,
      })) as FunctionRow | null;
      if (!fn || !fn.enabled || !fn.activeVersionId) throw new RelayError(404, 'function_not_found', 'No function with this name is deployed.');
      ctx = { projectId, functionId: fn.id, slug, versionId: fn.activeVersionId };
      const options = invokeOptionsOf(fn.invokeOptions);

      // A preflight reaches this point only for a function that answers its own (cors.mode "function"). It skips the
      // auth mode (a browser sends no key on a preflight), so it is held to its own per-address limit in every mode.
      if (!preflight) this.assertAuthMode(fn.authMode, caller.payload);
      else await this.assertRate(fn.id, req, PREFLIGHT_PER_MINUTE, 'pf');
      // Before the quota: calls past the per-address limit never count against the month (Stage 15).
      if (fn.authMode === 'public' && options.rateLimit) await this.assertRate(fn.id, req, options.rateLimit.perMinute);

      // Stage 16: `Prefer: respond-async` queues the call and answers 202 with its id; it is counted when it runs.
      if (!preflight && this.asyncSink?.asyncEnabled() && wantsAsync(req)) {
        await this.acceptAsync(req, res, { projectId, fn, subpath, caller: caller.payload });
        return;
      }

      const { limits, freeTier } = await this.planOf(projectId);
      // A preflight carries no key, so it never counts against the month's call quota (it has its own per-address limit).
      if (this.usage && !preflight && !(await this.usage.admit(projectId, limits))) {
        throw new RelayError(429, 'quota_exceeded', `This project has used its ${limits.invocationsMonth} function calls for this month. Upgrade the plan for more.`);
      }

      const release = await this.enter(projectId, limits, freeTier);
      try {
        // A preflight's body is never read or relayed.
        const body = preflight ? null : await this.readBody(req, limits.maxBodyBytes);
        await this.relay(req, res, { projectId, fn, subpath, body, limits, invocationId, sharedOrigin: !req.customDomainProjectId, caller: caller.payload, options, preflight });
      } finally {
        release();
      }
      const cutAt = typeof (res as any).__bfTooLarge === 'number' ? ((res as any).__bfTooLarge as number) : null;
      if (cutAt !== null) {
        recordRelayError(this.metrics, 502, 'response_too_large');
        this.finish(ctx, invocationId, started, 502, 'error', `The response was larger than ${cutAt} bytes (response_too_large) and was cut; the caller saw a broken connection.`, 'http', (res as any).__bfCold === true ? true : undefined);
      } else {
        this.finish(ctx, invocationId, started, res.statusCode, res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'error' : 'ok', null, 'http', (res as any).__bfCold === true ? true : undefined);
      }
    } catch (err) {
      if (err instanceof NotFoundException) throw err;
      const relay = this.toRelay(err);
      recordRelayError(this.metrics, relay.status, String(relay.code));
      if (!res.headersSent) this.sendRelay(res, relay);
      else res.destroy?.();
      if (ctx) this.finish(ctx, invocationId, started, relay.status, this.statusOf(relay), relay.message);
    }
  }

  /**
   * How many calls one project may have in flight on this API process right now (F7). Never more than twice its plan
   * concurrency nor an eighth of the pool; once the pool is half full, no more than an equal share among the
   * projects with calls in flight, so a few busy projects cannot starve the others.
   */
  projectCap(projectId: string, concurrency: number): number {
    let cap = Math.max(1, Math.min(concurrency * 2, Math.floor(this.maxInflight / 8)));
    if (this.totalInflight >= this.maxInflight / 2) {
      const active = this.inflight.size + (this.inflight.has(projectId) ? 0 : 1);
      cap = Math.min(cap, Math.max(1, Math.floor(this.maxInflight / active)));
    }
    return cap;
  }

  /**
   * Admission of one call (HTTP or schedule) to the per-project cap, the free share and the process pool.
   * Free-plan projects together hold at most `maxFreeInflight` calls (pool-fill rule, Stage 19), so a crowd of
   * free accounts cannot take the budget paid projects need. Returns the release.
   */
  private async enter(projectId: string, limits: { concurrency: number }, freeTier = false): Promise<() => void> {
    const mine = this.inflight.get(projectId) ?? 0;
    if (mine >= this.projectCap(projectId, limits.concurrency)) throw new RelayError(429, 'rate_limited', 'This project has too many function calls in flight; try again shortly.');
    if (freeTier && this.freeInflight >= this.maxFreeInflight) {
      throw new RelayError(429, 'rate_limited', 'Free-plan function capacity is busy right now; try again shortly, or upgrade the plan for reserved capacity.');
    }
    this.inflight.set(projectId, mine + 1);
    this.totalInflight++;
    if (freeTier) this.freeInflight++;
    let slot;
    try {
      slot = await this.gate.acquire();
    } catch (err) {
      this.leave(projectId, freeTier);
      throw err;
    }
    if (slot.decision === 'shed_full' || slot.decision === 'shed_timeout') {
      this.leave(projectId, freeTier);
      throw new RelayError(429, 'rate_limited', 'Too many function calls are in flight; try again shortly.');
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      slot.release();
      this.leave(projectId, freeTier);
    };
  }

  /** In-flight figures of this process (root console). */
  inflightSnapshot(): { total: number; free: number; maxInflight: number; maxFreeInflight: number; projects: number } {
    return { total: this.totalInflight, free: this.freeInflight, maxInflight: this.maxInflight, maxFreeInflight: this.maxFreeInflight, projects: this.inflight.size };
  }

  private leave(projectId: string, freeTier = false): void {
    if (freeTier) this.freeInflight = Math.max(0, this.freeInflight - 1);
    this.totalInflight = Math.max(0, this.totalInflight - 1);
    const n = (this.inflight.get(projectId) ?? 1) - 1;
    if (n <= 0) this.inflight.delete(projectId);
    else this.inflight.set(projectId, n);
  }

  private statusOf(r: RelayError): InvocationStatus {
    if (r.code === 'function_timeout') return 'timeout';
    if (r.code === 'function_crashed') return 'crashed';
    if (r.status >= 500) return 'error';
    return 'rejected';
  }

  private finish(
    ctx: { projectId: string; functionId: string; slug: string; versionId: string | null },
    id: string,
    started: number,
    httpStatus: number,
    status: InvocationStatus,
    error: string | null,
    trigger: 'http' | 'cron' | 'event' | 'async' = 'http',
    coldStart?: boolean,
  ) {
    const durationMs = Date.now() - started;
    // The metrics labels know http and cron; event and asynchronous runs are counted with http until they get their own.
    recordFunctionCall(this.metrics, trigger === 'cron' ? 'cron' : 'http', status, durationMs);
    void this.usage?.recordCompute(ctx.projectId, durationMs).catch(() => undefined);
    void this.invocations
      ?.record({ id, projectId: ctx.projectId, functionId: ctx.functionId, slug: ctx.slug, versionId: ctx.versionId, status, httpStatus, durationMs, trigger, startedAt: new Date(started), error, coldStart })
      .catch(() => undefined);
  }

  private toRelay(err: unknown): RelayError {
    if (err instanceof RelayError) return err;
    const status = (err as any)?.getStatus?.();
    if (status === 401) return new RelayError(401, 'unauthorized', String((err as any)?.message ?? 'Unauthorized'));
    if (status === 403) return new RelayError(403, 'forbidden', String((err as any)?.message ?? 'Forbidden'));
    if (status === 400) return new RelayError(400, 'bad_request', String((err as any)?.message ?? 'Bad request'));
    // The project stays closed, or is being opened right now: the same codes as on the other routes.
    if (err instanceof ProjectDeactivatedException) return new RelayError(423, 'project_deactivated', err.message);
    if (err instanceof ProjectActivatingException) return new RelayError(503, 'project_activating', err.message, PROJECT_ACTIVATING_RETRY_SECONDS);
    if (status === 503) return new RelayError(503, 'runtime_unavailable', 'The service is temporarily unavailable.');
    this.logger.error(`Function gateway failed: ${(err as Error)?.message ?? err}`);
    return new RelayError(502, 'function_crashed', 'The call could not be completed.');
  }

  sendRelay(res: any, r: RelayError): void {
    const body = JSON.stringify({ code: r.code, message: r.message });
    res.status(r.status);
    res.setHeader('content-type', 'application/json');
    res.setHeader('x-bf-relay-error', 'true');
    res.setHeader('x-relay-error', 'true');
    res.setHeader('sb-error-code', String(r.code).toUpperCase());
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('cache-control', 'no-store');
    if (r.retryAfter) res.setHeader('retry-after', String(r.retryAfter));
    res.end(body);
  }

  /**
   * A dashboard session token (master realm) or a platform token (`bf_pat_`) is never accepted here and never
   * forwarded to customer code (T8).
   */
  private refusePlatformCredentials(req: any): void {
    const auth = String(req.headers?.authorization ?? '');
    const token = /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '').trim() : '';
    const apikey = String(req.headers?.apikey ?? '');
    for (const t of [token, apikey]) {
      if (!t) continue;
      if (t.startsWith('bf_pat_')) throw new RelayError(401, 'unauthorized', 'Platform tokens cannot call functions; use a project key.');
      const parts = t.split('.');
      if (parts.length === 3) {
        try {
          const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
          if (typeof claims?.iss === 'string' && /\/realms\/master\/?$/.test(claims.iss)) {
            throw new RelayError(401, 'unauthorized', 'Dashboard sessions cannot call functions; use a project key and, for a signed-in user, the user access token.');
          }
        } catch (err) {
          if (err instanceof RelayError) throw err;
        }
      }
    }
  }

  /** The caller's project and, with a key, the guard's verdict (key, role, verified user token). */
  private async identify(req: any): Promise<{ projectId: string; payload: ApiKeyPayload | null }> {
    const hasKey = !!req.headers?.apikey || typeof req.query?.apikey === 'string';
    if (hasKey) {
      const context = {
        switchToHttp: () => ({ getRequest: () => req, getResponse: () => req.res }),
        getHandler: () => FunctionsGatewayService.prototype.handle,
        getClass: () => FunctionsGatewayService,
      } as unknown as ExecutionContext;
      await this.apiKeyGuard.canActivate(context); // throws 401/403 on an invalid key or token
      const payload = req.apiKeyPayload as ApiKeyPayload;
      // The path form names a project: it must be the key's.
      const named = req.headers?.['x-bf-project'];
      if (typeof named === 'string' && named && named !== payload.projectId) {
        throw new RelayError(403, 'forbidden', 'This API key does not belong to the requested project.');
      }
      return { projectId: payload.projectId, payload };
    }
    const host = String(req.headers?.host ?? '');
    req.customDomainProjectId = this.customDomains ? await this.customDomains.projectForHost(host).catch(() => null) : null;
    const named = typeof req.headers?.['x-bf-project'] === 'string' ? req.headers['x-bf-project'] : null;
    if (req.customDomainProjectId && named && named !== req.customDomainProjectId) {
      throw new RelayError(403, 'forbidden', 'This domain serves another project.');
    }
    const projectId = req.customDomainProjectId ?? named;
    if (!projectId || !/^[A-Za-z0-9_-]{1,64}$/.test(projectId)) {
      // Without a key and without the project in the URL there is no project to call (a slug is unique per project only).
      throw new RelayError(401, 'unauthorized', 'Missing apikey. Send the project key in the apikey header; a public function is called without one at /api/p/<projectId>/functions/v1/<name> or on the project\'s custom domain.');
    }
    return { projectId, payload: null };
  }

  private assertAuthMode(mode: string, payload: ApiKeyPayload | null): void {
    if (mode === 'public') return;
    if (!payload) throw new RelayError(401, 'unauthorized', 'This function needs a project key (apikey header).');
    if (mode === 'user' && payload.role !== 'service' && payload.dbRole !== 'authenticated') {
      throw new RelayError(401, 'unauthorized', "This function needs a signed-in user: send the user's access token as a Bearer token with the anon key.");
    }
  }

  private async readBody(req: any, max: number): Promise<Buffer | null> {
    const declared = Number(req.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > max) throw new RelayError(413, 'payload_too_large', `The request body is larger than ${max} bytes.`);
    if (Buffer.isBuffer(req.body)) return req.body;
    if (req.readableEnded) return null;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > max) throw new RelayError(413, 'payload_too_large', `The request body is larger than ${max} bytes.`);
      chunks.push(c as Buffer);
    }
    return chunks.length ? Buffer.concat(chunks) : null;
  }

  private forwardHeaders(req: any, sharedOrigin: boolean, invocationId: string, versionId: string, envDigest: string, preflight = false): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers ?? {})) {
      const lk = k.toLowerCase();
      if (DROP_INBOUND.has(lk) || lk.startsWith('x-bf-') || lk.startsWith('x-forwarded-') || lk === 'x-project-id') continue;
      // Cookies of the shared API origin belong to no customer.
      if (lk === 'cookie' && sharedOrigin) continue;
      // A preflight handed to the function was never authenticated: no credential of it reaches the code.
      if (preflight && PREFLIGHT_STRIP.has(lk)) continue;
      if (typeof v === 'string') out[lk] = v;
      else if (Array.isArray(v)) out[lk] = v.join(', ');
    }
    // The host the API was reached on (the ingress routes by it), never a client's x-forwarded-host (LOW-3); the
    // scheme from Express, which reads x-forwarded-proto only from the trusted proxy hops.
    const host = String(req.headers?.host ?? '').trim();
    out['x-bf-forwarded-host'] = /^[A-Za-z0-9.:[\]-]{1,255}$/.test(host) ? host : 'localhost';
    out['x-bf-forwarded-proto'] = req.protocol === 'http' ? 'http' : 'https';
    // H8: no x-forwarded-* reaches a function (a caller could forge them). The address the platform saw the call come
    // from is passed as x-bf-client-ip, which no caller can send (every inbound x-bf-* is dropped above).
    const ip = clientIp(req);
    if (ip) out['x-bf-client-ip'] = ip;
    out['x-bf-invocation-id'] = invocationId;
    out['x-bf-version-id'] = versionId;
    out['x-bf-env-digest'] = envDigest;
    if (preflight) out['x-bf-preflight'] = '1';
    return out;
  }

  private async relay(
    req: any,
    res: any,
    a: { projectId: string; fn: FunctionRow; subpath: string; body: Buffer | null; limits: FunctionLimits; invocationId: string; sharedOrigin: boolean; caller: ApiKeyPayload | null; options?: FunctionInvokeOptions; preflight?: boolean },
  ): Promise<void> {
    if (!this.runtime.invoke || !this.runtime.load) throw new RelayError(503, 'runtime_unavailable', 'The functions runtime is not available on this server.');
    if (!this.runtime.available()) throw new RelayError(503, 'runtime_unavailable', 'The functions runtime is not reachable; try again shortly.');
    const versionId = a.fn.activeVersionId!;
    const { project, secrets } = await this.projectState(a.projectId);
    const { allow, envDigest } = this.runEnv(versionId, project, secrets, a.limits);
    const rawUrl = String(req.url ?? '');
    const search = rawUrl.includes('?') ? '?' + rawUrl.split('?').slice(1).join('?') : '';
    const cleanSearch = this.stripGatewayParams(search);
    const abort = new AbortController();
    res.on?.('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    const wall = setTimeout(() => abort.abort(), a.limits.wallClockMs + 5_000);
    try {
      let up: Response;
      try {
        up = await this.callWithLoad(
          {
            projectId: a.projectId,
            slug: a.fn.slug,
            subpath: a.subpath,
            search: cleanSearch,
            method: req.method,
            headers: this.forwardHeaders(req, a.sharedOrigin, a.invocationId, versionId, envDigest, a.preflight === true),
            body: a.preflight ? null : a.body,
            wallClockMs: a.limits.wallClockMs,
            signal: abort.signal,
            ownerId: project.teamId,
            accountId: project.accountId,
          },
          () => this.load(a.projectId, a.fn, versionId, envDigest, project, secrets, allow, a.limits),
          `${a.projectId}/${a.fn.slug}`,
        );
      } catch (err) {
        if (err instanceof RelayError) throw err;
        if (abort.signal.aborted && !res.writableEnded && !(res.destroyed ?? false)) {
          throw new RelayError(504, 'function_timeout', 'The function did not answer within its wall-clock limit.');
        }
        throw new RelayError(503, 'runtime_unavailable', 'The functions runtime is not reachable; try again shortly.');
      }
      await this.writeResponse(res, up, a.sharedOrigin, a.limits.maxBodyBytes, a.options?.cors ?? null, typeof req.headers?.origin === 'string' ? req.headers.origin : undefined, a.options?.redirectSchemes ?? null);
    } finally {
      clearTimeout(wall);
    }
  }

  /** One call to the runtime; a runtime that does not hold the version answers need_bundle, then load and retry once. */
  private async callWithLoad(r: Parameters<NonNullable<FunctionRuntime['invoke']>>[0], load: () => Promise<void>, fnKey: string): Promise<Response> {
    let up = await this.runtime.invoke!(r);
    // The relay marker is kept by the runtime client only on answers the router proves (HIGH-1).
    if (up.status === 409 && up.headers.get('x-bf-relay-error') === 'true') {
      const j = (await readJsonCapped(up)) as { code?: string } | null;
      if (j?.code !== 'need_bundle') throw new RelayError(502, 'function_crashed', 'The runtime refused the call.');
      this.countReload(fnKey);
      await load();
      up = await this.runtime.invoke!(r);
    }
    return up;
  }

  /** At most MAX_RELOADS_PER_MINUTE loads of one function per minute on this process, or the call is refused. */
  private countReload(fnKey: string): void {
    const now = Date.now();
    const recent = (this.reloads.get(fnKey) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= MAX_RELOADS_PER_MINUTE) {
      this.reloads.set(fnKey, recent);
      this.logger.warn(`Function ${fnKey} asked for its bundle ${recent.length} times in a minute; call refused`);
      throw new RelayError(503, 'runtime_unavailable', 'The function is being reloaded too often; try again shortly.');
    }
    recent.push(now);
    this.reloads.set(fnKey, recent);
    // Forget functions with no reload in the last minute (never a wholesale clear, which would reset the limit).
    if (this.reloads.size > 1000) for (const [k, ts] of this.reloads) if (!ts.some((t) => now - t < 60_000)) this.reloads.delete(k);
  }

  /**
   * A cron run (Stage 4): POST with the schedule's payload, `x-bf-trigger: cron`, as the service role. Never wakes a
   * paused project, never retries. Returns the outcome for the schedule row; records the invocation like any call.
   */
  async invokeScheduled(projectId: string, functionId: string, payload: unknown): Promise<{ status: InvocationStatus | 'skipped'; httpStatus: number | null; error?: string }> {
    if (await this.gates.platformOpen()) return { status: 'skipped', httpStatus: null, error: 'Functions are switched off on this server.' };
    const live = await this.prisma.project.findFirst({ where: { id: projectId }, select: { status: true } });
    if (!live || live.status !== 'ACTIVE') return { status: 'skipped', httpStatus: null, error: 'The project is not active.' };
    const state = await this.gates.projectState(projectId);
    if (state.suspension) return { status: 'skipped', httpStatus: null, error: FUNCTIONS_SUSPENDED_MESSAGE };
    if (!state.switchOn) return { status: 'skipped', httpStatus: null, error: 'Functions are not enabled for this project.' };
    if (!(await this.gates.planIncluded(projectId))) return { status: 'skipped', httpStatus: null, error: "Functions are not included in this team's plan." };
    const fn = (await this.prisma.edgeFunction.findFirst({
      where: { id: functionId, projectId, deletedAt: null },
      select: { id: true, slug: true, authMode: true, enabled: true, activeVersionId: true },
    })) as FunctionRow | null;
    if (!fn || !fn.enabled || !fn.activeVersionId) return { status: 'skipped', httpStatus: null, error: 'The function is disabled or has no active version.' };

    const started = Date.now();
    const invocationId = randomUUID();
    const ctx = { projectId, functionId: fn.id, slug: fn.slug, versionId: fn.activeVersionId };
    const { limits, freeTier } = await this.planOf(projectId);
    if (this.usage && !(await this.usage.admit(projectId, limits))) {
      this.finish(ctx, invocationId, started, 429, 'rejected', 'Monthly call quota reached.', 'cron');
      return { status: 'rejected', httpStatus: 429, error: 'Monthly call quota reached.' };
    }
    // Same admission as an HTTP call (N5): the project's cap and the process pool.
    let release: () => void;
    try {
      release = await this.enter(projectId, limits, freeTier);
    } catch (err) {
      const r = this.toRelay(err);
      recordRelayError(this.metrics, r.status, String(r.code));
      this.finish(ctx, invocationId, started, r.status, 'rejected', r.message, 'cron');
      return { status: 'rejected', httpStatus: r.status, error: r.message };
    }
    const abort = new AbortController();
    const wall = setTimeout(() => abort.abort(), limits.wallClockMs + 5_000);
    this.scheduledInflight++;
    try {
      if (!this.runtime.invoke || !this.runtime.load || !this.runtime.available()) throw new RelayError(503, 'runtime_unavailable', 'The functions runtime is not reachable.');
      const versionId = fn.activeVersionId;
      const { project, secrets } = await this.projectState(projectId);
      const { allow, envDigest } = this.runEnv(versionId, project, secrets, limits);
      const body = Buffer.from(JSON.stringify(payload ?? null));
      const key = project.serviceKey ?? '';
      const up = await this.callWithLoad(
        {
          projectId,
          slug: fn.slug,
          subpath: '',
          search: '',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            apikey: key,
            authorization: `Bearer ${key}`,
            'x-bf-trigger': 'cron',
            'x-bf-forwarded-host': 'localhost',
            'x-bf-forwarded-proto': 'https',
            'x-bf-invocation-id': invocationId,
            'x-bf-version-id': versionId,
            'x-bf-env-digest': envDigest,
          },
          body: body.length > limits.maxBodyBytes ? null : body,
          wallClockMs: limits.wallClockMs,
          signal: abort.signal,
          ownerId: project.teamId,
            accountId: project.accountId,
        },
        () => this.load(projectId, fn, versionId, envDigest, project, secrets, allow, limits),
        `${projectId}/${fn.slug}`,
      );
      const relayed = up.headers.get('x-bf-relay-error') === 'true';
      if (up.headers.get('x-bf-cold-start') === '1') recordColdStart(this.metrics, 'cron');
      let code: string | undefined;
      if (relayed) {
        const c = ((await readJsonCapped(up)) as { code?: unknown } | null)?.code;
        code = typeof c === 'string' ? c.slice(0, 64) : undefined;
        recordRelayError(this.metrics, up.status, code ?? 'other');
      }
      else await up.body?.cancel().catch(() => undefined);
      const status: InvocationStatus = code === 'function_timeout' ? 'timeout' : code === 'function_crashed' ? 'crashed' : up.status >= 400 ? 'error' : 'ok';
      const error = relayed ? `Runtime answered ${code ?? up.status}` : null;
      this.finish(ctx, invocationId, started, up.status, status, error, 'cron', up.headers.get('x-bf-cold-start') === '1' ? true : undefined);
      return { status, httpStatus: up.status, ...(error ? { error } : {}) };
    } catch (err) {
      const relay = err instanceof RelayError ? err : abort.signal.aborted ? new RelayError(504, 'function_timeout', 'The function did not answer within its wall-clock limit.') : this.toRelay(err);
      recordRelayError(this.metrics, relay.status, String(relay.code));
      this.finish(ctx, invocationId, started, relay.status, this.statusOf(relay), relay.message, 'cron');
      return { status: this.statusOf(relay), httpStatus: relay.status, error: relay.message };
    } finally {
      clearTimeout(wall);
      this.scheduledInflight = Math.max(0, this.scheduledInflight - 1);
      release();
    }
  }

  /** FunctionEventsService registers the asynchronous-call queue here (it needs this service, so not the other way). */
  setAsyncSink(sink: AsyncInvokeSink | undefined): void {
    this.asyncSink = sink;
  }

  /**
   * `Prefer: respond-async` (Stage 16): the call is checked like a synchronous one (gates, key, auth mode, per-address
   * limit), refused at once when the month's quota is used up, then stored and answered with 202, its id and the status
   * path. It runs (and is counted) when the queue delivers it, with retries. The caller's credentials are kept as the
   * role of the project key and, for a user token, the token encrypted (removed once the call is finished).
   */
  private async acceptAsync(req: any, res: any, a: { projectId: string; fn: FunctionRow; subpath: string; caller: ApiKeyPayload | null }): Promise<void> {
    const { limits } = await this.planOf(a.projectId);
    const used = this.usage ? await this.usage.current(a.projectId).catch(() => null) : null;
    if (used && used.invocationsMonth >= limits.invocationsMonth) {
      throw new RelayError(429, 'quota_exceeded', `This project has used its ${limits.invocationsMonth} function calls for this month. Upgrade the plan for more.`);
    }
    const cap = Math.min(limits.maxBodyBytes, ASYNC_MAX_BODY_BYTES);
    const body = await this.readBody(req, cap);
    // An asynchronous call is stored until it runs, so its body is capped lower than a synchronous one.
    if (body && body.length > cap) throw new RelayError(413, 'payload_too_large', `An asynchronous call's body may be at most ${cap} bytes.`);
    const auth = asyncCredentials(req, a.caller);
    if (auth.bearer === 'user') {
      try {
        auth.tokenEnc = encryptRequired(bearerOf(req));
      } catch {
        throw new RelayError(400, 'bad_request', 'Asynchronous calls with a user token are not available on this server; call synchronously.');
      }
    }
    const rawUrl = String(req.url ?? '');
    const search = this.stripGatewayParams(rawUrl.includes('?') ? '?' + rawUrl.split('?').slice(1).join('?') : '');
    const { id } = await this.asyncSink!.enqueueAsync({
      projectId: a.projectId,
      functionId: a.fn.id,
      request: {
        method: String(req.method ?? 'POST').toUpperCase(),
        subpath: a.subpath,
        search,
        headers: asyncHeaders(req),
        body: body && body.length ? body.toString('base64') : null,
        auth,
      },
    });
    const original = String(req.originalUrl ?? req.url ?? '').split('?')[0];
    const at = original.indexOf('/functions/v1/');
    const statusPath = `${at >= 0 ? original.slice(0, at) : ''}/functions/v1/_invocations/${id}`;
    res.status(202);
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('preference-applied', 'respond-async');
    res.setHeader('location', statusPath);
    res.setHeader('x-bf-invocation-id', id);
    res.end(JSON.stringify({ id, status: 'queued', statusUrl: statusPath }));
  }

  /**
   * `GET /functions/v1/_invocations/<id>`: the state of one asynchronous call, for a caller with a key of the call's
   * project (or, for a public function, the project named by the URL or custom domain). Never the function's answer.
   */
  async asyncStatus(req: any, res: any, id: string): Promise<void> {
    if (await this.gates.platformOpen()) throw new NotFoundException('Cannot GET ' + String(req.originalUrl ?? req.url).split('?')[0]);
    try {
      this.refusePlatformCredentials(req);
      const caller = await this.identify(req);
      const view = /^[0-9a-f-]{36}$/i.test(String(id ?? '')) && this.asyncSink ? await this.asyncSink.asyncStatus(caller.projectId, id) : null;
      if (!view) throw new RelayError(404, 'invocation_not_found', 'No asynchronous call with this id in this project.');
      if (!caller.payload && view.authMode !== 'public') throw new RelayError(401, 'unauthorized', 'Send the project key (apikey header) to read this call.');
      const { authMode: _mode, ...out } = view;
      res.status(200);
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.setHeader('x-content-type-options', 'nosniff');
      res.end(JSON.stringify(out));
    } catch (err) {
      this.sendRelay(res, this.toRelay(err));
    }
  }

  /**
   * One delivery of an event or of an asynchronous call (Stage 16): the same checks and admission as a scheduled run,
   * then one call to the runtime. Never throws. The outcome tells the queue what to do:
   *  - delivered: the function answered 1xx-3xx;
   *  - retry: a 5xx, 408 or 429 of the function, a timeout, a crash or the runtime out of reach (counts an attempt);
   *  - busy: this process or the project has no free slot, or the server switch is off (no attempt counted);
   *  - fail: the function refused it (other 4xx), or the project or function cannot run it (gates, quota, no version).
   * The body is signed: `x-bf-event-signature: t=<unix>,v1=<hex HMAC-SHA256(service key, "<t>.<body>")>`.
   */
  async invokeEvent(e: {
    projectId: string;
    functionId: string;
    eventId: string;
    eventType: string;
    attempt: number;
    trigger: 'event' | 'async';
    method: string;
    subpath: string;
    search: string;
    headers: Record<string, string>;
    body: Buffer | null;
    /** async: which project key the caller used, and an encrypted user token. */
    auth?: AsyncAuth;
  }): Promise<EventOutcome> {
    if (await this.gates.platformOpen()) return { outcome: 'busy', httpStatus: null, error: 'Functions are switched off on this server.' };
    const live = await this.prisma.project.findFirst({ where: { id: e.projectId }, select: { status: true } });
    if (!live || live.status !== 'ACTIVE') return { outcome: 'fail', httpStatus: null, error: 'The project is not active.' };
    const state = await this.gates.projectState(e.projectId);
    if (state.suspension) return { outcome: 'fail', httpStatus: null, error: FUNCTIONS_SUSPENDED_MESSAGE };
    if (!state.switchOn) return { outcome: 'fail', httpStatus: null, error: 'Functions are not enabled for this project.' };
    if (!(await this.gates.planIncluded(e.projectId))) return { outcome: 'fail', httpStatus: null, error: "Functions are not included in this team's plan." };
    const fn = (await this.prisma.edgeFunction.findFirst({
      where: { id: e.functionId, projectId: e.projectId, deletedAt: null },
      select: { id: true, slug: true, authMode: true, enabled: true, activeVersionId: true },
    })) as FunctionRow | null;
    if (!fn || !fn.enabled || !fn.activeVersionId) return { outcome: 'fail', httpStatus: null, error: 'The function is disabled, deleted or has no active version.' };

    const started = Date.now();
    const invocationId = randomUUID();
    const ctx = { projectId: e.projectId, functionId: fn.id, slug: fn.slug, versionId: fn.activeVersionId };
    const { limits, freeTier } = await this.planOf(e.projectId);
    if (e.body && e.body.length > limits.maxBodyBytes) return { outcome: 'fail', httpStatus: 413, error: 'The event body is larger than the plan allows.' };
    let release: () => void;
    try {
      release = await this.enter(e.projectId, limits, freeTier);
    } catch {
      return { outcome: 'busy', httpStatus: 429, error: 'No free slot for this project right now.' };
    }
    if (this.usage && !(await this.usage.admit(e.projectId, limits))) {
      release();
      this.finish(ctx, invocationId, started, 429, 'rejected', 'Monthly call quota reached.', e.trigger);
      return { outcome: 'fail', httpStatus: 429, error: 'Monthly call quota reached.', invocationId };
    }
    const abort = new AbortController();
    const wall = setTimeout(() => abort.abort(), limits.wallClockMs + 5_000);
    this.eventInflight++;
    try {
      if (!this.runtime.invoke || !this.runtime.load || !this.runtime.available()) throw new RelayError(503, 'runtime_unavailable', 'The functions runtime is not reachable.');
      const versionId = fn.activeVersionId;
      const { project, secrets } = await this.projectState(e.projectId);
      const { allow, envDigest } = this.runEnv(versionId, project, secrets, limits);
      const body = e.body ?? Buffer.alloc(0);
      const t = Math.floor(Date.now() / 1000);
      const headers: Record<string, string> = { ...e.headers };
      for (const k of Object.keys(headers)) {
        const lk = k.toLowerCase();
        // The queue's own event headers pass on event deliveries only (their headers are built by the platform); an
        // asynchronous call's stored headers came from a caller, so every x-bf-* of theirs is dropped.
        const queueHeader = e.trigger === 'event' && EVENT_QUEUE_HEADERS.has(lk) && /^[^\x00-\x1f\x7f]{1,256}$/.test(String(headers[k]));
        if ((lk.startsWith('x-bf-') && !queueHeader && !(lk === 'x-bf-client-ip' && isIP(headers[k]))) || lk === 'apikey' || lk === 'authorization') delete headers[k];
      }
      Object.assign(headers, credentialHeaders(e.trigger, e.auth, project), {
        'x-bf-trigger': e.trigger,
        'x-bf-event-id': e.eventId,
        'x-bf-event-type': e.eventType,
        'x-bf-event-attempt': String(e.attempt),
        'x-bf-event-project': e.projectId,
        'x-bf-event-signature': `t=${t},v1=${eventSignature(project.serviceKey ?? '', t, body)}`,
        'x-bf-forwarded-host': 'localhost',
        'x-bf-forwarded-proto': 'https',
        'x-bf-invocation-id': invocationId,
        'x-bf-version-id': versionId,
        'x-bf-env-digest': envDigest,
      });
      const up = await this.callWithLoad(
        {
          projectId: e.projectId,
          slug: fn.slug,
          subpath: e.subpath,
          search: e.search,
          method: e.method,
          headers,
          body: e.body,
          wallClockMs: limits.wallClockMs,
          signal: abort.signal,
          ownerId: project.teamId,
          accountId: project.accountId,
        },
        () => this.load(e.projectId, fn, versionId, envDigest, project, secrets, allow, limits),
        `${e.projectId}/${fn.slug}`,
      );
      const relayed = up.headers.get('x-bf-relay-error') === 'true';
      let code: string | undefined;
      if (relayed) {
        const c = ((await readJsonCapped(up)) as { code?: unknown } | null)?.code;
        code = typeof c === 'string' ? c.slice(0, 64) : undefined;
        recordRelayError(this.metrics, up.status, code ?? 'other');
      } else await up.body?.cancel().catch(() => undefined);
      const status: InvocationStatus = code === 'function_timeout' ? 'timeout' : code === 'function_crashed' ? 'crashed' : up.status >= 400 ? 'error' : 'ok';
      const error = relayed ? `Runtime answered ${code ?? up.status}` : up.status >= 400 ? `The function answered HTTP ${up.status}` : null;
      this.finish(ctx, invocationId, started, up.status, status, error, e.trigger);
      const outcome: EventOutcome['outcome'] = !relayed && up.status < 400 ? 'delivered' : relayed || up.status >= 500 || up.status === 408 || up.status === 429 ? 'retry' : 'fail';
      return { outcome, httpStatus: up.status, error: error ?? undefined, invocationId };
    } catch (err) {
      const relay = err instanceof RelayError ? err : abort.signal.aborted ? new RelayError(504, 'function_timeout', 'The function did not answer within its wall-clock limit.') : this.toRelay(err);
      recordRelayError(this.metrics, relay.status, String(relay.code));
      this.finish(ctx, invocationId, started, relay.status, this.statusOf(relay), relay.message, e.trigger);
      // A function that cannot load (bad bundle, team capacity) is retried like a crash; the attempts cap it.
      return { outcome: 'retry', httpStatus: relay.status, error: relay.message, invocationId };
    } finally {
      clearTimeout(wall);
      this.eventInflight = Math.max(0, this.eventInflight - 1);
      release();
    }
  }

  /**
   * Stage 13: on shutdown, before the HTTP server closes, scheduled runs in flight on this process finish (HTTP calls
   * are waited for by the server's own close). Bounded by the process's drain deadline (SHUTDOWN_DRAIN_MS).
   */
  async beforeApplicationShutdown(): Promise<void> {
    const deadline = Date.now() + Math.max(0, drainBudgetMs() - 5_000);
    while ((this.scheduledInflight > 0 || this.eventInflight > 0) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  }

  /** Scheduled runs in flight on this process (tests, root console). */
  scheduledInflightCount(): number {
    return this.scheduledInflight;
  }

  /** `?forceFunctionRegion=` is accepted and ignored (one region, D8). */
  private stripGatewayParams(search: string): string {
    if (!search) return '';
    const params = new URLSearchParams(search.slice(1));
    params.delete('forceFunctionRegion');
    params.delete('apikey'); // never handed to customer code
    const s = params.toString();
    return s ? `?${s}` : '';
  }

  private async writeResponse(
    res: any,
    up: Response,
    sharedOrigin: boolean,
    maxBodyBytes = Number.POSITIVE_INFINITY,
    cors: FunctionCorsOptions | null = null,
    origin?: string,
    redirectSchemes: readonly string[] | null = null,
  ): Promise<void> {
    const relayed = up.headers.get('x-bf-relay-error') === 'true';
    if (up.headers.get('x-bf-cold-start') === '1') { recordColdStart(this.metrics, 'http'); res.__bfCold = true; }
    // The plan's response cap (LOW-4): a declared size past it is refused before anything is sent.
    // The runtime drops content-length (it re-streams the body) and passes the length it saw as x-bf-body-length.
    const declared = Number(up.headers.get('content-length') ?? up.headers.get('x-bf-body-length'));
    if (!relayed && Number.isFinite(declared) && declared > maxBodyBytes) {
      await up.body?.cancel().catch(() => undefined);
      // The answer is a plain 502 the browser can read: the function's own CORS answer applies to it too (#613).
      if (cors?.mode === 'custom') {
        for (const h of CORS_RESPONSE_HEADERS) res.removeHeader?.(h);
        applyCustomCors(res, cors, origin);
      }
      throw new RelayError(502, 'response_too_large', `The function's response is larger than ${maxBodyBytes} bytes.`);
    }
    res.status(up.status);
    // Stage 15: with CORS options the function's own list (custom) or the function itself (function) decides, not the
    // platform's default answer.
    if (cors) for (const h of CORS_RESPONSE_HEADERS) res.removeHeader?.(h);
    const redirect = up.status >= 300 && up.status < 400;
    up.headers.forEach((value: string, key: string) => {
      const k = key.toLowerCase();
      if (DROP_OUTBOUND.has(k) || k === 'set-cookie') return;
      if (k.startsWith('x-bf-') && k !== 'x-bf-invocation-id' && k !== 'x-bf-cold-start') return;
      if (sharedOrigin && SHARED_ORIGIN_DROP.has(k)) return;
      // A path on this origin, or (on a redirect) an app link with a scheme the function's owner listed (M6b); never
      // another web site, a browser launcher or an OS handler.
      if (sharedOrigin && k === 'location' && !SAME_ORIGIN_PATH.test(value) && !(redirect && isAppLink(value, redirectSchemes))) return;
      if (cors?.mode === 'custom' && k.startsWith('access-control-')) return;
      res.setHeader(key, value);
    });
    if (cors?.mode === 'custom') applyCustomCors(res, cors, origin);
    if (relayed) {
      // A relay answer of the runtime (timeout, crash, cap): keep its body, add the client markers. Read with a cap
      // (HIGH-1): it is the runtime's own short JSON, never a stream.
      res.setHeader('x-bf-relay-error', 'true');
      res.setHeader('x-relay-error', 'true');
      const raw = await readCapped(up, RELAY_BODY_MAX).catch(() => null);
      const text = raw ? raw.toString('utf8') : JSON.stringify({ code: 'function_crashed', message: 'The runtime answer could not be read.' });
      let code = 'function_crashed';
      try {
        const c = JSON.parse(text)?.code;
        if (typeof c === 'string' && /^[a-z_]{1,64}$/.test(c)) code = c;
      } catch {
        /* keep */
      }
      recordRelayError(this.metrics, up.status, code);
      res.setHeader('sb-error-code', String(code).toUpperCase());
      res.setHeader('content-type', 'application/json');
      res.setHeader('x-content-type-options', 'nosniff');
      res.end(text);
      return;
    }
    if (!sharedOrigin) {
      const cookies = (up.headers as any).getSetCookie?.() as string[] | undefined;
      if (cookies?.length) res.setHeader('set-cookie', cookies);
    } else {
      // T7: on the shared API origin a function cannot set cookies or serve active content.
      const type = up.headers.get('content-type') ?? '';
      if (ACTIVE_CONTENT.test(type)) res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.setHeader('content-security-policy', "sandbox; default-src 'none'");
    }
    // R8: Apple clients hold sniffed bodies until 512 bytes arrive; nosniff delivers them at once.
    res.setHeader('x-content-type-options', 'nosniff');
    if (!up.body) {
      res.end();
      return;
    }
    res.flushHeaders?.();
    await new Promise<void>((resolve) => {
      const stream = Readable.fromWeb(up.body as any);
      let sent = 0;
      // The plan's response cap while streaming (LOW-4): past it the response is cut.
      stream.on('data', (chunk: Buffer) => {
        sent += chunk.length;
        if (sent > maxBodyBytes) {
          this.logger.warn(`Function response cut at ${maxBodyBytes} bytes`);
          // The status line is out already, so the caller sees a broken connection; the invocation is recorded as an error (#613).
          res.__bfTooLarge = maxBodyBytes;
          stream.unpipe(res);
          stream.destroy();
          res.destroy?.();
          resolve();
        }
      });
      stream.on('error', () => {
        res.destroy?.();
        resolve();
      });
      res.on('close', () => {
        stream.destroy();
        resolve();
      });
      stream.on('end', () => resolve());
      stream.pipe(res);
    });
  }

  /**
   * A browser preflight (Stage 15). Answers it and returns false, unless the function answers its own preflights
   * (cors.mode "function"): then true, and the call goes on like any other, without the key check. The project of a
   * preflight is known only from the URL (`/api/p/<projectId>/...`) or a custom domain; otherwise, and for any
   * function without CORS options, the platform's default answer stands (the CORS middleware has set it).
   */
  private privatePreflightToFunction(): boolean {
    const v = this.config.get<string>('FUNCTIONS_PREFLIGHT_PRIVATE') ?? process.env.FUNCTIONS_PREFLIGHT_PRIVATE;
    return String(v ?? '').trim().toLowerCase() === 'function';
  }

  private async preflight(req: any, res: any, slug: string): Promise<string | false> {
    try {
      if (!FUNCTION_SLUG_RE.test(slug)) return endPreflight(res);
      const host = String(req.headers?.host ?? '');
      const domainProject = this.customDomains ? await this.customDomains.projectForHost(host).catch(() => null) : null;
      const named = typeof req.headers?.['x-bf-project'] === 'string' ? req.headers['x-bf-project'] : null;
      const projectId = domainProject ?? named;
      if (!projectId || !/^[A-Za-z0-9_-]{1,64}$/.test(projectId) || (domainProject && named && named !== domainProject)) return endPreflight(res);
      const state = await this.gates.projectState(projectId);
      if (state.suspension || !state.switchOn || !(await this.gates.planIncluded(projectId))) return endPreflight(res);
      const fn = (await this.prisma.edgeFunction.findFirst({ where: { projectId, slug, deletedAt: null }, select: FUNCTION_SELECT })) as FunctionRow | null;
      if (!fn || !fn.enabled || !fn.activeVersionId) return endPreflight(res);
      const { cors } = invokeOptionsOf(fn.invokeOptions);
      if (!cors) return endPreflight(res);
      if (cors.mode === 'function') {
        // Only a public function's code may answer its own preflight: one that needs a key is never run without it,
        // and its preflight gets the platform's default answer (FUNCTIONS_PREFLIGHT_PRIVATE=function restores the former rule).
        if (fn.authMode !== 'public' && !this.privatePreflightToFunction()) return endPreflight(res);
        if (domainProject) req.customDomainProjectId = domainProject;
        return projectId;
      }
      answerCustomPreflight(req, res, cors);
      return false;
    } catch (err) {
      this.logger.warn(`Function preflight answered with the default: ${(err as Error)?.message ?? err}`);
      return endPreflight(res);
    }
  }

  /**
   * Per-address limit of a public function (Stage 15): a fixed one-minute window per function and caller address, in
   * the durable Redis so every replica counts together; this process's own count when Redis cannot be reached.
   */
  private async assertRate(functionId: string, req: any, perMinute: number, kind: 'rl' | 'pf' = 'rl'): Promise<void> {
    const now = Date.now();
    const window = Math.floor(now / 60_000);
    const retryAfter = Math.max(1, Math.ceil(((window + 1) * 60_000 - now) / 1000));
    const who = clientIp(req) ?? 'unknown';
    const key = `fn:${kind}:${functionId}:${who}:${window}`;
    let n: number | null = null;
    if (this.redis) {
      try {
        const d = this.redis.durable();
        n = await d.incr(key);
        if (n === 1) await d.expire(key, 120);
      } catch {
        n = null;
      }
    }
    if (n === null) {
      const hit = this.localRate.get(key);
      n = hit && hit.window === window ? hit.n + 1 : 1;
      this.localRate.set(key, { window, n });
      if (this.localRate.size > 10_000) for (const [k, v] of this.localRate) if (v.window < window) this.localRate.delete(k);
    }
    if (n > perMinute) {
      const what = kind === 'pf' ? 'preflight requests' : 'calls';
      throw new RelayError(429, 'rate_limited', `This function takes at most ${perMinute} ${what} a minute from one address; try again shortly.`, retryAfter);
    }
  }

  /**
   * The project's keys and secret digests, cached per process. The cache is checked against the shared environment
   * stamp on every call (E3/E9), so a secret or egress change made through any replica is seen by the next call; when
   * the stamp cannot be read (no Redis) a copy is kept for one second at most.
   */
  private async projectState(projectId: string): Promise<{ project: ProjectRow; secrets: Array<{ name: string; digest: string }> }> {
    const stamp = this.envStamp ? await this.envStamp.read(projectId) : null;
    const hit = this.projectCache.get(projectId);
    const ttl = stamp === null ? 1_000 : 5_000;
    if (hit && Date.now() - hit.at < ttl && hit.stamp === stamp && !this.envStamp?.changedSince(projectId, hit.at)) return hit;
    const at = Date.now();
    const project = (await this.prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        anonKey: true,
        serviceKey: true,
        supabaseCompat: true,
        modules: true,
        teamId: true,
        team: { select: { members: { where: { role: 'OWNER' }, orderBy: { createdAt: 'asc' }, take: 1, select: { userId: true } } } },
      },
    })) as (ProjectRow & { team?: { members?: Array<{ userId: string }> } }) | null;
    if (project) project.accountId = project.team?.members?.[0]?.userId;
    if (!project) throw new RelayError(404, 'function_not_found', 'No function with this name.');
    const secrets = (await this.prisma.projectFunctionSecret.findMany({
      where: { projectId },
      select: { name: true, digest: true },
      orderBy: { name: 'asc' },
    })) as Array<{ name: string; digest: string }>;
    const entry = { at, stamp, project, secrets };
    this.projectCache.set(projectId, entry);
    if (this.projectCache.size > 2000) this.projectCache.clear();
    return entry;
  }

  /** Stage 17: exact host:port grants reach the token only while the server allows them. */
  private tcpEgress(): boolean {
    return this.config.get<boolean>('edgeFunctions.tcpEgress') === true;
  }

  /**
   * The egress allow-list and the environment digest of one run. Every invocation path (HTTP, cron, event, async) uses
   * this one helper, so they compute the same grants and the same digest: a different digest per path would make the
   * runtime reload the function back and forth (and hit MAX_RELOADS_PER_MINUTE).
   */
  runEnv(versionId: string, project: ProjectRow, secrets: Array<{ name: string; digest: string }>, limits: FunctionLimits): { allow: string[]; envDigest: string } {
    const allow = egressAllowList(project.modules, this.tcpEgress());
    return { allow, envDigest: this.envDigest(versionId, project, secrets, allow, limits) };
  }

  /** Anything that must reload the function when it changes. Secret values enter only through their digests. */
  envDigest(versionId: string, p: ProjectRow, secrets: Array<{ name: string; digest: string }>, allow: string[], limits: FunctionLimits): string {
    // The database path (Stage 17): its setting and whether the server offers it; the role's password never changes
    // while the path stays on (a new role comes with a new setting write and an environment stamp bump).
    const db = this.dbPath?.available() ? dbPathSetting(p.modules) : null;
    return sha256Hex(
      JSON.stringify({
        v: versionId,
        k: sha256Hex(`${p.anonKey ?? ''}|${p.serviceKey ?? ''}|${p.supabaseCompat}`),
        s: secrets.map((x) => [x.name, x.digest]),
        e: allow,
        l: [limits.wallClockMs, limits.cpuMs, limits.memoryMb, limits.concurrency],
        r: this.config.get<string>('edgeFunctions.egressProxyUrl') ?? '',
        w: Math.floor(Date.now() / EGRESS_GRANT_WINDOW_MS),
        ...(db ? { d: db.access } : {}),
      }),
    ).slice(0, 32);
  }

  private async load(
    projectId: string,
    fn: FunctionRow,
    versionId: string,
    envDigest: string,
    project: ProjectRow,
    secrets: Array<{ name: string; digest: string }>,
    allow: string[],
    limits: FunctionLimits,
  ): Promise<void> {
    const version = await this.prisma.edgeFunctionVersion.findFirst({
      where: { id: versionId, functionId: fn.id, projectId },
      select: { bundleKey: true, bundleSha256: true, status: true },
    });
    if (!version?.bundleKey || !version.bundleSha256) throw new RelayError(404, 'function_not_found', 'The active version has no built bundle.');
    let bundle: Buffer;
    try {
      bundle = await this.readObject(version.bundleKey);
    } catch (err) {
      this.logger.error(`Bundle of function ${fn.id} not readable: ${(err as Error)?.message ?? err}`);
      throw new RelayError(503, 'runtime_unavailable', 'The function could not be loaded; try again shortly.');
    }
    const env = await this.buildEnv(projectId, fn.slug, project, secrets, allow);
    const out = await this.runtime.load!({
      projectId,
      slug: fn.slug,
      versionId,
      envDigest,
      bundle,
      bundleSha256: version.bundleSha256,
      env,
      limits: { wallClockMs: limits.wallClockMs, cpuMs: limits.cpuMs, memoryMb: limits.memoryMb, concurrency: limits.concurrency },
      ownerId: project.teamId,
            accountId: project.accountId,
    });
    if (!out.ok) {
      if (out.status === 429 && out.code === 'team_capacity') throw new RelayError(429, 'team_capacity', "This team's functions use all of their sandboxes; try again shortly.");
      if (out.status === 502) throw new RelayError(502, 'function_crashed', out.message ?? 'The function failed to start.');
      throw new RelayError(503, 'runtime_unavailable', 'The function could not be loaded; try again shortly.');
    }
  }

  private async readObject(key: string): Promise<Buffer> {
    const { stream } = await this.storage.getPlatformObject(FUNCTIONS_BUCKET, key);
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    return Buffer.concat(chunks);
  }

  /**
   * The function's environment: the project's secrets, then the reserved variables (which win), then the
   * proxy variables with a per-project egress token. Nothing of the API's own environment.
   */
  async buildEnv(projectId: string, slug: string, project: ProjectRow, secrets: Array<{ name: string }>, allow: string[]): Promise<Record<string, string>> {
    const env: Record<string, string> = {};
    if (secrets.length) {
      const rows = (await this.prisma.projectFunctionSecret.findMany({ where: { projectId }, select: { name: true, valueEnc: true } })) as Array<{ name: string; valueEnc: string }>;
      for (const r of rows) {
        if (!isAllowedSecretName(r.name)) continue; // a name reserved after it was stored never reaches the runtime
        try {
          env[r.name] = decryptRequired(r.valueEnc);
        } catch {
          this.logger.warn(`Function secret ${r.name} of project ${projectId} could not be decrypted; left out`);
        }
      }
    }
    const url = String(this.config.get<string>('publicApiUrl') ?? '').replace(/\/+$/, '');
    env.BASEFYIO_URL = url;
    env.BASEFYIO_ANON_KEY = project.anonKey ?? '';
    env.BASEFYIO_SERVICE_ROLE_KEY = project.serviceKey ?? '';
    env.BASEFYIO_PROJECT_ID = projectId;
    env.BASEFYIO_FUNCTION_NAME = slug;
    env.BASEFYIO_REGION = this.config.get<string>('edgeFunctions.region') ?? 'eu-central';
    if (project.supabaseCompat) {
      env.SUPABASE_URL = url;
      env.SUPABASE_ANON_KEY = env.BASEFYIO_ANON_KEY;
      env.SUPABASE_SERVICE_ROLE_KEY = env.BASEFYIO_SERVICE_ROLE_KEY;
    }
    const egressKey = this.config.get<string>('edgeFunctions.egressKey');
    const proxyBase = this.config.get<string>('edgeFunctions.egressProxyUrl');
    if (egressKey && proxyBase) {
      // Stage 17: the project's own database through the proxy's database route, pinned to the functions role.
      const db = this.dbPath ? await this.dbPath.credentials(projectId, project.modules).catch((err) => {
        this.logger.warn(`Functions database credentials of project ${projectId} could not be read: ${(err as Error)?.message ?? err}`);
        return null;
      }) : null;
      if (db) {
        env.BASEFYIO_DB_URL = functionDbUrl(db);
        if (project.supabaseCompat) env.SUPABASE_DB_URL = env.BASEFYIO_DB_URL;
      }
      const u = new URL(proxyBase);
      u.username = projectId;
      const window = Math.floor(Date.now() / EGRESS_GRANT_WINDOW_MS);
      u.password = mintEgressToken(egressKey, {
        p: projectId,
        h: allow,
        x: Math.floor(((window + 2) * EGRESS_GRANT_WINDOW_MS) / 1000),
        ...(db ? { d: { n: db.dbName, u: db.roleName } } : {}),
      });
      const proxy = u.toString().replace(/\/$/, '');
      env.HTTP_PROXY = env.HTTPS_PROXY = env.http_proxy = env.https_proxy = proxy;
    }
    return env;
  }
}

/** Which project key an asynchronous call came with, and its user token (encrypted) when it carried one. */
export interface AsyncAuth {
  apikey: 'anon' | 'service' | null;
  bearer: 'anon' | 'service' | 'user' | null;
  tokenEnc?: string | null;
}

/** What the queue stores to replay an asynchronous call. */
export interface AsyncRequest {
  method: string;
  subpath: string;
  search: string;
  headers: Record<string, string>;
  /** Base64 of the request body, or null. */
  body: string | null;
  auth: AsyncAuth;
}

export interface AsyncStatusView {
  id: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  lastHttpStatus: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  authMode: string;
}

/** The queue behind `Prefer: respond-async` (FunctionEventsService). */
export interface AsyncInvokeSink {
  asyncEnabled(): boolean;
  /** Stores the call; throws a RelayError (429) when the project's event caps are reached. */
  enqueueAsync(a: { projectId: string; functionId: string; request: AsyncRequest }): Promise<{ id: string }>;
  asyncStatus(projectId: string, id: string): Promise<AsyncStatusView | null>;
}

export interface EventOutcome {
  outcome: 'delivered' | 'retry' | 'busy' | 'fail';
  httpStatus: number | null;
  error?: string;
  invocationId?: string;
}

/** RFC 7240: `Prefer: respond-async` (any position in the header, case-insensitive). */
export function wantsAsync(req: any): boolean {
  const p = req?.headers?.prefer;
  const v = Array.isArray(p) ? p.join(',') : typeof p === 'string' ? p : '';
  return v.split(/[,;]/).some((x) => x.trim().toLowerCase() === 'respond-async');
}

function bearerOf(req: any): string {
  const auth = String(req?.headers?.authorization ?? '');
  return /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '').trim() : '';
}

/**
 * The role of the key an asynchronous call came with (never the key itself: delivery sends the project's current key
 * of that role) and what the Bearer token was: the same key, or a verified user token.
 */
export function asyncCredentials(req: any, caller: ApiKeyPayload | null): AsyncAuth {
  if (!caller) return { apikey: null, bearer: null };
  const token = bearerOf(req);
  const apikey = String(req?.headers?.apikey ?? (typeof req?.query?.apikey === 'string' ? req.query.apikey : ''));
  let bearer: AsyncAuth['bearer'] = null;
  if (token) bearer = token === apikey ? caller.role : caller.jwtClaims ? 'user' : caller.role;
  return { apikey: caller.role, bearer };
}

/**
 * Request headers an asynchronous call keeps for its delivery. The call waits in `edge_function_events` (up to 14 days
 * once it has failed), so only headers that describe the body or trace the call are stored, never a custom header that
 * could carry a credential of the caller's own (an `x-api-key`, a signature, a session id).
 */
export const ASYNC_STORED_HEADERS = new Set(['content-type', 'content-encoding', 'accept', 'accept-language', 'traceparent', 'tracestate', 'x-request-id', 'user-agent']);

/** Headers of an asynchronous call kept for its delivery: ASYNC_STORED_HEADERS only; 16 KB at most. */
export function asyncHeaders(req: any): Record<string, string> {
  const out: Record<string, string> = {};
  let bytes = 0;
  for (const [k, v] of Object.entries(req?.headers ?? {})) {
    const lk = k.toLowerCase();
    if (!ASYNC_STORED_HEADERS.has(lk)) continue;
    const value = typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : null;
    if (value === null) continue;
    bytes += lk.length + value.length;
    if (bytes > ASYNC_MAX_HEADER_BYTES) break;
    out[lk] = value;
  }
  // The caller's address, as on a synchronous call (H8). Cookies are never stored, also on a custom domain.
  const ip = clientIp(req);
  if (ip) out['x-bf-client-ip'] = ip;
  return out;
}

/** apikey and Authorization of a delivery: events run as the service role (like schedules); async calls as their caller. */
export function credentialHeaders(trigger: 'event' | 'async', auth: AsyncAuth | undefined, project: { anonKey: string | null; serviceKey: string | null }): Record<string, string> {
  const keyOf = (role: 'anon' | 'service' | null | undefined) => (role === 'service' ? project.serviceKey ?? '' : role === 'anon' ? project.anonKey ?? '' : '');
  if (trigger === 'event') {
    const key = project.serviceKey ?? '';
    return { apikey: key, authorization: `Bearer ${key}` };
  }
  const out: Record<string, string> = {};
  if (auth?.apikey) out.apikey = keyOf(auth.apikey);
  if (auth?.bearer === 'user' && auth.tokenEnc) {
    try {
      out.authorization = `Bearer ${decryptRequired(auth.tokenEnc)}`;
    } catch {
      /* a token that cannot be read is left out: the function sees no user */
    }
  } else if (auth?.bearer === 'anon' || auth?.bearer === 'service') out.authorization = `Bearer ${keyOf(auth.bearer)}`;
  return out;
}

/** HMAC-SHA256(key, "<t>.<body>") in hex: what `x-bf-event-signature` carries as v1. */
export function eventSignature(key: string, t: number, body: Buffer): string {
  return createHmac('sha256', key).update(`${t}.`).update(body).digest('hex');
}

/** A browser's CORS preflight: OPTIONS with an Origin and Access-Control-Request-Method. */
export function isPreflight(req: any): boolean {
  return req?.method === 'OPTIONS' && typeof req.headers?.origin === 'string' && typeof req.headers?.['access-control-request-method'] === 'string';
}

/** The platform's default preflight answer: the CORS middleware has set its headers already. */
function endPreflight(res: any): false {
  res.status(204);
  res.setHeader('content-length', '0');
  res.end();
  return false;
}

function appendVary(res: any, value: string): void {
  const cur = String(res.getHeader?.('vary') ?? '');
  const parts = cur.split(',').map((x) => x.trim()).filter(Boolean);
  if (!parts.some((x) => x.toLowerCase() === value.toLowerCase())) parts.push(value);
  res.setHeader('vary', parts.join(', '));
}

/** A preflight answered from a function's custom CORS options. An origin off the list gets no allow headers. */
export function answerCustomPreflight(req: any, res: any, cors: FunctionCorsOptions): void {
  for (const h of CORS_RESPONSE_HEADERS) res.removeHeader?.(h);
  const origin = typeof req.headers?.origin === 'string' ? req.headers.origin : undefined;
  if (originAllowed(cors.origins, origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-methods', (cors.methods ?? CORS_METHODS).join(', '));
    const requested = String(req.headers?.['access-control-request-headers'] ?? '').slice(0, 2048);
    const allowed = cors.headers?.includes('*') ? requested : [...new Set([...CLIENT_LIBRARY_HEADERS, ...(cors.headers ?? [])])].join(', ');
    if (allowed) res.setHeader('access-control-allow-headers', allowed);
    if (cors.maxAge !== undefined) res.setHeader('access-control-max-age', String(cors.maxAge));
  }
  appendVary(res, 'Origin');
  appendVary(res, 'Access-Control-Request-Headers');
  endPreflight(res);
}

/** The actual response under custom CORS options: allow the origin only when it is on the list. */
function applyCustomCors(res: any, cors: FunctionCorsOptions, origin: string | undefined): void {
  if (origin && originAllowed(cors.origins, origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-expose-headers', [...new Set([...FUNCTION_EXPOSE_HEADERS, ...(cors.exposeHeaders ?? [])])].join(', '));
  }
  appendVary(res, 'Origin');
}

/** The caller's address as this API saw it (Express `req.ip`, trusted proxy hops applied), or null. */
export function clientIp(req: any): string | null {
  let ip = String(req?.ip ?? '').trim();
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  return ip && isIP(ip) ? ip : null;
}

/** How long a stopping API process waits for calls in flight (main.ts reads the same variable). */
export function drainBudgetMs(): number {
  const n = Number(process.env.SHUTDOWN_DRAIN_MS);
  return Number.isFinite(n) && n >= 5_000 ? Math.min(n, 600_000) : 25_000;
}
