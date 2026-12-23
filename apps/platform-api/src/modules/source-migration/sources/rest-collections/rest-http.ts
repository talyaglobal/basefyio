import { SafeDialError } from '../../net/safe-dial';
import { connectFailure } from '../../net/connect-failure';
import { SourceError } from '../../source';
import { parseExactJson } from './exact-json';

/**
 * The HTTP side of a REST source (PocketBase, Appwrite). Every request goes through the fetch the safe dialer hands
 * out (`SafeDialer.fetch`): https only, the name resolved and checked on every request, the connection made to the
 * checked address, the certificate verified against the name (or not, by the user's explicit choice), no redirect
 * followed, no proxy, the body capped. On top of that this client only ever sends GET, plus POST to the few sign-in
 * paths a source names; any other method or path is refused before anything is sent.
 */

export const SOURCE_SENT_TOO_MUCH = 'The source sent more data than allowed.';

const TLS_CODE = /^(?:ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH|ERR_OSSL|EPROTO)/;
const NET_CODES = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNABORTED', 'ERR_SOCKET_CONNECTION_TIMEOUT']);

function causes(err: unknown): Array<{ code?: unknown; message?: unknown }> {
  const out: Array<{ code?: unknown; message?: unknown }> = [];
  let e = err as { code?: unknown; message?: unknown; cause?: unknown } | null;
  for (let i = 0; e && i < 5; i++) {
    out.push(e);
    e = (e.cause ?? null) as typeof e;
  }
  return out;
}

/**
 * A transport failure as a fixed code: a refused address, a name that does not resolve, a refused or silent port,
 * any TLS failure and a redirect all read as the one connect failure (the reason goes to our log only); an answer
 * above the size limit says so.
 */
export function classifyRestError(err: unknown): SourceError {
  if (err instanceof SourceError) return err;
  if (err instanceof SafeDialError) return connectFailure(`dial:${err.code}`, err);
  for (const e of causes(err)) {
    const code = typeof e.code === 'string' ? e.code : '';
    const message = String(e.message ?? '');
    if (code === 'ERR_BAD_RESPONSE' && /maxContentLength/i.test(message)) {
      const out = new SourceError('unreachable', SOURCE_SENT_TOO_MUCH);
      (out as { reason?: string }).reason = 'http:too-large';
      return out;
    }
    if (/redirect not followed/i.test(message)) return connectFailure('http:redirect', err);
    if (TLS_CODE.test(code) || /certificate|self[- ]signed|SSL|TLS/i.test(message)) return connectFailure('tls', err);
    if (NET_CODES.has(code) || /timeout|timed out|socket hang up/i.test(message)) return connectFailure(`network:${code || 'timeout'}`, err);
  }
  return connectFailure('network', err);
}

/** Whether a failure is the answer limit (a page is then read again, smaller). */
export function isTooLarge(err: unknown): boolean {
  return err instanceof SourceError && err.message === SOURCE_SENT_TOO_MUCH;
}

export interface RestResponse {
  status: number;
  /** The parsed JSON body; null when the body is empty or not JSON. */
  body: unknown;
  bytes: number;
}

export interface RestRequestRecord {
  method: string;
  url: string;
}

/** One source's API, reached only through `fetchFn` (the dialer's). */
export class RestHttpClient {
  /** Every request sent, method and URL only (no headers, no bodies): what the specs check. */
  readonly sent: RestRequestRecord[] = [];

  constructor(
    /** "https://host[:port][/prefix]" without a trailing slash. */
    readonly base: string,
    private readonly fetchFn: typeof fetch,
    private readonly postPaths: ReadonlySet<string>,
  ) {}

  private url(path: string, query?: Record<string, string | number | undefined>): string {
    if (!path.startsWith('/') || path.includes('..') || /[?#\s]/.test(path)) throw new Error('not a source path');
    const u = new URL(this.base + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) u.searchParams.append(k, String(v));
    // The request must still be for the host and prefix the user gave.
    if (!u.href.startsWith(`${this.base}/`)) throw new Error('not a source path');
    return u.href;
  }

  private async send(method: 'GET' | 'POST', url: string, headers: Record<string, string>, body?: string): Promise<RestResponse> {
    if (this.sent.length < 10_000) this.sent.push({ method, url });
    let res: Response;
    try {
      res = await this.fetchFn(url, { method, headers: { accept: 'application/json', ...headers }, ...(body !== undefined ? { body } : {}) });
    } catch (err) {
      throw classifyRestError(err);
    }
    const text = await res.text();
    let parsed: unknown = null;
    if (text.trim()) {
      try {
        parsed = parseExactJson(text);
      } catch {
        parsed = null;
      }
    }
    return { status: res.status, body: parsed, bytes: Buffer.byteLength(text) };
  }

  /** A read. */
  get(path: string, headers: Record<string, string>, query?: Record<string, string | number | undefined>): Promise<RestResponse> {
    return this.send('GET', this.url(path, query), headers);
  }

  /** A sign-in: only to a path the source named at construction. */
  post(path: string, headers: Record<string, string>, body: unknown): Promise<RestResponse> {
    if (!this.postPaths.has(path)) throw new Error('only sign-in requests may be sent with POST');
    return this.send('POST', this.url(path), { 'content-type': 'application/json', ...headers }, JSON.stringify(body));
  }
}
