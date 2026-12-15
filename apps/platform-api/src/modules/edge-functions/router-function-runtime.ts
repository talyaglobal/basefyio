import { Logger } from '@nestjs/common';
import { mintEgressToken, relayProofValid, sha256Hex, signRequest, UNSIGNED_PAYLOAD } from '../../common/net/fn-wire';
import { MAX_BUNDLE_BYTES } from './edge-functions.constants';
import {
  FunctionBuildRequest,
  FunctionBuildResult,
  FunctionInvokeRequest,
  FunctionLoadRequest,
  FunctionRuntime,
} from './function-runtime';

export interface RouterRuntimeOptions {
  url: string;
  key: string;
  egressKey?: string;
  egressProxyUrl?: string;
  buildTimeoutMs?: number;
  /** For tests. */
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** Consecutive failures that open the breaker, and how long it stays open. */
export const BREAKER_THRESHOLD = 5;
export const BREAKER_OPEN_MS = 15_000;

/** A relay or control answer is read into memory up to this size and no further (HIGH-1). */
export const RELAY_BODY_MAX = 64 * 1024;
/** A build answer: the bundle in base64 plus the log (MEDIUM-1). */
export const BUILD_RESPONSE_MAX = Math.ceil((MAX_BUNDLE_BYTES * 4) / 3) + 1024 * 1024;

/** The body of a response, read with a byte cap: null (and the rest cancelled) past `max`. */
export async function readCapped(res: Response, max: number): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0);
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await res.body.cancel().catch(() => undefined);
    return null;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/** JSON from a capped body, or null. */
export async function readJsonCapped(res: Response, max = RELAY_BODY_MAX): Promise<any> {
  const b = await readCapped(res, max).catch(() => null);
  if (!b) return null;
  try {
    return JSON.parse(b.toString('utf8'));
  } catch {
    return null;
  }
}

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

/** The team a call belongs to, for the router's per-team sandbox cap (signed with the other control headers). */
function ownerHeader(ownerId: string | undefined, accountId?: string): Record<string, string> {
  const ok = (v: string | undefined): v is string => !!v && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
  return { ...(ok(ownerId) ? { 'x-bf-owner': ownerId } : {}), ...(ok(accountId) ? { 'x-bf-account': accountId } : {}) };
}

/**
 * The `router` driver: signed HTTP to the function router (apps/fn-router). It holds the HMAC key and, for
 * builds, mints a short-lived egress token that reaches the package registries only.
 *
 * A circuit breaker keeps a dead router from costing every caller a connect timeout: after
 * BREAKER_THRESHOLD consecutive failures `available()` is false for BREAKER_OPEN_MS and calls answer 503
 * at once; the first call after that is let through to test it. Function failures never touch REST.
 */
export class RouterFunctionRuntime implements FunctionRuntime {
  readonly kind = 'router' as const;
  private readonly logger = new Logger(RouterFunctionRuntime.name);
  private failures = 0;
  private openUntil = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly opts: RouterRuntimeOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  available(): boolean {
    return this.now() >= this.openUntil;
  }

  private ok(): void {
    this.failures = 0;
    this.openUntil = 0;
  }

  private failed(err: unknown): void {
    this.failures++;
    if (this.failures >= BREAKER_THRESHOLD) {
      this.openUntil = this.now() + BREAKER_OPEN_MS;
      this.logger.warn(`Function router unreachable ${this.failures} times in a row; calls answer 503 for ${BREAKER_OPEN_MS / 1000} s (${(err as Error)?.message ?? err})`);
    }
  }

  /** The request's headers plus the signature over method, path, body hash and every x-bf-* header among them. */
  private signed(method: string, path: string, body: Buffer | null, headers: Record<string, string> = {}): Record<string, string> {
    return { ...headers, ...signRequest(this.opts.key, method, path, body ? sha256Hex(body) : UNSIGNED_PAYLOAD, this.now(), headers) };
  }

  /** Proxy URL with a build grant (registries only, 10 minutes), or undefined without an egress proxy. */
  private buildProxy(projectId: string): string | undefined {
    if (!this.opts.egressKey || !this.opts.egressProxyUrl) return undefined;
    const token = mintEgressToken(this.opts.egressKey, { p: projectId, h: [], b: true, x: Math.floor(this.now() / 1000) + 600 });
    const u = new URL(this.opts.egressProxyUrl);
    u.username = projectId;
    u.password = token;
    return u.toString().replace(/\/$/, '');
  }

  async build(r: FunctionBuildRequest): Promise<FunctionBuildResult> {
    const path = '/v1/build';
    const plain: Record<string, string> = {
      'content-type': 'application/gzip',
      'x-bf-project': r.projectId,
      'x-bf-entrypoint': r.entrypoint,
      ...ownerHeader(r.ownerId, r.accountId),
    };
    const proxy = this.buildProxy(r.projectId);
    if (proxy) plain['x-bf-build-proxy'] = proxy;
    const headers = this.signed('POST', path, r.source, plain);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.opts.url}${path}`, {
        method: 'POST',
        headers,
        body: new Uint8Array(r.source),
        signal: AbortSignal.timeout(this.opts.buildTimeoutMs ?? 180_000),
      });
    } catch (err) {
      this.failed(err);
      return { status: 'FAILED', log: 'The functions runtime could not be reached; deploy again in a minute.' };
    }
    this.ok();
    // Read with a cap while it streams (MEDIUM-1): a runaway answer is never held whole.
    let raw: Buffer | null;
    try {
      raw = await readCapped(res, BUILD_RESPONSE_MAX);
    } catch {
      return { status: 'FAILED', log: `The build service answered ${res.status} without a result.` };
    }
    if (!raw) return { status: 'FAILED', log: `The built bundle is larger than the limit of ${MAX_BUNDLE_BYTES} bytes.` };
    let j: any;
    try {
      j = JSON.parse(raw.toString('utf8'));
    } catch {
      return { status: 'FAILED', log: `The build service answered ${res.status} without a result.` };
    }
    raw = null;
    if (!res.ok) return { status: 'FAILED', log: `The build could not run: ${String(j?.message ?? res.status)}` };
    const log = String(j?.log ?? '');
    if (j?.status === 'READY' && typeof j.bundle === 'string') {
      const bundle = Buffer.from(j.bundle, 'base64');
      if (bundle.length > MAX_BUNDLE_BYTES) return { status: 'FAILED', log: `${log}\nThe built bundle is ${bundle.length} bytes; the limit is ${MAX_BUNDLE_BYTES}.` };
      return { status: 'READY', log, bundle };
    }
    return { status: 'FAILED', log };
  }

  /**
   * The relay marker stays only on an answer the router proves for this very request (HIGH-1): HMAC of the router
   * key over status and the request's signature. Anything else is a function's answer and loses the marker.
   */
  private trusted(res: Response, signature: string): Response {
    const marked = res.headers.get('x-bf-relay-error') !== null;
    const proof = res.headers.get('x-bf-relay-proof');
    if (!marked && proof === null) return res;
    const ok = res.headers.get('x-bf-relay-error') === 'true' && relayProofValid(this.opts.key, res.status, signature, proof);
    const headers = new Headers(res.headers);
    headers.delete('x-bf-relay-proof');
    if (!ok) {
      headers.delete('x-bf-relay-error');
      if (marked) this.logger.warn(`Unproven relay marker on a function answer (status ${res.status}); treated as the function's own answer`);
    }
    return new Response(NULL_BODY.has(res.status) ? null : res.body, { status: res.status, statusText: res.statusText, headers });
  }

  async load(r: FunctionLoadRequest): Promise<{ ok: boolean; status: number; code?: string; message?: string }> {
    const path = `/v1/fn/${r.projectId}/${r.slug}`;
    const body = Buffer.from(
      JSON.stringify({ versionId: r.versionId, envDigest: r.envDigest, bundle: r.bundle.toString('base64'), bundleSha256: r.bundleSha256, env: r.env, limits: r.limits }),
    );
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.opts.url}${path}`, {
        method: 'PUT',
        headers: this.signed('PUT', path, body, { 'content-type': 'application/json', ...ownerHeader(r.ownerId, r.accountId) }),
        body,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      this.failed(err);
      return { ok: false, status: 503, code: 'runtime_unavailable', message: 'The functions runtime is not reachable.' };
    }
    this.ok();
    if (res.ok) {
      await res.body?.cancel();
      return { ok: true, status: res.status };
    }
    const j = await readJsonCapped(res);
    return { ok: false, status: res.status, code: typeof j?.code === 'string' ? j.code : undefined, message: typeof j?.message === 'string' ? j.message : undefined };
  }

  /** DELETE /v1/fn/<project>: the router deletes the project's sandbox (and build) pods. */
  async unload(projectId: string): Promise<void> {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(projectId)) throw new Error('invalid project id');
    const path = `/v1/fn/${projectId}`;
    const empty = Buffer.alloc(0);
    const res = await this.fetchImpl(`${this.opts.url}${path}`, {
      method: 'DELETE',
      headers: this.signed('DELETE', path, empty),
      signal: AbortSignal.timeout(30_000),
    });
    await res.body?.cancel().catch(() => undefined);
    if (!res.ok) throw new Error(`the function router answered ${res.status} to the unload`);
  }

  /** GET /v1/projects: project ids with sandbox or build pods, as the router sees them. */
  async listProjects(): Promise<string[]> {
    const path = '/v1/projects';
    const empty = Buffer.alloc(0);
    const res = await this.fetchImpl(`${this.opts.url}${path}`, {
      method: 'GET',
      headers: this.signed('GET', path, empty),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`the function router answered ${res.status} to the project list`);
    }
    const j = await readJsonCapped(res, 1024 * 1024);
    const list = Array.isArray(j?.projects) ? j.projects : [];
    return list.filter((p: unknown): p is string => typeof p === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(p));
  }

  async invoke(r: FunctionInvokeRequest): Promise<Response> {
    const path = `/v1/invoke/${r.projectId}/${r.slug}${r.subpath}${r.search}`;
    try {
      const headers = this.signed(r.method, path, null, { ...r.headers, 'x-bf-wall-clock-ms': String(r.wallClockMs), ...ownerHeader(r.ownerId, r.accountId) });
      const res = await this.fetchImpl(`${this.opts.url}${path}`, {
        method: r.method,
        headers,
        body: r.body && r.method !== 'GET' && r.method !== 'HEAD' ? new Uint8Array(r.body) : undefined,
        redirect: 'manual',
        signal: r.signal,
      });
      this.ok();
      return this.trusted(res, headers['x-bf-signature'] ?? '');
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') this.failed(err);
      throw err;
    }
  }
}
