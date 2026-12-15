import { Logger } from '@nestjs/common';
import { mintEgressToken, sha256Hex, signRequest, UNSIGNED_PAYLOAD } from '../../common/net/fn-wire';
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

/** The team a call belongs to, for the router's per-team sandbox cap (signed with the other control headers). */
function ownerHeader(ownerId: string | undefined): Record<string, string> {
  return ownerId && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(ownerId) ? { 'x-bf-owner': ownerId } : {};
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
    let j: any;
    try {
      j = await res.json();
    } catch {
      return { status: 'FAILED', log: `The build service answered ${res.status} without a result.` };
    }
    if (!res.ok) return { status: 'FAILED', log: `The build could not run: ${String(j?.message ?? res.status)}` };
    const log = String(j?.log ?? '');
    if (j?.status === 'READY' && typeof j.bundle === 'string') return { status: 'READY', log, bundle: Buffer.from(j.bundle, 'base64') };
    return { status: 'FAILED', log };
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
        headers: this.signed('PUT', path, body, { 'content-type': 'application/json', ...ownerHeader(r.ownerId) }),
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
    let j: any = null;
    try {
      j = await res.json();
    } catch {
      /* no body */
    }
    return { ok: false, status: res.status, code: j?.code, message: j?.message };
  }

  async invoke(r: FunctionInvokeRequest): Promise<Response> {
    const path = `/v1/invoke/${r.projectId}/${r.slug}${r.subpath}${r.search}`;
    try {
      const res = await this.fetchImpl(`${this.opts.url}${path}`, {
        method: r.method,
        headers: this.signed(r.method, path, null, { ...r.headers, 'x-bf-wall-clock-ms': String(r.wallClockMs), ...ownerHeader(r.ownerId) }),
        body: r.body && r.method !== 'GET' && r.method !== 'HEAD' ? new Uint8Array(r.body) : undefined,
        redirect: 'manual',
        signal: r.signal,
      });
      this.ok();
      return res;
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') this.failed(err);
      throw err;
    }
  }
}
