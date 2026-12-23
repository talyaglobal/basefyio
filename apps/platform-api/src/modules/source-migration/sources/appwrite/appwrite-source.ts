import type { SafeDialer } from '../../net/safe-dial';
import { connectFailure, SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import type { NotMigratedEntry } from '../../progress';
import { SourceError, type SourceErrorCode } from '../../source';
import { copyRecords, type RestCopyOptions, type RestCopyResult } from '../rest-collections/rest-copy';
import { exactJsonText } from '../rest-collections/exact-json';
import { isTooLarge, RestHttpClient, SOURCE_SENT_TOO_MUCH, type RestResponse } from '../rest-collections/rest-http';
import type { RestCollectionSession, RestSummary, RestTableInfo } from '../rest-collections/rest-migration.service';
import { plausiblePgName, RestValueError, type RestColumn, type RestTable } from '../rest-collections/rest-schema';
import type { AppwriteCredentials } from './appwrite-credentials';
import { APPWRITE_ID_RE } from './appwrite-credentials';
import { mapAppwriteAttribute, mapAppwriteIndex, readAttribute, readCollection, relationIds, relationIsSingle, type AwAttribute, type AwCollection } from './appwrite-types';

/**
 * An Appwrite project (Appwrite Cloud or a self-hosted server) as a migration source, read over the Databases REST API
 * through the safe dialer's fetch only (net/safe-dial.ts): https, the name checked on every request, the certificate
 * verified (or not, by the user's explicit choice), no redirect, every answer capped in size and time.
 *
 * Read-only: GET requests only, each with the project ID and the API key in headers (`X-Appwrite-Project`,
 * `X-Appwrite-Key`): the server version, the databases, their collections (with attributes and indexes) and pages of
 * documents. Documents are read a page at a time after the last one read (`cursorAfter`), so none is read twice.
 * Queries are sent in the JSON form of Appwrite 1.5 and newer, or in the older text form when the server says it is
 * older.
 */

export const APPWRITE_ERROR_MESSAGES: Record<SourceErrorCode, string> = {
  unreachable: SOURCE_CONNECT_FAILED,
  tls_failed: SOURCE_CONNECT_FAILED,
  auth_failed: 'Appwrite refused the API key for this project.',
  not_supported: 'The server answered, but not as an Appwrite server this migration reads.',
  timeout: SOURCE_CONNECT_FAILED,
  not_allowed:
    'The API key lacks a scope the migration needs: give it databases.read, collections.read, attributes.read and documents.read (read scopes only).',
};
const PROJECT_NOT_FOUND = 'Appwrite has no project with this ID at this endpoint.';
const DATABASE_NOT_FOUND = 'The Appwrite project has no database with this ID.';
const QUERY_REFUSED = 'Appwrite refused a request of the migration. Check that the server runs Appwrite 1.0 or newer.';

/** Collections one migration lists at most (over every database). */
export const MAX_COLLECTIONS = 1000;
const MAX_DATABASES = 100;
/** Documents per page of a copy; halved while an answer is above the response limit. */
export const PAGE_SIZE = 250;
/** Documents read per collection to estimate its size. */
const SIZE_SAMPLE = 20;
/** Appwrite counts documents up to this many (APP_LIMIT_COUNT); a total this high means "at least". */
export const APPWRITE_COUNT_LIMIT = 5000;

const MIB = 1024 * 1024;
export const DEFAULT_APPWRITE_MAX_RESPONSE_BYTES = 32 * MIB;
export const DEFAULT_APPWRITE_TIMEOUT_MS = 120_000;

function envInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(String(raw ?? '').trim());
  return String(raw ?? '').trim() && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export interface AppwriteLimits {
  maxResponseBytes: number;
  timeoutMs: number;
}

export function appwriteLimits(over: Partial<AppwriteLimits> = {}, env: NodeJS.ProcessEnv = process.env): AppwriteLimits {
  return {
    maxResponseBytes: over.maxResponseBytes ?? envInt(env.MIGRATION_APPWRITE_MAX_RESPONSE_BYTES, DEFAULT_APPWRITE_MAX_RESPONSE_BYTES, 4 * MIB, 1024 * MIB),
    timeoutMs: over.timeoutMs ?? envInt(env.MIGRATION_APPWRITE_TIMEOUT_MS, DEFAULT_APPWRITE_TIMEOUT_MS, 1000, 30 * 60_000),
  };
}

export interface AppwriteOpenOptions {
  limits?: Partial<AppwriteLimits>;
  /** Documents per page (tests). */
  pageSize?: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** A collection name used as the table name when it is a plain identifier; otherwise the collection ID is. */
const SIMPLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** An Appwrite error answer: `{ message, code, type, version }`. */
function appwriteError(res: RestResponse): string | null {
  return isObject(res.body) && typeof res.body.type === 'string' && typeof res.body.code === 'number' ? res.body.type : null;
}

/** The fixed error for an answer that is not a success; a server that does not answer as Appwrite is a connect failure. */
function failure(res: RestResponse, what: string): Error {
  const type = appwriteError(res);
  if (type === null) return connectFailure(`http:${res.status}:${what}`);
  if (type === 'project_not_found') return new SourceError('auth_failed', PROJECT_NOT_FOUND);
  if (type === 'database_not_found') return new SourceError('not_supported', DATABASE_NOT_FOUND);
  if (res.status === 401 && type === 'general_unauthorized_scope') return new SourceError('not_allowed', APPWRITE_ERROR_MESSAGES.not_allowed);
  if (res.status === 401) return new SourceError('auth_failed', APPWRITE_ERROR_MESSAGES.auth_failed);
  if (res.status === 403) return new SourceError('not_allowed', APPWRITE_ERROR_MESSAGES.not_allowed);
  if (res.status === 400) return new SourceError('not_supported', QUERY_REFUSED);
  return new SourceError('unreachable', `Appwrite answered HTTP ${res.status} while reading ${what}.`);
}

interface CollectionInfo {
  table: string;
  collection: AwCollection;
  /** The columns `$id`, `$createdAt`, `$updatedAt` land in. */
  system: { id: string; created: string; updated: string };
  rows: number | null;
  bytes: number | null;
  /** The total reached Appwrite's count limit. */
  atLeast: boolean;
}

export class AppwriteSession implements RestCollectionSession {
  /** "1.6.1"; '' when the server did not say. */
  version = '';
  private databases: Array<{ id: string; name: string }> = [];
  private infos: Map<string, CollectionInfo> | null = null;
  private readonly http: RestHttpClient;
  private closed = false;

  private constructor(
    private readonly creds: AppwriteCredentials,
    fetchFn: typeof fetch,
    private readonly opts: AppwriteOpenOptions,
  ) {
    // No path may be sent with POST: the migration only reads.
    this.http = new RestHttpClient(creds.url, fetchFn, new Set());
  }

  static async open(creds: AppwriteCredentials, dial: SafeDialer, opts: AppwriteOpenOptions = {}): Promise<AppwriteSession> {
    const limits = appwriteLimits(opts.limits);
    const fetchFn = dial.fetch({ maxResponseBytes: limits.maxResponseBytes, timeoutMs: limits.timeoutMs, tls: creds.tls });
    const session = new AppwriteSession(creds, fetchFn, opts);
    await session.connect();
    return session;
  }

  get requests() {
    return this.http.sent;
  }

  private headers(): Record<string, string> {
    return { 'x-appwrite-project': this.creds.projectId, 'x-appwrite-key': this.creds.apiKey };
  }

  private async read(path: string, query?: Record<string, string | number | undefined>): Promise<RestResponse> {
    if (this.closed) throw new SourceError('unreachable', SOURCE_CONNECT_FAILED);
    return this.http.get(path, this.headers(), query);
  }

  /** Queries before Appwrite 1.5 are text (`limit(25)`); from 1.5 on JSON (`{"method":"limit","values":[25]}`). */
  private get textQueries(): boolean {
    const m = /^(\d+)\.(\d+)/.exec(this.version);
    return !!m && (Number(m[1]) < 1 || (Number(m[1]) === 1 && Number(m[2]) < 5));
  }

  private queries(list: Array<[method: 'limit' | 'offset' | 'cursorAfter', value: number | string]>): Record<string, string> {
    const out: Record<string, string> = {};
    list.forEach(([method, value], i) => {
      out[`queries[${i}]`] = this.textQueries ? `${method}(${JSON.stringify(value)})` : JSON.stringify({ method, values: [value] });
    });
    return out;
  }

  /** The version, then the databases: the first request that needs the key tells whether it works. */
  private async connect(): Promise<void> {
    // A public route: sent without the key, since Appwrite asks a key for the "public" scope there (401).
    if (this.closed) throw new SourceError('unreachable', SOURCE_CONNECT_FAILED);
    const v = await this.http.get('/v1/health/version', {});
    if (v.status === 200 && isObject(v.body) && typeof v.body.version === 'string' && /^\d+\.\d+(\.\d+)?/.test(v.body.version)) {
      this.version = v.body.version.slice(0, 20);
    } else if (v.status === 200) {
      // Something answered, but not as Appwrite does. Any other answer: the databases request decides.
      throw connectFailure('http:200:version');
    }
    if (this.creds.databaseId) {
      const res = await this.read(`/v1/databases/${encodeURIComponent(this.creds.databaseId)}`);
      if (res.status !== 200) throw failure(res, 'the database');
      if (!isObject(res.body) || res.body.$id !== this.creds.databaseId) throw new SourceError('not_supported', APPWRITE_ERROR_MESSAGES.not_supported);
      this.databases = [{ id: this.creds.databaseId, name: typeof res.body.name === 'string' ? res.body.name : this.creds.databaseId }];
      return;
    }
    const out: Array<{ id: string; name: string }> = [];
    for (let page = 0; page < 10; page++) {
      const res = await this.read('/v1/databases', this.queries([['limit', 100], ['offset', page * 100]]));
      if (res.status !== 200) throw failure(res, 'the databases');
      if (!isObject(res.body) || !Array.isArray(res.body.databases)) throw new SourceError('not_supported', APPWRITE_ERROR_MESSAGES.not_supported);
      for (const d of res.body.databases) {
        if (!isObject(d) || typeof d.$id !== 'string' || !APPWRITE_ID_RE.test(d.$id)) throw new SourceError('not_supported', APPWRITE_ERROR_MESSAGES.not_supported);
        out.push({ id: d.$id, name: typeof d.name === 'string' ? d.name : d.$id });
      }
      if (res.body.databases.length < 100 || out.length >= MAX_DATABASES) break;
    }
    if (out.length > MAX_DATABASES) throw new SourceError('not_supported', `The project has more than ${MAX_DATABASES} databases; give the ID of the one to copy.`);
    this.databases = out;
  }

  /**
   * The databases of the project when the request named none (every one is copied then), as the listing at connect
   * read them: the ID is what a request names, the name is shown beside it. Null when one database was named.
   */
  listedDatabases(): Array<{ name: string; label: string; bytes: null }> | null {
    if (this.creds.databaseId) return null;
    return this.databases.map((d) => ({ name: d.id, label: d.name, bytes: null }));
  }

  /** The attributes of a collection whose listing did not carry them. */
  private async attributes(databaseId: string, collectionId: string): Promise<AwAttribute[]> {
    const out: AwAttribute[] = [];
    for (let page = 0; page < 20; page++) {
      const res = await this.read(
        `/v1/databases/${encodeURIComponent(databaseId)}/collections/${encodeURIComponent(collectionId)}/attributes`,
        this.queries([['limit', 100], ['offset', page * 100]]),
      );
      if (res.status !== 200) throw failure(res, 'the attributes');
      if (!isObject(res.body) || !Array.isArray(res.body.attributes)) throw new SourceError('not_supported', APPWRITE_ERROR_MESSAGES.not_supported);
      for (const raw of res.body.attributes) {
        const a = readAttribute(raw);
        if (!a) throw new SourceError('not_supported', APPWRITE_ERROR_MESSAGES.not_supported);
        out.push(a);
      }
      if (res.body.attributes.length < 100) break;
    }
    return out;
  }

  /** Every collection of the databases with a table name, a count and an estimated size, read once. */
  private async load(): Promise<Map<string, CollectionInfo>> {
    if (this.infos) return this.infos;
    const collections: AwCollection[] = [];
    for (const db of this.databases) {
      for (let page = 0; page < 20; page++) {
        const res = await this.read(`/v1/databases/${encodeURIComponent(db.id)}/collections`, this.queries([['limit', 100], ['offset', page * 100]]));
        if (res.status !== 200) throw failure(res, 'the collections');
        if (!isObject(res.body) || !Array.isArray(res.body.collections)) throw new SourceError('not_supported', APPWRITE_ERROR_MESSAGES.not_supported);
        for (const raw of res.body.collections) {
          const c = readCollection(raw, db.id);
          if (!c || !APPWRITE_ID_RE.test(c.id)) throw new SourceError('not_supported', APPWRITE_ERROR_MESSAGES.not_supported);
          collections.push({ ...c, attributes: c.attributes ?? (await this.attributes(db.id, c.id)) });
          if (collections.length > MAX_COLLECTIONS) {
            throw new SourceError('not_supported', `The project has more than ${MAX_COLLECTIONS} collections; a migration can copy up to ${MAX_COLLECTIONS}.`);
          }
        }
        if (res.body.collections.length < 100) break;
      }
    }
    // Table names: the collection's name when it is a plain identifier, else its ID; with several databases, a name
    // two databases share gets the database ID in front.
    const base = (c: AwCollection) => (SIMPLE_NAME.test(c.name) ? c.name : c.id);
    const shared = new Map<string, number>();
    for (const c of collections) shared.set(base(c), (shared.get(base(c)) ?? 0) + 1);
    const used = new Set<string>();
    const infos = new Map<string, CollectionInfo>();
    for (const c of collections) {
      let name = base(c);
      if ((shared.get(name) ?? 0) > 1) name = `${c.databaseId}_${name}`;
      for (let n = 2; used.has(name) || !plausiblePgName(name); n++) name = `${base(c).slice(0, 50)}_${n}`;
      used.add(name);
      const keys = new Set(c.attributes.map((a) => a.key));
      const system = {
        id: keys.has('id') ? '$id' : 'id',
        created: keys.has('created_at') ? '$createdAt' : 'created_at',
        updated: keys.has('updated_at') ? '$updatedAt' : 'updated_at',
      };
      let rows: number | null = null;
      let bytes: number | null = null;
      let atLeast = false;
      try {
        const res = await this.read(this.documentsPath(c), this.queries([['limit', SIZE_SAMPLE]]));
        if (res.status !== 200) throw failure(res, 'the documents');
        if (isObject(res.body) && Array.isArray(res.body.documents)) {
          const total = Number(res.body.total);
          if (Number.isSafeInteger(total) && total >= 0) {
            atLeast = total >= APPWRITE_COUNT_LIMIT;
            rows = atLeast ? null : total;
            const docs = res.body.documents;
            const avg = docs.length ? Buffer.byteLength(exactJsonText(docs)) / docs.length : 0;
            bytes = rows !== null ? Math.round(rows * avg) : null;
          }
        }
      } catch (err) {
        if (!isTooLarge(err)) throw err;
      }
      infos.set(name, { table: name, collection: c, system, rows, bytes, atLeast });
    }
    this.infos = infos;
    return infos;
  }

  private documentsPath(c: Pick<AwCollection, 'databaseId' | 'id'>): string {
    return `/v1/databases/${encodeURIComponent(c.databaseId)}/collections/${encodeURIComponent(c.id)}/documents`;
  }

  /** Collection IDs of one database to their tables, among `names` (or every table). */
  private targets(infos: Map<string, CollectionInfo>, databaseId: string, names?: readonly string[]) {
    const out = new Map<string, { table: string; idColumn: string }>();
    for (const i of infos.values()) {
      if (i.collection.databaseId !== databaseId || (names && !names.includes(i.table))) continue;
      out.set(i.collection.id, { table: i.table, idColumn: i.system.id });
    }
    return out;
  }

  async tables(): Promise<RestTableInfo[]> {
    const infos = await this.load();
    return [...infos.values()].map(({ table, collection: c, rows, bytes }) => {
      const targets = this.targets(infos, c.databaseId);
      const references = c.attributes
        .filter((a) => a.type === 'relationship' && a.status === 'available' && relationIsSingle(a) && a.relatedCollection && targets.has(a.relatedCollection))
        .map((a) => `public.${targets.get(a.relatedCollection!)!.table}`)
        .slice(0, 200);
      const indexes = c.indexes.filter((ix) => ix.status === 'available' && (ix.type === 'key' || ix.type === 'unique'));
      return {
        schema: 'public',
        name: table,
        rows,
        bytes,
        indexes: indexes.length + 1,
        primaryKey: true,
        uniques: indexes.filter((ix) => ix.type === 'unique').length,
        references: [...new Set(references)],
        source: this.databases.length > 1 || c.name !== table ? `${c.databaseId}/${c.name.slice(0, 120)}` : c.name,
      };
    });
  }

  async summary(): Promise<RestSummary> {
    const tables = await this.tables();
    const rows = tables.filter((t) => t.rows !== null);
    const bytes = tables.filter((t) => t.bytes !== null);
    const one = this.databases.length === 1 ? this.databases[0] : null;
    return {
      version: this.version ? `Appwrite ${this.version}` : 'Appwrite',
      database: (one ? (SIMPLE_NAME.test(one.name) ? one.name : one.id) : this.creds.projectId).slice(0, 64),
      bytes: bytes.length ? bytes.reduce((n, t) => n + t.bytes!, 0) : null,
      counts: { units: tables.length, rows: rows.length === tables.length ? rows.reduce((n, t) => n + t.rows!, 0) : null },
      // The key's scopes cannot be read with read scopes: assume it may write, and say what it needs.
      canWrite: true,
    };
  }

  async notMigrated(): Promise<NotMigratedEntry[]> {
    const infos = await this.load();
    const out: NotMigratedEntry[] = [];
    const guarded = [...infos.values()].filter((i) => i.collection.permissions > 0 || i.collection.documentSecurity);
    if (guarded.length) {
      out.push({
        kind: 'permission',
        count: guarded.length,
        reason: `Collection and document permissions (${guarded.length} collection(s)) are not migrated; add row-level security policies in basefyio.`,
      });
    }
    out.push({
      kind: 'feature',
      count: 1,
      reason: 'Users (Auth), teams, storage buckets and files, functions, messaging and sites are not migrated: the migration reads the databases only.',
    });
    return out;
  }

  warnings(): string[] {
    const out: string[] = [];
    if (this.textQueries) out.push(`This Appwrite server (${this.version}) is older than 1.5: its queries are sent in the older text form.`);
    const big = this.infos ? [...this.infos.values()].filter((i) => i.atLeast) : [];
    if (big.length) {
      out.push(
        `Appwrite counts at most ${APPWRITE_COUNT_LIMIT} documents per collection; ${big.length} collection(s) (${big
          .slice(0, 5)
          .map((i) => i.table)
          .join(', ')}) hold at least that many, so their size is not known before the copy. The limit is checked while copying.`,
      );
    }
    return out;
  }

  /** The schema of `names`: `$id` as the primary key, the timestamps, one column per attribute, indexes and foreign keys. */
  async catalog(names: readonly string[]): Promise<RestTable[]> {
    const infos = await this.load();
    const out: RestTable[] = [];
    for (const n of names) {
      const info = infos.get(n);
      if (!info) continue;
      const c = info.collection;
      const sys = info.system;
      const columns: RestColumn[] = [
        { name: sys.id, source: '$id', pgType: 'text', kind: 'text', notNull: true },
        { name: sys.created, source: '$createdAt', pgType: 'timestamptz', kind: 'timestamptz', defaultNow: true },
        { name: sys.updated, source: '$updatedAt', pgType: 'timestamptz', kind: 'timestamptz' },
      ];
      const notes: NonNullable<RestTable['notes']> = [
        { kind: 'column behaviour', name: `${n}.${sys.updated}`, reason: 'Appwrite sets it on every update; in basefyio it keeps its value unless you add an update trigger.' },
      ];
      const fks: RestTable['foreignKeys'] = [];
      const warnings: string[] = [];
      const targets = this.targets(infos, c.databaseId, names);
      const byKey = new Map<string, string>([['$id', sys.id], ['$createdAt', sys.created], ['$updatedAt', sys.updated]]);
      for (const a of c.attributes) {
        const m = mapAppwriteAttribute(a, targets);
        if (m.column) {
          columns.push(m.column);
          byKey.set(a.key, m.column.name);
        }
        if (m.foreignKey) fks.push(m.foreignKey);
        if (m.note) notes.push({ kind: m.note.kind, name: `${n}.${a.key}`, reason: m.note.reason });
        if (m.warning) warnings.push(m.warning);
      }
      const indexes: RestTable['indexes'] = [];
      for (const ix of c.indexes) {
        const p = mapAppwriteIndex(ix, byKey);
        if ('index' in p) indexes.push(p.index);
        else notes.push({ kind: 'index', name: `${n}.${p.name}`, reason: p.reason });
      }
      out.push({ name: n, source: `${c.databaseId}/${c.id}`, columns, primaryKey: [sys.id], indexes, foreignKeys: fks, notes, warnings });
    }
    return out;
  }

  /**
   * Pages of documents of table `name`, after `after` (exclusive), relationship values reduced to the ids they name. A
   * page above the response limit is read again at half the size.
   */
  async *pages(name: string, after = ''): AsyncIterable<Array<Record<string, unknown>>> {
    const info = (await this.load()).get(name);
    if (!info) throw new Error(`"${name}" is not a collection of the source`);
    const relations = info.collection.attributes.filter((a) => a.type === 'relationship' && a.status === 'available');
    let cursor = after;
    let limit = Math.max(1, Math.min(PAGE_SIZE, this.opts.pageSize ?? PAGE_SIZE));
    for (;;) {
      let res: RestResponse;
      try {
        res = await this.read(this.documentsPath(info.collection), this.queries([['limit', limit], ...(cursor ? [['cursorAfter', cursor] as ['cursorAfter', string]] : [])]));
      } catch (err) {
        if (isTooLarge(err) && limit > 1) {
          limit = Math.max(1, Math.floor(limit / 2));
          continue;
        }
        throw err;
      }
      if (res.status !== 200) throw failure(res, `the documents of ${name}`);
      if (!isObject(res.body) || !Array.isArray(res.body.documents)) throw new SourceError('unreachable', `Appwrite did not return the documents of ${name}.`);
      const docs = res.body.documents.filter(isObject);
      if (docs.length !== res.body.documents.length) throw new SourceError('unreachable', `Appwrite returned a document of ${name} that is not an object.`);
      if (!docs.length) return;
      for (const d of docs) {
        for (const a of relations) {
          if (!(a.key in d)) continue;
          try {
            d[a.key] = relationIds(d[a.key], relationIsSingle(a));
          } catch (err) {
            throw new RestValueError(a.key, `A relationship value could not be read (${(err as Error).message})`);
          }
        }
      }
      const last = docs[docs.length - 1].$id;
      // A server that answers the same position again would loop: stop with an error.
      if (typeof last !== 'string' || !last || last === cursor) throw new SourceError('unreachable', `Appwrite returned the documents of ${name} out of order.`);
      yield docs;
      cursor = last;
      if (docs.length < limit) return;
    }
  }

  async copyTable(name: string, columns: readonly RestColumn[], target: { query: (...args: any[]) => any }, opts: RestCopyOptions): Promise<RestCopyResult> {
    const info = (await this.load()).get(name);
    if (!info) throw new Error(`"${name}" is not a collection of the source`);
    const known = new Set(['$id', '$createdAt', '$updatedAt', ...info.collection.attributes.map((a) => a.key)]);
    if (columns.some((c) => !known.has(c.source))) throw new Error('not a copied attribute');
    return copyRecords(this.pages(name), name, columns, target as any, opts);
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

/** The Appwrite source kind (target: the project's relational database; no proposal step). */
export class AppwriteSource {
  readonly kind = 'appwrite' as const;
  readonly target = 'RELATIONAL' as const;
  readonly requiresProposal = false;

  constructor(private readonly opts: AppwriteOpenOptions = {}) {}

  open(creds: AppwriteCredentials, dial: SafeDialer): Promise<AppwriteSession> {
    return AppwriteSession.open(creds, dial, this.opts);
  }
}

export { SOURCE_SENT_TOO_MUCH };
