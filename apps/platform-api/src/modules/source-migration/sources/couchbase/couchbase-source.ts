import { isIP } from 'net';
import { SafeDialError, type SafeDialer } from '../../net/safe-dial';
import { connectFailure, SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import type { NotMigratedEntry } from '../../progress';
import { SourceError, type MigrationProposal, type SourceCatalog, type SourceErrorCode, type SourceSummary } from '../../source';
import { documentLimitViolation } from '../../../data-engine/document-validation';
import { findUnsafeKey } from '../../../projects/collection-key-policy';
import { resolveCollectionNames, sanitizedCollectionName } from '../firestore/firestore-naming';
import { MongoFieldStats } from '../mongodb/mongodb-values';
import { isBucketName, isKeyspaceName, type CouchbaseCredentials } from './couchbase-credentials';

/**
 * A Couchbase bucket as a migration source (plan: migration-sources; Couchbase Server 7.0 or newer, and Capella).
 *
 * Only the cluster's Query service is used, over HTTPS (port 18093), through the safe dialer's fetch: every request
 * resolves and checks the name, connects to the checked address, verifies the certificate against the name (or
 * not, by the user's explicit choice), follows no redirect and buffers at most MIGRATION_COUCHBASE_MAX_RESPONSE_BYTES.
 * No SDK runs: an SDK would dial the node addresses the cluster announces, which the dialer would not check.
 *
 * Every statement is sent with the Query service's `readonly` flag, so the server refuses anything that is not a
 * read. Identifiers are names checked against Couchbase's own rules (no backtick can appear) and values travel as
 * positional parameters. Documents are read in key order (`META().id`), a page at a time, and a document larger
 * than the document store holds is reported without its body being sent.
 */

export const COUCHBASE_ERROR_MESSAGES: Record<SourceErrorCode, string> = {
  unreachable: SOURCE_CONNECT_FAILED,
  tls_failed: SOURCE_CONNECT_FAILED,
  auth_failed: 'The cluster refused the user name or password.',
  not_supported: 'The source runs a Couchbase Server version this migration does not read; Couchbase Server 7.0 or newer is needed.',
  timeout: SOURCE_CONNECT_FAILED,
  not_allowed: 'This user cannot read the bucket. Give it the Data Reader and Query Select roles on the bucket.',
};

export const SOURCE_SENT_TOO_MUCH = 'The source sent more data than allowed.';
export const BUCKET_NOT_FOUND = 'The bucket was not found, or this user cannot see it.';

/** Collections one migration lists and copies at most. */
export const MAX_UNITS = 1000;
/** The document store holds documents up to 1024 KB; a larger one is reported, its body never sent. */
export const OVERSIZED_DOCUMENT_BYTES = 1024 * 1024;
export const DEFAULT_SAMPLE_SIZE = 100;
export const MAX_SAMPLE_SIZE = 1000;
/** Bytes of sampled documents one session reads at most. */
const SAMPLE_BYTE_BUDGET = 64 * 1024 * 1024;
/** Documents per page of a copy; halved while an answer is above the response limit. */
export const PAGE_SIZE = 200;
const ASSUMED_DOCS_PER_SECOND = 2000;

const MIB = 1024 * 1024;
export const DEFAULT_COUCHBASE_MAX_RESPONSE_BYTES = 32 * MIB;
export const DEFAULT_COUCHBASE_QUERY_TIMEOUT_MS = 130_000;

function envInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(String(raw ?? '').trim());
  return String(raw ?? '').trim() && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export interface CouchbaseLimits {
  /** The largest answer to one statement. */
  maxResponseBytes: number;
  /** One statement may go unanswered this long. */
  queryTimeoutMs: number;
}

export function couchbaseLimits(over: Partial<CouchbaseLimits> = {}, env: NodeJS.ProcessEnv = process.env): CouchbaseLimits {
  return {
    maxResponseBytes: over.maxResponseBytes ?? envInt(env.MIGRATION_COUCHBASE_MAX_RESPONSE_BYTES, DEFAULT_COUCHBASE_MAX_RESPONSE_BYTES, 4 * MIB, 1024 * MIB),
    queryTimeoutMs: over.queryTimeoutMs ?? envInt(env.MIGRATION_COUCHBASE_QUERY_TIMEOUT_MS, DEFAULT_COUCHBASE_QUERY_TIMEOUT_MS, 1000, 30 * 60_000),
  };
}

/** A statement the Query service answered with an error: its code is kept, its text only for our log. */
export class CouchbaseQueryError extends Error {
  constructor(
    readonly code: number,
    readonly serverText: string,
  ) {
    super(`Couchbase query error ${code}`);
    this.name = 'CouchbaseQueryError';
  }
}

/** Query service error codes the migration tells apart. */
export const QUERY_ERRORS = {
  /** No index can serve the scan (no primary index, and no sequential scan before 7.6). */
  noIndex: new Set([4000]),
  /** The keyspace does not exist (or this user cannot see it). */
  noKeyspace: new Set([12003, 12021]),
  /** The user lacks a privilege. */
  denied: new Set([13014, 13013, 13041]),
  /** Authentication. */
  auth: new Set([10000, 10101, 10102]),
};

const TLS_CODE = /^(?:ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH|ERR_OSSL|EPROTO)/;
const NET_CODES = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNABORTED', 'ERR_SOCKET_CONNECTION_TIMEOUT']);

function causes(err: unknown): Array<{ code?: unknown; message?: unknown }> {
  const out: Array<{ code?: unknown; message?: unknown }> = [];
  let e = err as { code?: unknown; message?: unknown; cause?: unknown } | null;
  for (let i = 0; e && i < 5; i++) {
    out.push(e);
    e = (e.cause ?? null) as typeof e;
  }
  return out;
}

/**
 * A failure as a fixed code. Before the cluster has answered once, every failure (refused address, a name that does
 * not resolve, a refused or silent port, any TLS failure) is the one connect failure, as for the other sources; a
 * refused login, a missing permission and a missing bucket are told apart.
 */
export function classifyCouchbaseError(err: unknown): SourceError {
  if (err instanceof SourceError) return err;
  if (err instanceof SafeDialError) return connectFailure(`dial:${err.code}`, err);
  if (err instanceof CouchbaseQueryError) {
    if (QUERY_ERRORS.auth.has(err.code)) return new SourceError('auth_failed', COUCHBASE_ERROR_MESSAGES.auth_failed);
    if (QUERY_ERRORS.denied.has(err.code)) return new SourceError('not_allowed', COUCHBASE_ERROR_MESSAGES.not_allowed);
    if (QUERY_ERRORS.noKeyspace.has(err.code)) return new SourceError('not_allowed', BUCKET_NOT_FOUND);
    return connectFailure(`query:${err.code}`, err);
  }
  for (const e of causes(err)) {
    const code = typeof e.code === 'string' ? e.code : '';
    const message = String(e.message ?? '');
    if (code === 'ERR_BAD_RESPONSE' && /maxContentLength/i.test(message)) {
      const out = new SourceError('unreachable', SOURCE_SENT_TOO_MUCH);
      (out as { reason?: string }).reason = 'http:too-large';
      return out;
    }
    if (TLS_CODE.test(code) || /certificate|self[- ]signed|SSL|TLS/i.test(message)) return connectFailure('tls', err);
    if (NET_CODES.has(code) || /timeout|timed out|socket hang up/i.test(message)) return connectFailure(`network:${code || 'timeout'}`, err);
  }
  return connectFailure('network', err);
}

/** Whether a failure is the answer limit (a page is then read again in smaller pages). */
export function isTooLarge(err: unknown): boolean {
  return err instanceof SourceError && err.message === SOURCE_SENT_TOO_MUCH;
}

// ── Numbers: JSON as the cluster stores it, without losing digits ──

/** Whether JSON.parse hands a reviver the source text of each value (Node 22 does). */
const PARSE_WITH_SOURCE = (() => {
  let ok = false;
  try {
    (JSON.parse as (t: string, r: (this: unknown, k: string, v: unknown, c?: { source?: string }) => unknown) => unknown)('1', (_k, v, c) => {
      ok = typeof c?.source === 'string';
      return v;
    });
  } catch {
    ok = false;
  }
  return ok;
})();

/** A number whose text a double cannot hold exactly (integers beyond 2^53, too many digits). */
function lossyNumber(value: number, source: string): boolean {
  if (!Number.isFinite(value)) return true;
  if (value === 0) return false;
  if (/^-?\d+$/.test(source)) return !Number.isSafeInteger(value) || String(value) !== source.replace(/^(-?)0+(?=\d)/, '$1');
  const digits = source.replace(/[eE].*$/, '').replace(/[-.+]/g, '').replace(/^0+/, '');
  return digits.length > 15;
}

/** JSON text as values; a number a double cannot hold exactly is kept as its text and counted. */
export function parseExactJson(text: string, stats: { bigNumbers: number }): unknown {
  if (!PARSE_WITH_SOURCE) throw new Error('This server cannot read Couchbase numbers exactly (JSON.parse without source text).');
  return (JSON.parse as (t: string, r: (this: unknown, k: string, v: unknown, c?: { source?: string }) => unknown) => unknown)(text, (_k, v, c) => {
    if (typeof v === 'number' && typeof c?.source === 'string' && lossyNumber(v, c.source)) {
      stats.bigNumbers++;
      return c.source;
    }
    return v;
  });
}

// ── The Query service client ──

interface QueryResponse {
  status?: string;
  results?: unknown[];
  errors?: Array<{ code?: number; msg?: string }>;
}

/** One cluster node's Query service, reached through the dialer's fetch. */
export class CouchbaseQueryClient {
  private readonly auth: string;

  constructor(
    readonly host: string,
    private readonly port: number,
    username: string,
    password: string,
    private readonly fetchFn: typeof fetch,
    private readonly limits: CouchbaseLimits,
  ) {
    this.auth = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
  }

  private get url(): string {
    const host = this.host.includes(':') ? `[${this.host}]` : this.host;
    return `https://${host}:${this.port}/query/service`;
  }

  /** Run one read-only statement; `stats` counts numbers kept as text. */
  async query<T = Record<string, unknown>>(statement: string, args: unknown[] = [], stats: { bigNumbers: number } = { bigNumbers: 0 }): Promise<T[]> {
    const seconds = Math.max(1, Math.floor(this.limits.queryTimeoutMs / 1000) - 5);
    const res = await this.fetchFn(this.url, {
      method: 'POST',
      headers: { authorization: this.auth, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        statement,
        ...(args.length ? { args } : {}),
        // The server refuses anything but a read.
        readonly: true,
        timeout: `${seconds}s`,
        scan_consistency: 'not_bounded',
        pretty: false,
        client_context_id: 'basefyio-migration',
      }),
    });
    if (res.status === 401) throw new CouchbaseQueryError(10000, 'HTTP 401');
    if (res.status === 403) throw new CouchbaseQueryError(13014, 'HTTP 403');
    const text = await res.text();
    let body: QueryResponse;
    try {
      body = parseExactJson(text, stats) as QueryResponse;
    } catch {
      throw connectFailure(`http:${res.status}:not-json`);
    }
    if (!body || typeof body !== 'object') throw connectFailure(`http:${res.status}:not-json`);
    const first = Array.isArray(body.errors) ? body.errors[0] : undefined;
    if (body.status !== 'success' || first) {
      const code = Number(first?.code);
      throw new CouchbaseQueryError(Number.isInteger(code) ? code : -1, String(first?.msg ?? body.status ?? `HTTP ${res.status}`).slice(0, 500));
    }
    return Array.isArray(body.results) ? (body.results as T[]) : [];
  }
}

// ── Names ──

/** A collection of the bucket, as the migration names it: "scope.collection". */
export function unitName(scope: string, collection: string): string {
  return `${scope}.${collection}`;
}

export function isCouchbaseUnit(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 503) return false;
  const i = v.indexOf('.');
  if (i < 0) return false;
  const scope = v.slice(0, i);
  const collection = v.slice(i + 1);
  return isKeyspaceName(scope) && isKeyspaceName(collection) && scope !== '_system';
}

function splitUnit(unit: string): { scope: string; collection: string } {
  const i = unit.indexOf('.');
  return { scope: unit.slice(0, i), collection: unit.slice(i + 1) };
}

/** The keyspace of a unit as a statement names it (every part checked, so no backtick can appear). */
export function keyspace(bucket: string, unit: string): string {
  if (!isBucketName(bucket) || !isCouchbaseUnit(unit)) throw new Error('not a Couchbase keyspace name');
  const { scope, collection } = splitUnit(unit);
  return `\`${bucket}\`.\`${scope}\`.\`${collection}\``;
}

/**
 * basefyio collection names (documented in the API reference): the default collection takes the bucket's name, a
 * collection of the default scope keeps its own, any other is "scope_collection"; characters a collection name may
 * not hold become "_", and names that meet get "_2", "_3", ... in sorted order.
 */
export function couchbaseCollectionNames(bucket: string, units: readonly string[]): Map<string, string> {
  const sorted = [...new Set(units)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return resolveCollectionNames(sorted, (unit) => {
    const { scope, collection } = splitUnit(unit);
    const parts = scope === '_default' ? [collection === '_default' ? bucket : collection] : [scope, collection];
    return sanitizedCollectionName(parts, unit);
  });
}

// ── The session ──

export interface CouchbaseOpenOptions {
  limits?: Partial<CouchbaseLimits>;
  /** Test seam: the fetch to use instead of the dialer's (a fake cluster). Production never sets it. */
  fetch?: typeof fetch;
  sampleBudgetBytes?: number;
}

export interface CouchbaseVersion {
  label: string;
  major: number;
  minor: number;
}

export function parseCouchbaseVersion(raw: string): CouchbaseVersion {
  const m = /^(\d+)\.(\d+)/.exec(raw.trim());
  const major = m ? Number(m[1]) : NaN;
  const minor = m ? Number(m[2]) : NaN;
  return { label: `Couchbase Server ${/^\d+\.\d+(?:\.\d+)?/.exec(raw.trim())?.[0] ?? 'unknown'}`, major, minor };
}

export interface CouchbaseDocument {
  id: string;
  /** Present when the document is JSON and no larger than OVERSIZED_DOCUMENT_BYTES. */
  doc?: Record<string, unknown>;
  size: number;
  /** Why the body is absent. */
  skip?: 'binary' | 'oversized' | 'not-object';
}

export interface CouchbasePage {
  documents: CouchbaseDocument[];
  /** The last key of the page: the next page starts after it. */
  cursor: string;
  bigNumbers: number;
}

interface UnitSample {
  sampled: number;
  bytes: number;
  stats: MongoFieldStats | null;
  fields?: ReturnType<MongoFieldStats['result']>;
  limits: number;
  keys: number;
  oversized: number;
  binary: number;
  bigNumbers: number;
  budgetSkipped?: boolean;
}

/** The unit cannot be scanned: no primary index, on a server without sequential scans. */
export const NEEDS_PRIMARY_INDEX = (ks: string) =>
  `It cannot be read without an index: create one with CREATE PRIMARY INDEX ON ${ks}, or use Couchbase Server 7.6 or newer.`;

export interface CouchbaseUnitInfo {
  name: string;
  estimatedRows: number | null;
  estimatedBytes: number | null;
  /** False when the collection cannot be scanned (see NEEDS_PRIMARY_INDEX). */
  readable: boolean;
}

/** Roles that let a user change data or definitions in a bucket. */
const WRITE_ROLES = new Set([
  'admin', 'cluster_admin', 'bucket_admin', 'bucket_full_access', 'scope_admin', 'data_writer', 'data_backup',
  'query_insert', 'query_update', 'query_delete', 'query_manage_index', 'query_manage_functions', 'mobile_sync_gateway',
]);

export class CouchbaseSession {
  private client: CouchbaseQueryClient | null = null;
  private version: CouchbaseVersion | null = null;
  private units: CouchbaseUnitInfo[] | null = null;
  private readonly samples = new Map<string, UnitSample>();
  private sampledBytes = 0;
  private readonly limits: CouchbaseLimits;
  private readonly sampleBudget: number;

  private constructor(
    private readonly creds: CouchbaseCredentials,
    private readonly fetchFn: typeof fetch,
    private readonly dial: SafeDialer,
    opts: CouchbaseOpenOptions,
  ) {
    this.limits = couchbaseLimits(opts.limits);
    this.sampleBudget = opts.sampleBudgetBytes ?? SAMPLE_BYTE_BUDGET;
  }

  static async open(creds: CouchbaseCredentials, dial: SafeDialer, opts: CouchbaseOpenOptions = {}): Promise<CouchbaseSession> {
    const limits = couchbaseLimits(opts.limits);
    const fetchFn = opts.fetch ?? dial.fetch({ maxResponseBytes: limits.maxResponseBytes, timeoutMs: limits.queryTimeoutMs, tls: creds.tls });
    const session = new CouchbaseSession(creds, fetchFn, dial, opts);
    await session.connect();
    return session;
  }

  secrets(): string[] {
    return [this.creds.password];
  }

  get serverVersion(): CouchbaseVersion | null {
    return this.version;
  }

  /** The nodes to try: the hosts given, or the records of a single name's `_couchbases._tcp` SRV entry (Capella). */
  private async candidates(): Promise<string[]> {
    if (this.creds.hosts.length !== 1) return this.creds.hosts;
    const records = this.dial.recordDns();
    if (!records) return this.creds.hosts;
    try {
      const seed = this.creds.hosts[0];
      if (isIP(seed)) return this.creds.hosts;
      // As for mongodb+srv: every target must lie inside the seed's own domain (the name without its first label).
      const domain = seed.split('.').slice(1).join('.');
      if (domain.split('.').length < 2) return this.creds.hosts;
      const srv = await records.resolveSrv(`_couchbases._tcp.${seed}`);
      const names = srv
        .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
        .map((r) => String(r.name).toLowerCase().replace(/\.$/, ''))
        .filter((n) => n && n.length <= 253 && n.endsWith(`.${domain}`));
      return names.length ? [...new Set(names)].slice(0, 8) : this.creds.hosts;
    } catch {
      return this.creds.hosts;
    }
  }

  /**
   * The first node whose Query service answers. A refused login or permission ends the search at once (every node
   * would say the same); any other failure tries the next node, and none answering is the one connect failure.
   */
  private async connect(): Promise<void> {
    let last: unknown = null;
    for (const host of await this.candidates()) {
      const client = new CouchbaseQueryClient(host, this.creds.port, this.creds.username, this.creds.password, this.fetchFn, this.limits);
      try {
        const [v] = await client.query<unknown>('SELECT RAW DS_VERSION()');
        this.version = parseCouchbaseVersion(String(v ?? ''));
        this.client = client;
        break;
      } catch (err) {
        const e = classifyCouchbaseError(err);
        if (e.code === 'auth_failed' || e.code === 'not_allowed' || e.message === SOURCE_SENT_TOO_MUCH) throw e;
        last = err;
      }
    }
    if (!this.client) throw classifyCouchbaseError(last ?? new Error('no host'));
    if (!(this.version!.major >= 7)) throw new SourceError('not_supported', COUCHBASE_ERROR_MESSAGES.not_supported);
  }

  private live(): CouchbaseQueryClient {
    if (!this.client) throw new SourceError('unreachable', SOURCE_CONNECT_FAILED);
    return this.client;
  }

  private async run<T = Record<string, unknown>>(statement: string, args: unknown[] = [], stats?: { bigNumbers: number }): Promise<T[]> {
    try {
      return await this.live().query<T>(statement, args, stats);
    } catch (err) {
      if (err instanceof CouchbaseQueryError) throw err;
      throw classifyCouchbaseError(err);
    }
  }

  /**
   * The buckets this login can see (a validate without a bucket), by name, at most `limit` and one more to tell that
   * there are more. One read-only statement on the Query service's catalogue (`system:buckets`, Couchbase Server 7.0
   * and newer; it lists only buckets the user holds a role on). Sizes are not reported by the Query service.
   */
  async buckets(limit: number): Promise<Array<{ name: string }>> {
    const rows = await this.run<unknown>('SELECT RAW b.name FROM system:buckets AS b ORDER BY b.name LIMIT $1', [Math.max(1, Math.floor(limit)) + 1]).catch((err) => {
      throw classifyCouchbaseError(err);
    });
    return rows.filter(isBucketName).map((name) => ({ name }));
  }

  /** The collections of the bucket this user can see, with counts, and whether each can be scanned. */
  async collections(): Promise<CouchbaseUnitInfo[]> {
    if (this.units) return this.units;
    const bucket = this.creds.bucket;
    const rows = await this.run<{ b?: unknown; s?: unknown; n?: unknown }>(
      'SELECT k.`bucket` AS b, k.`scope` AS s, k.name AS n FROM system:keyspaces AS k WHERE k.`bucket` = $1 OR (k.name = $1 AND k.`bucket` IS MISSING) LIMIT $2',
      [bucket, MAX_UNITS + 2],
    ).catch((err) => {
      throw classifyCouchbaseError(err);
    });
    const names = new Set<string>();
    for (const r of rows) {
      // A bucket-level entry is its default collection.
      const scope = r.b === undefined ? '_default' : String(r.s ?? '');
      const name = r.b === undefined ? '_default' : String(r.n ?? '');
      if (scope === '_system' || !isKeyspaceName(scope) || !isKeyspaceName(name)) continue;
      names.add(unitName(scope, name));
    }
    if (!names.size) throw new SourceError('not_allowed', BUCKET_NOT_FOUND);
    if (names.size > MAX_UNITS) {
      throw new SourceError('not_supported', `The bucket has more than ${MAX_UNITS} collections; a migration can copy up to ${MAX_UNITS}.`);
    }
    const out: CouchbaseUnitInfo[] = [];
    for (const unit of [...names].sort()) {
      const ks = keyspace(bucket, unit);
      const [count] = await this.run<unknown>(`SELECT RAW COUNT(*) FROM ${ks}`).catch(() => [null]);
      let readable = true;
      let avg: number | null = null;
      try {
        const sizes = await this.run<{ z?: unknown }>(`SELECT ENCODED_SIZE(c) AS z FROM ${ks} AS c WHERE META(c).id > $1 ORDER BY META(c).id LIMIT 20`, ['']);
        const known = sizes.map((s) => Number(s.z)).filter((z) => Number.isFinite(z) && z >= 0);
        avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
      } catch (err) {
        if (err instanceof CouchbaseQueryError && QUERY_ERRORS.noIndex.has(err.code)) readable = false;
        else throw classifyCouchbaseError(err);
      }
      const rows = typeof count === 'number' && Number.isFinite(count) && count >= 0 ? count : null;
      out.push({ name: unit, estimatedRows: rows, estimatedBytes: rows !== null && avg !== null ? Math.round(rows * avg) : null, readable });
    }
    this.units = out;
    return out;
  }

  /** What a login may change (a warning only): its roles, read from system:my_user_info. Unknown reads as true. */
  private async canWrite(): Promise<boolean> {
    try {
      const [me] = await this.run<{ roles?: Array<{ role?: unknown; bucket_name?: unknown }> }>('SELECT RAW u FROM system:my_user_info AS u');
      const roles = Array.isArray(me?.roles) ? me!.roles! : null;
      if (!roles) return true;
      return roles.some((r) => WRITE_ROLES.has(String(r.role)) && (r.bucket_name === undefined || r.bucket_name === '*' || r.bucket_name === this.creds.bucket));
    } catch {
      return true;
    }
  }

  async summary(): Promise<SourceSummary & { bucket: string; canWrite: boolean }> {
    const units = await this.collections();
    const rows = units.filter((u) => u.estimatedRows !== null);
    const bytes = units.filter((u) => u.estimatedBytes !== null);
    return {
      version: this.version!.label,
      bucket: this.creds.bucket,
      bytes: bytes.length ? bytes.reduce((n, u) => n + u.estimatedBytes!, 0) : null,
      counts: { units: units.length, rows: rows.length ? rows.reduce((n, u) => n + u.estimatedRows!, 0) : null },
      canWrite: await this.canWrite(),
    };
  }

  /** The readable collections as units, and what will not come across. */
  async introspect(): Promise<SourceCatalog> {
    const units = await this.collections();
    const notMigrated: NotMigratedEntry[] = [];
    for (const u of units.filter((x) => !x.readable)) {
      notMigrated.push({ kind: 'collection', name: u.name, count: 1, reason: NEEDS_PRIMARY_INDEX(keyspace(this.creds.bucket, u.name)) });
    }
    try {
      const [n] = await this.run<unknown>('SELECT RAW COUNT(*) FROM system:indexes AS i WHERE i.bucket_id = $1 OR i.keyspace_id = $1', [this.creds.bucket]);
      if (typeof n === 'number' && n > 0) {
        notMigrated.push({ kind: 'index', count: n, reason: 'Couchbase indexes are not migrated; add collection field indexes in basefyio for the queries you run.' });
      }
    } catch {
      /* the index list is a courtesy */
    }
    for (const [kind, sql, reason] of [
      ['function', 'SELECT RAW COUNT(*) FROM system:functions AS f', 'SQL++ user-defined functions are not migrated.'],
    ] as const) {
      try {
        const [n] = await this.run<unknown>(sql);
        if (typeof n === 'number' && n > 0) notMigrated.push({ kind, count: n, reason });
      } catch {
        /* not visible to this user */
      }
    }
    notMigrated.push({ kind: 'feature', count: 1, reason: 'Eventing functions, Search and Analytics definitions, XDCR and document expiry (TTL) are not migrated.' });
    return {
      units: units.filter((u) => u.readable).map((u) => ({ name: u.name, namespace: this.creds.bucket, kind: 'collection', estimatedRows: u.estimatedRows, estimatedBytes: u.estimatedBytes })),
      notMigrated,
    };
  }

  /**
   * One page of a collection in key order, after `after` (exclusive). A document larger than the document store
   * holds comes without its body; a document that is not JSON (binary) is reported.
   */
  async page(unit: string, after: string, limit = PAGE_SIZE): Promise<CouchbasePage> {
    const ks = keyspace(this.creds.bucket, unit);
    const stats = { bigNumbers: 0 };
    const rows = await this.run<{ id?: unknown; t?: unknown; z?: unknown; d?: unknown }>(
      `SELECT META(c).id AS id, META(c).type AS t, ENCODED_SIZE(c) AS z, CASE WHEN META(c).type = "json" AND ENCODED_SIZE(c) <= $2 THEN c ELSE NULL END AS d FROM ${ks} AS c WHERE META(c).id > $1 ORDER BY META(c).id LIMIT $3`,
      [after, OVERSIZED_DOCUMENT_BYTES, Math.max(1, Math.min(PAGE_SIZE, Math.floor(limit)))],
      stats,
    );
    const documents: CouchbaseDocument[] = [];
    let cursor = after;
    // The server's key order is followed as it comes (its collation is by bytes, not JavaScript's).
    for (const r of rows) {
      const id = typeof r.id === 'string' ? r.id : null;
      if (id === null) continue;
      cursor = id;
      const size = Number(r.z);
      const s = Number.isFinite(size) && size >= 0 ? size : 0;
      if (r.t !== 'json') documents.push({ id, size: s, skip: 'binary' });
      else if (s > OVERSIZED_DOCUMENT_BYTES) documents.push({ id, size: s, skip: 'oversized' });
      else if (!r.d || typeof r.d !== 'object' || Array.isArray(r.d)) documents.push({ id, size: s, skip: 'not-object' });
      else documents.push({ id, size: s, doc: r.d as Record<string, unknown> });
    }
    return { documents, cursor, bigNumbers: stats.bigNumbers };
  }

  /** Every page of a collection after `after`, halving the page while an answer is above the response limit. */
  async *pages(unit: string, after = ''): AsyncIterable<CouchbasePage> {
    let cursor = after;
    let limit = PAGE_SIZE;
    for (;;) {
      let page: CouchbasePage;
      try {
        page = await this.page(unit, cursor, limit);
      } catch (err) {
        if (isTooLarge(err) && limit > 1) {
          limit = Math.max(1, Math.floor(limit / 2));
          continue;
        }
        throw err;
      }
      // An empty page ends the collection; so does a server that answers the same position again.
      if (!page.documents.length || page.cursor === cursor) return;
      yield page;
      cursor = page.cursor;
      if (page.documents.length < limit) return;
    }
  }

  private async sample(unit: string, sampleSize: number): Promise<UnitSample> {
    const s: UnitSample = { sampled: 0, bytes: 0, stats: new MongoFieldStats(), limits: 0, keys: 0, oversized: 0, binary: 0, bigNumbers: 0 };
    if (this.sampledBytes >= this.sampleBudget) {
      s.budgetSkipped = true;
      return s;
    }
    let cursor = '';
    while (s.sampled < sampleSize && this.sampledBytes < this.sampleBudget) {
      const page = await this.page(unit, cursor, Math.min(PAGE_SIZE, sampleSize - s.sampled)).catch((err) => {
        if (isTooLarge(err)) return null;
        throw err;
      });
      if (!page || !page.documents.length) break;
      s.bigNumbers += page.bigNumbers;
      for (const d of page.documents) {
        s.sampled++;
        s.bytes += d.size;
        this.sampledBytes += d.doc ? d.size : 0;
        if (d.skip === 'oversized') s.oversized++;
        else if (d.skip) s.binary++;
        else if (d.doc) {
          s.stats!.add(d.doc);
          if (documentLimitViolation(d.doc)) s.limits++;
          else if (findUnsafeKey(d.doc) !== null) s.keys++;
        }
      }
      cursor = page.cursor;
      if (page.documents.length < Math.min(PAGE_SIZE, sampleSize)) break;
    }
    return s;
  }

  /** The mapping the user reviews: one basefyio collection per Couchbase collection, the fields of a sample. */
  async propose(opts: { sampleSize?: number } = {}): Promise<MigrationProposal> {
    const sampleSize = Math.min(MAX_SAMPLE_SIZE, Math.max(1, Math.floor(opts.sampleSize ?? DEFAULT_SAMPLE_SIZE)));
    const catalog = await this.introspect();
    const names = couchbaseCollectionNames(this.creds.bucket, catalog.units.map((u) => u.name));
    const notMigrated: NotMigratedEntry[] = catalog.notMigrated.map((e) => ({ ...e }));
    const sampled: Record<string, number> = {};
    let rows = 0;
    let rowsKnown = false;
    let bytes = 0;
    let bytesKnown = false;
    let skippedForBudget = 0;
    const mapped = [];
    for (const u of catalog.units) {
      let sample = this.samples.get(u.name);
      if (!sample) {
        sample = await this.sample(u.name, sampleSize);
        this.samples.set(u.name, sample);
      }
      if (sample.budgetSkipped) skippedForBudget++;
      sampled[u.name] = sample.sampled;
      if (u.estimatedRows !== null) {
        rows += u.estimatedRows;
        rowsKnown = true;
      }
      if (u.estimatedBytes !== null) {
        bytes += u.estimatedBytes;
        bytesKnown = true;
      }
      const target = names.get(u.name)!;
      const of = `of ${sample.sampled} sampled`;
      const tooBig = sample.limits + sample.oversized;
      if (tooBig) notMigrated.push({ kind: 'document', name: target, count: tooBig, reason: `${tooBig} ${of} documents in ${u.name} break the document size (1024 KB), nesting (8) or array (1000) limits and would be skipped.` });
      if (sample.keys) notMigrated.push({ kind: 'document', name: target, count: sample.keys, reason: `${sample.keys} ${of} documents in ${u.name} have field names with "." or a leading "$" and would be skipped.` });
      if (sample.binary) notMigrated.push({ kind: 'document', name: target, count: sample.binary, reason: `${sample.binary} ${of} documents in ${u.name} are not JSON objects (binary or a bare value) and would be skipped.` });
      if (sample.bigNumbers) notMigrated.push({ kind: 'value', name: target, count: sample.bigNumbers, reason: `Numbers in ${u.name} that JSON cannot hold exactly (integers beyond 2^53, more than 15 digits) are kept as text.` });
      if (sample.stats) {
        sample.fields = sample.stats.result();
        sample.stats = null;
      }
      mapped.push({ source: u.name, as: 'collection' as const, target, fields: sample.fields ?? [] });
    }
    const notes = [
      'Each document keeps its key: it is written as the document field _id, so db.<collection>.findOne({ _id: "<key>" }) finds it.',
      'Documents come across as JSON, as they are stored; numbers that JSON cannot hold exactly are kept as text.',
      'Collections in basefyio allow only the service role until you add access policies (row-level security).',
      'The migration only reads, with the Query service read-only flag. A user with the Data Reader and Query Select roles on the bucket is enough.',
    ];
    if (skippedForBudget) {
      notes.unshift(
        `Field samples stop after ${Math.round(this.sampleBudget / MIB)} MB of documents; ${skippedForBudget} collection(s) are listed without their fields. They are still migrated in full.`,
      );
    }
    return {
      version: 1,
      source: 'couchbase',
      target: 'NOSQL',
      sampled,
      units: mapped,
      notMigrated,
      estimate: {
        rows: rowsKnown ? rows : null,
        bytes: bytesKnown ? bytes : null,
        seconds: rowsKnown ? Math.ceil(rows / ASSUMED_DOCS_PER_SECOND) + catalog.units.length : null,
      },
      createdAt: new Date().toISOString(),
      notes,
    };
  }

  async close(): Promise<void> {
    this.client = null;
  }
}

/** The Couchbase source kind (target: the project's document collections; a proposal is approved first). */
export class CouchbaseSource {
  readonly kind = 'couchbase' as const;
  readonly target = 'NOSQL' as const;
  readonly requiresProposal = true;

  constructor(private readonly opts: CouchbaseOpenOptions = {}) {}

  open(creds: CouchbaseCredentials, dial: SafeDialer): Promise<CouchbaseSession> {
    return CouchbaseSession.open(creds, dial, this.opts);
  }
}
