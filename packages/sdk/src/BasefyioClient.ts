import { BasefyioFetchClient } from './lib/fetch.js';
import type { BasefyioClientOptions, BasefyioError, BasefyioResponse } from './lib/types.js';

/** What `rpc()` resolves to by default: the rows, also reachable as `data` (with `error: null`). */
export type RpcRows<T> = T[] & { readonly data: T[]; readonly error: null };
import { BASEFYIO_DEFAULT_API_URL } from './lib/types.js';
import { resolveEnv } from './lib/env.js';
import { AuthClient, defaultSessionStorage } from './modules/auth.js';
import { DatabaseClient, QueryBuilder } from './modules/database.js';
import { StorageClient } from './modules/storage.js';
import { CollectionManager, CollectionClient, createCollectionsProxy, createNamedProxy } from './modules/collection.js';
import { TableClient } from './modules/table.js';
import type { CollectionsProxy } from './modules/collection.js';
import { DataEngineClient, EntityClient } from './modules/data-engine.js';
import { RealtimeClient } from './modules/realtime.js';
import { FunctionsClient } from './modules/functions.js';

export class BasefyioClient {
  readonly auth: AuthClient;
  readonly storage: StorageClient;
  readonly collections: CollectionManager;
  readonly data: DataEngineClient;
  readonly realtime: RealtimeClient;
  /** Call the project's Functions: `bf.functions.invoke('hello', { body })`. */
  readonly functions: FunctionsClient;

  /**
   * NoSQL collections by property name:
   * `bf.db.users.findOne({ name: 'Batuhan' })`, `bf.db.users.findMany({ company: 'technoplatz' })`.
   */
  readonly db: CollectionsProxy;

  /**
   * PostgreSQL tables by property name, with the same read surface as `db`:
   * `bf.tables.orders.findOne({ id: 7 })`, `.findMany({ status: 'open' })`, `.on({ company: 'technoplatz' })`.
   * (`bf.db.<name>` is for NoSQL collections; the client cannot tell a table from a collection by name.)
   */
  readonly tables: { [table: string]: TableClient };

  private sqlDb: DatabaseClient;
  private http: BasefyioFetchClient;
  private projectId: string;

  constructor(options: BasefyioClientOptions = {}) {
    const projectId = options.projectId || resolveEnv('BASEFYIO_PROJECT_ID', 'KOLAYBASE_PROJECT_ID');
    const apiKey = options.apiKey || resolveEnv('BASEFYIO_ANON_KEY', 'KOLAYBASE_ANON_KEY');
    const apiUrl = (options.apiUrl || resolveEnv('BASEFYIO_API_URL', 'KOLAYBASE_API_URL') || BASEFYIO_DEFAULT_API_URL).replace(/\/+$/, '');

    if (!projectId) {
      throw new Error('Missing projectId. Pass it to createClient() or set BASEFYIO_PROJECT_ID env variable.');
    }
    if (!apiKey) {
      throw new Error('Missing apiKey. Pass it to createClient() or set BASEFYIO_ANON_KEY env variable.');
    }

    const baseUrl = apiUrl.endsWith('/api') ? apiUrl : `${apiUrl}/api`;
    this.projectId = projectId;

    this.http = new BasefyioFetchClient(
      baseUrl,
      apiKey,
      options.headers ?? {},
      () => this.auth.getAccessToken(),
    );

    // Session persistence is opt-in (#329): `auth.persistSession` or your own `auth.storage`.
    const persistOpts = options.auth;
    const wantsPersist = !!persistOpts?.storage || persistOpts?.persistSession === true;
    const store = wantsPersist ? (persistOpts?.storage ?? defaultSessionStorage()) : null;
    this.auth = new AuthClient(
      this.http,
      options.autoRefreshToken ?? true,
      store ? { storage: store, key: persistOpts?.storageKey || `basefyio.auth.${projectId}` } : null,
    );
    this.sqlDb = new DatabaseClient(this.http, this.projectId);
    this.storage = new StorageClient(this.http, this.projectId, options.cdnUrl);
    this.collections = new CollectionManager(this.http, this.projectId, () => this.realtime);
    this.db = createCollectionsProxy((name) => this.collections.get(name));
    this.tables = createNamedProxy((name) => new TableClient(this.sqlDb, name, this.collections.hub));
    this.data = new DataEngineClient(this.http, this.projectId);
    this.functions = new FunctionsClient(baseUrl, apiKey, options.headers ?? {}, () => this.auth.getAccessToken());
    // RealtimeClient appends /api itself, so hand it the origin even when apiUrl already ends in /api.
    this.realtime = new RealtimeClient(apiUrl.replace(/\/api$/, ''), apiKey, {
      tokenAccessor: () => this.auth.getAccessToken(),
    });
  }

  /**
   * Start building a query on a table.
   *
   * @example
   * const { data } = await bf.from('users').select('*').eq('active', true)
   */
  /**
   * Call a Postgres function in the `public` schema by name.
   *
   * Two result shapes (#329):
   *
   * ```ts
   * // { data, error } like every other call: never throws
   * const { data, error } = await bf.rpc('add_to_cart', { product_id: 42 }, { throwOnError: false })
   *
   * // the rows, and a thrown error on failure (the original shape, kept for existing code);
   * // the array also carries `data` and `error`, so `const { data } = await bf.rpc(...)` works
   * const rows = await bf.rpc('add_to_cart', { product_id: 42 })
   * ```
   */
  rpc<T = Record<string, unknown>>(fn: string, args: Record<string, unknown> | undefined, options: { throwOnError: false }): Promise<BasefyioResponse<T[]>>;
  rpc<T = Record<string, unknown>>(fn: string, args?: Record<string, unknown>, options?: { throwOnError?: true }): Promise<RpcRows<T>>;
  async rpc<T = Record<string, unknown>>(
    fn: string,
    args: Record<string, unknown> = {},
    options?: { throwOnError?: boolean },
  ): Promise<RpcRows<T> | BasefyioResponse<T[]>> {
    const call = () =>
      this.http.json<T[]>(`/rest/v1/rpc/${encodeURIComponent(fn)}`, { method: 'POST', body: JSON.stringify(args ?? {}) });
    if (options?.throwOnError === false) {
      try {
        const rows = await call();
        return { data: Array.isArray(rows) ? rows : [], error: null };
      } catch (err: any) {
        const error: BasefyioError = { message: err?.message ?? 'Request failed', status: err?.status };
        if (typeof err?.code === 'string') error.code = err.code;
        return { data: null, error };
      }
    }
    const rows = await call();
    const list = (Array.isArray(rows) ? rows : []) as RpcRows<T>;
    // Not enumerable: the array still prints, serialises and spreads as plain rows.
    Object.defineProperty(list, 'data', { value: list, enumerable: false });
    Object.defineProperty(list, 'error', { value: null, enumerable: false });
    return list;
  }

  from<T = Record<string, unknown>>(table: string): QueryBuilder<T> {
    return this.sqlDb.from<T>(table);
  }

  /**
   * Execute a raw SQL query, with its values bound.
   *
   * **Pass values as `params`, never inside the query string.** A value written
   * into SQL can become syntax, and it can also be read as an *operation*: the
   * API scans the statement for forbidden operations and reads string literals
   * too, so a sentence containing "copy", "grant" or "load" is refused as the
   * operation it names. A bound value is neither.
   *
   * @example
   * const { data } = await bf.sql('SELECT * FROM users WHERE id = $1', [id])
   */
  async sql<T = Record<string, unknown>>(
    query: string,
    params?: unknown[],
  ): Promise<BasefyioResponse<T[]>> {
    return this.sqlDb.sql<T>(query, params);
  }

  /**
   * List all tables in the project database.
   */
  async listTables() {
    return this.sqlDb.listTables();
  }

  /**
   * Get column information for a table.
   */
  async getColumns(table: string) {
    return this.sqlDb.getColumns(table);
  }

  /**
   * Get a CollectionClient for document operations on a NoSQL collection.
   *
   * @example
   * const { data } = await bf.collection('posts').insert({ title: 'Hello' })
   * const { data } = await bf.collection('posts').find({ status: 'active' }).sort('views', 'desc').limit(10)
   * await bf.collection('posts').updateById(id, { views: 42 })
   */
  collection<T = Record<string, unknown>>(name: string): CollectionClient<T> {
    return this.collections.get<T>(name);
  }
}

/**
 * Create a new basefyio client.
 *
 * @example
 * ```ts
 * import { createClient } from 'basefyio-js'
 *
 * // Reads BASEFYIO_PROJECT_ID and BASEFYIO_ANON_KEY from .env automatically
 * const bf= createClient()
 *
 * // Or pass explicitly
 * const bf2 = createClient({ projectId: '...', apiKey: '...' })
 * ```
 */
export function createClient(options?: BasefyioClientOptions): BasefyioClient {
  return new BasefyioClient(options);
}
