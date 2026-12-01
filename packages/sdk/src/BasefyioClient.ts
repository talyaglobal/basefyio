import { BasefyioFetchClient } from './lib/fetch.js';
import type { BasefyioClientOptions, BasefyioResponse } from './lib/types.js';
import { BASEFYIO_DEFAULT_API_URL } from './lib/types.js';
import { resolveEnv } from './lib/env.js';
import { AuthClient } from './modules/auth.js';
import { DatabaseClient, QueryBuilder } from './modules/database.js';
import { StorageClient } from './modules/storage.js';
import { CollectionManager, CollectionClient } from './modules/collection.js';
import { DataEngineClient, EntityClient } from './modules/data-engine.js';
import { RealtimeClient } from './modules/realtime.js';

export class BasefyioClient {
  readonly auth: AuthClient;
  readonly storage: StorageClient;
  readonly collections: CollectionManager;
  readonly data: DataEngineClient;
  readonly realtime: RealtimeClient;

  private db: DatabaseClient;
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

    this.auth = new AuthClient(this.http, options.autoRefreshToken ?? true);
    this.db = new DatabaseClient(this.http, this.projectId);
    this.storage = new StorageClient(this.http, this.projectId, options.cdnUrl);
    this.collections = new CollectionManager(this.http, this.projectId);
    this.data = new DataEngineClient(this.http, this.projectId);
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
   * Call a Postgres function as an API (Supabase-style RPC).
   * @example const rows = await bf.rpc('hello', { name: 'world' })
   */
  async rpc<T = Record<string, unknown>>(fn: string, args: Record<string, unknown> = {}): Promise<T[]> {
    return this.http.json<T[]>(`/rest/v1/rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
  }

  from<T = Record<string, unknown>>(table: string): QueryBuilder<T> {
    return this.db.from<T>(table);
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
    return this.db.sql<T>(query, params);
  }

  /**
   * List all tables in the project database.
   */
  async listTables() {
    return this.db.listTables();
  }

  /**
   * Get column information for a table.
   */
  async getColumns(table: string) {
    return this.db.getColumns(table);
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
