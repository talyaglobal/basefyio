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
/** Largest response body read into memory; a bigger page is asked for again at half the size. */
export const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
/** Collection ids per listCollectionIds page. */
const COLLECTION_IDS_PAGE = 300;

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

  /** The resource path of a parent: the database root, or a document path relative to it ("users/u1"). */
  private parentResource(parentDocPath?: string): string {
    return parentDocPath ? `${this.documentsRoot}/${parentDocPath}` : this.documentsRoot;
  }

  private url(resource: string, method?: string, query?: URLSearchParams): string {
    const q = query && [...query.keys()].length ? `?${query.toString()}` : '';
    return `${API_ROOT}${encodePath(resource)}${method ?? ''}${q}`;
  }

  /** One request with retries; returns the parsed JSON body. */
  private async call(resource: string, method: string | null, body?: unknown, query?: URLSearchParams): Promise<any> {
    const verb = method ? 'POST' : 'GET';
    if (!READ_METHODS.has(method ?? 'GET')) throw new SourceError('not_supported', 'Only read methods are allowed.');
    const url = this.url(resource, method ?? undefined, query);
    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      this.checkCancelled();
      const token = await this.tokens.get();
      let res: Response | null = null;
      let failure: 'network' | 'too_large' | null = null;
      try {
        this.requests++;
        res = await this.fetchFn(url, {
          method: verb,
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          redirect: 'manual',
        });
      } catch (err: any) {
        failure = /maxContentLength/i.test(String(err?.message ?? '')) ? 'too_large' : 'network';
      }
      if (failure === 'too_large') throw new ResponseTooLargeError();
      if (res && res.status >= 200 && res.status < 300) {
        try {
          return await res.json();
        } catch {
          throw new SourceError('unreachable', 'Firestore sent an answer that could not be read.');
        }
      }
      if (res && res.status >= 300 && res.status < 400) {
        throw new SourceError('not_allowed', 'Firestore answered with a redirect, which is not followed.');
      }
      if (res?.status === 401 && !renewed) {
        renewed = true;
        this.tokens.invalidate();
        continue;
      }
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
      await this.sleep(Math.round(wait * (0.75 + Math.random() * 0.5)));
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
   */
  async queryPage(
    parentDocPath: string | undefined,
    collectionId: string,
    opts: { pageSize?: number; startAfterName?: string } = {},
  ): Promise<{ documents: FirestoreDocument[]; pageSize: number }> {
    let pageSize = Math.max(1, opts.pageSize ?? DEFAULT_PAGE_SIZE);
    for (;;) {
      const structuredQuery: Record<string, unknown> = {
        from: [{ collectionId }],
        orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
        limit: pageSize,
      };
      if (opts.startAfterName) {
        structuredQuery.startAt = { values: [{ referenceValue: opts.startAfterName }], before: false };
      }
      try {
        const json = await this.call(this.parentResource(parentDocPath), ':runQuery', { structuredQuery });
        const rows: any[] = Array.isArray(json) ? json : [];
        const documents = rows
          .map((r) => r?.document)
          .filter((d): d is FirestoreDocument => !!d && typeof d.name === 'string');
        // The size actually asked for: a page shorter than it is the last one.
        return { documents, pageSize };
      } catch (err) {
        if (err instanceof ResponseTooLargeError && pageSize > 1) {
          pageSize = Math.floor(pageSize / 2);
          continue;
        }
        if (err instanceof ResponseTooLargeError) {
          throw new SourceError('not_supported', 'A Firestore answer was larger than the migration reads at once.');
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
    const query = new URLSearchParams({ pageSize: String(pageSize), showMissing: 'true' });
    if (pageToken) query.set('pageToken', pageToken);
    const resource = `${this.parentResource(parentDocPath)}/${collectionId}`;
    const json = await this.call(resource, null, undefined, query);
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
