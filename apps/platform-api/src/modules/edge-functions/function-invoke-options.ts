import { BadRequestException } from '@nestjs/common';

/**
 * Per-function invocation options (Stage 15), stored in `edge_functions.invoke_options`. Absent or null means the
 * platform's defaults, which is how every function behaved before: nothing changes for a function until its owner
 * sets an option.
 *
 *  cors       how browsers may call the function.
 *             - absent: the platform answers every preflight (any origin, any requested header) and the function's
 *               own `Access-Control-*` response headers, if it sends any, win on the actual response.
 *             - `{ mode: "custom", origins, headers, methods, exposeHeaders, maxAge }`: the platform answers the
 *               preflight and marks the actual response from this list; an origin not on it gets no
 *               `Access-Control-Allow-Origin`, so the browser refuses to hand the response to the page.
 *             - `{ mode: "function" }`: the preflight reaches the function itself (no key needed for it; it is still
 *               counted as a call) and only the function's own `Access-Control-*` headers are sent.
 *             A preflight carries no key, so the platform knows the project of a preflight only when the URL names it
 *             (`/api/p/<projectId>/functions/v1/...`) or on a custom domain; elsewhere the platform's default answer
 *             is used for the preflight, and the list still decides the actual response.
 *             Credentials (cookies) are never allowed on the shared API origin, whatever the options say.
 *  rateLimit  `{ perMinute }`: calls a minute per caller address, for `public` functions only. Calls past it get 429
 *             `rate_limited` with `Retry-After` and are not counted against the month's call quota.
 */
export interface FunctionCorsOptions {
  mode: 'custom' | 'function';
  /** Exact origins (`https://app.example.com`, `capacitor://localhost`), `https://*.example.com`, or `*`. */
  origins?: string[];
  /** Request headers allowed on top of the ones the client libraries send; `*` allows any. */
  headers?: string[];
  methods?: string[];
  exposeHeaders?: string[];
  /** Seconds a browser may cache the preflight answer. */
  maxAge?: number;
}

export interface FunctionRateLimitOptions {
  perMinute: number;
}

export interface FunctionInvokeOptions {
  cors: FunctionCorsOptions | null;
  rateLimit: FunctionRateLimitOptions | null;
}

export const NO_INVOKE_OPTIONS: FunctionInvokeOptions = Object.freeze({ cors: null, rateLimit: null }) as FunctionInvokeOptions;

/** Headers the client libraries send; a custom CORS list always allows them so the SDKs keep working. */
export const CLIENT_LIBRARY_HEADERS = ['authorization', 'apikey', 'content-type', 'x-client-info', 'x-region', 'traceparent', 'tracestate', 'baggage'];
export const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
export const MAX_CORS_ENTRIES = 50;
export const MAX_RATE_PER_MINUTE = 100_000;

const ORIGIN_RE = /^[a-z][a-z0-9+.-]{0,31}:\/\/(\*\.)?[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*(:\d{1,5})?$/;
const HEADER_RE = /^[a-z0-9!#$%&'*+.^_`|~-]{1,64}$/;

function list(raw: unknown, what: string, check: (s: string) => string): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new BadRequestException(`cors.${what} must be a list.`);
  if (raw.length > MAX_CORS_ENTRIES) throw new BadRequestException(`cors.${what} holds at most ${MAX_CORS_ENTRIES} entries.`);
  const out: string[] = [];
  for (const x of raw) {
    const v = check(typeof x === 'string' ? x.trim() : '');
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

function origin(s: string): string {
  const v = s.toLowerCase().replace(/\/+$/, '');
  if (v === '*' || ORIGIN_RE.test(v)) return v;
  throw new BadRequestException(`${JSON.stringify(s)} is not an origin: use https://app.example.com, https://*.example.com, capacitor://localhost or *.`);
}

function header(s: string): string {
  const v = s.toLowerCase();
  if (v === '*' || HEADER_RE.test(v)) return v;
  throw new BadRequestException(`${JSON.stringify(s)} is not a header name.`);
}

function method(s: string): string {
  const v = s.toUpperCase();
  if (CORS_METHODS.includes(v)) return v;
  throw new BadRequestException(`cors.methods: ${JSON.stringify(s)} is not one of ${CORS_METHODS.join(', ')}.`);
}

/** The `cors` value of a PATCH body: null removes it, an object replaces it. Throws 400 on anything malformed. */
export function parseCorsOptions(raw: unknown): FunctionCorsOptions | null {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('cors must be an object or null.');
  const r = raw as Record<string, unknown>;
  const mode = r.mode ?? 'custom';
  if (mode !== 'custom' && mode !== 'function') throw new BadRequestException('cors.mode must be "custom" or "function".');
  if (mode === 'function') return { mode };
  const out: FunctionCorsOptions = { mode, origins: list(r.origins, 'origins', origin) ?? ['*'] };
  const headers = list(r.headers, 'headers', header);
  if (headers) out.headers = headers;
  const methods = list(r.methods, 'methods', method);
  if (methods) out.methods = methods;
  const expose = list(r.exposeHeaders, 'exposeHeaders', header);
  if (expose) out.exposeHeaders = expose.filter((h) => h !== '*');
  if (r.maxAge !== undefined && r.maxAge !== null) {
    const n = Number(r.maxAge);
    if (!Number.isInteger(n) || n < 0 || n > 86_400) throw new BadRequestException('cors.maxAge must be a whole number of seconds from 0 to 86400.');
    out.maxAge = n;
  }
  return out;
}

/** The `rateLimit` value of a PATCH body: null removes it. */
export function parseRateLimitOptions(raw: unknown): FunctionRateLimitOptions | null {
  if (raw === null) return null;
  const n = Number((raw as { perMinute?: unknown } | undefined)?.perMinute);
  if (!raw || typeof raw !== 'object' || !Number.isInteger(n) || n < 1 || n > MAX_RATE_PER_MINUTE) {
    throw new BadRequestException(`rateLimit must be { "perMinute": 1 to ${MAX_RATE_PER_MINUTE} } or null.`);
  }
  return { perMinute: n };
}

/** The stored value, read tolerantly: anything malformed counts as absent (the platform's defaults). */
export function invokeOptionsOf(raw: unknown): FunctionInvokeOptions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return NO_INVOKE_OPTIONS;
  const r = raw as Record<string, unknown>;
  let cors: FunctionCorsOptions | null = null;
  let rateLimit: FunctionRateLimitOptions | null = null;
  try {
    cors = r.cors === undefined || r.cors === null ? null : parseCorsOptions(r.cors);
  } catch {
    cors = null;
  }
  try {
    rateLimit = r.rateLimit === undefined || r.rateLimit === null ? null : parseRateLimitOptions(r.rateLimit);
  } catch {
    rateLimit = null;
  }
  return { cors, rateLimit };
}

/** Whether an origin is on a custom list (`*`, exact, or one leading `*.` label). */
export function originAllowed(origins: string[] | undefined, raw: string | undefined): boolean {
  if (!raw) return false;
  const o = raw.toLowerCase();
  for (const p of origins ?? ['*']) {
    if (p === '*' || p === o) return true;
    const star = /^([a-z][a-z0-9+.-]*:\/\/)\*\.(.+)$/.exec(p);
    if (star && o.startsWith(star[1]) && o.slice(star[1].length).endsWith('.' + star[2])) {
      const label = o.slice(star[1].length, o.length - star[2].length - 1);
      if (label && !label.includes(':') && !label.includes('/')) return true;
    }
  }
  return false;
}
