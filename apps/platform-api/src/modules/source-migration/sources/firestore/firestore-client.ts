import { SourceError } from '../../source';
import type { GoogleTokenProvider } from './google-token';
import type { FirestoreValue } from './firestore-values';

/**
 * A read-only client for the Firestore REST API v1, (default) database.
 *
 * The host is fixed (`firestore.googleapis.com`) and every request goes through the fetch it is given, which in
 * production is the migration dialer's (net/safe-dial.ts: the name is resolved and checked on every request, the
 * connection goes to the checked address, redirects are refused, no proxy). Only read methods exist here:
 * `:listCollectionIds`, `:runQuery`, `:runAggregationQuery` (POST, but they read) and the document list (GET).
 * Nothing in this file can write, and `READ_METHODS` is checked on every request so a later edit cannot add one
 * by accident.
 *
 * Transient answers (429, 500, 502, 503, 504, network errors) are retried with exponential backoff and jitter,
 * honouring Retry-After; a 401 renews the token once. Every wait checks for cancellation.
 */
export const FIRESTORE_HOST = 'firestore.googleapis.com';
const API_ROOT = `https://${FIRESTORE_HOST}/v1/`;

/** The only methods this client may call (`:name` suffixes on POST, or a GET). */
export const READ_METHODS: ReadonlySet<string> = new Set([':listCollectionIds', ':runQuery', ':runAggregationQuery', 'GET']);

/** Documents per query page. Firestore documents are at most 1 MiB, so a page is at most ~100 MiB in theory; the
 * response cap below halves the page when one is bigger than that. */
export const DEFAULT_PAGE_SIZE = 100;
/**
 * Largest response body read into memory; a bigger page is asked for again at half the size. 8 MB: a body this
 * size costs several times as much while it is buffered, decoded and parsed. A document is at most 1 MiB in
 * Firestore's own accounting, but its REST JSON wraps every value in a type object and can be much larger, so
 * one document is not assumed to fit: a page of one is read with MAX_SINGLE_DOCUMENT_BYTES, and a document
 * larger still is skipped and reported (see `oversized`).
 */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const MAX_SINGLE_DOCUMENT_BYTES = 32 * 1024 * 1024;
/** Collection ids per listCollectionIds page. */
const COLLECTION_IDS_PAGE = 300;
/**
 * Longest one request may take, end to end, before it is aborted and retried (the transport also has an idle
 * timeout). A cancelled run aborts the request in flight within CANCEL_POLL_MS.
 */
export const REQUEST_DEADLINE_MS = 120_000;
const CANCEL_POLL_MS = 250;

export interface FirestoreDocument {
  /** Full resource name: projects/{p}/databases/(default)/documents/{path}. */
  name: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export class MigrationCancelledError extends Error {
  constructor() {
    super('Migration cancelled by user');
    this.name = 'MigrationCancelledError';
  }
}

/** Thrown when one response would exceed MAX_RESPONSE_BYTES. */
class ResponseTooLargeError extends Error {}

export interface FirestoreClientOptions {
  isCancelled?: () => boolean;
  maxAttempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** End-to-end deadline of one request (default REQUEST_DEADLINE_MS). */
  requestDeadlineMs?: number;
  /** The same transport with the MAX_SINGLE_DOCUMENT_BYTES cap, for a page of one document. */
  largeFetch?: typeof fetch;
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

function encodePath(path: string): string {
  return path
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => encodeURIComponent(s))
    .join('/');
}

export class FirestoreClient {
  /** projects/{p}/databases/(default)/documents */
  readonly documentsRoot: string;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Requests made, for tests and the log. */
  requests = 0;
  /**
   * The page size a collection was last refused at, halved: once a page of a collection was over the response
   * cap, later pages of that collection are asked for at the smaller size instead of failing again first.
   */
  private readonly pageCaps = new Map<string, number>();

  constructor(
    private readonly fetchFn: typeof fetch,
    private readonly tokens: Pick<GoogleTokenProvider, 'get' | 'invalidate'>,
    projectId: string,
    private readonly opts: FirestoreClientOptions = {},
  ) {
    this.documentsRoot = `projects/${projectId}/databases/(default)/documents`;
    this.maxAttempts = Math.max(1, opts.maxAttempts ?? 6);
    this.baseDelayMs = opts.baseDelayMs ?? 500;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private checkCancelled(): void {
    if (this.opts.isCancelled?.()) throw new MigrationCancelledError();
  }

  /** Resolves when the run is cancelled (polled); `stop` ends the polling. */
  private cancelWatch(onCancel: () => void): () => void {
    if (!this.opts.isCancelled) return () => undefined;
    const timer = setInterval(() => {
      if (this.opts.isCancelled?.()) onCancel();
    }, CANCEL_POLL_MS);
    return () => clearInterval(timer);
  }

  /** A backoff wait that a cancel cuts short. */
  private async pause(ms: number): Promise<void> {
    let stop = () => undefined as void;
    const cancelled = new Promise<void>((resolve) => {
      stop = this.cancelWatch(resolve);
    });
    try {
      await Promise.race([this.sleep(ms), cancelled]);
    } finally {
      stop();
    }
    this.checkCancelled();
  }

  private pageSizeFor(key: string, wanted: number): number {
    return Math.max(1, Math.min(wanted, this.pageCaps.get(key) ?? wanted));
  }

  /** The resource path of a parent: the database root, or a document path relative to it ("users/u1"). */
  private parentResource(parentDocPath?: string): string {
    return parentDocPath ? `${this.documentsRoot}/${parentDocPath}` : this.documentsRoot;
  }

  /** Every request asks for compact JSON (Google pretty-prints by default, which inflates large answers). */
  private url(resource: string, method?: string, query?: URLSearchParams): string {
    const q = new URLSearchParams(query);
    q.set('prettyPrint', 'false');
    return `${API_ROOT}${encodePath(resource)}${method ?? ''}?${q.toString()}`;
  }

  /** One request with retries; returns the parsed JSON body. */
  private async call(
    resource: string,
    method: string | null,
    body?: unknown,
    query?: URLSearchParams,
    opts: { large?: boolean } = {},
  ): Promise<any> {
    const verb = method ? 'POST' : 'GET';
    if (!READ_METHODS.has(method ?? 'GET')) throw new SourceError('not_supported', 'Only read methods are allowed.');
    const url = this.url(resource, method ?? undefined, query);
    const fetchFn = opts.large && this.opts.largeFetch ? this.opts.largeFetch : this.fetchFn;
    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      this.checkCancelled();
      const token = await this.tokens.get();
      let res: Response | null = null;
      let failure: 'network' | 'too_large' | null = null;
      // One controller per request: a cancel or the deadline aborts the request in flight.
      const controller = new AbortController();
      let cancelledNow = false;
      const stopWatch = this.cancelWatch(() => {
        cancelledNow = true;
        controller.abort();
      });
      const deadline = setTimeout(() => controller.abort(), this.opts.requestDeadlineMs ?? REQUEST_DEADLINE_MS);
      let parsed: { ok: true; json: any } | { ok: false } | null = null;
      try {
        this.requests++;
        res = await fetchFn(url, {
          method: verb,
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          redirect: 'manual',
          signal: controller.signal,
        });
        if (res.status >= 200 && res.status < 300) {
          try {
            parsed = { ok: true, json: await res.json() };
          } catch {
            parsed = controller.signal.aborted ? null : { ok: false };
            if (!parsed) failure = 'network';
          }
        }
      } catch (err: any) {
        failure = /maxContentLength/i.test(String(err?.message ?? '')) ? 'too_large' : 'network';
      } finally {
        stopWatch();
        clearTimeout(deadline);
      }
      if (cancelledNow) throw new MigrationCancelledError();
      if (failure === 'too_large') throw new ResponseTooLargeError();
      if (parsed?.ok) return parsed.json;
      if (parsed && !parsed.ok) throw new SourceError('unreachable', 'Firestore sent an answer that could not be read.');
      if (res && res.status >= 300 && res.status < 400) {
        throw new SourceError('not_allowed', 'Firestore answered with a redirect, which is not followed.');
      }
      if (res?.status === 401 && !renewed) {
        renewed = true;
        this.tokens.invalidate();
        continue;
      }
      if (failure === 'network') res = null;
      const retryable = failure === 'network' || (res !== null && RETRYABLE.has(res.status));
      if (!retryable || attempt >= this.maxAttempts) {
        if (failure === 'network') throw new SourceError('unreachable', 'Firestore could not be reached.');
        const status = res?.status ?? 0;
        if (status === 401 || status === 403) {
          throw new SourceError('auth_failed', 'The service account may not read this Firestore database.');
        }
        if (status === 404) throw new SourceError('not_supported', 'The Firestore database was not found in this project.');
        throw new SourceError(status === 429 ? 'timeout' : 'unreachable', `Firestore answered HTTP ${status}.`);
      }
      const retryAfter = Number(res?.headers.get('retry-after'));
      const backoff = Math.min(30_000, this.baseDelayMs * 2 ** (attempt - 1));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(60_000, retryAfter * 1000) : backoff;
      await this.pause(Math.round(wait * (0.75 + Math.random() * 0.5)));
    }
  }

  /** Every collection id directly under the root or a document. */
  async listCollectionIds(parentDocPath?: string, limit = Infinity): Promise<string[]> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const json = await this.call(this.parentResource(parentDocPath), ':listCollectionIds', {
        pageSize: COLLECTION_IDS_PAGE,
        ...(pageToken ? { pageToken } : {}),
      });
      for (const id of Array.isArray(json?.collectionIds) ? json.collectionIds : []) {
        if (typeof id === 'string' && id) ids.push(id);
      }
      pageToken = typeof json?.nextPageToken === 'string' && json.nextPageToken ? json.nextPageToken : undefined;
    } while (pageToken && ids.length < limit);
    return ids.slice(0, limit === Infinity ? undefined : limit);
  }

  /**
   * One page of a collection in document-name order, after `startAfterName` (a full resource name). Pages that
   * come back larger than the response cap are asked for again at half the size; `pageSize` is the size used.
   * A page of one is read with the larger single-document cap; a document over even that is not read: its name
   * comes back in `oversized` (the page then counts it as its one row), so the caller can report it and go on.
   */
  async queryPage(
    parentDocPath: string | undefined,
    collectionId: string,
    opts: { pageSize?: number; startAfterName?: string } = {},
  ): Promise<{ documents: FirestoreDocument[]; pageSize: number; oversized?: string[] }> {
    const capKey = `query:${collectionId}`;
    let pageSize = this.pageSizeFor(capKey, Math.max(1, opts.pageSize ?? DEFAULT_PAGE_SIZE));
    const query = (limit: number, namesOnly = false) => {
      const structuredQuery: Record<string, unknown> = {
        from: [{ collectionId }],
        orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
        limit,
        ...(namesOnly ? { select: { fields: [{ fieldPath: '__name__' }] } } : {}),
      };
      if (opts.startAfterName) {
        structuredQuery.startAt = { values: [{ referenceValue: opts.startAfterName }], before: false };
      }
      return { structuredQuery };
    };
    const documentsOf = (json: any): FirestoreDocument[] =>
      (Array.isArray(json) ? json : [])
        .map((r: any) => r?.document)
        .filter((d: any): d is FirestoreDocument => !!d && typeof d.name === 'string');
    for (;;) {
      try {
        const json = await this.call(this.parentResource(parentDocPath), ':runQuery', query(pageSize), undefined, {
          large: pageSize === 1,
        });
        // The size actually asked for: a page shorter than it is the last one.
        return { documents: documentsOf(json), pageSize };
      } catch (err) {
        if (err instanceof ResponseTooLargeError && pageSize > 1) {
          pageSize = Math.floor(pageSize / 2);
          this.pageCaps.set(capKey, pageSize);
          continue;
        }
        if (err instanceof ResponseTooLargeError) {
          // One document over the single-document cap: read only its name, and let the caller skip it.
          const names = documentsOf(await this.call(this.parentResource(parentDocPath), ':runQuery', query(1, true)));
          if (!names.length) throw new SourceError('not_supported', 'A Firestore answer was larger than the migration reads at once.');
          return { documents: [], pageSize: 1, oversized: [names[0].name] };
        }
        throw err;
      }
    }
  }

  /**
   * Document names under a collection, including "missing" documents (no fields of their own, but subcollections
   * below them), which queries never return. Used to walk parents when copying subcollections.
   */
  async listDocumentNames(
    parentDocPath: string | undefined,
    collectionId: string,
    pageToken?: string,
    pageSize = DEFAULT_PAGE_SIZE,
  ): Promise<{ names: string[]; nextPageToken?: string }> {
    // (A page token stays valid when the page size changes, so a halved size can continue the same listing.)
    const capKey = `list:${collectionId}`;
    let size = this.pageSizeFor(capKey, Math.max(1, pageSize));
    const resource = `${this.parentResource(parentDocPath)}/${collectionId}`;
    let json: any;
    for (;;) {
      // Names only: the mask asks for no fields, so a page of large documents stays small.
      const query = new URLSearchParams({ pageSize: String(size), showMissing: 'true', 'mask.fieldPaths': '__name__' });
      if (pageToken) query.set('pageToken', pageToken);
      try {
        json = await this.call(resource, null, undefined, query);
        break;
      } catch (err) {
        if (err instanceof ResponseTooLargeError && size > 1) {
          size = Math.floor(size / 2);
          this.pageCaps.set(capKey, size);
          continue;
        }
        if (err instanceof ResponseTooLargeError) {
          throw new SourceError('not_supported', 'A Firestore answer was larger than the migration reads at once.');
        }
        throw err;
      }
    }
    const names = (Array.isArray(json?.documents) ? json.documents : [])
      .map((d: any) => d?.name)
      .filter((n: unknown): n is string => typeof n === 'string');
    const next = typeof json?.nextPageToken === 'string' && json.nextPageToken ? json.nextPageToken : undefined;
    return { names, ...(next ? { nextPageToken: next } : {}) };
  }

  /** Documents in one collection, by an aggregation count; null when the API does not answer one. */
  async count(parentDocPath: string | undefined, collectionId: string): Promise<number | null> {
    const json = await this.call(this.parentResource(parentDocPath), ':runAggregationQuery', {
      structuredAggregationQuery: {
        structuredQuery: { from: [{ collectionId }] },
        aggregations: [{ alias: 'n', count: {} }],
      },
    });
    const rows: any[] = Array.isArray(json) ? json : [];
    const raw = rows.find((r) => r?.result)?.result?.aggregateFields?.n?.integerValue;
    const n = Number(raw);
    return raw !== undefined && Number.isSafeInteger(n) ? n : null;
  }
}
