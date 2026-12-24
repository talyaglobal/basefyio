import type { BasefyioFetchClient } from '../lib/fetch.js';
import type { BasefyioResponse, BasefyioError } from '../lib/types.js';
import { idSegment } from '../lib/id-segment.js';
import type { RealtimeClient } from './realtime.js';
import {
  ChangesHub, subscribeChanges, matchesFilter,
  type ChangeSubscription, type ChangeEvent, type ChangeType,
} from './changes.js';

export { matchesFilter };
export type CollectionChangeType = ChangeType;
/** One change to a document, as handed to the `on()` handler. */
export type CollectionChangeEvent<T = Record<string, unknown>> = ChangeEvent<Document<T>>;
export type CollectionSubscription<T = Record<string, unknown>> = ChangeSubscription<CollectionChangeEvent<T>>;
export type CollectionChangesHub = ChangesHub;

/* ─────────────── Types ─────────────── */

export interface CollectionInfo {
  name: string;
  documentCount: number;
}

export interface Document<T = Record<string, unknown>> {
  id: string;
  data: T;
  created_at: string;
  updated_at: string;
}

export interface DocumentListResult<T = Record<string, unknown>> {
  data: Document<T>[];
  /** Number of documents in this page (what the server sends). */
  count: number;
  /** @deprecated The server does not send these; use `count`. */
  total?: number;
  /** @deprecated Not sent by the server. */
  limit?: number;
  /** @deprecated Not sent by the server. */
  offset?: number;
}

/** Options for `CollectionClient.findMany()`. */
export interface FindManyOptions {
  /** Field -> direction, e.g. `{ views: 'desc' }` (`1` / `-1` also accepted). */
  sort?: Record<string, 'asc' | 'desc' | 1 | -1>;
  limit?: number;
  skip?: number;
  /** Field projection, e.g. `{ title: 1 }`. */
  project?: Record<string, 0 | 1>;
}

export interface NoSqlFilter {
  [key: string]:
    | unknown
    | { $eq?: unknown }
    | { $ne?: unknown }
    | { $gt?: number }
    | { $gte?: number }
    | { $lt?: number }
    | { $lte?: number }
    | { $in?: unknown[] }
    | { $nin?: unknown[] }
    | { $contains?: unknown }
    | { $exists?: boolean }
    | { $regex?: string }
    | { $iregex?: string };
}

/* ─────────────── DocumentQuery (chainable) ─────────────── */

export class DocumentQuery<T = Record<string, unknown>> implements PromiseLike<BasefyioResponse<DocumentListResult<T>>> {
  private _filter?: NoSqlFilter;
  private _sort?: Record<string, number>;
  private _project?: Record<string, 0 | 1>;
  private _limit?: number;
  private _offset?: number;

  constructor(
    private readonly http: BasefyioFetchClient,
    private readonly basePath: string,
    filter?: NoSqlFilter,
  ) {
    this._filter = filter;
  }

  filter(criteria: NoSqlFilter): this {
    this._filter = { ...this._filter, ...criteria };
    return this;
  }

  sort(field: string, direction: 'asc' | 'desc' = 'asc'): this {
    this._sort = { ...this._sort, [field]: direction === 'desc' ? -1 : 1 };
    return this;
  }

  limit(n: number): this {
    this._limit = n;
    return this;
  }

  skip(n: number): this {
    this._offset = n;
    return this;
  }

  project(fields: Record<string, 0 | 1>): this {
    this._project = fields;
    return this;
  }

  /** Execute the query and return the result. */
  async execute(): Promise<BasefyioResponse<DocumentListResult<T>>> {
    try {
      const params = new URLSearchParams();
      if (this._filter && Object.keys(this._filter).length > 0) {
        params.set('filter', JSON.stringify(this._filter));
      }
      if (this._sort && Object.keys(this._sort).length > 0) {
        params.set('sort', JSON.stringify(this._sort));
      }
      if (this._project && Object.keys(this._project).length > 0) {
        params.set('project', JSON.stringify(this._project));
      }
      if (this._limit !== undefined) {
        params.set('limit', String(this._limit));
      }
      if (this._offset !== undefined) {
        params.set('offset', String(this._offset));
      }

      const qs = params.toString();
      const path = qs ? `${this.basePath}?${qs}` : this.basePath;
      const data = await this.http.json<DocumentListResult<T>>(path);
      return { data, error: null };
    } catch (err: unknown) {
      const error = err as BasefyioError;
      return { data: null, error };
    }
  }

  then<TResult1 = BasefyioResponse<DocumentListResult<T>>, TResult2 = never>(
    onfulfilled?: ((value: BasefyioResponse<DocumentListResult<T>>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

/* ─────────────── CollectionClient ─────────────── */

export class CollectionClient<T = Record<string, unknown>> {
  private readonly basePath: string;

  constructor(
    private readonly http: BasefyioFetchClient,
    collectionPath: string,
    private readonly changes?: { hub: CollectionChangesHub; name: string },
  ) {
    this.basePath = collectionPath;
  }

  /**
   * Subscribe to changes (INSERT, UPDATE, DELETE) of documents in this collection that match
   * `filter`. The collection must have realtime enabled (dashboard, Realtime). Reuses the
   * client's one realtime stream. The server cannot filter on document fields over the
   * stream, so matching happens in the client against the delivered document: an UPDATE
   * is delivered when the new document matches, a DELETE when the deleted one does.
   * Supported filter operators: `$eq $ne $gt $gte $lt $lte $in $nin $contains $exists $regex
   * $iregex $and $or`; any other throws a TypeError.
   *
   * @example
   * bf.db.users.on({ company: 'technoplatz' }).then((e) => console.log(e.type, e.document))
   * // `then` is a stream listener: it runs on EVERY matching change until unsubscribe().
   * const sub = bf.db.users.on({ company: 'technoplatz' }, (e) => console.log(e.type))
   * const next = await sub.next()   // or `await sub`: resolves once with the next event
   * sub.unsubscribe()
   */
  on(
    filter?: NoSqlFilter,
    handler?: (event: CollectionChangeEvent<T>) => void,
  ): CollectionSubscription<T> {
    if (!this.changes) throw new Error('Realtime is not available on this CollectionClient');
    return subscribeChanges<Document<T>>(
      this.changes.hub, 'collection', this.changes.name, filter, (row) => row?.data, handler,
    );
  }

  /**
   * Insert one or more documents.
   *
   * @example
   * const { data } = await bf.collection('posts').insert({ title: 'Hello' })
   * const { data } = await bf.collection('posts').insert([{ title: 'A' }, { title: 'B' }])
   */
  async insert(doc: T | T[]): Promise<BasefyioResponse<Document<T>[]>> {
    try {
      const data = await this.http.json<Document<T>[]>(this.basePath, {
        method: 'POST',
        body: JSON.stringify(doc),
        headers: { 'Prefer': 'return=representation' },
      });
      return { data, error: null };
    } catch (err: unknown) {
      return { data: null, error: err as BasefyioError };
    }
  }

  /**
   * Find documents with optional filter, sort, limit, skip, and projection.
   * Returns a chainable DocumentQuery.
   *
   * @example
   * const { data } = await bf.collection('posts').find({ status: 'published' }).sort('views', 'desc').limit(10)
   */
  find(filter?: NoSqlFilter): DocumentQuery<T> {
    return new DocumentQuery<T>(this.http, this.basePath, filter);
  }

  /**
   * Return the first document matching `filter`, or `data: null` when nothing matches
   * (not an error).
   *
   * @example
   * const { data } = await bf.db.users.findOne({ name: 'Batuhan' })
   */
  async findOne(filter?: NoSqlFilter): Promise<BasefyioResponse<Document<T> | null>> {
    const res = await this.find(filter).limit(1).execute();
    if (res.error) return { data: null, error: res.error };
    return { data: res.data?.data?.[0] ?? null, error: null };
  }

  /**
   * Return all documents matching `filter` (a page, see `limit` / `skip`).
   *
   * @example
   * const { data } = await bf.db.users.findMany({ company: 'technoplatz' }, { sort: { name: 'asc' }, limit: 20 })
   * data?.data // Document[]
   */
  async findMany(filter?: NoSqlFilter, options: FindManyOptions = {}): Promise<BasefyioResponse<DocumentListResult<T>>> {
    const q = this.find(filter);
    for (const [field, dir] of Object.entries(options.sort ?? {})) {
      q.sort(field, dir === 'desc' || dir === -1 ? 'desc' : 'asc');
    }
    if (options.limit !== undefined) q.limit(options.limit);
    if (options.skip !== undefined) q.skip(options.skip);
    if (options.project) q.project(options.project);
    return q.execute();
  }

  /**
   * Get a single document by ID.
   */
  async findById(id: string): Promise<BasefyioResponse<Document<T>>> {
    try {
      const data = await this.http.json<Document<T>>(`${this.basePath}/${idSegment(id)}`);
      return { data, error: null };
    } catch (err: unknown) {
      return { data: null, error: err as BasefyioError };
    }
  }

  /**
   * Partial update — merges fields into existing document data.
   *
   * @example
   * await bf.collection('posts').updateById(id, { views: 42 })
   */
  async updateById(id: string, update: Partial<T>): Promise<BasefyioResponse<Document<T>>> {
    try {
      const data = await this.http.json<Document<T>>(`${this.basePath}/${idSegment(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(update),
        headers: { 'Prefer': 'return=representation' },
      });
      return { data, error: null };
    } catch (err: unknown) {
      return { data: null, error: err as BasefyioError };
    }
  }

  /**
   * Full document replacement.
   */
  async replaceById(id: string, doc: T): Promise<BasefyioResponse<Document<T>>> {
    try {
      const data = await this.http.json<Document<T>>(`${this.basePath}/${idSegment(id)}`, {
        method: 'PUT',
        body: JSON.stringify(doc),
        headers: { 'Prefer': 'return=representation' },
      });
      return { data, error: null };
    } catch (err: unknown) {
      return { data: null, error: err as BasefyioError };
    }
  }

  /**
   * Delete a document by ID.
   */
  async deleteById(id: string): Promise<BasefyioResponse<{ count: number }>> {
    try {
      const data = await this.http.json<{ count: number }>(`${this.basePath}/${idSegment(id)}`, {
        method: 'DELETE',
      });
      return { data, error: null };
    } catch (err: unknown) {
      return { data: null, error: err as BasefyioError };
    }
  }

  /**
   * Count documents with optional filter.
   */
  async count(filter?: NoSqlFilter): Promise<BasefyioResponse<number>> {
    try {
      const params = new URLSearchParams();
      if (filter && Object.keys(filter).length > 0) {
        params.set('filter', JSON.stringify(filter));
      }
      const qs = params.toString();
      // The count endpoint is on the admin API. For public API, use find with limit=0.
      // We'll use the find endpoint and just extract the count.
      params.set('limit', '0');
      const path = qs
        ? `${this.basePath}?${params.toString()}`
        : `${this.basePath}?limit=0`;
      const result = await this.http.json<{ data: unknown[]; count: number }>(path);
      return { data: result.count, error: null };
    } catch (err: unknown) {
      return { data: null, error: err as BasefyioError };
    }
  }
}

/* ─────────────── db proxy ─────────────── */

/** `bf.db.<collection>` gives a CollectionClient for that collection. */
export type CollectionsProxy = { [collection: string]: CollectionClient };

/** Property names the proxy never turns into a collection (promise/inspection/prototype probes). */
const RESERVED_PROXY_KEYS = new Set([
  'then', 'catch', 'finally', 'toJSON', 'toString', 'valueOf', 'constructor',
  'prototype', '__proto__', 'inspect', 'asymmetricMatch', '$$typeof', 'nodeType',
]);

/**
 * Build the `bf.db` proxy. Collections whose name is reserved (e.g. `then`) stay
 * reachable through `bf.collection('then')`.
 */
export function createCollectionsProxy(get: (name: string) => CollectionClient): CollectionsProxy {
  return createNamedProxy(get);
}

/** The same guarded property proxy for any client type (`bf.db`, `bf.tables`). */
export function createNamedProxy<C>(get: (name: string) => C): { [name: string]: C } {
  return new Proxy({} as { [name: string]: C }, {
    get(_t, prop) {
      if (typeof prop === 'symbol' || RESERVED_PROXY_KEYS.has(prop)) return undefined;
      return get(prop);
    },
    has: (_t, prop) => typeof prop === 'string' && !RESERVED_PROXY_KEYS.has(prop),
    set: () => false,
    deleteProperty: () => false,
  });
}

/* ─────────────── CollectionManager ─────────────── */

export class CollectionManager {
  private readonly adminBasePath: string;
  private readonly publicBasePath: string;

  /** The realtime hub shared with `bf.tables`. */
  readonly hub?: ChangesHub;

  constructor(
    private readonly http: BasefyioFetchClient,
    projectId: string,
    getRealtime?: () => RealtimeClient,
  ) {
    if (getRealtime) this.hub = new ChangesHub(getRealtime);
    this.adminBasePath = `/projects/${projectId}/collections`;
    this.publicBasePath = '/rest/v1/collections';
  }

  /**
   * Get a CollectionClient for performing document operations via the public API (with RLS).
   *
   * @example
   * const posts = bf.collection('posts')
   * const { data } = await posts.find({ status: 'published' }).limit(10)
   */
  get<T = Record<string, unknown>>(name: string): CollectionClient<T> {
    return new CollectionClient<T>(
      this.http,
      `${this.publicBasePath}/${name}`,
      this.hub ? { hub: this.hub, name } : undefined,
    );
  }

  /**
   * List all collections in the project.
   */
  async list(): Promise<BasefyioResponse<CollectionInfo[]>> {
    try {
      const data = await this.http.json<CollectionInfo[]>(this.adminBasePath);
      return { data, error: null };
    } catch (err: unknown) {
      return { data: null, error: err as BasefyioError };
    }
  }

  /**
   * Create a new collection.
   *
   * @example
   * await bf.collections.create('posts')
   */
  async create(name: string): Promise<BasefyioResponse<{ message: string }>> {
    try {
      const data = await this.http.json<{ message: string }>(this.adminBasePath, {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      return { data, error: null };
    } catch (err: unknown) {
      return { data: null, error: err as BasefyioError };
    }
  }

  /**
   * Drop a collection and all its documents.
   */
  async drop(name: string): Promise<BasefyioResponse<{ message: string }>> {
    try {
      const data = await this.http.json<{ message: string }>(
        `${this.adminBasePath}/${name}`,
        { method: 'DELETE' },
      );
      return { data, error: null };
    } catch (err: unknown) {
      return { data: null, error: err as BasefyioError };
    }
  }
}
