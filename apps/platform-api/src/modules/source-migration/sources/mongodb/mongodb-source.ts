import { promises as dnsPromises } from 'dns';
import * as os from 'os';
import { BSON, MongoClient, MongoServerError, type Db, type Document, type MongoClientOptions } from 'mongodb';
import { SafeDialError, type RecordDns, type SafeDialer } from '../../net/safe-dial';
import { connectFailure, SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import type { NotMigratedEntry } from '../../progress';
import {
  SourceError,
  type Batch,
  type Cursor,
  type MigrationProposal,
  type MigrationSource,
  type ProposeOptions,
  type ProposedField,
  type SourceCatalog,
  type SourceCount,
  type SourceErrorCode,
  type SourceSession,
  type SourceSummary,
  type SourceUnit,
} from '../../source';
import { documentLimitViolation } from '../../../data-engine/document-validation';
import { findUnsafeKey } from '../../../projects/collection-key-policy';
import {
  effectiveAuthSource,
  MAX_MONGO_SEEDS,
  type MongoCredentials,
  type MongoHost,
} from './mongodb-credentials';
import { mergeNotMigrated, planIndexes, type IndexPlan, type MongoIndexSpec } from './mongodb-indexes';
import { isMongoCollectionName, mongoCollectionNames } from './mongodb-naming';
import {
  idBracket,
  idFromKey,
  idKey,
  laterBracketCodes,
  MongoFieldStats,
  mongoDocumentToJson,
  type MongoMappingIssue,
} from './mongodb-values';

/**
 * A MongoDB database as a migration source (plan: migration-sources, section 2(b)).
 *
 * How connections stay inside the safe dialer. The driver discovers a replica set from what its members announce
 * and connects to every host they name; a name passes through a `lookup` hook, but an address literal (a member
 * announced as "10.0.0.5:27017") would be dialled with no lookup at all. So the driver is never given discovery:
 *  - the seed list is ours: a `mongodb://` string's hosts, or for `mongodb+srv://` the SRV and TXT records we
 *    resolve ourselves (every target must lie inside the cluster's domain);
 *  - every seed is checked with the dialer (public address, deny list, allowed port) before any client exists;
 *  - each client is opened with `directConnection: true` to ONE checked seed: the driver's topology is "Single",
 *    so it never adds or dials the members a server announces;
 *  - the client's `lookup` is the dialer's, so every socket it opens (the monitor's, the pool's, every reconnect)
 *    resolves the seed name again and connects to the address that passed the check (DNS rebinding refused);
 *  - TLS is required and verified against the seed name (the dialer's TLS options); "trust this certificate" is
 *    the only opt-out. Compression, proxies, file options and sign-in methods other than SCRAM never reach the
 *    driver (mongodb-credentials.ts).
 * Seeds are tried in order until one answers as a data-bearing member (a primary, a secondary, or a mongos);
 * reads go to that member with read preference primaryPreferred, which a direct connection needs to read from a
 * secondary. Only read commands are sent (MongoReader.command refuses anything else).
 */

/**
 * Fixed texts the user sees for each failure; never server text (plan, section 3, Credentials). Every failure
 * before sign-in has one text and one code (net/connect-failure.ts).
 */
export const MONGO_ERROR_MESSAGES: Record<SourceErrorCode, string> = {
  unreachable: SOURCE_CONNECT_FAILED,
  tls_failed: SOURCE_CONNECT_FAILED,
  auth_failed: 'The server refused the user name or password, or the user may not read this database.',
  not_supported: 'This server or connection string is not supported.',
  timeout: SOURCE_CONNECT_FAILED,
  not_allowed: SOURCE_CONNECT_FAILED,
};

/** What a session reads at most per page while copying. */
export const PAGE_DOCUMENTS = 500;
export const PAGE_BYTES = 32 * 1024 * 1024;
/** A document this large (BSON) cannot fit the document store's 1024 KB once written as JSON; it is not mapped. */
export const OVERSIZED_BSON_BYTES = 4 * 1024 * 1024;
/** Proposal sampling bounds. */
export const DEFAULT_SAMPLE_SIZE = 20;
export const MAX_SAMPLE_SIZE = 50;
/** Bytes of sampled documents one validation reads in all (only shapes and counts are kept). */
export const SAMPLE_BYTE_BUDGET = 16 * 1024 * 1024;
/** Most collections one migration lists. */
export const MAX_UNITS = 500;
/**
 * Namespaces of any kind (collections, views, system and skipped ones) the listing reads at most; one more is
 * read to tell a database that has more. Only migratable collections count toward MAX_UNITS.
 */
export const MAX_LISTED_NAMESPACES = 2000;
/** Indexes one collection may have: MongoDB's own limit. A listing with more is not read further. */
export const MAX_LISTED_INDEXES = 64;
/** Database users counted for the report at most (they are only reported, never copied). */
export const MAX_REPORTED_USERS = 100;
export const TOO_MANY_COLLECTIONS = `This database has more than ${MAX_UNITS} collections. A migration reads at most ${MAX_UNITS}; move the collections to migrate into a database of their own, or ask us.`;
export const TOO_MANY_INDEXES = `The collection lists more than ${MAX_LISTED_INDEXES} indexes, more than MongoDB allows, so its indexes were not read.`;
/** Seeds tried before giving up. */
const MAX_SEEDS_TRIED = 7;
/** Documents per second assumed for the time estimate (shown as an estimate). */
const ASSUMED_DOCS_PER_SECOND = 1_000;

/** The commands a session may send: all read only. */
const READ_COMMANDS = new Set(['hello', 'buildInfo', 'dbStats', 'collStats', 'connectionStatus', 'usersInfo', 'ping']);

export interface FindOptions {
  limit: number;
  maxBytes: number;
}

/** `_id` type brackets (mongodb-values.ts, ID_BRACKETS) that need their own paging. */
const SINGLETON_BRACKETS = new Set([0, 1, 11]);

/** The narrow, read-only view of a database a session uses (a driver-backed one, or a fake in unit specs). */
export interface MongoReader {
  /** A read-only command from READ_COMMANDS, on the source database (or admin for hello/buildInfo). */
  command(cmd: Record<string, unknown>): Promise<Document>;
  listCollections(): Promise<Array<{ name: string; type?: string; options?: Document }>>;
  listIndexes(collection: string): Promise<MongoIndexSpec[]>;
  estimatedCount(collection: string): Promise<number>;
  /** Documents matching `filter`, sorted by `_id`, at most `limit` and about `maxBytes` (at least one), with sizes. */
  find(collection: string, filter: Document, opts: FindOptions): Promise<Array<{ doc: Document; size: number }>>;
  /**
   * The databases this login may see (`listDatabases` on admin with `authorizedDatabases`), at most
   * MAX_RAW_LISTED_DATABASES + 1 of them: names and sizes on disk only.
   */
  listDatabases(): Promise<ListedMongoDatabase[]>;
  close(): Promise<void>;
}

/** One entry of a database listing as the reader passes it on: plain values only. */
export interface ListedMongoDatabase {
  name: string;
  sizeOnDisk: number | null;
}

/** Entries of a `listDatabases` reply read at most (one more tells a server that has more). */
export const MAX_RAW_LISTED_DATABASES = 1000;

/** A `listDatabases` reply as plain entries: names that are strings, sizes that are finite and not negative. */
export function listedDatabasesFrom(reply: Document | null | undefined): ListedMongoDatabase[] {
  const list: unknown[] = Array.isArray(reply?.databases) ? reply!.databases : [];
  const out: ListedMongoDatabase[] = [];
  for (const d of list.slice(0, MAX_RAW_LISTED_DATABASES + 1)) {
    const name = (d as { name?: unknown } | null)?.name;
    if (typeof name !== 'string') continue;
    const raw = (d as { sizeOnDisk?: unknown }).sizeOnDisk;
    const n = raw === null || raw === undefined ? NaN : Number(typeof raw === 'object' ? String(raw) : raw);
    out.push({ name, sizeOnDisk: Number.isFinite(n) && n >= 0 ? n : null });
  }
  return out;
}

/** Databases a migration never copies; left out of the listing. */
export const SYSTEM_DATABASE_NAMES: ReadonlySet<string> = new Set(['admin', 'local', 'config']);

/** The listing command: read only, on admin, only the databases this login may see. */
export const LIST_DATABASES_CMD = { listDatabases: 1, nameOnly: false, authorizedDatabases: true } as const;
/** The same without sizes, for a server or login that refuses the sizes. */
export const LIST_DATABASE_NAMES_CMD = { listDatabases: 1, nameOnly: true, authorizedDatabases: true } as const;

/**
 * At most `max` items of a cursor, read `batchSize` at a time; the cursor is closed early when there are more.
 * A listing the server makes as long as it likes never grows past `max` here.
 */
export async function drainCapped<T>(cursor: AsyncIterable<T> & { close(): Promise<void> }, max: number): Promise<T[]> {
  const out: T[] = [];
  try {
    for await (const item of cursor) {
      out.push(item);
      if (out.length >= max) break;
    }
  } finally {
    await cursor.close().catch(() => undefined);
  }
  return out;
}

export class DriverReader implements MongoReader {
  constructor(
    private readonly client: MongoClient,
    private readonly db: Db,
  ) {}

  async command(cmd: Record<string, unknown>): Promise<Document> {
    const name = Object.keys(cmd)[0];
    if (!READ_COMMANDS.has(name)) throw new Error(`The command ${name} is not a read command`);
    return this.db.command(cmd, { readPreference: 'primaryPreferred' });
  }

  async listCollections() {
    const cursor = this.db.listCollections({}, { nameOnly: false, authorizedCollections: true, batchSize: 100 });
    return (await drainCapped(cursor, MAX_LISTED_NAMESPACES + 1)) as Array<{ name: string; type?: string; options?: Document }>;
  }

  async listIndexes(collection: string): Promise<MongoIndexSpec[]> {
    const cursor = this.db.collection(collection).listIndexes({ batchSize: MAX_LISTED_INDEXES + 1 });
    return (await drainCapped(cursor, MAX_LISTED_INDEXES + 1)) as MongoIndexSpec[];
  }

  async estimatedCount(collection: string): Promise<number> {
    return this.db.collection(collection).estimatedDocumentCount({ maxTimeMS: 30_000 });
  }

  async find(collection: string, filter: Document, opts: FindOptions) {
    const cursor = this.db.collection(collection).find(filter, {
      sort: { _id: 1 },
      limit: opts.limit,
      batchSize: Math.min(opts.limit, 1000),
      maxTimeMS: 120_000,
    });
    const out: Array<{ doc: Document; size: number }> = [];
    let bytes = 0;
    try {
      for await (const doc of cursor) {
        const size = BSON.calculateObjectSize(doc);
        out.push({ doc, size });
        bytes += size;
        if (bytes >= opts.maxBytes) break;
      }
    } finally {
      await cursor.close().catch(() => undefined);
    }
    return out;
  }

  async listDatabases(): Promise<ListedMongoDatabase[]> {
    const admin = this.client.db('admin');
    let reply: Document;
    try {
      reply = await admin.command({ ...LIST_DATABASES_CMD }, { readPreference: 'primaryPreferred' });
    } catch (err) {
      // The server answered with a refusal (an old server, a restricted login): the names alone. A lost
      // connection fails as it is.
      if (!(err instanceof MongoServerError)) throw err;
      reply = await admin.command({ ...LIST_DATABASE_NAMES_CMD }, { readPreference: 'primaryPreferred' });
    }
    return listedDatabasesFrom(reply);
  }

  async close(): Promise<void> {
    await this.client.close(true);
  }
}

// ── Errors ─────────────────────────────────────────────────────────────────────

const TLS_CODE = /^(?:ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH)/;

/** The error and what it wraps: `cause`, a server selection error's reason and the errors its servers recorded. */
function causes(err: unknown, depth = 0, out: unknown[] = []): unknown[] {
  if (!err || depth > 5 || out.includes(err)) return out;
  out.push(err);
  const e = err as { cause?: unknown; reason?: { error?: unknown; servers?: Map<string, { error?: unknown }> } };
  causes(e.cause, depth + 1, out);
  if (e.reason) {
    causes(e.reason.error, depth + 1, out);
    if (e.reason.servers instanceof Map) for (const s of e.reason.servers.values()) causes(s?.error, depth + 1, out);
  }
  return out;
}

/**
 * A driver or dialer error as a fixed code. Everything before sign-in (an address we refuse, a name that does not
 * resolve, refused, reset or timed out, any TLS failure) is the one connect failure, so the answers cannot be used
 * to map which hosts and ports exist (plan, section 3, Abuse cases); the reason is kept for our log.
 */
export function classifyMongoError(err: unknown): SourceError {
  const all = causes(err);
  for (const e of all) if (e instanceof SourceError) return e;
  const dial = all.find((e): e is SafeDialError => e instanceof SafeDialError);
  if (dial) return connectFailure(`dial:${dial.code}`, dial);
  for (const e of all) {
    const x = e as { code?: unknown; codeName?: unknown; message?: unknown };
    const code = typeof x?.code === 'string' ? x.code : '';
    const codeName = typeof x?.codeName === 'string' ? x.codeName : '';
    const message = String(x?.message ?? '');
    if (x?.code === 18 || x?.code === 13 || codeName === 'AuthenticationFailed' || codeName === 'Unauthorized' || /Authentication failed/i.test(message)) {
      return new SourceError('auth_failed', MONGO_ERROR_MESSAGES.auth_failed);
    }
    if (TLS_CODE.test(code) || /certificate|self[- ]signed|Hostname\/IP does not match|SSL routines/i.test(message)) {
      return connectFailure('tls', err);
    }
  }
  return connectFailure('network', err);
}

// ── Seeds (SRV and TXT resolved by us) ─────────────────────────────────────────

export type MongoDns = RecordDns;

const systemDns: MongoDns = {
  resolveSrv: (name) => dnsPromises.resolveSrv(name),
  resolveTxt: (name) => dnsPromises.resolveTxt(name),
};

export interface MongoSeeds {
  hosts: MongoHost[];
  /** `authSource` from the SRV name's TXT record. */
  txtAuthSource?: string;
}

const DNS_NOT_FOUND = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ESERVFAIL', 'ETIMEOUT', 'ECONNREFUSED', 'EREFUSED']);

/**
 * The seed list: the string's hosts, or the SRV targets of a `mongodb+srv://` name. Every target must lie inside
 * the domain of the name (as the SRV specification asks: "cluster0.ab1cd.mongodb.net" may only point into
 * "ab1cd.mongodb.net"), the TXT record may only set authSource and replicaSet, and every seed is checked by the
 * dialer before anything connects. One refused seed refuses the source.
 */
export async function resolveMongoSeeds(creds: MongoCredentials, dial: SafeDialer, dns?: MongoDns): Promise<MongoSeeds> {
  // The dialer's public servers when it has them (never the cluster's), else the system resolver.
  const records = dns ?? dial.recordDns() ?? systemDns;
  let hosts = creds.hosts;
  let txtAuthSource: string | undefined;
  if (creds.srv) {
    const name = creds.hosts[0].host;
    const labels = name.split('.');
    if (labels.length < 2) throw connectFailure('srv:single-label');
    // A cluster-only name (or one we never dial) is refused before the SRV and TXT queries are sent.
    try {
      dial.assertLookupName(name);
    } catch (err) {
      throw connectFailure('srv:name-refused', err);
    }
    // Three labels or more: targets end with the parent domain; fewer: they end with the name itself.
    const suffix = labels.length >= 3 ? `.${labels.slice(1).join('.')}` : `.${name}`;
    let srv: Awaited<ReturnType<MongoDns['resolveSrv']>>;
    try {
      srv = await records.resolveSrv(`_mongodb._tcp.${name}`);
    } catch (err) {
      const code = String((err as { code?: unknown })?.code ?? '');
      throw connectFailure(DNS_NOT_FOUND.has(code) ? `srv:${code}` : 'srv:error', err);
    }
    if (!srv.length) throw connectFailure('srv:empty');
    const sorted = [...srv].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0) || (b.weight ?? 0) - (a.weight ?? 0));
    hosts = [];
    for (const r of sorted.slice(0, MAX_MONGO_SEEDS)) {
      const target = String(r.name ?? '').toLowerCase().replace(/\.$/, '');
      if (!target.endsWith(suffix) || target === name || !Number.isInteger(r.port)) {
        throw connectFailure('srv:outside-domain');
      }
      hosts.push({ host: target, port: r.port });
    }
    let txt: string[][] = [];
    try {
      txt = await records.resolveTxt(name);
    } catch (err) {
      const code = String((err as { code?: unknown })?.code ?? '');
      if (code !== 'ENODATA' && code !== 'ENOTFOUND') throw connectFailure('txt:error', err);
    }
    if (txt.length > 1) throw new SourceError('not_supported', 'The cluster has more than one TXT record, which a connection cannot use.');
    if (txt.length === 1) {
      for (const pair of txt[0].join('').split('&').filter(Boolean)) {
        const eq = pair.indexOf('=');
        const key = (eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase();
        const value = eq >= 0 ? decodeURIComponent(pair.slice(eq + 1)) : '';
        if (key === 'authsource') {
          if (!value || value.length > 63 || /[/\\ "$\u0000-\u001f]/.test(value)) {
            throw new SourceError('not_supported', MONGO_ERROR_MESSAGES.not_supported);
          }
          txtAuthSource = value;
        } else if (key === 'replicaset') {
          /* not needed: each connection is direct */
        } else if (key === 'loadbalanced' && value.toLowerCase() !== 'true') {
          /* false is the default */
        } else {
          throw new SourceError('not_supported', 'The cluster\'s DNS settings ask for an option this migration does not support.');
        }
      }
    }
  }
  // Every seed, before any client exists: a refused one ends here with no socket opened.
  for (const h of hosts) {
    try {
      await dial.check(h.host, h.port);
    } catch (err) {
      throw classifyMongoError(err);
    }
  }
  return { hosts, ...(txtAuthSource ? { txtAuthSource } : {}) };
}

// ── Client ─────────────────────────────────────────────────────────────────────

export interface MongoOpenOptions {
  dns?: MongoDns;
  /**
   * Test seam for a local throwaway server without TLS (the CI service container). Production code never passes
   * it and no environment variable sets it.
   */
  plainForTests?: boolean;
  connectTimeoutMs?: number;
  serverSelectionTimeoutMs?: number;
  /** Test seam: a reader built from the client (a counting or failing one). */
  wrapReader?: (reader: MongoReader) => MongoReader;
}

function seedUri(h: MongoHost): string {
  return `mongodb://${h.host.includes(':') ? `[${h.host}]` : h.host}:${h.port}/`;
}

/**
 * The driver options for one direct connection: nothing from the user's string but the checked parts. Exported
 * for the security spec, which checks there is no way around the dialer in them.
 */
export function mongoClientOptions(
  creds: MongoCredentials,
  seed: MongoHost,
  dial: SafeDialer,
  authSource: string,
  opts: Pick<MongoOpenOptions, 'plainForTests' | 'connectTimeoutMs' | 'serverSelectionTimeoutMs'> = {},
): MongoClientOptions {
  const tls = opts.plainForTests === true ? { tls: false } : { tls: true, ...dial.tlsOptions(seed.host, creds.tls) };
  return {
    // One member only: the driver never dials what a server announces (see the header of this file).
    directConnection: true,
    // Every socket resolves the seed again through the dialer and goes to the checked address.
    lookup: dial.lookup() as unknown as MongoClientOptions['lookup'],
    ...tls,
    ...(creds.username
      ? {
          auth: { username: creds.username, password: creds.password },
          authSource,
          ...(creds.authMechanism ? { authMechanism: creds.authMechanism } : {}),
        }
      : {}),
    compressors: ['none'],
    appName: 'basefyio-migration',
    readPreference: 'primaryPreferred',
    retryWrites: false,
    retryReads: true,
    maxPoolSize: 2,
    minPoolSize: 0,
    maxConnecting: 1,
    serverMonitoringMode: 'poll',
    connectTimeoutMS: opts.connectTimeoutMs ?? 10_000,
    serverSelectionTimeoutMS: opts.serverSelectionTimeoutMs ?? 15_000,
    socketTimeoutMS: 120_000,
    // Values as the mapping expects them: Int64 as bigint, regular expressions as BSONRegExp (flags JavaScript
    // does not know would otherwise throw), and text with broken UTF-8 kept (replaced) instead of failing a page.
    useBigInt64: true,
    bsonRegExp: true,
    promoteBuffers: false,
    enableUtf8Validation: false,
    monitorCommands: false,
    // The client metadata reads the OS through this adapter instead of the driver's dynamic import, which some
    // runtimes (the test runner among them) cannot load; without it the server refuses the handshake.
    runtimeAdapters: { os },
  };
}

// ── Session ────────────────────────────────────────────────────────────────────

export interface MongoSummary extends SourceSummary {
  /** "host:port" of the member this session reads from. */
  member: string;
  database: string;
  kind: 'replica set member' | 'sharded cluster router' | 'standalone server';
}

interface UnitSample {
  sampled: number;
  bytes: number;
  stats: MongoFieldStats | null;
  fields?: ProposedField[];
  limits: number;
  keys: number;
  oversized: number;
  unknown: Set<string>;
  bigNumbers: number;
  budgetSkipped?: boolean;
}

/** A page of one collection's documents as read, with the `_id` to continue after. */
export interface MongoPage {
  unit: string;
  documents: Array<{ doc: Document; size: number }>;
  /** `idKey` of the last document's `_id`: the resume cursor. */
  cursor: string;
}

export class MongoSession implements SourceSession {
  private listing: Array<{ name: string; type?: string; options?: Document }> | null = null;
  private catalog: SourceCatalog | null = null;
  private readonly samples = new Map<string, UnitSample>();
  private readonly indexPlans = new Map<string, IndexPlan>();
  private sampledBytes = 0;
  private readonly sampleBudget: number;

  constructor(
    readonly reader: MongoReader,
    readonly database: string,
    readonly member: string,
    private readonly hello: Document,
    private readonly password: string,
    opts: { sampleBudgetBytes?: number } = {},
  ) {
    this.sampleBudget = opts.sampleBudgetBytes ?? SAMPLE_BYTE_BUDGET;
  }

  /** Everything a redactor must hide for this session. */
  secrets(): string[] {
    return [this.password].filter(Boolean);
  }

  private async tryCommand(cmd: Record<string, unknown>): Promise<Document | null> {
    try {
      return await this.reader.command(cmd);
    } catch {
      return null;
    }
  }

  async summary(): Promise<MongoSummary> {
    const catalog = await this.introspect();
    const build = await this.tryCommand({ buildInfo: 1 });
    const stats = await this.tryCommand({ dbStats: 1, scale: 1 });
    const status = await this.tryCommand({ connectionStatus: 1, showPrivileges: true });
    const version = typeof build?.version === 'string' ? `MongoDB ${build.version.slice(0, 40)}` : 'MongoDB';
    const known = catalog.units.filter((u) => u.estimatedRows !== null);
    const dataSize = Number(stats?.dataSize);
    return {
      version,
      bytes: Number.isFinite(dataSize) && dataSize >= 0 ? dataSize : null,
      counts: {
        units: catalog.units.length,
        rows: known.length ? known.reduce((n, u) => n + (u.estimatedRows ?? 0), 0) : null,
      },
      canWrite: canWriteFrom(status, this.database),
      member: this.member,
      database: this.database,
      kind: this.hello?.msg === 'isdbgrid' ? 'sharded cluster router' : this.hello?.setName ? 'replica set member' : 'standalone server',
    };
  }

  /**
   * What a validate without a database shows: the server's version and the databases this login may see, admin,
   * local and config left out (they can never be copied). Nothing of any database is read.
   */
  async databases(): Promise<{ version: string; databases: ListedMongoDatabase[]; more: boolean }> {
    const build = await this.tryCommand({ buildInfo: 1 });
    const version = typeof build?.version === 'string' ? `MongoDB ${build.version.slice(0, 40)}` : 'MongoDB';
    const listed = await this.reader.listDatabases();
    const more = listed.length > MAX_RAW_LISTED_DATABASES;
    const databases = listed.slice(0, MAX_RAW_LISTED_DATABASES).filter((d) => !SYSTEM_DATABASE_NAMES.has(d.name.toLowerCase()));
    return { version, databases, more };
  }

  private async listCollections() {
    if (!this.listing) {
      const list = await this.reader.listCollections();
      // A listing past the hard stop is refused, never cut at an arbitrary point of the server's order.
      if (list.length > MAX_LISTED_NAMESPACES) throw new SourceError('not_supported', TOO_MANY_COLLECTIONS);
      this.listing = list;
    }
    return this.listing;
  }

  /** Collections to copy, with estimated counts and sizes, and what the database holds that is not copied. */
  async introspect(): Promise<SourceCatalog> {
    if (this.catalog) return this.catalog;
    const list = await this.listCollections();
    const names = new Set(list.map((c) => c.name));
    const notMigrated: NotMigratedEntry[] = [];
    const views: string[] = [];
    const timeseries: string[] = [];
    const buckets = new Set<string>();
    const plain: string[] = [];
    for (const c of list) {
      if (typeof c.name !== 'string' || c.name.startsWith('system.')) continue;
      if (c.type === 'view') {
        views.push(c.name);
        continue;
      }
      if (c.type === 'timeseries') {
        timeseries.push(c.name);
        continue;
      }
      const bucket = /^(.+)\.(files|chunks)$/.exec(c.name);
      if (bucket && names.has(`${bucket[1]}.files`) && names.has(`${bucket[1]}.chunks`)) {
        buckets.add(bucket[1]);
        continue;
      }
      if (c.type !== undefined && c.type !== 'collection') continue;
      if (!isMongoCollectionName(c.name)) continue;
      plain.push(c.name);
    }
    // The limit counts what would be migrated; views, system and skipped namespaces are only reported.
    if (plain.length > MAX_UNITS) throw new SourceError('not_supported', TOO_MANY_COLLECTIONS);
    plain.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (views.length) {
      notMigrated.push({ kind: 'view', count: views.length, reason: 'Views are not migrated; the collections they read are.', ids: views.slice(0, 20) });
    }
    if (timeseries.length) {
      notMigrated.push({ kind: 'collection', count: timeseries.length, reason: 'Time-series collections are not migrated.', ids: timeseries.slice(0, 20) });
    }
    for (const b of [...buckets].sort()) {
      const files = await this.reader.estimatedCount(`${b}.files`).catch(() => null);
      notMigrated.push({
        kind: 'file bucket',
        name: b,
        count: files ?? 0,
        reason: 'GridFS files are not migrated. Copy the files to basefyio storage separately.',
      });
    }
    const users = await this.tryCommand({ usersInfo: 1 });
    if (users && Array.isArray(users.users)) {
      if (users.users.length) {
        // Only reported: counted up to a small cap, names of the first 20 (cut to 64 characters).
        const many = users.users.length > MAX_REPORTED_USERS;
        notMigrated.push({
          kind: 'database user',
          count: Math.min(users.users.length, MAX_REPORTED_USERS),
          reason: many
            ? `Database users and their roles are not migrated (more than ${MAX_REPORTED_USERS}).`
            : 'Database users and their roles are not migrated.',
          ids: users.users.slice(0, 20).map((u: any) => String(u?.user ?? '').slice(0, 64)).filter(Boolean),
        });
      }
    } else {
      notMigrated.push({ kind: 'database user', count: 0, reason: 'Database users and their roles are not migrated (this login cannot list them).' });
    }

    const units: SourceUnit[] = [];
    for (const name of plain) {
      const rows = await this.reader.estimatedCount(name).catch(() => null);
      const stats = await this.tryCommand({ collStats: name, scale: 1 });
      const size = Number(stats?.size);
      units.push({
        name,
        namespace: this.database,
        kind: 'collection',
        estimatedRows: rows,
        estimatedBytes: Number.isFinite(size) && size >= 0 ? size : null,
      });
    }
    this.catalog = { units, notMigrated };
    return this.catalog;
  }

  /** The indexes of a collection, sorted into those created as `target`'s field indexes and those reported. */
  async indexPlan(unit: string, target: string): Promise<IndexPlan> {
    const key = `${unit}\u0000${target}`;
    let plan = this.indexPlans.get(key);
    if (!plan) {
      let specs: MongoIndexSpec[] = [];
      try {
        specs = await this.reader.listIndexes(unit);
      } catch {
        specs = [];
      }
      plan =
        specs.length > MAX_LISTED_INDEXES
          ? { create: [], notMigrated: [{ kind: 'index', name: target, count: 1, reason: TOO_MANY_INDEXES }] }
          : planIndexes(target, specs);
      this.indexPlans.set(key, plan);
    }
    return plan;
  }

  private async sample(unit: string, sampleSize: number): Promise<UnitSample> {
    const s: UnitSample = { sampled: 0, bytes: 0, stats: new MongoFieldStats(), limits: 0, keys: 0, oversized: 0, unknown: new Set(), bigNumbers: 0 };
    if (this.sampledBytes >= this.sampleBudget) {
      s.budgetSkipped = true;
      return s;
    }
    const page = await this.reader.find(unit, {}, { limit: sampleSize, maxBytes: Math.max(1, this.sampleBudget - this.sampledBytes) });
    for (const { doc, size } of page) {
      this.sampledBytes += size;
      s.bytes += size;
      s.sampled++;
      if (size > OVERSIZED_BSON_BYTES) {
        s.oversized++;
        continue;
      }
      s.stats!.add(doc);
      const issues: MongoMappingIssue[] = [];
      const data = mongoDocumentToJson(doc, issues);
      if (documentLimitViolation(data)) s.limits++;
      else if (findUnsafeKey(data) !== null) s.keys++;
      for (const i of issues) {
        if (i.kind === 'unknown-type') s.unknown.add(i.type ?? 'unknown');
        if (i.kind === 'long' || i.kind === 'double') s.bigNumbers++;
      }
    }
    return s;
  }

  /**
   * The mapping the user reviews: one basefyio collection per MongoDB collection, the fields seen in a sample, the
   * indexes that come across, what will not, and a rough size and time. Nothing is copied before it is approved.
   */
  async propose(opts: ProposeOptions = {}): Promise<MigrationProposal> {
    const sampleSize = Math.min(MAX_SAMPLE_SIZE, Math.max(1, opts.sampleSize ?? DEFAULT_SAMPLE_SIZE));
    const catalog = await this.introspect();
    const wanted = opts.units?.length ? new Set(opts.units) : null;
    const units = catalog.units.filter((u) => !wanted || wanted.has(u.name));
    const names = mongoCollectionNames(catalog.units.map((u) => u.name));
    const notMigrated: NotMigratedEntry[] = catalog.notMigrated.map((e) => ({ ...e }));
    const sampled: Record<string, number> = {};
    let rows = 0;
    let rowsKnown = false;
    let bytes = 0;
    let bytesKnown = false;
    let indexes = 0;
    let skippedForBudget = 0;

    const mapped = [];
    for (const u of units) {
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
      this.sampleFindings(u.name, target, sample, notMigrated);
      const plan = await this.indexPlan(u.name, target);
      indexes += plan.create.length;
      for (const e of plan.notMigrated) mergeNotMigrated(notMigrated, e);
      if (sample.stats) {
        sample.fields = sample.stats.result();
        sample.stats = null;
      }
      mapped.push({ source: u.name, as: 'collection' as const, target, fields: sample.fields ?? [] });
    }

    const notes = [
      'Each document keeps its _id: an ObjectId becomes its 24-digit hex text, so db.<collection>.findOne({ _id: "<hex>" }) finds it.',
      'ObjectId and Decimal128 values become text, dates become ISO 8601 text (UTC), 64-bit integers beyond 2^53 become text, and binary data becomes base64 text.',
      `${indexes} index${indexes === 1 ? '' : 'es'} will be created as collection field indexes; unique indexes become plain indexes.`,
      'Collections in basefyio allow only the service role until you add access policies (row-level security).',
      'The migration only reads. A login with the read role on this database is enough.',
    ];
    if (skippedForBudget) {
      notes.unshift(
        `Field samples stop after ${Math.round(this.sampleBudget / 1024 / 1024)} MB of documents; ${skippedForBudget} collection(s) are listed without their fields. They are still migrated in full.`,
      );
    }
    return {
      version: 1,
      source: 'mongodb',
      target: 'NOSQL',
      sampled,
      units: mapped,
      notMigrated,
      estimate: {
        rows: rowsKnown ? rows : null,
        bytes: bytesKnown ? bytes : null,
        seconds: rowsKnown ? Math.ceil(rows / ASSUMED_DOCS_PER_SECOND) + units.length : null,
      },
      createdAt: new Date().toISOString(),
      notes,
    };
  }

  /** What the sample shows will not come across, by collection (counts are of the sample, said so in the reason). */
  private sampleFindings(unit: string, target: string, s: UnitSample, out: NotMigratedEntry[]): void {
    const of = `of ${s.sampled} sampled`;
    const tooBig = s.limits + s.oversized;
    if (tooBig) {
      out.push({ kind: 'document', name: target, count: tooBig, reason: `${tooBig} ${of} documents in ${unit} break the document size (1024 KB), nesting (8) or array (1000) limits and would be skipped.` });
    }
    if (s.keys) {
      out.push({ kind: 'document', name: target, count: s.keys, reason: `${s.keys} ${of} documents in ${unit} have field names with "." or a leading "$" and would be skipped.` });
    }
    if (s.unknown.size) {
      out.push({ kind: 'field', name: target, count: s.unknown.size, reason: `Values of type ${[...s.unknown].join(', ')} in ${unit} are not supported and would be left out.` });
    }
    if (s.bigNumbers) {
      out.push({ kind: 'value', name: target, count: s.bigNumbers, reason: `Numbers in ${unit} that JSON cannot hold exactly (integers beyond 2^53, NaN, Infinity) are kept as text.` });
    }
  }

  /**
   * Every document of a collection, a page at a time, in `_id` order, from after `after` (an `idKey`). `$gt` pages
   * through one type bracket of `_id`; when a bracket ends the next ones are found with `$type` (mongodb-values.ts).
   * MinKey, null and MaxKey hold one `_id` at most. (An `_id` cannot be an array or a regular expression.) A page
   * read twice (a resume) is harmless: writes are upserts by row id.
   */
  async *pages(unit: string, opts: { after?: string; limit?: number; maxBytes?: number } = {}): AsyncGenerator<MongoPage> {
    const limit = Math.max(1, opts.limit ?? PAGE_DOCUMENTS);
    const maxBytes = Math.max(1, opts.maxBytes ?? PAGE_BYTES);
    let last: unknown = opts.after !== undefined ? idFromKey(opts.after) : undefined;
    let started = opts.after !== undefined;
    for (;;) {
      let docs: Array<{ doc: Document; size: number }>;
      if (!started) {
        docs = await this.reader.find(unit, {}, { limit, maxBytes });
        if (!docs.length) return;
      } else {
        const bracket = idBracket(last);
        docs = SINGLETON_BRACKETS.has(bracket) ? [] : await this.reader.find(unit, { _id: { $gt: last } }, { limit, maxBytes });
        if (!docs.length) {
          const later = laterBracketCodes(bracket);
          if (!later.length) return;
          docs = await this.reader.find(unit, { _id: { $type: later } }, { limit, maxBytes });
          if (!docs.length) return;
        }
      }
      started = true;
      last = docs[docs.length - 1].doc._id;
      yield { unit, documents: docs, cursor: idKey(last) };
    }
  }

  /** Contract form of `pages`: documents mapped to JSON. */
  async *rows(unit: string, after?: Cursor): AsyncIterable<Batch> {
    for await (const page of this.pages(unit, { after: typeof after === 'string' ? after : undefined })) {
      const records = page.documents.map(({ doc }) => mongoDocumentToJson(doc, []));
      yield { unit, records, cursor: page.cursor, bytes: page.documents.reduce((n, d) => n + d.size, 0) };
    }
  }

  /** The collection's count from its metadata (no scan); the copy counts what it reads exactly. */
  async count(unit: string): Promise<SourceCount> {
    try {
      const n = await this.reader.estimatedCount(unit);
      return { count: n, method: 'estimated' };
    } catch {
      return { count: null, method: 'unavailable' };
    }
  }

  async close(): Promise<void> {
    this.samples.clear();
    await this.reader.close().catch(() => undefined);
  }
}

const WRITE_ACTIONS = new Set([
  'insert',
  'update',
  'remove',
  'createCollection',
  'dropCollection',
  'dropDatabase',
  'renameCollectionSameDB',
  'createIndex',
  'dropIndex',
  'collMod',
  'convertToCapped',
]);

/**
 * Whether the login can change the source, from `connectionStatus` with privileges: any write action on this
 * database, on all databases, or on any resource. A server without access control lets anyone write. Unknown
 * (the command was refused) reads as false: it is a warning only (owner decision 5).
 */
export function canWriteFrom(status: Document | null, database: string): boolean {
  const info = status?.authInfo;
  if (!info) return false;
  const users = Array.isArray(info.authenticatedUsers) ? info.authenticatedUsers : [];
  // Nobody signed in and the session reads anyway: the server has no access control.
  if (!users.length) return true;
  const privileges = Array.isArray(info.authenticatedUserPrivileges) ? info.authenticatedUserPrivileges : [];
  for (const p of privileges) {
    const r = p?.resource ?? {};
    const covers = r.anyResource === true || r.cluster === true || r.db === database || r.db === '';
    if (covers && Array.isArray(p?.actions) && p.actions.some((a: unknown) => typeof a === 'string' && WRITE_ACTIONS.has(a))) return true;
  }
  return false;
}

/** The MongoDB source kind: credentials in, a read-only session on one checked member out. */
export class MongoSource implements MigrationSource<MongoCredentials> {
  readonly kind = 'mongodb' as const;
  readonly target = 'NOSQL' as const;
  readonly requiresProposal = true;

  constructor(private readonly opts: MongoOpenOptions = {}) {}

  async open(creds: MongoCredentials, dial: SafeDialer): Promise<MongoSession> {
    const seeds = await resolveMongoSeeds(creds, dial, this.opts.dns);
    const authSource = effectiveAuthSource(creds, seeds.txtAuthSource);
    let last: SourceError | null = null;
    for (const seed of seeds.hosts.slice(0, MAX_SEEDS_TRIED)) {
      let client: MongoClient | null = null;
      try {
        client = new MongoClient(seedUri(seed), mongoClientOptions(creds, seed, dial, authSource, this.opts));
        await client.connect();
        // No database (a validate that lists them): the reader sits on admin, where only hello, buildInfo and
        // listDatabases are sent.
        const db = client.db(creds.database || 'admin');
        let reader: MongoReader = new DriverReader(client, db);
        if (this.opts.wrapReader) reader = this.opts.wrapReader(reader);
        const hello = await reader.command({ hello: 1 });
        // An arbiter holds no data; try the next seed.
        if (hello?.arbiterOnly === true) {
          await reader.close().catch(() => undefined);
          client = null;
          continue;
        }
        return new MongoSession(reader, creds.database, `${seed.host}:${seed.port}`, hello, creds.password);
      } catch (err) {
        await client?.close(true).catch(() => undefined);
        const code = classifyMongoError(err);
        if ((code as { cause?: unknown }).cause === undefined) (code as { cause?: unknown }).cause = err;
        // Wrong password, a certificate that does not verify, or a refused address are the same on every seed.
        if (code.code !== 'unreachable') throw code;
        last = code;
      }
    }
    throw last ?? connectFailure('no-seed');
  }
}
