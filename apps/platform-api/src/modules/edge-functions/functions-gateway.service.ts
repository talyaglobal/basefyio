import { ExecutionContext, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiKeyGuard, ApiKeyPayload } from '../../common/guards/api-key.guard';
import { CustomDomainsService } from '../custom-domains/custom-domains.service';
import { StorageService } from '../storage/storage.service';
import { ConcurrencyGate } from '../admission/concurrency-gate';
import { decryptRequired } from '../../common/crypto/field-crypto';
import { mintEgressToken, sha256Hex } from '../../common/net/fn-wire';
import { EdgeFunctionsGatesService, FUNCTIONS_SUSPENDED_MESSAGE } from './edge-functions-gates.service';
import { FUNCTION_RUNTIME, FunctionRuntime } from './function-runtime';
import { FunctionLimits, FunctionLimitsService } from './function-limits';
import { FUNCTIONS_BUCKET, FUNCTION_SLUG_RE, isAllowedSecretName } from './edge-functions.constants';
import { FunctionUsageService } from './function-usage.service';
import { FunctionInvocationsService, InvocationStatus } from './function-invocations.service';
import { egressAllowList } from './function-egress';
import { readCapped, readJsonCapped, RELAY_BODY_MAX } from './router-function-runtime';
import { MetricsService } from '../health/metrics.service';
import { recordColdStart, recordFunctionCall, recordRelayError } from './functions-metrics';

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
  | 'function_timeout';

export class RelayError extends Error {
  constructor(
    readonly status: number,
    readonly code: RelayCode | string,
    message: string,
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
}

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
export class FunctionsGatewayService {
  private readonly logger = new Logger(FunctionsGatewayService.name);
  private readonly gate: ConcurrencyGate;
  private readonly maxInflight: number;
  /** Calls in flight per project on this API process (F7: one project cannot take the whole pool). */
  private readonly inflight = new Map<string, number>();
  private totalInflight = 0;
  /** Calls of Free-plan projects in flight on this process, and the most they may hold together (pool-fill rule). */
  private freeInflight = 0;
  private readonly maxFreeInflight: number;
  private readonly projectCache = new Map<string, { at: number; project: ProjectRow; secrets: Array<{ name: string; digest: string }> }>();
  /** Recent reloads per function on this process (HIGH-1): a function cannot make every call a reload. */
  private readonly reloads = new Map<string, number[]>();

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
    // Gates 1 and 2: closed means the route does not exist (the API's ordinary 404, not a relay error).
    if (await this.gates.platformOpen()) throw new NotFoundException('Cannot ' + req.method + ' ' + String(req.originalUrl ?? req.url).split('?')[0]);
    const started = Date.now();
    const invocationId = randomUUID();
    let ctx: { projectId: string; functionId: string; slug: string; versionId: string | null } | null = null;
    try {
      const slug = String(slugRaw ?? '');
      if (!FUNCTION_SLUG_RE.test(slug)) throw new RelayError(404, 'function_not_found', 'No function with this name.');
      this.refusePlatformCredentials(req);
      const caller = await this.identify(req);
      const projectId = caller.projectId;

      // Gates 3 and 4 read the database on every call: a root suspension or a switch turned off applies at once.
      const state = await this.gates.projectState(projectId);
      if (state.suspension) throw new RelayError(403, 'functions_disabled', FUNCTIONS_SUSPENDED_MESSAGE);
      if (!state.switchOn) throw new RelayError(403, 'functions_disabled', 'Functions are not enabled for this project.');
      if (!(await this.gates.planIncluded(projectId))) throw new RelayError(403, 'functions_disabled', "Functions are not included in this team's plan.");

      const fn = (await this.prisma.edgeFunction.findFirst({
        where: { projectId, slug, deletedAt: null },
        select: { id: true, slug: true, authMode: true, enabled: true, activeVersionId: true },
      })) as FunctionRow | null;
      if (!fn || !fn.enabled || !fn.activeVersionId) throw new RelayError(404, 'function_not_found', 'No function with this name is deployed.');
      ctx = { projectId, functionId: fn.id, slug, versionId: fn.activeVersionId };

      this.assertAuthMode(fn.authMode, caller.payload);

      const { limits, freeTier } = await this.planOf(projectId);
      if (this.usage && !(await this.usage.admit(projectId, limits))) {
        throw new RelayError(429, 'quota_exceeded', `This project has used its ${limits.invocationsMonth} function calls for this month. Upgrade the plan for more.`);
      }

      const release = await this.enter(projectId, limits, freeTier);
      try {
        const body = await this.readBody(req, limits.maxBodyBytes);
        await this.relay(req, res, { projectId, fn, subpath, body, limits, invocationId, sharedOrigin: !req.customDomainProjectId, caller: caller.payload });
      } finally {
        release();
      }
      this.finish(ctx, invocationId, started, res.statusCode, res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'error' : 'ok', null);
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
    trigger: 'http' | 'cron' = 'http',
  ) {
    const durationMs = Date.now() - started;
    recordFunctionCall(this.metrics, trigger, status, durationMs);
    void this.usage?.recordCompute(ctx.projectId, durationMs).catch(() => undefined);
    void this.invocations
      ?.record({ id, projectId: ctx.projectId, functionId: ctx.functionId, slug: ctx.slug, versionId: ctx.versionId, status, httpStatus, durationMs, trigger, startedAt: new Date(started), error })
      .catch(() => undefined);
  }

  private toRelay(err: unknown): RelayError {
    if (err instanceof RelayError) return err;
    const status = (err as any)?.getStatus?.();
    if (status === 401) return new RelayError(401, 'unauthorized', String((err as any)?.message ?? 'Unauthorized'));
    if (status === 403) return new RelayError(403, 'forbidden', String((err as any)?.message ?? 'Forbidden'));
    if (status === 400) return new RelayError(400, 'bad_request', String((err as any)?.message ?? 'Bad request'));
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
    if (!projectId || !/^[A-Za-z0-9_-]{1,64}$/.test(projectId)) throw new RelayError(401, 'unauthorized', 'Missing apikey.');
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

  private forwardHeaders(req: any, sharedOrigin: boolean, invocationId: string, versionId: string, envDigest: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers ?? {})) {
      const lk = k.toLowerCase();
      if (DROP_INBOUND.has(lk) || lk.startsWith('x-bf-') || lk.startsWith('x-forwarded-') || lk === 'x-project-id') continue;
      // Cookies of the shared API origin belong to no customer.
      if (lk === 'cookie' && sharedOrigin) continue;
      if (typeof v === 'string') out[lk] = v;
      else if (Array.isArray(v)) out[lk] = v.join(', ');
    }
    // The host the API was reached on (the ingress routes by it), never a client's x-forwarded-host (LOW-3); the
    // scheme from Express, which reads x-forwarded-proto only from the trusted proxy hops.
    const host = String(req.headers?.host ?? '').trim();
    out['x-bf-forwarded-host'] = /^[A-Za-z0-9.:[\]-]{1,255}$/.test(host) ? host : 'localhost';
    out['x-bf-forwarded-proto'] = req.protocol === 'http' ? 'http' : 'https';
    out['x-forwarded-for'] = String(req.ip ?? '');
    out['x-bf-invocation-id'] = invocationId;
    out['x-bf-version-id'] = versionId;
    out['x-bf-env-digest'] = envDigest;
    return out;
  }

  private async relay(
    req: any,
    res: any,
    a: { projectId: string; fn: FunctionRow; subpath: string; body: Buffer | null; limits: FunctionLimits; invocationId: string; sharedOrigin: boolean; caller: ApiKeyPayload | null },
  ): Promise<void> {
    if (!this.runtime.invoke || !this.runtime.load) throw new RelayError(503, 'runtime_unavailable', 'The functions runtime is not available on this server.');
    if (!this.runtime.available()) throw new RelayError(503, 'runtime_unavailable', 'The functions runtime is not reachable; try again shortly.');
    const versionId = a.fn.activeVersionId!;
    const { project, secrets } = await this.projectState(a.projectId);
    const allow = egressAllowList(project.modules);
    const envDigest = this.envDigest(versionId, project, secrets, allow, a.limits);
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
            headers: this.forwardHeaders(req, a.sharedOrigin, a.invocationId, versionId, envDigest),
            body: a.body,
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
      await this.writeResponse(res, up, a.sharedOrigin, a.limits.maxBodyBytes);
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
    try {
      if (!this.runtime.invoke || !this.runtime.load || !this.runtime.available()) throw new RelayError(503, 'runtime_unavailable', 'The functions runtime is not reachable.');
      const versionId = fn.activeVersionId;
      const { project, secrets } = await this.projectState(projectId);
      const allow = egressAllowList(project.modules);
      const envDigest = this.envDigest(versionId, project, secrets, allow, limits);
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
      this.finish(ctx, invocationId, started, up.status, status, error, 'cron');
      return { status, httpStatus: up.status, ...(error ? { error } : {}) };
    } catch (err) {
      const relay = err instanceof RelayError ? err : abort.signal.aborted ? new RelayError(504, 'function_timeout', 'The function did not answer within its wall-clock limit.') : this.toRelay(err);
      recordRelayError(this.metrics, relay.status, String(relay.code));
      this.finish(ctx, invocationId, started, relay.status, this.statusOf(relay), relay.message, 'cron');
      return { status: this.statusOf(relay), httpStatus: relay.status, error: relay.message };
    } finally {
      clearTimeout(wall);
      release();
    }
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

  private async writeResponse(res: any, up: Response, sharedOrigin: boolean, maxBodyBytes = Number.POSITIVE_INFINITY): Promise<void> {
    const relayed = up.headers.get('x-bf-relay-error') === 'true';
    if (up.headers.get('x-bf-cold-start') === '1') recordColdStart(this.metrics, 'http');
    // The plan's response cap (LOW-4): a declared size past it is refused before anything is sent.
    const declared = Number(up.headers.get('content-length'));
    if (!relayed && Number.isFinite(declared) && declared > maxBodyBytes) {
      await up.body?.cancel().catch(() => undefined);
      throw new RelayError(502, 'response_too_large', `The function's response is larger than ${maxBodyBytes} bytes.`);
    }
    res.status(up.status);
    up.headers.forEach((value: string, key: string) => {
      const k = key.toLowerCase();
      if (DROP_OUTBOUND.has(k) || k === 'set-cookie') return;
      if (k.startsWith('x-bf-') && k !== 'x-bf-invocation-id' && k !== 'x-bf-cold-start') return;
      if (sharedOrigin && SHARED_ORIGIN_DROP.has(k)) return;
      if (sharedOrigin && k === 'location' && !SAME_ORIGIN_PATH.test(value)) return;
      res.setHeader(key, value);
    });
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

  private async projectState(projectId: string): Promise<{ project: ProjectRow; secrets: Array<{ name: string; digest: string }> }> {
    const hit = this.projectCache.get(projectId);
    if (hit && Date.now() - hit.at < 5_000) return hit;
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
    const entry = { at: Date.now(), project, secrets };
    this.projectCache.set(projectId, entry);
    if (this.projectCache.size > 2000) this.projectCache.clear();
    return entry;
  }

  /** Anything that must reload the function when it changes. Secret values enter only through their digests. */
  envDigest(versionId: string, p: ProjectRow, secrets: Array<{ name: string; digest: string }>, allow: string[], limits: FunctionLimits): string {
    return sha256Hex(
      JSON.stringify({
        v: versionId,
        k: sha256Hex(`${p.anonKey ?? ''}|${p.serviceKey ?? ''}|${p.supabaseCompat}`),
        s: secrets.map((x) => [x.name, x.digest]),
        e: allow,
        l: [limits.wallClockMs, limits.cpuMs, limits.memoryMb, limits.concurrency],
        r: this.config.get<string>('edgeFunctions.egressProxyUrl') ?? '',
        w: Math.floor(Date.now() / EGRESS_GRANT_WINDOW_MS),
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
      const u = new URL(proxyBase);
      u.username = projectId;
      const window = Math.floor(Date.now() / EGRESS_GRANT_WINDOW_MS);
      u.password = mintEgressToken(egressKey, { p: projectId, h: allow, x: Math.floor(((window + 2) * EGRESS_GRANT_WINDOW_MS) / 1000) });
      const proxy = u.toString().replace(/\/$/, '');
      env.HTTP_PROXY = env.HTTPS_PROXY = env.http_proxy = env.https_proxy = proxy;
    }
    return env;
  }
}
