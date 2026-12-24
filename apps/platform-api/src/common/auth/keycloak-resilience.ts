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
 *   its admission slot) for longer than that. A caller can lengthen it for one operation
 *   ({@link withKeycloakCallOptions}) or bound a whole request ({@link withKeycloakDeadline});
 * - a circuit breaker per call class and realm: after `failures` timeouts, connection errors or
 *   502-504 answers for that realm within `windowMs` it opens, and calls for that realm fail at
 *   once with {@link KeycloakUnavailableError} for `cooldownMs`; then one call is let through as a
 *   probe (half-open), whose outcome closes or re-opens it. One slow realm therefore never blocks
 *   another, and the `master` realm (platform sign-in, the API's admin token) has breakers of its own;
 * - a global breaker for project realms, fed only by connection-level failures (refused, reset,
 *   DNS) or by timeouts / 502-504 answers spread over `globalRealms` or more distinct realms within
 *   the window: that is Keycloak itself not answering, not one realm. It never gates `master`;
 * - caps on concurrent calls: per realm, and per class over all project realms together (`master`
 *   has its own cap), so calls to a Keycloak that stopped answering cannot pile up while the
 *   breakers are still gathering evidence.
 *
 * Per-realm breakers live in a bounded LRU (`maxRealms`); idle entries are evicted first, so
 * arbitrary realm names cannot grow it without limit.
 *
 * A failure is never turned into a success: a timeout or an open circuit is an error for the
 * caller, exactly like a refused connection. `KEYCLOAK_BREAKER_ENABLED=false` switches the breakers
 * and the caps off (calls behave as before, still with the timeouts).
 *
 * Adapters: {@link installKeycloakGuard} for axios instances (the global one and HttpService's),
 * {@link guardKeycloakAdminClient} for @keycloak/keycloak-admin-client, and
 * {@link keycloakJwksFetcher} for jwks-rsa.
 */

export type KeycloakCallClass = 'auth' | 'admin' | 'jwks';

export type KeycloakUnavailableReason =
  | 'timeout'
  | 'unreachable'
  | 'bad_gateway'
  | 'server_error'
  | 'circuit_open'
  | 'saturated';

export const KEYCLOAK_UNAVAILABLE_CODE = 'auth_service_unavailable';

export const MASTER_REALM = 'master';
/** Breaker key for calls whose URL or arguments name no realm. */
export const NO_REALM = '-';

/** What a caller sees when Keycloak did not answer in time or the breaker refused the call. */
export class KeycloakUnavailableError extends ServiceUnavailableException {
  readonly reason: KeycloakUnavailableReason;
  readonly target: string;
  readonly realm: string;
  readonly retryAfterSeconds: number;
  readonly keycloakUnavailable = true;

  constructor(target: string, reason: KeycloakUnavailableReason, retryAfterSeconds: number, realm: string = NO_REALM) {
    const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
    super({
      statusCode: 503,
      code: KEYCLOAK_UNAVAILABLE_CODE,
      message: `The authentication service is temporarily unavailable; retry in ${seconds} s`,
      details: { retryAfterSeconds: seconds },
    });
    this.reason = reason;
    this.target = target;
    this.realm = realm;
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

/**
 * As {@link rethrowIfKeycloakUnavailable}, and any 5xx answer from Keycloak becomes a 503 too: on a
 * sign-in or refresh path a server error says nothing about the credentials, so it must neither be
 * a 401 (which ends a session) nor count as a failed attempt.
 */
export function rethrowIfKeycloakDown(err: unknown, cls: KeycloakCallClass = 'auth'): void {
  rethrowIfKeycloakUnavailable(err);
  const status = statusOf(err);
  if (status !== undefined && status >= 500) {
    throw new KeycloakUnavailableError(`keycloak-${cls}`, 'server_error', 5);
  }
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
  /** For realm create / delete and partial import. */
  longAdminTimeoutMs: number;
  /** Total Keycloak time one sign-in request may spend. */
  signInDeadlineMs: number;
  /** Per call, for lookups a sign-in can do without. */
  optionalLookupMs: number;
  failures: number;
  windowMs: number;
  cooldownMs: number;
  /** Concurrent calls per class and project realm. */
  maxInFlight: number;
  /** Concurrent calls per class to the master realm. */
  maxInFlightMaster: number;
  /** Concurrent calls per class over all project realms together. */
  maxInFlightTotal: number;
  /** Failing realms (2+ failures in the window, or an opened circuit) that open the global breaker. */
  globalRealms: number;
  /** Most per-realm breakers kept. */
  maxRealms: number;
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
    longAdminTimeoutMs: envInt('KEYCLOAK_TIMEOUT_LONG_ADMIN_MS', 60_000, 50),
    signInDeadlineMs: envInt('KEYCLOAK_SIGNIN_DEADLINE_MS', 15_000, 50),
    optionalLookupMs: envInt('KEYCLOAK_TIMEOUT_OPTIONAL_MS', 5_000, 50),
    failures: envInt('KEYCLOAK_BREAKER_FAILURES', 5, 1),
    windowMs: envInt('KEYCLOAK_BREAKER_WINDOW_MS', 30_000, 100),
    cooldownMs: envInt('KEYCLOAK_BREAKER_COOLDOWN_MS', 15_000, 100),
    maxInFlight: envInt('KEYCLOAK_BREAKER_MAX_INFLIGHT', 48, 1),
    maxInFlightMaster: envInt('KEYCLOAK_BREAKER_MAX_INFLIGHT_MASTER', 64, 1),
    maxInFlightTotal: envInt('KEYCLOAK_BREAKER_MAX_INFLIGHT_TOTAL', 128, 1),
    globalRealms: envInt('KEYCLOAK_BREAKER_GLOBAL_REALMS', 3, 2),
    maxRealms: envInt('KEYCLOAK_BREAKER_MAX_REALMS', 2_000, 10),
    jwksStaleMaxMs: envInt('KEYCLOAK_JWKS_STALE_MAX_MS', 60 * 60 * 1000, 0),
  };
}

// ── Events ────────────────────────────────────────────────────────────────

export type BreakerState = 'closed' | 'open' | 'half-open';

/** `cls` is the call class, or `global` for the global breaker; realm names stay out of metrics. */
export type BreakerEvent =
  | { kind: 'state'; cls: KeycloakCallClass | 'global'; target: string; realm: string; from: BreakerState; to: BreakerState; failures: number; inFlight: number }
  | { kind: 'rejected'; cls: KeycloakCallClass | 'global'; target: string; realm: string; reason: 'circuit_open' | 'saturated' }
  | { kind: 'timeout'; cls: KeycloakCallClass; target: string; realm: string };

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

// ── Per-realm circuit breaker ─────────────────────────────────────────────

export interface BreakerOptions {
  cls: KeycloakCallClass | 'global';
  realm: string;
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

export class CircuitBreaker {
  private stateValue: BreakerState = 'closed';
  private failureTimes: number[] = [];
  private openedAt = 0;
  private probeInFlight = false;
  private inFlightCount = 0;
  private readonly now: () => number;
  readonly target: string;

  constructor(private readonly opts: BreakerOptions) {
    this.now = opts.now ?? Date.now;
    this.target = `keycloak-${opts.cls}`;
  }

  get state(): BreakerState {
    // An open circuit whose cool-down is over admits a probe on the next call.
    return this.stateValue;
  }

  get inFlight(): number {
    return this.inFlightCount;
  }

  /** Nothing in flight and nothing remembered: safe to forget. */
  get idle(): boolean {
    return this.inFlightCount === 0 && this.stateValue === 'closed' && this.failureTimes.length === 0;
  }

  /** Seconds until a call may be tried again (for Retry-After). */
  retryAfterSeconds(): number {
    if (this.stateValue !== 'open') return 1;
    return Math.max(1, Math.ceil((this.openedAt + this.opts.cooldownMs - this.now()) / 1000));
  }

  /**
   * Admit a call or throw {@link KeycloakUnavailableError} without touching the target.
   * `ignoreOpen` admits it even while the circuit is open (rollbacks that must run); such a call
   * is still timed, but it neither closes nor re-opens the circuit.
   */
  acquire(opts: { ignoreOpen?: boolean } = {}): BreakerPermit {
    if (!this.opts.enabled()) return this.plainPermit();

    let isProbe = false;
    if (opts.ignoreOpen && this.stateValue !== 'closed') return this.plainPermit();
    if (this.stateValue === 'open') {
      if (this.now() - this.openedAt < this.opts.cooldownMs) {
        this.reject('circuit_open');
        throw new KeycloakUnavailableError(this.target, 'circuit_open', this.retryAfterSeconds(), this.opts.realm);
      }
      this.transition('half-open');
    }
    if (this.stateValue === 'half-open') {
      if (this.probeInFlight) {
        this.reject('circuit_open');
        throw new KeycloakUnavailableError(this.target, 'circuit_open', 1, this.opts.realm);
      }
      this.probeInFlight = true;
      isProbe = true;
    } else if (this.inFlightCount >= this.opts.maxInFlight) {
      this.reject('saturated');
      throw new KeycloakUnavailableError(this.target, 'saturated', 1, this.opts.realm);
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

  private plainPermit(): BreakerPermit {
    this.inFlightCount++;
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      this.inFlightCount--;
    };
    return { success: end, failure: end, neutral: end };
  }

  private reject(reason: 'circuit_open' | 'saturated'): void {
    emit({ kind: 'rejected', cls: this.opts.cls, target: this.target, realm: this.opts.realm, reason });
  }

  private onSuccess(isProbe: boolean): void {
    if (this.stateValue === 'half-open' && isProbe) {
      this.failureTimes = [];
      this.transition('closed');
    } else if (this.stateValue === 'closed' && this.failureTimes.length) {
      this.prune(this.now());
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
    this.prune(now);
    if (this.failureTimes.length >= this.opts.failures) this.open(now);
  }

  private prune(now: number): void {
    const since = now - this.opts.windowMs;
    while (this.failureTimes.length && this.failureTimes[0] <= since) this.failureTimes.shift();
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
    const line = `Keycloak circuit "${this.target}" realm "${this.opts.realm}" ${from} -> ${to} (failures in window: ${failures}, in flight: ${this.inFlightCount})`;
    if (to === 'open') logger.warn(line);
    else logger.log(line);
    emit({ kind: 'state', cls: this.opts.cls, target: this.target, realm: this.opts.realm, from, to, failures, inFlight: this.inFlightCount });
  }
}

// ── Global breaker (Keycloak as a whole) ──────────────────────────────────

type GlobalOutcome = 'success' | 'connection' | 'realm_failure' | 'neutral';

/** Bound on the realms the global breaker remembers (entries also expire with the window). */
const REALM_FAILURE_ENTRIES_MAX = 4_096;

/**
 * Opens on connection-level failures, or when at least `globalRealms` distinct realms are failing
 * within the window. A realm is failing when it had at least 2 failures (full timeouts, 502-504)
 * in the window or its own circuit opened in it; a single slow request per realm is not enough.
 * Gates project realms only.
 */
export class GlobalBreaker {
  private stateValue: BreakerState = 'closed';
  private openedAt = 0;
  private probeInFlight = false;
  private connectionFailures: number[] = [];
  /** Per realm, most recently updated last: failure times and when its own circuit last opened. */
  private realmFailures = new Map<string, { times: number[]; openedAt: number }>();
  readonly target = 'keycloak-global';

  constructor(
    private readonly opts: { failures: number; windowMs: number; cooldownMs: number; globalRealms: number; now?: () => number },
  ) {}

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  get state(): BreakerState {
    return this.stateValue;
  }

  retryAfterSeconds(): number {
    if (this.stateValue !== 'open') return 1;
    return Math.max(1, Math.ceil((this.openedAt + this.opts.cooldownMs - this.now()) / 1000));
  }

  /** Throws while open; returns whether this call is the half-open probe. */
  admit(realm: string, ignoreOpen: boolean): { probe: boolean } {
    if (ignoreOpen || this.stateValue === 'closed') return { probe: false };
    if (this.stateValue === 'open') {
      if (this.now() - this.openedAt < this.opts.cooldownMs) {
        emit({ kind: 'rejected', cls: 'global', target: this.target, realm, reason: 'circuit_open' });
        throw new KeycloakUnavailableError(this.target, 'circuit_open', this.retryAfterSeconds(), realm);
      }
      this.transition('half-open');
    }
    if (this.probeInFlight) {
      emit({ kind: 'rejected', cls: 'global', target: this.target, realm, reason: 'circuit_open' });
      throw new KeycloakUnavailableError(this.target, 'circuit_open', 1, realm);
    }
    this.probeInFlight = true;
    return { probe: true };
  }

  report(ticket: { probe: boolean }, outcome: GlobalOutcome, realm: string, realmCircuitOpen = false): void {
    const now = this.now();
    if (ticket.probe) {
      this.probeInFlight = false;
      if (outcome === 'connection' || outcome === 'realm_failure') this.open(now);
      else if (outcome === 'success') this.close();
      return;
    }
    if (this.stateValue !== 'closed') return;
    const since = now - this.opts.windowMs;
    if (outcome === 'connection') {
      this.connectionFailures.push(now);
      while (this.connectionFailures.length && this.connectionFailures[0] <= since) this.connectionFailures.shift();
      if (this.connectionFailures.length >= this.opts.failures) this.open(now);
    } else if (outcome === 'realm_failure') {
      const entry = this.realmFailures.get(realm) ?? { times: [], openedAt: 0 };
      this.realmFailures.delete(realm);
      entry.times.push(now);
      if (realmCircuitOpen) entry.openedAt = now;
      this.realmFailures.set(realm, entry);
      for (const [r, e] of this.realmFailures) {
        if (Math.max(e.times[e.times.length - 1] ?? 0, e.openedAt) > since) break; // insertion order = update order
        this.realmFailures.delete(r);
      }
      while (this.realmFailures.size > REALM_FAILURE_ENTRIES_MAX) {
        this.realmFailures.delete(this.realmFailures.keys().next().value as string);
      }
      if (this.failingRealms(now) >= this.opts.globalRealms) this.open(now);
    }
  }

  /** Realms with 2+ failures in the window or a circuit that opened in it. */
  private failingRealms(now: number): number {
    const since = now - this.opts.windowMs;
    let n = 0;
    for (const e of this.realmFailures.values()) {
      while (e.times.length && e.times[0] <= since) e.times.shift();
      if (e.times.length >= 2 || e.openedAt > since) n++;
    }
    return n;
  }

  private open(now: number): void {
    this.openedAt = now;
    this.transition('open');
  }

  private close(): void {
    this.connectionFailures = [];
    this.realmFailures.clear();
    this.transition('closed');
  }

  private transition(to: BreakerState): void {
    const from = this.stateValue;
    if (from === to) return;
    this.stateValue = to;
    const line = `Keycloak circuit "${this.target}" ${from} -> ${to} (connection failures: ${this.connectionFailures.length}, realms failing: ${this.failingRealms(this.now())})`;
    if (to === 'open') logger.warn(line);
    else logger.log(line);
    if (to === 'open') {
      this.connectionFailures = [];
      this.realmFailures.clear();
    }
    emit({ kind: 'state', cls: 'global', target: this.target, realm: NO_REALM, from, to, failures: 0, inFlight: 0 });
  }
}

// ── Registry ──────────────────────────────────────────────────────────────

/** LRU of per-realm breakers: most recently used last. */
const realmBreakers = new Map<string, CircuitBreaker>();
let globalBreakerInstance: GlobalBreaker | null = null;
const tenantInFlight: Record<KeycloakCallClass, number> = { auth: 0, admin: 0, jwks: 0 };

function normalizeRealm(realm: unknown): string {
  return typeof realm === 'string' && realm ? realm : NO_REALM;
}

export function globalKeycloakBreaker(): GlobalBreaker {
  if (!globalBreakerInstance) {
    const s = keycloakResilienceSettings();
    globalBreakerInstance = new GlobalBreaker({
      failures: s.failures,
      windowMs: s.windowMs,
      cooldownMs: s.cooldownMs,
      globalRealms: s.globalRealms,
    });
  }
  return globalBreakerInstance;
}

/** The breaker for one call class and realm (created on first use). */
export function keycloakBreaker(cls: KeycloakCallClass, realm: string = NO_REALM): CircuitBreaker {
  const r = normalizeRealm(realm);
  const key = `${cls}|${r}`;
  const existing = realmBreakers.get(key);
  if (existing) {
    realmBreakers.delete(key);
    realmBreakers.set(key, existing);
    return existing;
  }
  const s = keycloakResilienceSettings();
  const b = new CircuitBreaker({
    cls,
    realm: r,
    failures: s.failures,
    windowMs: s.windowMs,
    cooldownMs: s.cooldownMs,
    maxInFlight: r === MASTER_REALM ? s.maxInFlightMaster : s.maxInFlight,
    enabled: () => keycloakResilienceSettings().enabled,
  });
  realmBreakers.set(key, b);
  if (realmBreakers.size > s.maxRealms) evictBreakers(s.maxRealms);
  return b;
}

/** Drop the least recently used breakers over the cap: idle ones first, then any not in use. Master is kept. */
function evictBreakers(max: number): void {
  for (const pass of ['idle', 'unused'] as const) {
    for (const [key, b] of realmBreakers) {
      if (realmBreakers.size <= max) return;
      if (key.endsWith(`|${MASTER_REALM}`)) continue;
      if (pass === 'idle' ? b.idle : b.inFlight === 0) realmBreakers.delete(key);
    }
  }
}

/** How many per-realm breakers are kept (tests, diagnostics). */
export function keycloakBreakerCount(): number {
  return realmBreakers.size;
}

/** Whether calls of this class for this realm would be let through right now (closed circuits). */
export function isKeycloakCircuitClosed(cls: KeycloakCallClass, realm: string = NO_REALM): boolean {
  if (!keycloakResilienceSettings().enabled) return true;
  const r = normalizeRealm(realm);
  if (r !== MASTER_REALM && globalKeycloakBreaker().state !== 'closed') return false;
  return keycloakBreaker(cls, r).state === 'closed';
}

/** Tests only: forget breaker state, stale keys and registered Keycloak URLs. */
export function resetKeycloakResilienceForTests(): void {
  realmBreakers.clear();
  globalBreakerInstance = null;
  tenantInFlight.auth = tenantInFlight.admin = tenantInFlight.jwks = 0;
  staleJwks.clear();
  staleLogged.clear();
  keycloakBases.clear();
}

// ── Classification ────────────────────────────────────────────────────────

export type Outcome = 'success' | 'failure' | 'neutral';

const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ERR_NETWORK',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ECONNABORTED', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/** The HTTP status Keycloak answered with (axios and fetch errors), if it answered at all. */
function statusOf(err: any): number | undefined {
  if (isKeycloakUnavailable(err)) return undefined;
  if (typeof err?.response?.status === 'number') return err.response.status;
  if (typeof err?.status === 'number') return err.status;
  return undefined;
}

function errorCode(err: any): string | undefined {
  const code = err?.code ?? err?.cause?.code;
  return typeof code === 'string' ? code : undefined;
}

function isConnectionFailure(err: any): boolean {
  const code = errorCode(err);
  if (code && CONNECTION_CODES.has(code)) return true;
  return err?.name === 'TypeError' && /fetch failed/i.test(String(err?.message)) && !(code && TIMEOUT_CODES.has(code));
}

/** A Keycloak that answered (any status but 502-504) is healthy; no answer at all is not. */
export function classifyKeycloakError(err: any): Outcome {
  if (isKeycloakUnavailable(err)) return 'failure';
  const status = statusOf(err);
  if (status !== undefined) return status === 502 || status === 503 || status === 504 ? 'failure' : 'success';
  const code = errorCode(err);
  if (code && (CONNECTION_CODES.has(code) || TIMEOUT_CODES.has(code))) return 'failure';
  if (err?.name === 'TypeError' && /fetch failed/i.test(String(err?.message))) return 'failure';
  return 'neutral';
}

// ── Call context: signal, per-operation timeout, request deadline ─────────

const callContext = new AsyncLocalStorage<{ signal: AbortSignal }>();

/** The signal of the guarded call running in this async context, if any (for clients that read options per request). */
export function currentKeycloakSignal(): AbortSignal | undefined {
  return callContext.getStore()?.signal;
}

export interface KeycloakCallOptions {
  /** Replaces the class timeout for every Keycloak call inside. */
  timeoutMs?: number;
  /**
   * The FIRST Keycloak call started inside runs even while its circuit is open (still timed). For
   * a rollback: it applies to that single call only, never to later calls in the scope nor to
   * calls started from within it.
   */
  ignoreOpenCircuit?: boolean;
  /** Epoch ms after which no further Keycloak call starts and running ones are cut. */
  deadline?: number;
}

interface OptionsScope {
  timeoutMs?: number;
  deadline?: number;
  /** One-shot: taken by the first guarded call that sees it. */
  ignoreOpenOnce?: { taken: boolean };
}

const optionsContext = new AsyncLocalStorage<OptionsScope>();

/** Run `fn` with these options applied to every Keycloak call it makes (nested: deadlines tighten). */
export function withKeycloakCallOptions<T>(opts: KeycloakCallOptions, fn: () => Promise<T>): Promise<T> {
  const parent = optionsContext.getStore() ?? {};
  const deadline =
    parent.deadline !== undefined && opts.deadline !== undefined
      ? Math.min(parent.deadline, opts.deadline)
      : (opts.deadline ?? parent.deadline);
  const merged: OptionsScope = {
    timeoutMs: opts.timeoutMs ?? parent.timeoutMs,
    ignoreOpenOnce: opts.ignoreOpenCircuit ? { taken: false } : parent.ignoreOpenOnce,
    deadline,
  };
  return optionsContext.run(merged, fn);
}

/** Every Keycloak call inside `fn` together gets at most `ms` (default: the sign-in deadline). */
export function withKeycloakDeadline<T>(fn: () => Promise<T>, ms = keycloakResilienceSettings().signInDeadlineMs): Promise<T> {
  return withKeycloakCallOptions({ deadline: Date.now() + ms }, fn);
}

/** For long admin operations (realm create / delete, partial import). */
export function withLongKeycloakTimeout<T>(fn: () => Promise<T>, opts: { ignoreOpenCircuit?: boolean } = {}): Promise<T> {
  return withKeycloakCallOptions(
    { timeoutMs: keycloakResilienceSettings().longAdminTimeoutMs, ignoreOpenCircuit: opts.ignoreOpenCircuit },
    fn,
  );
}

/**
 * A lookup the caller can do without (a pre-check before a sign-in, a flag read after it): skipped
 * at once with `fallback` when the circuit for that class and realm is not closed, otherwise run
 * with the short optional timeout and `fallback` on any error. Never used for a check whose
 * absence would let something through that is otherwise refused.
 */
export async function optionalKeycloakLookup<T>(
  cls: KeycloakCallClass,
  realm: string,
  fn: () => Promise<T>,
  fallback: T,
): Promise<T> {
  if (!isKeycloakCircuitClosed(cls, realm)) return fallback;
  try {
    return await withKeycloakCallOptions({ timeoutMs: keycloakResilienceSettings().optionalLookupMs }, fn);
  } catch {
    return fallback;
  }
}

// ── The guarded call ──────────────────────────────────────────────────────

/**
 * Run `fn` against Keycloak with the class's timeout and the breakers for `realm`. `fn` gets a
 * signal that aborts at the timeout; the returned promise settles by then whether or not `fn`
 * honours the signal.
 */
export async function guardedKeycloakCall<T>(
  cls: KeycloakCallClass,
  fn: (signal: AbortSignal) => Promise<T>,
  opts: { realm?: string; classify?: (err: unknown) => Outcome; timeoutMs?: number; callerSignal?: AbortSignal } = {},
): Promise<T> {
  const s = keycloakResilienceSettings();
  const ctx = optionsContext.getStore() ?? {};
  const realm = normalizeRealm(opts.realm);
  const isMaster = realm === MASTER_REALM;
  const target = `keycloak-${cls}`;
  const once = ctx.ignoreOpenOnce;
  const ignoreOpen = !!once && !once.taken;
  if (once) once.taken = true;

  const classTimeoutMs = s.timeoutMs[cls];
  let timeoutMs = opts.timeoutMs ?? ctx.timeoutMs ?? classTimeoutMs;
  if (ctx.deadline !== undefined) {
    const left = ctx.deadline - Date.now();
    if (left <= 0) throw new KeycloakUnavailableError(target, 'timeout', 5, realm);
    timeoutMs = Math.min(timeoutMs, left);
  }
  // Only a call that waited the class's full timeout says Keycloak is slow. One cut shorter (an
  // optional lookup's short limit, the end of a sign-in deadline) is not counted by any breaker.
  const fullTimeout = timeoutMs >= classTimeoutMs;

  // Admission: global breaker (project realms only), the realm's breaker, the class-wide cap.
  const global = s.enabled && !isMaster ? globalKeycloakBreaker() : null;
  const ticket = global ? global.admit(realm, ignoreOpen) : { probe: false };
  const breaker = keycloakBreaker(cls, realm);
  let permit: BreakerPermit;
  try {
    permit = breaker.acquire({ ignoreOpen });
  } catch (err) {
    if (global) global.report(ticket, 'neutral', realm);
    throw err;
  }
  const countsTowardTotal = s.enabled && !isMaster;
  if (countsTowardTotal && !ignoreOpen && tenantInFlight[cls] >= s.maxInFlightTotal) {
    permit.neutral();
    if (global) global.report(ticket, 'neutral', realm);
    emit({ kind: 'rejected', cls, target, realm, reason: 'saturated' });
    throw new KeycloakUnavailableError(target, 'saturated', 1, realm);
  }
  if (countsTowardTotal) tenantInFlight[cls]++;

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
      const err = new KeycloakUnavailableError(target, 'timeout', 5, realm);
      controller.abort(err);
      reject(err);
    }, timeoutMs);
    timer.unref?.();
  });

  // Calls started from within `fn` keep the timeout and deadline but never the one-shot ignore.
  const inner: OptionsScope = { timeoutMs: ctx.timeoutMs, deadline: ctx.deadline };
  const work = optionsContext.run(inner, () =>
    callContext.run({ signal: controller.signal }, () => {
      try {
        return Promise.resolve(fn(controller.signal));
      } catch (err) {
        return Promise.reject(err);
      }
    }),
  );
  // The loser of the race must not surface as an unhandled rejection.
  work.catch(() => undefined);

  const settle = (outcome: Outcome, globalOutcome: GlobalOutcome) => {
    if (outcome === 'failure') permit.failure();
    else if (outcome === 'success') permit.success();
    else permit.neutral();
    if (global) global.report(ticket, globalOutcome, realm, breaker.state === 'open');
  };

  try {
    const result = await Promise.race([work, timeout]);
    settle('success', 'success');
    return result;
  } catch (err) {
    if (timedOut) {
      if (fullTimeout) settle('failure', 'realm_failure');
      else settle('neutral', 'neutral');
      emit({ kind: 'timeout', cls, target, realm });
      throw err instanceof KeycloakUnavailableError ? err : new KeycloakUnavailableError(target, 'timeout', 5, realm);
    }
    if (callerSignal?.aborted) {
      settle('neutral', 'neutral');
      throw err;
    }
    const outcome = (opts.classify ?? classifyKeycloakError)(err);
    const status = statusOf(err);
    const globalOutcome: GlobalOutcome =
      outcome === 'failure'
        ? isConnectionFailure(err)
          ? 'connection'
          : 'realm_failure'
        : outcome === 'success'
          ? 'success'
          : 'neutral';
    settle(outcome, globalOutcome);
    if (outcome === 'failure' && !isKeycloakUnavailable(err)) {
      // No usable answer: a stable 503 for the caller, without the request (and its credentials) attached.
      throw new KeycloakUnavailableError(target, status !== undefined ? 'bad_gateway' : 'unreachable', 5, realm);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
    if (countsTowardTotal) tenantInFlight[cls]--;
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

/** The realm a Keycloak path names (`/realms/{r}/…`, `/admin/realms/{r}/…`), or {@link NO_REALM}. */
export function realmOfKeycloakPath(path: string): string {
  const m = /^\/(?:admin\/)?realms\/([^/?#]+)/.exec(path);
  if (!m) return NO_REALM;
  try {
    return decodeURIComponent(m[1]) || NO_REALM;
  } catch {
    return m[1];
  }
}

/** Class and realm for a URL on a registered Keycloak, or null when the URL is not Keycloak. */
export function keycloakCallFor(url: string | undefined): { cls: KeycloakCallClass; realm: string } | null {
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
    if (!/^\/(admin\/)?realms(\/|$)/.test(path)) return null; // not a Keycloak API path
    const realm = realmOfKeycloakPath(path);
    if (/\/protocol\/openid-connect\/certs$/.test(path) || path.includes('/.well-known/')) return { cls: 'jwks', realm };
    if (path.startsWith('/admin/')) return { cls: 'admin', realm };
    return { cls: 'auth', realm };
  }
  return null;
}

/** The call class for a URL on a registered Keycloak, or null. */
export function keycloakCallClassFor(url: string | undefined): KeycloakCallClass | null {
  return keycloakCallFor(url)?.cls ?? null;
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
    const call = keycloakCallFor(fullUrl(cfg));
    if (!call) return base(cfg);
    const callerSignal: AbortSignal | undefined = cfg.signal;
    return guardedKeycloakCall(call.cls, (signal) => base({ ...cfg, signal }), { realm: call.realm, callerSignal });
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
 * The admin client with every resource method and `auth()` run through the `admin` breaker of the
 * realm the call names (`{ realm }` in its first argument, else the client's own realm, `master`)
 * and the admin timeout. Fields and other methods pass through unchanged.
 *
 * `onUnauthorized` is asked when a resource method is answered 401: Keycloak refused the token before
 * doing anything, for example because its session is gone after a restart. When it resolves to true (there is
 * a new token on the client) the call is made once more; otherwise the 401 goes to the caller.
 */
export function guardKeycloakAdminClient<T extends object>(client: T, onUnauthorized?: (usedToken: string) => Promise<boolean>): T {
  const resourceProxies = new WeakMap<object, object>();
  const clientRealm = () => normalizeRealm((client as any).realmName ?? MASTER_REALM);
  const realmOfArgs = (args: unknown[]): string => {
    const first = args[0] as { realm?: unknown } | undefined;
    return first && typeof first === 'object' && typeof first.realm === 'string' && first.realm ? first.realm : clientRealm();
  };
  const wrapFn = (owner: object, fn: (...a: unknown[]) => unknown, realmFor: (args: unknown[]) => string) =>
    (...args: unknown[]) =>
      guardedKeycloakCall('admin', () => Promise.resolve(fn.apply(owner, args)), { realm: realmFor(args) });
  const withNewToken = (call: (...a: unknown[]) => Promise<unknown>) => async (...args: unknown[]) => {
    const usedToken = String((client as any).accessToken ?? '');
    try {
      return await call(...args);
    } catch (err: any) {
      if (err?.response?.status !== 401 || !onUnauthorized || !(await onUnauthorized(usedToken))) throw err;
      return call(...args);
    }
  };
  const resourceProxy = (resource: object): object => {
    let proxy = resourceProxies.get(resource);
    if (!proxy) {
      proxy = new Proxy(resource, {
        get(res, key) {
          const v = Reflect.get(res, key, res);
          return typeof v === 'function' ? withNewToken(wrapFn(res, v as (...a: unknown[]) => unknown, realmOfArgs)) : v;
        },
      });
      resourceProxies.set(resource, proxy);
    }
    return proxy;
  };
  return new Proxy(client, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'auth' && typeof value === 'function') {
        return wrapFn(target, value as (...a: unknown[]) => unknown, clientRealm);
      }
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

/** Last good key set per URL, most recently fetched last; bounded like the breakers. */
const staleJwks = new Map<string, { body: { keys: unknown[] }; fetchedAt: number }>();
const staleLogged = new Set<string>();

/**
 * A jwks-rsa `fetcher`: fetches the key set through the `jwks` breaker and timeout, and when
 * Keycloak does not answer (timeout, connection error, open circuit, 502-504) serves the last key
 * set it fetched from that URL, up to KEYCLOAK_JWKS_STALE_MAX_MS old. Only public keys are served
 * this way, so every token is still checked for signature, issuer and expiry; a token signed by a
 * key that was never fetched is still refused. A definite answer from Keycloak (404, 401, 500, a
 * body without keys) is never replaced by stale keys. Without stale keys the error is thrown, so
 * the caller can answer 503 rather than treat the token as invalid.
 */
export function keycloakJwksFetcher(): (uri: string) => Promise<{ keys: any[] }> {
  return async (uri: string) => {
    let realm = NO_REALM;
    try {
      realm = realmOfKeycloakPath(new URL(uri).pathname.replace(/^.*?(?=\/realms\/)/, ''));
    } catch {
      /* keep NO_REALM */
    }
    try {
      const body = await guardedKeycloakCall(
        'jwks',
        async (signal) => {
          const res = await fetch(uri, { signal, headers: { accept: 'application/json' } });
          if (!res.ok) {
            const err: any = new Error(`JWKS request answered HTTP ${res.status}`);
            err.status = res.status;
            throw err;
          }
          return (await res.json()) as { keys: any[] };
        },
        { realm },
      );
      if (!body || !Array.isArray(body.keys)) throw new Error('JWKS response holds no keys');
      staleJwks.delete(uri);
      staleJwks.set(uri, { body, fetchedAt: Date.now() });
      const max = keycloakResilienceSettings().maxRealms;
      while (staleJwks.size > max) staleJwks.delete(staleJwks.keys().next().value as string);
      staleLogged.delete(uri);
      return body;
    } catch (err) {
      const stale = staleJwks.get(uri);
      const maxAge = keycloakResilienceSettings().jwksStaleMaxMs;
      if (stale && isKeycloakUnavailable(err) && Date.now() - stale.fetchedAt <= maxAge) {
        if (!staleLogged.has(uri)) {
          staleLogged.add(uri);
          logger.warn(`Keycloak did not answer the key set request; serving the last fetched keys (realm ${realm})`);
        }
        return stale.body as { keys: any[] };
      }
      throw err;
    }
  };
}

/**
 * For a jwks-rsa / jsonwebtoken verification: run `verify` with a key callback that remembers a
 * {@link KeycloakUnavailableError} raised while fetching the key, and rethrow that error if the
 * verification fails because of it (jsonwebtoken wraps key errors into its own type). A token is
 * never accepted without a verified signature; this only turns "could not check" into a 503.
 */
export function rememberKeyFetchFailure(): { note(err: unknown): void; rethrow(): void } {
  let unavailable: KeycloakUnavailableError | null = null;
  return {
    note(err: unknown) {
      if (isKeycloakUnavailable(err)) unavailable = err;
    },
    rethrow() {
      if (unavailable) throw unavailable;
    },
  };
}
