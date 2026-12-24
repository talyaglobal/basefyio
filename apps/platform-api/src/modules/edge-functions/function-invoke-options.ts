import { BadRequestException } from '@nestjs/common';
import { coded } from '../../common/errors/coded';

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
 *             - `{ mode: "function" }`: the preflight reaches the function itself (no key needed for it; not counted
 *               against the month's quota) and only the function's own `Access-Control-*` headers are sent. Only for
 *               `public` functions: a function that needs a key gets the platform's default preflight answer.
 *             A preflight carries no key, so the platform knows the project of a preflight only when the URL names it
 *             (`/api/p/<projectId>/functions/v1/...`) or on a custom domain; elsewhere the platform's default answer
 *             is used for the preflight, and the list still decides the actual response.
 *             Credentials (cookies) are never allowed on the shared API origin, whatever the options say.
 *  rateLimit  `{ perMinute }`: calls a minute per caller address, for `public` functions only. Calls past it get 429
 *             `rate_limited` with `Retry-After` and are not counted against the month's call quota.
 *  redirectSchemes
 *             `["myapp", "com.example.app"]`: the custom URL schemes a redirect (3xx) of the function may send on the
 *             shared API origin, so an OAuth callback can hand over to a mobile app (M6b). Nothing is allowed by
 *             default; a scheme a browser or the operating system handles itself (web, script, browser launchers
 *             such as `googlechromes` or `x-safari-https`, `ms-*` and other OS handlers) is never allowed.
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
  /** Custom URL schemes a redirect may send on the shared origin (lower case); null = none. */
  redirectSchemes: string[] | null;
}

export const NO_INVOKE_OPTIONS: FunctionInvokeOptions = Object.freeze({ cors: null, rateLimit: null, redirectSchemes: null }) as FunctionInvokeOptions;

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
  if (raw.length > MAX_CORS_ENTRIES) throw new BadRequestException(coded('FUNCTION_CORS_TOO_MANY', `cors.${what} holds at most ${MAX_CORS_ENTRIES} entries.`, { list: what, max: MAX_CORS_ENTRIES }));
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
  throw new BadRequestException(coded('FUNCTION_CORS_ORIGIN_INVALID', `${JSON.stringify(s)} is not an origin: use https://app.example.com, https://*.example.com, capacitor://localhost or *.`, { origin: s }));
}

function header(s: string): string {
  const v = s.toLowerCase();
  if (v === '*' || HEADER_RE.test(v)) return v;
  throw new BadRequestException(coded('FUNCTION_CORS_HEADER_INVALID', `${JSON.stringify(s)} is not a header name.`, { header: s }));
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
    if (!Number.isInteger(n) || n < 0 || n > 86_400) throw new BadRequestException(coded('FUNCTION_CORS_MAX_AGE_INVALID', 'cors.maxAge must be a whole number of seconds from 0 to 86400.'));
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

export const MAX_REDIRECT_SCHEMES = 10;
const SCHEME_RE = /^[a-z][a-z0-9+.-]{0,63}$/;

/** Schemes a browser handles itself: a redirect to one is a web redirect, script or a local file on our origin. */
const BROWSER_SCHEMES = new Set([
  'http', 'https', 'ws', 'wss', 'ftp', 'ftps', 'sftp', 'javascript', 'vbscript', 'livescript', 'data', 'blob', 'file', 'filesystem',
  'about', 'view-source', 'jar', 'intent', 'chrome', 'chrome-extension', 'moz-extension', 'resource', 'ms-browser-extension', 'mhtml',
]);
/** Browser launchers and operating-system handlers, by exact name. */
const HANDLER_SCHEMES = new Set([
  'safari', 'webkit', 'firefox', 'opera', 'brave', 'edge', 'ie', 'iexplore', 'mozilla', 'duckduckgo', 'ddgquicklink',
  'mailto', 'tel', 'telprompt', 'sms', 'mms', 'facetime', 'facetime-audio', 'callto', 'sip', 'sips', 'skype', 'imessage',
  'itms', 'itms-apps', 'itms-appss', 'itms-services', 'macappstore', 'market', 'shortcuts', 'workflow', 'prefs', 'app-prefs',
  'app-settings', 'settings', 'shell', 'search', 'search-ms', 'smb', 'nfs', 'afp', 'ldap', 'ldaps', 'telnet', 'ssh', 'vnc',
  'rdp', 'news', 'nntp', 'gopher', 'irc', 'ircs', 'magnet', 'git', 'svn', 'res', 'its', 'mk', 'hcp', 'help', 'calculator',
  'onenote', 'outlook', 'excel', 'powerpoint', 'word', 'webcal', 'webcals', 'feed', 'x-man-page', 'applescript', 'vscode',
]);
/** Browser launchers and operating-system handlers, by prefix (families of names). */
const HANDLER_PREFIX = /^(?:x-safari|googlechrome|microsoft-edge|firefox|opera-|opera\.|brave-|duckduckgo|chrome|edge-|ms-|x-apple|x-web-search|search-ms|windows|microsoft\.|vnd\.|web\+|ext\+|moz-|android-|itms|touch-http|x-callback|x-success|x-error|x-cancel|com\.apple\.|com\.microsoft\.|org\.mozilla\.|com\.google\.chrome|com\.brave\.|com\.opera\.)/;

/** Whether a URL scheme is one a browser or the operating system handles itself (never a redirect target on our origin). */
export function deniedAppScheme(scheme: string): boolean {
  const s = scheme.toLowerCase();
  return !SCHEME_RE.test(s) || BROWSER_SCHEMES.has(s) || HANDLER_SCHEMES.has(s) || HANDLER_PREFIX.test(s);
}

/** The `redirectSchemes` value of a PATCH body: null removes it. Throws 400 on a malformed or denied scheme. */
export function parseRedirectSchemes(raw: unknown): string[] | null {
  if (raw === null) return null;
  if (!Array.isArray(raw)) throw new BadRequestException('redirectSchemes must be a list of URL schemes (["myapp"]) or null.');
  if (raw.length > MAX_REDIRECT_SCHEMES) throw new BadRequestException(coded('FUNCTION_REDIRECT_SCHEMES_LIMIT', `redirectSchemes holds at most ${MAX_REDIRECT_SCHEMES} schemes.`, { max: MAX_REDIRECT_SCHEMES }));
  const out: string[] = [];
  for (const x of raw) {
    const v = typeof x === 'string' ? x.trim().toLowerCase().replace(/:(\/\/)?$/, '') : '';
    if (!SCHEME_RE.test(v)) throw new BadRequestException(coded('FUNCTION_REDIRECT_SCHEME_INVALID', `${JSON.stringify(x)} is not a URL scheme: use the name only, such as "myapp" or "com.example.app".`, { scheme: x }));
    if (deniedAppScheme(v)) throw new BadRequestException(coded('FUNCTION_REDIRECT_SCHEME_RESERVED', `"${v}" is a scheme a browser or the operating system handles itself; only an app's own scheme may be a redirect target.`, { scheme: v }));
    if (!out.includes(v)) out.push(v);
  }
  return out.length ? out : null;
}

/** The stored value, read tolerantly: anything malformed counts as absent (the platform's defaults). */
export function invokeOptionsOf(raw: unknown): FunctionInvokeOptions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return NO_INVOKE_OPTIONS;
  const r = raw as Record<string, unknown>;
  let cors: FunctionCorsOptions | null = null;
  let rateLimit: FunctionRateLimitOptions | null = null;
  let redirectSchemes: string[] | null = null;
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
  try {
    redirectSchemes = r.redirectSchemes === undefined || r.redirectSchemes === null ? null : parseRedirectSchemes(r.redirectSchemes);
  } catch {
    redirectSchemes = null;
  }
  return { cors, rateLimit, redirectSchemes };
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
