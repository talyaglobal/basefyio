/**
 * Functions client: `bf.functions.invoke(name, options)` and `bf.functions.stream(name, options)`.
 * Implements client contract v1 (the same rules as the Dart and Swift clients).
 */

/** The default wait for `invoke`: the longest wall clock of any Functions plan. */
export const DEFAULT_FUNCTIONS_TIMEOUT_MS = 150_000;

export type FunctionsHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface FunctionInvokeOptions {
  /**
   * Request body. `undefined`/`null`: no body and no `Content-Type`. `Uint8Array`, `ArrayBuffer` or
   * `Blob`: bytes (`application/octet-stream`). `string`: `text/plain; charset=utf-8`. Anything else
   * (objects, arrays, numbers, booleans), including a plain array of numbers: JSON.
   */
  body?: unknown;
  /** Extra headers. They win over client-wide headers; `apikey` can not be overridden. */
  headers?: Record<string, string>;
  /** HTTP method; default `POST`. */
  method?: FunctionsHttpMethod;
  /** Query string parameters. */
  query?: Record<string, string | number | boolean>;
  /** Cancel the call. A cancelled call ends with a `FunctionsTransportError`. */
  signal?: AbortSignal;
  /** Milliseconds; default 150 000. For `stream` it covers the wait for the headers only. */
  timeout?: number;
}

export type FunctionsErrorKind = 'relay' | 'http' | 'transport';

/** Base class of the three failure kinds. */
export class FunctionsError extends Error {
  readonly kind: FunctionsErrorKind;
  constructor(message: string, kind: FunctionsErrorKind) {
    super(message);
    this.name = 'FunctionsError';
    this.kind = kind;
  }
}

/** The platform answered, not the function (`x-bf-relay-error` or `x-relay-error` is `true`). */
export class FunctionsRelayError extends FunctionsError {
  /** The platform's machine code, an opaque string; absent when the answer has none. */
  readonly code?: string;
  readonly status: number;
  readonly headers: Headers;
  readonly body: Uint8Array;
  constructor(message: string, init: { code?: string; status: number; headers: Headers; body: Uint8Array }) {
    super(message, 'relay');
    this.name = 'FunctionsRelayError';
    if (init.code) this.code = init.code;
    this.status = init.status;
    this.headers = init.headers;
    this.body = init.body;
  }
}

/** The function answered with a non-2xx status. Status, headers and body stay intact. */
export class FunctionsHttpError extends FunctionsError {
  readonly status: number;
  readonly headers: Headers;
  readonly body: Uint8Array;
  constructor(init: { status: number; headers: Headers; body: Uint8Array }) {
    super(`Function returned status ${init.status}`, 'http');
    this.name = 'FunctionsHttpError';
    this.status = init.status;
    this.headers = init.headers;
    this.body = init.body;
  }
  /** The body as UTF-8 text. */
  get text(): string {
    return decodeText(this.body);
  }
  /** The body decoded as JSON; `null` for an empty body. Throws on invalid JSON. */
  json(): unknown {
    return this.body.length === 0 ? null : JSON.parse(this.text);
  }
}

/** No response: a network failure, a timeout or a cancellation. */
export class FunctionsTransportError extends FunctionsError {
  readonly cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message, 'transport');
    this.name = 'FunctionsTransportError';
    this.cause = cause;
  }
}

export type FunctionsResult<T = unknown> =
  | { data: T; error: null; response: Response }
  | { data: null; error: FunctionsError; response: Response | null };

export type FunctionsStreamResult =
  | { data: AsyncIterable<Uint8Array>; error: null; response: Response }
  | { data: null; error: FunctionsError; response: Response | null };

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

function isBytes(v: unknown): v is Uint8Array | ArrayBuffer | Blob {
  return (
    v instanceof Uint8Array ||
    v instanceof ArrayBuffer ||
    (typeof Blob !== 'undefined' && v instanceof Blob)
  );
}

/** Structural check only (the slug rule belongs to the server). Returns the encoded path. */
function functionPath(name: unknown): string {
  if (typeof name !== 'string' || name === '') throw new TypeError('Function name must be a non-empty string');
  if (name.includes('?') || name.includes('#')) throw new TypeError('Function name must not contain ? or #');
  const segments = name.split('/');
  for (const s of segments) {
    if (s === '' || s === '.' || s === '..') {
      throw new TypeError('Function name must not have an empty, "." or ".." segment (no leading or trailing slash)');
    }
  }
  return `/functions/v1/${segments.map(encodeURIComponent).join('/')}`;
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

interface Prepared {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: BodyInit | undefined;
}

export class FunctionsClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly globalHeaders: Record<string, string>,
    private readonly tokenAccessor: () => string | null,
  ) {}

  /**
   * Call a function and read the whole answer. Never throws for a failed call: `error` is a
   * `FunctionsRelayError`, `FunctionsHttpError` or `FunctionsTransportError`. Throws `TypeError`
   * (before any request) for a malformed name or an unsupported method. No retries.
   *
   * `data` is decoded by content type: JSON for `application/json` (and `+json`), a string for
   * `text/*`, a `Uint8Array` otherwise.
   */
  async invoke<T = unknown>(name: string, options: FunctionInvokeOptions = {}): Promise<FunctionsResult<T>> {
    const prepared = this.prepare(name, options);
    const limit = options.timeout ?? DEFAULT_FUNCTIONS_TIMEOUT_MS;
    const run = makeRun(options.signal, limit);
    let res: Response;
    let bytes: Uint8Array;
    try {
      res = await this.send(prepared, run.signal);
      bytes = new Uint8Array(await res.arrayBuffer()); // one deadline for headers and body
    } catch (e) {
      return { data: null, error: run.transportError(e), response: null };
    } finally {
      run.done();
    }
    const response = rebuild(res, bytes);
    if (res.status >= 200 && res.status < 300) {
      try {
        return { data: decodeData(res.headers, bytes) as T, error: null, response };
      } catch (e) {
        return {
          data: null,
          error: new FunctionsTransportError('the response body could not be decoded', e),
          response,
        };
      }
    }
    return { data: null, error: errorFor(res, bytes), response };
  }

  /**
   * Call a function and return as soon as the headers arrive; `data` yields the body in chunks as
   * the network delivers them. `timeout` covers the wait for headers only. A non-2xx answer is read
   * to the end and returned as a relay or http `error`. A stream that is cut short throws a
   * `FunctionsTransportError` from the iterator instead of ending normally.
   *
   * Runtimes without streaming `fetch` (some React Native versions) deliver the whole body as one
   * chunk; use `invoke` there.
   */
  async stream(name: string, options: FunctionInvokeOptions = {}): Promise<FunctionsStreamResult> {
    const prepared = this.prepare(name, options);
    const run = makeRun(options.signal, options.timeout ?? DEFAULT_FUNCTIONS_TIMEOUT_MS);
    let res: Response;
    try {
      res = await this.send(prepared, run.signal);
    } catch (e) {
      const err = run.transportError(e);
      run.done();
      return { data: null, error: err, response: null };
    }
    run.headersArrived(); // the timer covers the wait for headers only
    if (res.status < 200 || res.status >= 300) {
      try {
        const bytes = new Uint8Array(await res.arrayBuffer());
        return { data: null, error: errorFor(res, bytes), response: rebuild(res, bytes) };
      } catch (e) {
        return { data: null, error: run.transportError(e), response: null };
      } finally {
        run.done();
      }
    }
    const lost = (e: unknown) => run.transportError(e);
    async function* chunks(): AsyncGenerator<Uint8Array> {
      try {
        if (!res.body) {
          if (res.status === 204 || res.status === 205) return;
          const all = new Uint8Array(await res.arrayBuffer());
          if (all.length) yield all;
          return;
        }
        const reader = res.body.getReader();
        try {
          for (;;) {
            let step: ReadableStreamReadResult<Uint8Array>;
            try {
              step = await reader.read();
            } catch (e) {
              throw lost(e);
            }
            if (step.done) return;
            if (step.value && step.value.length) yield step.value;
          }
        } finally {
          // Reached on early exit too: stop the download.
          reader.cancel().catch(() => {});
        }
      } finally {
        run.done();
      }
    }
    return { data: chunks(), error: null, response: res };
  }

  private prepare(name: string, options: FunctionInvokeOptions): Prepared {
    const path = functionPath(name);
    const method = (options.method ?? 'POST').toUpperCase();
    if (!METHODS.has(method)) throw new TypeError(`method must be one of ${[...METHODS].join(', ')}`);

    let body: BodyInit | undefined;
    let inferred: string | undefined;
    const raw = options.body;
    if (raw !== undefined && raw !== null) {
      if (isBytes(raw)) {
        body = raw as BodyInit;
        inferred = 'application/octet-stream';
      } else if (typeof raw === 'string') {
        body = raw;
        inferred = 'text/plain; charset=utf-8';
      } else {
        const json = JSON.stringify(raw);
        if (json !== undefined) {
          body = json;
          inferred = 'application/json';
        }
      }
    }

    // Lower-cased name -> [original name, value]; later layers replace earlier ones.
    const layers = new Map<string, [string, string]>();
    const put = (n: string, v: string) => layers.set(n.toLowerCase(), [n, v]);
    for (const [k, v] of Object.entries(this.globalHeaders)) put(k, v);
    if (body === undefined) layers.delete('content-type'); // no body, no Content-Type (even a client-wide one)
    else if (inferred) put('Content-Type', inferred);
    const token = this.tokenAccessor();
    if (token) put('Authorization', `Bearer ${token}`);
    for (const [k, v] of Object.entries(options.headers ?? {})) {
      const lower = k.toLowerCase();
      if (lower === 'apikey') continue;
      if (lower === 'authorization' && v.trim() === '') continue; // ignored: the session token stays
      put(k, v);
    }
    layers.delete('apikey');
    const headers: Record<string, string> = { apikey: this.apiKey };
    for (const [k, v] of layers.values()) headers[k] = v;

    let url = `${this.baseUrl}${path}`;
    if (options.query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(options.query)) qs.append(k, String(v));
      const s = qs.toString();
      if (s) url += `?${s}`;
    }
    return { url, method, headers, body };
  }

  private send(p: Prepared, signal: AbortSignal): Promise<Response> {
    return fetch(p.url, { method: p.method, headers: p.headers, body: p.body ?? null, signal });
  }
}

/** One call's abort plumbing: caller signal plus the timer, and which of the two fired. */
function makeRun(callerSignal: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }
  const onAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onAbort, { once: true });
  }
  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    signal: controller.signal,
    headersArrived: clearTimer,
    done() {
      clearTimer();
      callerSignal?.removeEventListener('abort', onAbort);
    },
    transportError(e: unknown): FunctionsTransportError {
      if (e instanceof FunctionsTransportError) return e;
      if (timedOut) return new FunctionsTransportError('the request timed out', e);
      if (callerSignal?.aborted || controller.signal.aborted) return new FunctionsTransportError('the request was cancelled', e);
      return new FunctionsTransportError(e instanceof Error && e.message ? e.message : String(e), e);
    },
  };
}

/** A readable copy of the answer (the original body is consumed). */
function rebuild(res: Response, bytes: Uint8Array): Response {
  const empty = bytes.length === 0 || [101, 204, 205, 304].includes(res.status);
  try {
    return new Response(empty ? null : (bytes as BodyInit), {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  } catch {
    return res;
  }
}

function decodeData(headers: Headers, bytes: Uint8Array): unknown {
  const mime = (headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mime === 'application/json' || mime.endsWith('+json')) {
    return bytes.length === 0 ? null : JSON.parse(decodeText(bytes));
  }
  if (mime.startsWith('text/')) return decodeText(bytes);
  return bytes;
}

function isRelay(headers: Headers): boolean {
  return (
    headers.get('x-bf-relay-error')?.toLowerCase() === 'true' ||
    headers.get('x-relay-error')?.toLowerCase() === 'true'
  );
}

function errorFor(res: Response, bytes: Uint8Array): FunctionsError {
  const init = { status: res.status, headers: res.headers, body: bytes };
  if (!isRelay(res.headers)) return new FunctionsHttpError(init);
  let message = `Request failed with status ${res.status}`;
  let code: string | undefined;
  const text = decodeText(bytes);
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      const m = (parsed as any).message ?? (parsed as any).error;
      if (m !== undefined && m !== null && String(m) !== '') message = String(m);
      const c = (parsed as any).code; // missing or null: no code, never the string "null"
      if (c !== undefined && c !== null && String(c) !== '') code = String(c);
    }
  } catch {
    const t = text.trim();
    if (t) message = t.length > 500 ? t.slice(0, 500) : t;
  }
  return new FunctionsRelayError(message, { ...init, ...(code ? { code } : {}) });
}
