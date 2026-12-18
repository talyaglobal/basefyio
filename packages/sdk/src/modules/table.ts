import type { BasefyioResponse } from '../lib/types.js';
import type { DatabaseClient, QueryBuilder } from './database.js';
import {
  ChangesHub, subscribeChanges,
  type ChangeEvent, type ChangeSubscription, type ChangeFilter,
} from './changes.js';

/** One change to a row, as handed to the `on()` handler of a table. */
export type TableChangeEvent<T = Record<string, unknown>> = ChangeEvent<T>;
export type TableSubscription<T = Record<string, unknown>> = ChangeSubscription<TableChangeEvent<T>>;

/** Options for `TableClient.findMany()`. */
export interface TableFindManyOptions {
  /** Column -> direction, e.g. `{ created_at: 'desc' }` (`1` / `-1` also accepted). */
  sort?: Record<string, 'asc' | 'desc' | 1 | -1>;
  limit?: number;
  skip?: number;
  /** Columns to return, e.g. `{ id: 1, name: 1 }`. Default: all. */
  project?: Record<string, 0 | 1>;
}

const isOps = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) &&
  Object.keys(v).length > 0 && Object.keys(v).every((k) => k.startsWith('$'));

/** Apply a filter object to a query: equality plus `$eq $ne $gt $gte $lt $lte $in`; anything else throws. */
function applyFilter<T>(q: QueryBuilder<T>, filter?: ChangeFilter): QueryBuilder<T> {
  for (const [col, v] of Object.entries(filter ?? {})) {
    if (col.startsWith('$')) throw new TypeError(`Table filters do not support ${col}`);
    const ops = isOps(v) ? Object.entries(v) : [['$eq', v] as [string, unknown]];
    for (const [op, arg] of ops) {
      switch (op) {
        case '$eq': arg === null ? q.is(col, null) : q.eq(col, arg); break;
        case '$ne': arg === null ? q.not(col, 'is', null) : q.neq(col, arg); break;
        case '$gt': q.gt(col, arg); break;
        case '$gte': q.gte(col, arg); break;
        case '$lt': q.lt(col, arg); break;
        case '$lte': q.lte(col, arg); break;
        case '$in': q.in(col, arg as unknown[]); break;
        default: throw new TypeError(`Table filters do not support ${op}`);
      }
    }
  }
  return q;
}

/**
 * A PostgreSQL table with the same read surface as a collection:
 * `bf.tables.orders.findOne({ id: 7 })`, `.findMany({ status: 'open' })`, `.on({ status: 'open' })`.
 */
export class TableClient<T = Record<string, unknown>> {
  constructor(
    private readonly db: DatabaseClient,
    private readonly table: string,
    private readonly hub?: ChangesHub,
  ) {}

  /** First row matching `filter`, or `data: null` when nothing matches (not an error). */
  async findOne(filter?: ChangeFilter): Promise<BasefyioResponse<T | null>> {
    const res = await applyFilter(this.db.from<T>(this.table).select('*'), filter).limit(1);
    if (res.error) return { data: null, error: res.error };
    return { data: res.data?.[0] ?? null, error: null };
  }

  /** All rows matching `filter` (use `limit` / `skip` to page). */
  async findMany(filter?: ChangeFilter, options: TableFindManyOptions = {}): Promise<BasefyioResponse<T[]>> {
    const cols = Object.entries(options.project ?? {}).filter(([, on]) => on === 1).map(([c]) => c);
    const q = applyFilter(this.db.from<T>(this.table).select(cols.length ? cols.join(',') : '*'), filter);
    for (const [col, dir] of Object.entries(options.sort ?? {})) {
      q.order(col, { ascending: !(dir === 'desc' || dir === -1) });
    }
    if (options.limit !== undefined) q.limit(options.limit);
    if (options.skip !== undefined) q.offset(options.skip);
    return q;
  }

  /**
   * Subscribe to INSERT / UPDATE / DELETE of rows in this table that match `filter`.
   * Realtime must be enabled for the table. Uses the client's one shared realtime stream;
   * filtering happens in the client (see CollectionClient.on for the rules).
   *
   * @example
   * bf.tables.orders.on({ company: 'technoplatz' }).then((e) => console.log(e.type, e.document))
   */
  on(filter?: ChangeFilter, handler?: (event: TableChangeEvent<T>) => void): TableSubscription<T> {
    if (!this.hub) throw new Error('Realtime is not available on this TableClient');
    return subscribeChanges<T>(this.hub, 'table', this.table, filter, (row) => row, handler);
  }
}
