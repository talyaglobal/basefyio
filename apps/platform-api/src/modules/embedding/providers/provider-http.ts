import { BadRequestException } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import axios from 'axios';
import { pinnedLookup, resolveSafeUrl } from '../../flows/flow-url-guard';
import {
  EmbeddingProviderError,
  EmbeddingProviderId,
  REQUEST_TIMEOUT_MS,
  kindForStatus,
} from './embedding-provider';
import { isPrivateHost } from './provider-registry';
import { coded } from '../../../common/errors/coded';

/**
 * Retry policy for transient failures (HTTP 429 and 5xx). Honors `Retry-After`
 * (capped) and otherwise backs off exponentially with a little jitter. Tests set
 * `baseDelayMs` to 0 through `httpRetryPolicy`.
 */
export const httpRetryPolicy = { maxRetries: 2, baseDelayMs: 400, maxDelayMs: 5000 };

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function retryDelayMs(attempt: number, retryAfterHeader: string | null | undefined): number {
  const { baseDelayMs, maxDelayMs } = httpRetryPolicy;
  const retryAfter = Number(retryAfterHeader);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(maxDelayMs, retryAfter * 1000);
  if (baseDelayMs <= 0) return 0;
  return Math.min(maxDelayMs, baseDelayMs * 2 ** attempt) + Math.floor(Math.random() * 100);
}

/**
 * Requests made inside `withAddressGuard` go only to public addresses: the host is resolved, every
 * address must be public, the connection is pinned to the checked address, and redirects are not
 * followed. Used for an endpoint a project chose itself (its own `baseUrl`), never for the
 * platform's configured endpoints. EMBEDDING_BASEURL_GUARD=off turns it off.
 */
const addressGuard = new AsyncLocalStorage<boolean>();

export function addressGuardEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return String(env.EMBEDDING_BASEURL_GUARD ?? '').trim().toLowerCase() !== 'off';
}

export function withAddressGuard<T>(fn: () => Promise<T>): Promise<T> {
  return addressGuard.run(true, fn);
}

interface MinimalResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
}

/** POST through the address guard: resolve and check, pin the connection, no redirects. */
async function guardedPost(
  provider: EmbeddingProviderId,
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
): Promise<MinimalResponse> {
  let pinned;
  try {
    pinned = await resolveSafeUrl(url);
  } catch {
    throw new EmbeddingProviderError(provider, undefined, 'input', `The endpoint ${hostOf(url)} must resolve to a public address.`);
  }
  const res = await axios.post(url, body, {
    headers,
    signal,
    maxRedirects: 0,
    proxy: false,
    lookup: pinnedLookup(pinned) as any,
    responseType: 'text',
    transformResponse: (r: unknown) => r,
    validateStatus: () => true,
  } as any);
  const text = typeof res.data === 'string' ? res.data : res.data == null ? '' : String(res.data);
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    text: async () => text,
    headers: { get: (name: string) => {
      const v = (res.headers as any)?.[name.toLowerCase()];
      return v == null ? null : String(v);
    } },
  };
}

export interface JsonResponse<T> {
  status: number;
  body: T;
}

/**
 * POST a JSON body and parse a JSON response, with a timeout. Network-level
 * failures (DNS, refused connection, abort) become `unavailable`; non-2xx
 * responses become an error whose kind follows the status code and whose
 * message carries the provider's own text when it sent any.
 */
export async function postJson<T>(
  provider: EmbeddingProviderId,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<JsonResponse<T>> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await postJsonOnce<T>(provider, url, body, headers, signal);
    } catch (err) {
      const retryable =
        err instanceof EmbeddingProviderError &&
        err.status !== undefined &&
        isRetryableStatus(err.status) &&
        attempt < httpRetryPolicy.maxRetries &&
        !signal?.aborted;
      if (!retryable) throw err;
      await sleep(retryDelayMs(attempt, (err as RetryableError).retryAfter));
    }
  }
}

type RetryableError = EmbeddingProviderError & { retryAfter?: string | null };

async function postJsonOnce<T>(
  provider: EmbeddingProviderId,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<JsonResponse<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();
  signal?.addEventListener('abort', onOuterAbort, { once: true });

  let res: MinimalResponse;
  try {
    const allHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...headers,
    };
    res = addressGuard.getStore() === true
      ? await guardedPost(provider, url, allHeaders, JSON.stringify(body), controller.signal)
      : await fetch(url, {
          method: 'POST',
          headers: allHeaders,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
  } catch (err: any) {
    if (err instanceof EmbeddingProviderError) throw err;
    const detail = err?.name === 'AbortError' || err?.name === 'CanceledError' ? 'timed out' : String(err?.cause?.message ?? err?.message ?? err);
    throw new EmbeddingProviderError(
      provider,
      undefined,
      'unavailable',
      `Could not reach ${provider} at ${hostOf(url)}: ${detail}`,
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }

  const text = await res.text().catch(() => '');
  let parsed: unknown = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const providerMessage = extractMessage(parsed) ?? text.slice(0, 300);
    const failure: RetryableError = new EmbeddingProviderError(
      provider,
      res.status,
      kindForStatus(res.status),
      providerMessage
        ? `${provider} returned HTTP ${res.status}: ${providerMessage}`
        : `${provider} returned HTTP ${res.status}`,
    );
    failure.retryAfter = res.headers?.get?.('retry-after') ?? null;
    throw failure;
  }

  if (parsed === null) {
    throw new EmbeddingProviderError(
      provider,
      res.status,
      'unknown',
      `${provider} returned a non-JSON response`,
    );
  }
  return { status: res.status, body: parsed as T };
}

function extractMessage(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const candidates = [b.message, b.error, (b.error as any)?.message, b.detail];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim().slice(0, 300);
  }
  return null;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Per-project `baseUrl`: public https only, unless the operator allows
 * private hosts (self-hosters with a LAN Ollama). Credentials in the URL are
 * refused outright — the key field is where a key belongs. Throws 400.
 */
export function validateProjectBaseUrl(baseUrl: string, allowPrivate: boolean): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new BadRequestException(coded('EMBEDDING_BASE_URL_INVALID', 'baseUrl must be an absolute http(s) URL'));
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new BadRequestException(coded('EMBEDDING_BASE_URL_INVALID', 'baseUrl must be an absolute http(s) URL'));
  }
  if (url.username || url.password) {
    throw new BadRequestException(coded('EMBEDDING_BASE_URL_CREDENTIALS', 'baseUrl must not carry credentials; use the API key field'));
  }
  if (!allowPrivate && (url.protocol !== 'https:' || isPrivateHost(baseUrl))) {
    throw new BadRequestException(
      coded('EMBEDDING_BASE_URL_PRIVATE', 'Private and plain-http endpoints are not allowed. Use a public https URL.'),
    );
  }
}
