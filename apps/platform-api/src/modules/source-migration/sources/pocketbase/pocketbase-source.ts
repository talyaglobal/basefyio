import type { SafeDialer } from '../../net/safe-dial';
import { connectFailure, SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import type { NotMigratedEntry } from '../../progress';
import { SourceError, type SourceErrorCode } from '../../source';
import { copyRecords, type RestCopyOptions, type RestCopyResult } from '../rest-collections/rest-copy';
import { exactJsonText } from '../rest-collections/exact-json';
import { isTooLarge, RestHttpClient, SOURCE_SENT_TOO_MUCH, type RestResponse } from '../rest-collections/rest-http';
import type { RestCollectionSession, RestSummary, RestTableInfo } from '../rest-collections/rest-migration.service';
import type { RestColumn, RestTable } from '../rest-collections/rest-schema';
import type { PocketbaseCredentials } from './pocketbase-credentials';
import { isSecretField, mapPocketbaseField, parsePocketbaseIndex, PB_NAME_RE, readCollection, type PbCollection } from './pocketbase-types';

/**
 * A PocketBase server as a migration source (PocketBase 0.23 and newer, and the versions before it), read over its
 * REST API through the safe dialer's fetch only (net/safe-dial.ts): https, the name checked on every request, the
 * certificate verified (or not, by the user's explicit choice), no redirect, every answer capped in size and time.
 *
 * Read-only: one sign-in (POST to the superuser auth path; on a server before 0.23, which answers that path with 404,
 * the admin auth path) and then GET only: the collection list and pages of records. A superuser token skips the
 * sign-in. Records are read in id order, a page at a time (`sort=id`, `filter=id>"<last id>"`), asking only for the
 * fields that are copied, so a record is never read twice and hidden or secret fields are never asked for.
 */

export const POCKETBASE_ERROR_MESSAGES: Record<SourceErrorCode, string> = {
  unreachable: SOURCE_CONNECT_FAILED,
  tls_failed: SOURCE_CONNECT_FAILED,
  auth_failed: 'PocketBase refused the superuser email and password, or the token.',
  not_supported: 'The server answered, but not as a PocketBase server this migration reads.',
  timeout: SOURCE_CONNECT_FAILED,
  not_allowed: 'This login cannot list the collections: the migration needs a PocketBase superuser.',
};

/** The sign-in paths: the only requests sent with POST. */
export const SUPERUSER_AUTH_PATH = '/api/collections/_superusers/auth-with-password';
export const LEGACY_ADMIN_AUTH_PATH = '/api/admins/auth-with-password';

/** Collections one migration lists at most. */
export const MAX_COLLECTIONS = 1000;
/** Records per page of a copy; halved while an answer is above the response limit. */
export const PAGE_SIZE = 500;
/** Records read per collection to estimate its size. */
const SIZE_SAMPLE = 20;

const MIB = 1024 * 1024;
export const DEFAULT_POCKETBASE_MAX_RESPONSE_BYTES = 32 * MIB;
export const DEFAULT_POCKETBASE_TIMEOUT_MS = 120_000;

function envInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(String(raw ?? '').trim());
  return String(raw ?? '').trim() && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export interface PocketbaseLimits {
  /** The largest answer to one request. */
  maxResponseBytes: number;
  /** One request may go unanswered this long. */
  timeoutMs: number;
}

export function pocketbaseLimits(over: Partial<PocketbaseLimits> = {}, env: NodeJS.ProcessEnv = process.env): PocketbaseLimits {
  return {
    maxResponseBytes: over.maxResponseBytes ?? envInt(env.MIGRATION_POCKETBASE_MAX_RESPONSE_BYTES, DEFAULT_POCKETBASE_MAX_RESPONSE_BYTES, 4 * MIB, 1024 * MIB),
    timeoutMs: over.timeoutMs ?? envInt(env.MIGRATION_POCKETBASE_TIMEOUT_MS, DEFAULT_POCKETBASE_TIMEOUT_MS, 1000, 30 * 60_000),
  };
}

export interface PocketbaseOpenOptions {
  limits?: Partial<PocketbaseLimits>;
  /** Records per page (tests). */
  pageSize?: number;
}

/** "pb" for pb.example.com: what the screen offers as the project name. */
function shortName(host: string): string {
  const first = host.split('.')[0] || host;
  return /^\d+$/.test(first) || host.includes(':') ? 'pocketbase' : first.slice(0, 64);
}

/** A filter value as PocketBase reads it: double quotes, a quote or backslash escaped. */
export function pbString(s: string): string {
  return `"${s.replace(/[\\"]/g, (ch) => `\\${ch}`)}"`;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

interface CollectionInfo {
  collection: PbCollection;
  rows: number | null;
  bytes: number | null;
}

export class PocketbaseSession implements RestCollectionSession {
  private token = '';
  /** 'current' (0.23 and newer) or 'legacy' (before 0.23). */
  apiShape: 'current' | 'legacy' = 'current';
  private all: PbCollection[] | null = null;
  private infos: Map<string, CollectionInfo> | null = null;
  private readonly http: RestHttpClient;
  private readonly limits: PocketbaseLimits;
  private closed = false;

  private constructor(
    private readonly creds: PocketbaseCredentials,
    fetchFn: typeof fetch,
    private readonly opts: PocketbaseOpenOptions,
  ) {
    this.limits = pocketbaseLimits(opts.limits);
    this.http = new RestHttpClient(creds.url, fetchFn, new Set([SUPERUSER_AUTH_PATH, LEGACY_ADMIN_AUTH_PATH]));
  }

  static async open(creds: PocketbaseCredentials, dial: SafeDialer, opts: PocketbaseOpenOptions = {}): Promise<PocketbaseSession> {
    const limits = pocketbaseLimits(opts.limits);
    const fetchFn = dial.fetch({ maxResponseBytes: limits.maxResponseBytes, timeoutMs: limits.timeoutMs, tls: creds.tls });
    const session = new PocketbaseSession(creds, fetchFn, opts);
    await session.signIn();
    return session;
  }

  /** Every request sent (method and URL): the specs check that only reads went out. */
  get requests() {
    return this.http.sent;
  }

  secrets(): string[] {
    return [this.creds.password, this.creds.token, this.token].filter((s): s is string => !!s);
  }

  private headers(): Record<string, string> {
    return { authorization: this.token };
  }

  /**
   * Sign in, then read the collection list once (a superuser is needed for it). Before the server has answered as
   * PocketBase, every failure is the one connect failure; a refused login is told apart.
   */
  private async signIn(): Promise<void> {
    if (this.creds.token) {
      this.token = this.creds.token;
    } else {
      const body = { identity: this.creds.email, password: this.creds.password };
      let res = await this.http.post(SUPERUSER_AUTH_PATH, {}, body);
      if (res.status === 404) {
        // Before 0.23 there are no superusers, only admins.
        res = await this.http.post(LEGACY_ADMIN_AUTH_PATH, {}, body);
        this.apiShape = 'legacy';
      }
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        if (isObject(res.body)) throw new SourceError('auth_failed', POCKETBASE_ERROR_MESSAGES.auth_failed);
        throw connectFailure(`http:${res.status}:not-pocketbase`);
      }
      if (res.status !== 200 || !isObject(res.body) || typeof res.body.token !== 'string' || !res.body.token) {
        throw connectFailure(`http:${res.status}:auth-answer`);
      }
      this.token = res.body.token;
    }
    await this.collections();
  }

  private async read(path: string, query?: Record<string, string | number | undefined>): Promise<RestResponse> {
    if (this.closed) throw new SourceError('unreachable', SOURCE_CONNECT_FAILED);
    return this.http.get(path, this.headers(), query);
  }

  /** Every collection, read once, page by page. */
  async collections(): Promise<PbCollection[]> {
    if (this.all) return this.all;
    const out: PbCollection[] = [];
    for (let page = 1; page <= 20; page++) {
      const res = await this.read('/api/collections', { page, perPage: 200 });
      // Told apart only when the server answered as PocketBase does (a JSON error body).
      if (res.status === 401 && isObject(res.body)) throw new SourceError('auth_failed', POCKETBASE_ERROR_MESSAGES.auth_failed);
      if (res.status === 403 && isObject(res.body)) throw new SourceError('not_allowed', POCKETBASE_ERROR_MESSAGES.not_allowed);
      if (res.status !== 200 || !isObject(res.body) || !Array.isArray(res.body.items)) throw connectFailure(`http:${res.status}:collections`);
      for (const raw of res.body.items) {
        const c = readCollection(raw);
        if (!c) throw new SourceError('not_supported', POCKETBASE_ERROR_MESSAGES.not_supported);
        if (raw && typeof raw === 'object' && Array.isArray((raw as { schema?: unknown }).schema)) this.apiShape = 'legacy';
        out.push(c);
      }
      if (out.length > MAX_COLLECTIONS + 50) break;
      const totalPages = Number(res.body.totalPages);
      if (!res.body.items.length || !Number.isFinite(totalPages) || page >= totalPages) break;
    }
    this.all = out;
    return out;
  }

  /** Collections that are copied: base and auth collections that are not PocketBase's own, with a usable name. */
  private copyable(c: PbCollection): boolean {
    return !c.system && (c.type === 'base' || c.type === 'auth') && PB_NAME_RE.test(c.name);
  }

  /** Copied collections with a count and an estimated size, read once. */
  private async load(): Promise<Map<string, CollectionInfo>> {
    if (this.infos) return this.infos;
    const units = (await this.collections()).filter((c) => this.copyable(c));
    if (units.length > MAX_COLLECTIONS) {
      throw new SourceError('not_supported', `The server has more than ${MAX_COLLECTIONS} collections; a migration can copy up to ${MAX_COLLECTIONS}.`);
    }
    const infos = new Map<string, CollectionInfo>();
    for (const c of units.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      let rows: number | null = null;
      let bytes: number | null = null;
      try {
        const res = await this.read(`/api/collections/${encodeURIComponent(c.name)}/records`, { page: 1, perPage: SIZE_SAMPLE, fields: this.fieldList(c) });
        if (res.status === 200 && isObject(res.body) && Array.isArray(res.body.items)) {
          const total = Number(res.body.totalItems);
          rows = Number.isSafeInteger(total) && total >= 0 ? total : null;
          const items = res.body.items;
          const avg = items.length ? Buffer.byteLength(exactJsonText(items)) / items.length : 0;
          bytes = rows !== null ? Math.round(rows * avg) : null;
        }
      } catch (err) {
        if (!isTooLarge(err)) throw err;
      }
      infos.set(c.name, { collection: c, rows, bytes });
    }
    this.infos = infos;
    return infos;
  }

  /** The fields a copy asks for: every copied column, never a secret field. */
  private fieldList(c: PbCollection): string {
    return c.fields.filter((f) => !isSecretField(c, f) && PB_NAME_RE.test(f.name)).map((f) => f.name).join(',');
  }

  async tables(): Promise<RestTableInfo[]> {
    const infos = await this.load();
    const targets = new Map([...infos.values()].map((i) => [i.collection.id, i.collection.name]));
    return [...infos.values()].map(({ collection: c, rows, bytes }) => {
      const parsed = c.indexes.map(parsePocketbaseIndex).flatMap((p) => ('index' in p ? [p.index] : []));
      const references = c.fields
        .filter((f) => f.type === 'relation' && !(f.maxSelect !== null && f.maxSelect > 1) && f.collectionId && targets.has(f.collectionId))
        .map((f) => `public.${targets.get(f.collectionId!)}`)
        .slice(0, 200);
      return {
        schema: 'public',
        name: c.name,
        rows,
        bytes,
        indexes: parsed.length + 1,
        primaryKey: true,
        uniques: parsed.filter((ix) => ix.unique).length,
        references,
        source: c.type === 'auth' ? `${c.name} (auth)` : c.name,
      };
    });
  }

  async summary(): Promise<RestSummary> {
    const tables = await this.tables();
    const rows = tables.filter((t) => t.rows !== null);
    const bytes = tables.filter((t) => t.bytes !== null);
    return {
      version: this.apiShape === 'legacy' ? 'PocketBase (before 0.23)' : 'PocketBase 0.23 or newer',
      database: shortName(this.creds.host),
      bytes: bytes.length ? bytes.reduce((n, t) => n + t.bytes!, 0) : null,
      counts: { units: tables.length, rows: rows.length ? rows.reduce((n, t) => n + t.rows!, 0) : null },
      // A superuser can change everything: PocketBase has no read-only administrator.
      canWrite: true,
    };
  }

  async notMigrated(): Promise<NotMigratedEntry[]> {
    const all = await this.collections();
    await this.load();
    const out: NotMigratedEntry[] = [];
    const system = all.filter((c) => c.system);
    if (system.length) {
      out.push({
        kind: 'collection',
        count: system.length,
        reason: `PocketBase's own collections (${system.map((c) => c.name).slice(0, 8).join(', ')}) are not migrated: superusers, MFA and one-time password records, external auth links and auth origins.`,
      });
    }
    for (const c of all.filter((x) => !x.system && x.type === 'view').slice(0, 200)) {
      out.push({ kind: 'view', name: c.name.slice(0, 160), count: 1, reason: 'View collections are not migrated: their query is SQLite SQL. Recreate them as views in basefyio.' });
    }
    for (const c of all.filter((x) => !x.system && (x.type === 'base' || x.type === 'auth') && !PB_NAME_RE.test(x.name)).slice(0, 50)) {
      out.push({ kind: 'collection', name: c.name.slice(0, 160), count: 1, reason: 'Its name is not one this migration can read.' });
    }
    const copied = all.filter((c) => this.copyable(c));
    for (const c of copied.filter((x) => x.type === 'auth')) {
      out.push({
        kind: 'auth',
        name: c.name,
        count: 1,
        reason:
          'Its records are copied as a table (email, verified and your own fields). Passwords, token keys and the sign-in settings are not migrated, so these accounts cannot sign in to basefyio with their PocketBase passwords.',
      });
    }
    const files = copied.reduce((n, c) => n + c.fields.filter((f) => f.type === 'file').length, 0);
    if (files) {
      out.push({
        kind: 'files',
        count: files,
        reason: `${files} file field(s): the file names are copied, the files are not. Copy them from PocketBase storage (pb_data/storage or its S3 bucket) to basefyio Storage yourself.`,
      });
    }
    const rules = copied.reduce((n, c) => n + c.rules, 0);
    if (rules) {
      out.push({ kind: 'rule', count: rules, reason: 'Collection API rules (list, view, create, update, delete) are not migrated; add row-level security policies in basefyio.' });
    }
    out.push({ kind: 'feature', count: 1, reason: 'Hooks, migrations, settings (mail, file storage, OAuth2 providers), logs and backups are not migrated.' });
    return out;
  }

  warnings(): string[] {
    return this.apiShape === 'legacy'
      ? ['This PocketBase server is older than 0.23: its system fields (id, created, updated, and the auth fields) are read as that version has them.']
      : [];
  }

  /** The schema of `names`: columns, the id primary key, the indexes it can carry and the single relations' foreign keys. */
  async catalog(names: readonly string[]): Promise<RestTable[]> {
    const infos = await this.load();
    const targets = new Map<string, string>();
    for (const n of names) {
      const i = infos.get(n);
      if (i) targets.set(i.collection.id, i.collection.name);
    }
    const out: RestTable[] = [];
    for (const n of names) {
      const c = infos.get(n)?.collection;
      if (!c) continue;
      const columns: RestColumn[] = [];
      const fks: RestTable['foreignKeys'] = [];
      const notes: NonNullable<RestTable['notes']> = [];
      const warnings: string[] = [];
      for (const f of c.fields) {
        if (isSecretField(c, f) || !PB_NAME_RE.test(f.name)) continue;
        const m = mapPocketbaseField(f, targets);
        if (m.column) columns.push(m.column);
        if (m.foreignKey) fks.push(m.foreignKey);
        if (m.note) notes.push({ kind: m.note.kind, name: `${c.name}.${f.name}`, reason: m.note.reason });
        if (m.warning) warnings.push(m.warning);
      }
      const indexes: RestTable['indexes'] = [];
      for (const sql of c.indexes) {
        const p = parsePocketbaseIndex(sql);
        if ('index' in p) indexes.push(p.index);
        else notes.push({ kind: 'index', name: `${c.name}.${p.name}`, reason: p.reason });
      }
      out.push({
        name: c.name,
        source: c.name,
        columns,
        primaryKey: columns.some((col) => col.name === 'id') ? ['id'] : [],
        indexes,
        foreignKeys: fks,
        notes,
        warnings,
      });
    }
    return out;
  }

  /**
   * Pages of records of collection `name` in id order, after `after` (exclusive), only the `fields` asked for. A page
   * above the response limit is read again at half the size.
   */
  async *pages(name: string, fields: readonly string[], after = ''): AsyncIterable<Array<Record<string, unknown>>> {
    if (!PB_NAME_RE.test(name)) throw new Error('not a PocketBase collection name');
    let cursor = after;
    let perPage = Math.max(1, Math.min(PAGE_SIZE, this.opts.pageSize ?? PAGE_SIZE));
    for (;;) {
      let res: RestResponse;
      try {
        res = await this.read(`/api/collections/${encodeURIComponent(name)}/records`, {
          page: 1,
          perPage,
          skipTotal: 1,
          sort: 'id',
          fields: fields.join(','),
          ...(cursor ? { filter: `id>${pbString(cursor)}` } : {}),
        });
      } catch (err) {
        if (isTooLarge(err) && perPage > 1) {
          perPage = Math.max(1, Math.floor(perPage / 2));
          continue;
        }
        throw err;
      }
      if (res.status === 401 || res.status === 403) throw new SourceError('not_allowed', POCKETBASE_ERROR_MESSAGES.not_allowed);
      if (res.status !== 200 || !isObject(res.body) || !Array.isArray(res.body.items)) {
        throw new SourceError('unreachable', `PocketBase did not return the records of ${name} (HTTP ${res.status}).`);
      }
      const items = res.body.items.filter(isObject);
      if (items.length !== res.body.items.length) throw new SourceError('unreachable', `PocketBase returned a record of ${name} that is not an object.`);
      if (!items.length) return;
      const last = items[items.length - 1].id;
      // A server that answers the same position again, or ids out of order, would loop: stop with an error.
      if (typeof last !== 'string' || !last || Buffer.compare(Buffer.from(last), Buffer.from(cursor)) <= 0) throw new SourceError('unreachable', `PocketBase returned the records of ${name} out of id order.`);
      yield items;
      cursor = last;
      if (items.length < perPage) return;
    }
  }

  async copyTable(name: string, columns: readonly RestColumn[], target: { query: (...args: any[]) => any }, opts: RestCopyOptions): Promise<RestCopyResult> {
    const c = (await this.load()).get(name)?.collection;
    if (!c) throw new Error(`"${name}" is not a collection of the source`);
    const fields = columns.map((col) => col.source);
    if (fields.some((f) => !PB_NAME_RE.test(f) || c.fields.some((x) => x.name === f && isSecretField(c, x)))) throw new Error('not a copied field');
    return copyRecords(this.pages(name, fields), name, columns, target as any, opts);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.token = '';
  }
}

/** The PocketBase source kind (target: the project's relational database; no proposal step). */
export class PocketbaseSource {
  readonly kind = 'pocketbase' as const;
  readonly target = 'RELATIONAL' as const;
  readonly requiresProposal = false;

  constructor(private readonly opts: PocketbaseOpenOptions = {}) {}

  open(creds: PocketbaseCredentials, dial: SafeDialer): Promise<PocketbaseSession> {
    return PocketbaseSession.open(creds, dial, this.opts);
  }
}

export { SOURCE_SENT_TOO_MUCH };
