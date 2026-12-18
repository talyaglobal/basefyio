import axios from 'axios';
import { pinnedLookup, resolveSafeUrl, type SafeAddress } from './flow-url-guard';

const DROPPED_RESPONSE_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection']);

/**
 * A `fetch` for clients that take one (supabase-js `global: { fetch }`) aimed at a URL a user typed.
 * Same rules as the axios calls in safeHttp: the host is resolved on every request and must be a
 * public address, the connection goes to that checked address (no second lookup between the check
 * and the connect), and a redirect is never followed: a 3xx answer is an error.
 *
 * The whole response body is read into memory, so it suits the bounded JSON pages a REST client
 * reads, not large downloads.
 */
export function createPinnedFetch(
  resolve: (url: string) => Promise<SafeAddress> = resolveSafeUrl,
  opts: { maxResponseBytes?: number; timeoutMs?: number } = {},
): typeof fetch {
  const pinnedFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = typeof input === 'object' && 'url' in input && !(input instanceof URL) ? (input as Request) : null;
    const url = req ? req.url : String(input);
    const method = String(init?.method ?? req?.method ?? 'GET').toUpperCase();

    const headers: Record<string, string> = {};
    new Headers(req?.headers).forEach((v, k) => (headers[k] = v));
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));

    let data: unknown = init?.body ?? undefined;
    if (data === undefined && req && method !== 'GET' && method !== 'HEAD') {
      data = Buffer.from(await req.arrayBuffer());
    }
    if (data instanceof URLSearchParams) data = data.toString();
    if (data instanceof ArrayBuffer) data = Buffer.from(data);
    if (data !== undefined && data !== null && typeof data !== 'string' && !Buffer.isBuffer(data) && !ArrayBuffer.isView(data)) {
      throw new TypeError('unsupported request body');
    }

    const signal = (init?.signal ?? req?.signal ?? undefined) as AbortSignal | undefined;
    if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    const pinned = await resolve(url);
    const res = await axios.request({
      url,
      method,
      headers,
      data: data ?? undefined,
      responseType: 'arraybuffer',
      transformResponse: [(d: unknown) => d],
      validateStatus: () => true,
      maxRedirects: 0,
      lookup: pinnedLookup(pinned) as any,
      proxy: false,
      signal: signal as any,
      // A cap on the buffered body when the caller asks for one; unlimited otherwise, as before.
      ...(opts.maxResponseBytes ? { maxContentLength: opts.maxResponseBytes } : {}),
      // Fails a request whose server goes quiet for this long; none when the caller does not ask (as before).
      ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
    } as any);

    if (res.status >= 300 && res.status < 400) {
      throw new TypeError(`redirect not followed (HTTP ${res.status})`);
    }

    const out = new Headers();
    for (const [k, v] of Object.entries(res.headers ?? {})) {
      if (v == null || DROPPED_RESPONSE_HEADERS.has(k.toLowerCase())) continue;
      out.set(k, Array.isArray(v) ? v.join(', ') : String(v));
    }
    const noBody = method === 'HEAD' || [204, 205, 304].includes(res.status);
    return new Response(noBody ? null : new Uint8Array(res.data as ArrayBuffer), {
      status: res.status,
      statusText: res.statusText,
      headers: out,
    });
  };
  return pinnedFetch as typeof fetch;
}
