/**
 * Helpers for POST /api/csp-report (app/api/csp-report/route.ts): the browser sends a
 * Content-Security-Policy violation there (enforced or report-only). Reports are untrusted input from
 * anyone, so everything is trimmed to a short log line: no query strings, no fragments,
 * no control characters, at most a handful of reports per request.
 */

export const MAX_REPORT_BYTES = 8 * 1024;
export const MAX_REPORTS_PER_MINUTE = 30;
const MAX_REPORTS_PER_REQUEST = 5;
const MAX_FIELD = 120;

export interface CspViolation {
  directive: string;
  blocked: string;
  path: string;
}

/** Keeps a log value short and on one line (no control characters). */
function clean(value: unknown, max = MAX_FIELD): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

/** "https://a.example/p?x=1#h" becomes "https://a.example/p"; keywords such as "inline" pass through. */
function stripUrl(value: unknown): string {
  const s = clean(value, 300);
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    // "inline", "eval", "data", "blob", "self" and also "data:image/png;base64,..." (scheme only).
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s);
    return scheme ? `${scheme[1].toLowerCase()}:` : s.slice(0, MAX_FIELD);
  }
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host}${u.pathname}`.slice(0, MAX_FIELD);
  } catch {
    return s.split(/[?#]/)[0].slice(0, MAX_FIELD);
  }
}

/** Only the path of the page that broke the policy, never its query string. */
function pathOf(value: unknown): string {
  const s = clean(value, 300);
  if (!s) return '';
  try {
    return new URL(s).pathname.slice(0, MAX_FIELD);
  } catch {
    return s.split(/[?#]/)[0].slice(0, MAX_FIELD);
  }
}

function toViolation(body: any): CspViolation | null {
  if (!body || typeof body !== 'object') return null;
  // application/csp-report uses dashed keys; application/reports+json uses camelCase.
  const directive = clean(
    body['effective-directive'] ?? body.effectiveDirective ?? body['violated-directive'] ?? body.violatedDirective,
    60,
  );
  if (!directive) return null;
  return {
    directive,
    blocked: stripUrl(body['blocked-uri'] ?? body.blockedURL ?? body.blockedUri),
    path: pathOf(body['document-uri'] ?? body.documentURL ?? body.documentUri),
  };
}

/** Reads either report format from the raw body. Never throws; garbage gives an empty list. */
export function parseCspReports(raw: string): CspViolation[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return [];
  }
  const out: CspViolation[] = [];
  const items = Array.isArray(json) ? json : [json];
  for (const item of items.slice(0, MAX_REPORTS_PER_REQUEST)) {
    const it = item as any;
    const v = toViolation(it?.['csp-report'] ?? (it?.type === 'csp-violation' ? it.body : null));
    if (v) out.push(v);
  }
  return out;
}

/** One short log line for a violation. */
export function formatViolation(v: CspViolation): string {
  return `[csp-report] directive=${v.directive} blocked=${v.blocked || '-'} page=${v.path || '-'}`;
}

/** Fixed-window limiter, per server instance: `allow()` is true for the first `limit` calls in each window. */
export function createRateLimiter(limit = MAX_REPORTS_PER_MINUTE, windowMs = 60_000, now: () => number = Date.now) {
  let windowStart = 0;
  let count = 0;
  return function allow(): boolean {
    const t = now();
    if (t - windowStart >= windowMs) {
      windowStart = t;
      count = 0;
    }
    count += 1;
    return count <= limit;
  };
}

/** Reads at most `max` bytes of a request body; null when the body is larger. */
export async function readCapped(req: Request, max = MAX_REPORT_BYTES): Promise<string | null> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}
