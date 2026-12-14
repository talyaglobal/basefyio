import { ServiceUnavailableException, Logger } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import axios from 'axios';

/**
 * Bounded calls to Keycloak.
 *
 * Every outbound call the API makes to Keycloak goes through {@link guardedKeycloakCall}:
 *
 * - a timeout per call class (sign-in paths, admin API, JWKS), enforced with an AbortSignal and a
 *   timer, so a Keycloak that accepts connections but does not answer cannot hold a request (and
 *   its admission slot) for longer than that;
 * - a circuit breaker per class: after `failures` timeouts / connection errors / 502-504 answers
 *   within `windowMs` it opens, and every call fails at once with {@link KeycloakUnavailableError}
 *   for `cooldownMs`; then one call is let through as a probe (half-open), whose outcome closes
 *   or re-opens the circuit;
 * - a cap on concurrent calls per class, so calls to a Keycloak that stopped answering cannot pile
 *   up while the breaker is still gathering evidence.
 *
 * A failure is never turned into a success: a timeout or an open circuit is an error for the
 * caller, exactly like a refused connection. `KEYCLOAK_BREAKER_ENABLED=false` switches the breaker
 * and the concurrency cap off (calls behave as before, still with the timeouts).
 *
 * Adapters: {@link installKeycloakGuard} for axios instances (the global one and HttpService's),
 * {@link guardKeycloakAdminClient} for @keycloak/keycloak-admin-client, and
 * {@link keycloakJwksFetcher} for jwks-rsa.
 */

export type KeycloakCallClass = 'auth' | 'admin' | 'jwks';

export type KeycloakUnavailableReason = 'timeout' | 'unreachable' | 'circuit_open' | 'saturated';

export const KEYCLOAK_UNAVAILABLE_CODE = 'auth_service_unavailable';

/** What a caller sees when Keycloak did not answer in time or the breaker refused the call. */
export class KeycloakUnavailableError extends ServiceUnavailableException {
  readonly reason: KeycloakUnavailableReason;
  readonly target: string;
  readonly retryAfterSeconds: number;
  readonly keycloakUnavailable = true;

  constructor(target: string, reason: KeycloakUnavailableReason, retryAfterSeconds: number) {
    const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
    super({
      statusCode: 503,
      code: KEYCLOAK_UNAVAILABLE_CODE,
      message: `The authentication service is temporarily unavailable; retry in ${seconds} s`,
      details: { retryAfterSeconds: seconds },
    });
    this.reason = reason;
    this.target = target;
    this.retryAfterSeconds = seconds;
  }
}

export function isKeycloakUnavailable(err: unknown): err is KeycloakUnavailableError {
  return err instanceof KeycloakUnavailableError || (!!err && (err as any).keycloakUnavailable === true);
}

/** For a catch block that maps Keycloak errors to 401/400/500: an unavailable Keycloak stays a 503. */
export function rethrowIfKeycloakUnavailable(err: unknown): void {
  if (isKeycloakUnavailable(err)) throw err;
}

// ── Settings ──────────────────────────────────────────────────────────────

function envInt(name: string, fallback: number, min: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
}

export interface KeycloakResilienceSettings {
  enabled: boolean;
  timeoutMs: Record<KeycloakCallClass, number>;
  failures: number;
  windowMs: number;
  cooldownMs: number;
  maxInFlight: number;
  jwksStaleMaxMs: number;
}

/** Read from the environment on each call, so tests and operators see a change without a code path cache. */
export function keycloakResilienceSettings(): KeycloakResilienceSettings {
  return {
    enabled: (process.env.KEYCLOAK_BREAKER_ENABLED ?? 'true').trim().toLowerCase() !== 'false',
    timeoutMs: {
      auth: envInt('KEYCLOAK_TIMEOUT_AUTH_MS', 8_000, 50),
      admin: envInt('KEYCLOAK_TIMEOUT_ADMIN_MS', 10_000, 50),
      jwks: envInt('KEYCLOAK_TIMEOUT_JWKS_MS', 5_000, 50),
    },
    failures: envInt('KEYCLOAK_BREAKER_FAILURES', 5, 1),
    windowMs: envInt('KEYCLOAK_BREAKER_WINDOW_MS', 30_000, 100),
    cooldownMs: envInt('KEYCLOAK_BREAKER_COOLDOWN_MS', 15_000, 100),
    maxInFlight: envInt('KEYCLOAK_BREAKER_MAX_INFLIGHT', 64, 1),
    jwksStaleMaxMs: envInt('KEYCLOAK_JWKS_STALE_MAX_MS', 24 * 60 * 60 * 1000, 0),
  };
}

// ── Circuit breaker ───────────────────────────────────────────────────────

export type BreakerState = 'closed' | 'open' | 'half-open';

export interface BreakerOptions {
  failures: number;
  windowMs: number;
  cooldownMs: number;
  maxInFlight: number;
  /** Read on every call; false = no rejections, no state changes (calls pass straight through). */
  enabled: () => boolean;
  now?: () => number;
}

/** One admitted call: report how it ended exactly once. */
export interface BreakerPermit {
  success(): void;
  failure(): void;
  /** The call ended in a way that says nothing about the target's health (cancelled by the caller). */
  neutral(): void;
}

export type BreakerEvent =
  | { kind: 'state'; target: string; from: BreakerState; to: BreakerState; failures: number; inFlight: number }
  | { kind: 'rejected'; target: string; reason: 'circuit_open' | 'saturated' }
  | { kind: 'timeout'; target: string };

type BreakerListener = (event: BreakerEvent) => void;
const listeners = new Set<BreakerListener>();

/** Metrics hook; returns an unsubscribe function. */
export function onKeycloakBreakerEvent(listener: BreakerListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(event: BreakerEvent): void {
  for (const l of listeners) {
    try {
      l(event);
    } catch {
      /* a listener never breaks a call */
    }
  }
}

const logger = new Logger('KeycloakBreaker');

export class CircuitBreaker {
  private stateValue: BreakerState = 'closed';
  private failureTimes: number[] = [];
  private openedAt = 0;
  private probeInFlight = false;
  private inFlightCount = 0;
  private readonly now: () => number;

  constructor(
    readonly target: string,
    private readonly opts: BreakerOptions,
  ) {
    this.now = opts.now ?? Date.now;
  }

  get state(): BreakerState {
    return this.stateValue;
  }

  get inFlight(): number {
    return this.inFlightCount;
  }

  /** Seconds until a call may be tried again (for Retry-After). */
  retryAfterSeconds(): number {
    if (this.stateValue !== 'open') return 1;
    return Math.max(1, Math.ceil((this.openedAt + this.opts.cooldownMs - this.now()) / 1000));
  }

  /** Admit a call or throw {@link KeycloakUnavailableError} without touching the target. */
  acquire(): BreakerPermit {
    if (!this.opts.enabled()) {
      this.inFlightCount++;
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        this.inFlightCount--;
      };
      return { success: end, failure: end, neutral: end };
    }

    let isProbe = false;
    if (this.stateValue === 'open') {
      if (this.now() - this.openedAt < this.opts.cooldownMs) {
        emit({ kind: 'rejected', target: this.target, reason: 'circuit_open' });
        throw new KeycloakUnavailableError(this.target, 'circuit_open', this.retryAfterSeconds());
      }
      this.transition('half-open');
    }
    if (this.stateValue === 'half-open') {
      if (this.probeInFlight) {
        emit({ kind: 'rejected', target: this.target, reason: 'circuit_open' });
        throw new KeycloakUnavailableError(this.target, 'circuit_open', 1);
      }
      this.probeInFlight = true;
      isProbe = true;
    } else if (this.inFlightCount >= this.opts.maxInFlight) {
      emit({ kind: 'rejected', target: this.target, reason: 'saturated' });
      throw new KeycloakUnavailableError(this.target, 'saturated', 1);
    }

    this.inFlightCount++;
    let done = false;
    const finish = (outcome: 'success' | 'failure' | 'neutral') => {
      if (done) return;
      done = true;
      this.inFlightCount--;
      if (isProbe) this.probeInFlight = false;
      if (!this.opts.enabled()) return;
      if (outcome === 'success') this.onSuccess(isProbe);
      else if (outcome === 'failure') this.onFailure(isProbe);
    };
    return {
      success: () => finish('success'),
      failure: () => finish('failure'),
      neutral: () => finish('neutral'),
    };
  }

  private onSuccess(isProbe: boolean): void {
    if (this.stateValue === 'half-open' && isProbe) {
      this.failureTimes = [];
      this.transition('closed');
    }
  }

  private onFailure(isProbe: boolean): void {
    const now = this.now();
    if (this.stateValue === 'half-open') {
      if (isProbe) this.open(now);
      return;
    }
    if (this.stateValue === 'open') return;
    this.failureTimes.push(now);
    const since = now - this.opts.windowMs;
    while (this.failureTimes.length && this.failureTimes[0] <= since) this.failureTimes.shift();
    if (this.failureTimes.length >= this.opts.failures) this.open(now);
  }

  private open(now: number): void {
    this.openedAt = now;
    this.transition('open');
  }

  private transition(to: BreakerState): void {
    const from = this.stateValue;
    if (from === to) return;
    this.stateValue = to;
    const failures = this.failureTimes.length;
    const line = `Keycloak circuit "${this.target}" ${from} -> ${to} (failures in window: ${failures}, in flight: ${this.inFlightCount})`;
    if (to === 'open') logger.warn(line);
    else logger.log(line);
    emit({ kind: 'state', target: this.target, from, to, failures, inFlight: this.inFlightCount });
  }
}

const breakers = new Map<KeycloakCallClass, CircuitBreaker>();

export function keycloakBreaker(cls: KeycloakCallClass): CircuitBreaker {
  let b = breakers.get(cls);
  if (!b) {
    const s = keycloakResilienceSettings();
    b = new CircuitBreaker(`keycloak-${cls}`, {
      failures: s.failures,
      windowMs: s.windowMs,
      cooldownMs: s.cooldownMs,
      maxInFlight: s.maxInFlight,
      enabled: () => keycloakResilienceSettings().enabled,
    });
    breakers.set(cls, b);
  }
  return b;
}

/** Tests only: forget breaker state, stale keys and registered Keycloak URLs. */
export function resetKeycloakResilienceForTests(): void {
  breakers.clear();
  staleJwks.clear();
  keycloakBases.clear();
}

// ── The guarded call ──────────────────────────────────────────────────────

export type Outcome = 'success' | 'failure' | 'neutral';

const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT',
  'ECONNABORTED',
  'ERR_NETWORK',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/** The HTTP status Keycloak answered with (axios and fetch errors), if it answered at all. */
function statusOf(err: any): number | undefined {
  if (typeof err?.response?.status === 'number') return err.response.status;
  if (typeof err?.status === 'number') return err.status;
  return undefined;
}

/** A Keycloak that answered (any status but 502-504) is healthy; no answer at all is not. */
export function classifyKeycloakError(err: any): Outcome {
  if (isKeycloakUnavailable(err)) return 'failure';
  const status = statusOf(err);
  if (status !== undefined) return status === 502 || status === 503 || status === 504 ? 'failure' : 'success';
  const code = err?.code ?? err?.cause?.code;
  if (typeof code === 'string' && NETWORK_CODES.has(code)) return 'failure';
  if (err?.name === 'TypeError' && /fetch failed/i.test(String(err?.message))) return 'failure';
  return 'neutral';
}

const callContext = new AsyncLocalStorage<{ signal: AbortSignal }>();

/** The signal of the guarded call running in this async context, if any (for clients that read options per request). */
export function currentKeycloakSignal(): AbortSignal | undefined {
  return callContext.getStore()?.signal;
}

/**
 * Run `fn` against Keycloak with the class's timeout and breaker. `fn` gets a signal that aborts
 * at the timeout; the returned promise settles by then whether or not `fn` honours the signal.
 */
export async function guardedKeycloakCall<T>(
  cls: KeycloakCallClass,
  fn: (signal: AbortSignal) => Promise<T>,
  opts: { classify?: (err: unknown) => Outcome; timeoutMs?: number; callerSignal?: AbortSignal } = {},
): Promise<T> {
  const breaker = keycloakBreaker(cls);
  const permit = breaker.acquire();
  const timeoutMs = opts.timeoutMs ?? keycloakResilienceSettings().timeoutMs[cls];
  const controller = new AbortController();
  const callerSignal = opts.callerSignal;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new KeycloakUnavailableError(breaker.target, 'timeout', 5);
      controller.abort(err);
      reject(err);
    }, timeoutMs);
    timer.unref?.();
  });

  const work = callContext.run({ signal: controller.signal }, () => {
    try {
      return Promise.resolve(fn(controller.signal));
    } catch (err) {
      return Promise.reject(err);
    }
  });
  // The loser of the race must not surface as an unhandled rejection.
  work.catch(() => undefined);

  try {
    const result = await Promise.race([work, timeout]);
    permit.success();
    return result;
  } catch (err) {
    if (timedOut) {
      permit.failure();
      emit({ kind: 'timeout', target: breaker.target });
      throw err instanceof KeycloakUnavailableError ? err : new KeycloakUnavailableError(breaker.target, 'timeout', 5);
    }
    if (callerSignal?.aborted) {
      permit.neutral();
      throw err;
    }
    const outcome = (opts.classify ?? classifyKeycloakError)(err);
    if (outcome === 'failure') permit.failure();
    else if (outcome === 'success') permit.success();
    else permit.neutral();
    // No answer at all: a stable 503 for the caller, without the request (and its credentials) attached.
    if (outcome === 'failure' && statusOf(err) === undefined && !isKeycloakUnavailable(err)) {
      throw new KeycloakUnavailableError(breaker.target, 'unreachable', 5);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

// ── Which URLs are Keycloak ───────────────────────────────────────────────

/** Origin and path prefix of each Keycloak base URL, keyed by their concatenation. */
const keycloakBases = new Map<string, { origin: string; path: string }>();

/** Remember the Keycloak base URL the API calls; requests under it are guarded. Ignores anything not http(s). */
export function registerKeycloakBaseUrl(url: unknown): void {
  if (typeof url !== 'string' || !url.trim()) return;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
    const path = u.pathname.replace(/\/+$/, '');
    keycloakBases.set(`${u.origin}${path}`, { origin: u.origin, path });
  } catch {
    /* not a URL */
  }
}

/** The call class for a URL on a registered Keycloak, or null when the URL is not Keycloak. */
export function keycloakCallClassFor(url: string | undefined): KeycloakCallClass | null {
  if (!url || keycloakBases.size === 0) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  // `${base}/admin/…` with a base that ends in a slash gives `//admin/…`.
  const pathname = u.pathname.replace(/\/{2,}/g, '/');
  for (const base of keycloakBases.values()) {
    if (u.origin !== base.origin) continue;
    if (base.path && pathname !== base.path && !pathname.startsWith(`${base.path}/`)) continue;
    const path = pathname.slice(base.path.length);
    if (/\/protocol\/openid-connect\/certs$/.test(path) || path.includes('/.well-known/')) return 'jwks';
    if (path.startsWith('/admin/')) return 'admin';
    return 'auth';
  }
  return null;
}

// ── axios adapter ─────────────────────────────────────────────────────────

const guardedInstances = new WeakSet<object>();

/**
 * Wrap an axios instance's adapter so requests to a registered Keycloak URL run through
 * {@link guardedKeycloakCall}; every other request is untouched. Idempotent per instance; a no-op
 * for anything that is not a real axios instance (test doubles).
 */
export function installKeycloakGuard(
  instance: any,
  config?: { get<T = any>(key: string): T | undefined },
): void {
  // The internal URL is the one every server-side call uses (the public URL only goes into
  // redirects and the expected token issuer).
  if (config) registerKeycloakBaseUrl(config.get<string>('keycloak.url'));
  if (!instance || typeof instance !== 'function' || !instance.defaults || guardedInstances.has(instance)) return;
  const getAdapter = (axios as any)?.getAdapter;
  if (typeof getAdapter !== 'function') return;
  let base: (cfg: any) => Promise<any>;
  try {
    base = getAdapter(instance.defaults.adapter);
  } catch {
    return;
  }
  if (typeof base !== 'function') return;
  guardedInstances.add(instance);
  instance.defaults.adapter = (cfg: any) => {
    const url = fullUrl(cfg);
    const cls = keycloakCallClassFor(url);
    if (!cls) return base(cfg);
    const callerSignal: AbortSignal | undefined = cfg.signal;
    return guardedKeycloakCall(cls, (signal) => base({ ...cfg, signal }), { callerSignal });
  };
}

function fullUrl(cfg: any): string | undefined {
  const url: string | undefined = cfg?.url;
  if (!url) return undefined;
  if (/^https?:\/\//i.test(url) || !cfg.baseURL) return url;
  return `${String(cfg.baseURL).replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;
}

// ── @keycloak/keycloak-admin-client ──────────────────────────────────────

/**
 * Request options for KcAdminClient: it spreads them into every fetch (and the token request),
 * so the getter hands each request the signal of the guarded call it runs in, or a fresh timeout.
 */
export function keycloakAdminRequestOptions(): RequestInit {
  const options = {} as RequestInit;
  Object.defineProperty(options, 'signal', {
    enumerable: true,
    get: () => currentKeycloakSignal() ?? AbortSignal.timeout(keycloakResilienceSettings().timeoutMs.admin),
  });
  return options;
}

/**
 * The admin client with every resource method and `auth()` run through the `admin` breaker and
 * timeout. Fields and other methods pass through unchanged.
 */
export function guardKeycloakAdminClient<T extends object>(client: T): T {
  const resourceProxies = new WeakMap<object, object>();
  const wrapFn = (owner: object, fn: (...a: unknown[]) => unknown) =>
    (...args: unknown[]) => guardedKeycloakCall('admin', () => Promise.resolve(fn.apply(owner, args)));
  const resourceProxy = (resource: object): object => {
    let proxy = resourceProxies.get(resource);
    if (!proxy) {
      proxy = new Proxy(resource, {
        get(res, key) {
          const v = Reflect.get(res, key, res);
          return typeof v === 'function' ? wrapFn(res, v as (...a: unknown[]) => unknown) : v;
        },
      });
      resourceProxies.set(resource, proxy);
    }
    return proxy;
  };
  return new Proxy(client, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'auth' && typeof value === 'function') return wrapFn(target, value as (...a: unknown[]) => unknown);
      // Bound to the real client: its methods read private fields a proxy does not have.
      if (typeof value === 'function') return (value as (...a: unknown[]) => unknown).bind(target);
      // Resources (users, realms, clients…) are objects whose methods each make one request.
      if (value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).some((v) => typeof v === 'function')) {
        return resourceProxy(value as object);
      }
      return value;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target);
    },
  });
}

// ── JWKS ──────────────────────────────────────────────────────────────────

const staleJwks = new Map<string, { body: { keys: unknown[] }; fetchedAt: number }>();
const staleLogged = new Set<string>();

/**
 * A jwks-rsa `fetcher`: fetches the key set through the `jwks` breaker and timeout, and when
 * Keycloak does not answer (timeout, connection error, open circuit, 502-504) serves the last key
 * set it fetched from that URL, up to KEYCLOAK_JWKS_STALE_MAX_MS old. Only public keys are served
 * this way, so every token is still checked for signature, issuer and expiry; a token signed by a
 * key that was never fetched is still refused. A definite answer from Keycloak (404, 401, a body
 * without keys) is never replaced by stale keys.
 */
export function keycloakJwksFetcher(): (uri: string) => Promise<{ keys: any[] }> {
  return async (uri: string) => {
    try {
      const body = await guardedKeycloakCall('jwks', async (signal) => {
        const res = await fetch(uri, { signal, headers: { accept: 'application/json' } });
        if (!res.ok) {
          const err: any = new Error(`JWKS request answered HTTP ${res.status}`);
          err.status = res.status;
          throw err;
        }
        return (await res.json()) as { keys: any[] };
      });
      if (!body || !Array.isArray(body.keys)) throw new Error('JWKS response holds no keys');
      staleJwks.set(uri, { body, fetchedAt: Date.now() });
      staleLogged.delete(uri);
      return body;
    } catch (err) {
      const stale = staleJwks.get(uri);
      const maxAge = keycloakResilienceSettings().jwksStaleMaxMs;
      if (stale && classifyKeycloakError(err) === 'failure' && Date.now() - stale.fetchedAt <= maxAge) {
        if (!staleLogged.has(uri)) {
          staleLogged.add(uri);
          logger.warn(`Keycloak did not answer the key set request; serving the last fetched keys (${keyHost(uri)})`);
        }
        return stale.body as { keys: any[] };
      }
      throw err;
    }
  };
}

function keyHost(uri: string): string {
  try {
    const u = new URL(uri);
    const realm = u.pathname.match(/\/realms\/([^/]+)/)?.[1] ?? '';
    return realm ? `realm ${decodeURIComponent(realm)}` : u.host;
  } catch {
    return 'unknown';
  }
}
