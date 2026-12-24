import { Connection, Request, type ConnectionConfiguration } from 'tedious';
import type { Socket } from 'net';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import type { PoolClient } from 'pg';
import { from as copyFrom } from 'pg-copy-streams';
import { SafeDialError, type SafeDialer } from '../../net/safe-dial';
import { connectFailure, SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import type { NotMigratedEntry } from '../../progress';
import {
  SourceError,
  type Batch,
  type Cursor,
  type MigrationSource,
  type SourceCatalog,
  type SourceCount,
  type SourceErrorCode,
  type SourceSession,
  type SourceSummary,
} from '../../source';
import type { SourceTableInfo } from '../../../projects/migration-table-selection.util';
import { quoteIdent } from '../postgres/postgres-source';
import type { MssqlCredentials } from './mssql-credentials';
import { MAX_LISTED_DATABASES, plausibleDatabaseName } from '../../database-list';
import {
  CATALOG_CHUNK,
  columnsSql,
  DATABASE_SIZES_SQL,
  DATABASES_SQL,
  foreignKeysSql,
  INDEX_SUMMARY_SQL,
  indexesSql,
  isSupportedVersion,
  LISTING_DATABASE,
  MAX_SOURCE_TABLES,
  mssqlTable,
  NOT_MIGRATED_NAMED,
  notMigratedSql,
  parseVersion,
  REFERENCES_SQL,
  SIZE_SQL,
  SNAPSHOT_SQL,
  TABLES_SQL,
  UNSUPPORTED_VERSION,
  VERSION_SQL,
  WRITE_ACCESS_SQL,
  type MssqlVersion,
} from './mssql-catalog';
import { plausiblePgName, type MssqlForeignKey, type MssqlIndex, type MssqlTable } from './mssql-schema';
import { copyLine, selectExpression, type ColumnMapping, type MssqlColumn } from './mssql-types';

/**
 * A Microsoft SQL Server database as a migration source: SQL Server 2016 or newer, Azure SQL Database and Azure SQL
 * Managed Instance (the tedious driver, TDS 7.4).
 *
 * The connection: the driver takes a connector, and ours is the only one it has: the safe dialer resolves and
 * checks the name and opens the TCP socket to the checked address (on every connection, retry and reconnect). The
 * driver then runs on that socket and negotiates TLS inside the protocol before it sends the login; a server that
 * does not offer encryption is refused, and the certificate is verified against the name the user gave unless the
 * user chose to trust it. A server that redirects the login to another host (Azure gateway redirection, read-only
 * routing) is refused rather than followed, so the credentials only ever reach the host the user typed. No instance
 * lookup (port only), no Windows or Entra ID sign-in.
 *
 * What the server sends is metered on the socket (see MssqlWireLimits): before sign-in, between two rows of a copy,
 * and for each catalogue answer. Every statement only reads.
 *
 * One snapshot: when the database allows SNAPSHOT isolation, the session reads every table inside one SNAPSHOT
 * transaction on one connection (no locks, one point in time). Otherwise each statement reads committed data as it
 * is at that moment (READ COMMITTED; with READ_COMMITTED_SNAPSHOT on, from row versions without locks), and the
 * report says so. A table whose copy fails ends the connection; the next table reconnects (a new snapshot), and the
 * report says so.
 */

export const MSSQL_ERROR_MESSAGES: Record<SourceErrorCode, string> = {
  unreachable: SOURCE_CONNECT_FAILED,
  tls_failed: SOURCE_CONNECT_FAILED,
  auth_failed: 'The server refused the user name, password or database name.',
  not_supported: UNSUPPORTED_VERSION,
  timeout: SOURCE_CONNECT_FAILED,
  not_allowed: SOURCE_CONNECT_FAILED,
};

/** After sign-in, a source that sends more than a migration reads in one answer. */
export const SOURCE_SENT_TOO_MUCH = 'The source sent more data than allowed.';

const TLS_CODE = /^(?:ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH|ERR_OSSL)/;
const NET_CODES = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT']);

/** The driver error, or the first one it wraps (tedious wraps socket and TLS errors in a ConnectionError). */
function causes(err: unknown): unknown[] {
  const out: unknown[] = [];
  let e: unknown = err;
  for (let i = 0; i < 5 && e; i++) {
    out.push(e);
    const agg = (e as { errors?: unknown[] }).errors;
    if (Array.isArray(agg)) out.push(...agg);
    e = (e as { cause?: unknown }).cause;
  }
  return out;
}

/**
 * A driver or dialer error as a fixed code. Every failure before sign-in (a refused address, a name that does not
 * resolve, refused, reset or silent, any TLS failure, a server without encryption, a redirect) is the one connect
 * failure, so the answers cannot map hosts and ports; the reason is kept for our log. A refused login is told
 * apart, as for the other sources.
 */
export function classifyMssqlError(err: unknown): SourceError {
  if (err instanceof SourceError) return err;
  const chain = causes(err);
  const dial = chain.find((e) => e instanceof SafeDialError) as SafeDialError | undefined;
  if (dial) return connectFailure(`dial:${dial.code}`, err);
  const own = chain.find((e) => e instanceof SourceError) as SourceError | undefined;
  if (own) return own;
  const top = err as { code?: unknown; message?: unknown } | null;
  const code = typeof top?.code === 'string' ? top.code : '';
  if (code === 'ELOGIN' || code === 'EFEDAUTH') return new SourceError('auth_failed', MSSQL_ERROR_MESSAGES.auth_failed);
  if (code === 'EENCRYPT') return connectFailure('tls:not-offered', err);
  for (const e of chain) {
    const c = String((e as { code?: unknown })?.code ?? '');
    const message = String((e as { message?: unknown })?.message ?? '');
    if (TLS_CODE.test(c) || /certificate|self[- ]signed|SSL|TLS|handshake/i.test(message)) return connectFailure('tls', err);
  }
  for (const e of chain) {
    const c = String((e as { code?: unknown })?.code ?? '');
    if (NET_CODES.has(c)) return connectFailure(`network:${c}`, err);
  }
  if (code === 'ETIMEOUT' || /timeout|timed out/i.test(String(top?.message ?? ''))) return connectFailure('network:timeout', err);
  return connectFailure('network', err);
}

export interface MssqlWireLimits {
  /** What the server may send before sign-in completes (pre-login, TLS handshake, login answer). */
  handshakeBytes: number;
  /** The largest answer to one catalogue query. */
  maxResponseBytes: number;
  /** The most bytes a copy may receive between two rows: the largest row. */
  maxRowBytes: number;
  /** Our own timer on catalogue queries (a server may never answer). */
  queryTimeoutMs: number;
}

const MIB = 1024 * 1024;
export const DEFAULT_MSSQL_MAX_RESPONSE_BYTES = 32 * MIB;
export const DEFAULT_MSSQL_MAX_ROW_BYTES = 64 * MIB;
export const DEFAULT_MSSQL_QUERY_TIMEOUT_MS = 130_000;

function envInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(String(raw ?? '').trim());
  return String(raw ?? '').trim() && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function mssqlWireLimits(over: Partial<MssqlWireLimits> = {}, env: NodeJS.ProcessEnv = process.env): MssqlWireLimits {
  return {
    handshakeBytes: over.handshakeBytes ?? MIB,
    maxResponseBytes: over.maxResponseBytes ?? envInt(env.MIGRATION_MSSQL_MAX_RESPONSE_BYTES, DEFAULT_MSSQL_MAX_RESPONSE_BYTES, MIB, 1024 * MIB),
    maxRowBytes: over.maxRowBytes ?? envInt(env.MIGRATION_MSSQL_MAX_ROW_BYTES, DEFAULT_MSSQL_MAX_ROW_BYTES, MIB, 1024 * MIB),
    queryTimeoutMs: over.queryTimeoutMs ?? envInt(env.MIGRATION_MSSQL_QUERY_TIMEOUT_MS, DEFAULT_MSSQL_QUERY_TIMEOUT_MS, 1000, 30 * 60_000),
  };
}

/**
 * Counts what the server sends, on the socket (TLS records included, so a little more than the rows hold), against
 * the current limit. Past it the socket is destroyed at once and the driver's own error is replaced by ours. The
 * driver assembles a whole value (a varbinary(max) cell) in memory before it hands the row over, so this count,
 * not what the server announces, is what bounds memory.
 */
export class WireMeter {
  private count = 0;
  private limit: number;
  signedIn = false;
  error: SourceError | null = null;

  constructor(
    limits: MssqlWireLimits,
    private readonly onTrip: () => void,
  ) {
    this.limit = limits.handshakeBytes;
  }

  /** Count every chunk the socket receives (the driver reads the same socket). */
  attach(socket: Socket): void {
    socket.on('data', (chunk: Buffer) => {
      if (this.error) return;
      this.count += chunk.length;
      if (this.count > this.limit) this.trip(`wire:too-large${this.signedIn ? '' : ':before-sign-in'}`);
    });
  }

  /** A new answer begins: at most `limit` bytes until the next `expect` or `progress`. */
  expect(limit: number): void {
    this.count = 0;
    this.limit = limit;
  }

  /** A row arrived: the count starts again (the limit is per row). */
  progress(): void {
    this.count = 0;
  }

  private trip(reason: string): void {
    if (!this.error) {
      if (this.signedIn) {
        this.error = new SourceError('unreachable', SOURCE_SENT_TOO_MUCH);
        (this.error as { reason?: string }).reason = reason;
      } else {
        this.error = connectFailure(reason);
      }
    }
    this.onTrip();
  }
}

export interface MssqlOpenOptions {
  connectTimeoutMs?: number;
  /** A copy whose source sends nothing for this long is stopped (plan: idle 60 s). */
  stallMs?: number;
  limits?: Partial<MssqlWireLimits>;
}

export interface MssqlTableInfo extends SourceTableInfo {
  /** sys.tables.object_id: how every catalogue query names the table. */
  objectId: number;
  /** Where the table comes from; `name` is the name it lands under in `public`. */
  sourceSchema: string;
  sourceName: string;
  bytes: number | null;
  memoryOptimized: boolean;
  /** temporal_type: 1 history table, 2 system-versioned table. */
  temporal: number;
}

export interface MssqlSummary extends SourceSummary {
  major: number;
  edition: number;
  azure: boolean;
  database: string;
  collation: string;
}

export interface CopyResult {
  sourceRows: number;
  rows: number;
  bytes: number;
}

export interface CopyOptions {
  isCancelled?: () => boolean;
  maxBytes?: number;
  onBytes?: (n: number) => void;
}

export class CopyStopped extends Error {
  constructor(readonly reason: 'cancelled' | 'too_large' | 'stalled') {
    super(reason === 'cancelled' ? 'cancelled' : reason === 'too_large' ? 'size limit reached' : 'the source stopped sending data');
    this.name = 'CopyStopped';
  }
}

export const TOO_MANY_TABLES = `The source database has more than ${MAX_SOURCE_TABLES} tables; a migration can copy up to ${MAX_SOURCE_TABLES}.`;

/** A count or size from the source; a negative or unreadable one is unknown. */
function num(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

function strOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

/** A name a SQL Server object can really have: 1 to 128 characters, no NUL. */
function plausibleName(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 128 && !v.includes('\u0000');
}

const MAX_REFERENCES = 200;

/**
 * Target names in `public`: a table keeps its own name when no other schema holds a table of that name; otherwise a
 * table outside `dbo` becomes `<schema>_<table>`. A name still taken after that is left out (`collisions`).
 */
export function targetNames(tables: ReadonlyArray<{ schema: string; name: string }>): { names: Array<string | null>; collisions: string[] } {
  const count = new Map<string, number>();
  for (const t of tables) count.set(t.name, (count.get(t.name) ?? 0) + 1);
  const wanted = tables.map((t) => (count.get(t.name)! > 1 && t.schema !== 'dbo' ? `${t.schema}_${t.name}` : t.name));
  const taken = new Map<string, number>();
  for (const w of wanted) taken.set(w, (taken.get(w) ?? 0) + 1);
  const names: Array<string | null> = [];
  const collisions: string[] = [];
  const given = new Set<string>();
  for (const [i, w] of wanted.entries()) {
    // A name two tables would take: the plain one (its own name) wins; a prefixed one that meets another is left out.
    if (given.has(w) || (taken.get(w)! > 1 && w !== tables[i].name)) {
      names.push(null);
      collisions.push(`${tables[i].schema}.${tables[i].name}`);
      continue;
    }
    given.add(w);
    names.push(w);
  }
  return { names, collisions };
}

type Row = Record<string, unknown>;

export class MssqlSession implements SourceSession {
  private conn: Connection | null = null;
  private socket: Socket | null = null;
  private meter: WireMeter | null = null;
  private dead = true;
  private closed = false;
  private inTransaction = false;
  private tableInfo = new Map<string, MssqlTableInfo>();
  private byId = new Map<number, MssqlTableInfo>();
  /** Picked tables whose foreign keys the server did not list, also not on a second try; the report names them. */
  readonly foreignKeysUnread: string[] = [];
  private collisions: string[] = [];
  private loaded = false;
  private version: MssqlVersion | null = null;
  private readonly limits: MssqlWireLimits;
  /** All reads share one SNAPSHOT transaction (false: the database does not allow it, or a reconnect started a new one). */
  snapshot = false;
  /** READ_COMMITTED_SNAPSHOT is on: reads without a snapshot still take no locks. */
  rowVersions = false;
  /** The session reconnected after a failed table (a new snapshot from then on). */
  reconnected = false;
  /** Every host:port the driver asked the connector for (tests: the dialer is the only way out). */
  readonly dials: Array<{ host: string; port: number }> = [];

  private constructor(
    private readonly creds: MssqlCredentials,
    private readonly dial: SafeDialer,
    private readonly opts: MssqlOpenOptions,
  ) {
    this.limits = mssqlWireLimits(opts.limits);
  }

  static async open(creds: MssqlCredentials, dial: SafeDialer, opts: MssqlOpenOptions = {}): Promise<MssqlSession> {
    const session = new MssqlSession(creds, dial, opts);
    await session.connect();
    return session;
  }

  secrets(): string[] {
    return [this.creds.password];
  }

  /**
   * The driver's only way to open a socket. It gets the host and port the driver wants (the user's, or a redirect's):
   * a redirect to another host is refused; the address is checked by the dialer each time.
   */
  private connector(meterFor: () => WireMeter) {
    const connectTimeoutMs = this.opts.connectTimeoutMs ?? 15_000;
    return async (target?: { host?: string; port?: number }): Promise<Socket> => {
      const host = String(target?.host ?? this.creds.host).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
      const port = Number(target?.port ?? this.creds.port);
      this.dials.push({ host, port });
      if (host !== this.creds.host) throw new SafeDialError('not_allowed', 'The server redirected the connection to another host.');
      const { socket } = await this.dial.connectTcp(this.creds.host, port);
      socket.on('error', () => undefined);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.destroy();
          reject(Object.assign(new Error('connect timed out'), { code: 'ETIMEDOUT' }));
        }, connectTimeoutMs);
        timer.unref?.();
        socket.once('connect', () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      socket.setKeepAlive(true, 30_000);
      // A retry or redirect gets a fresh socket: the meter counts on whichever one the driver uses.
      this.socket?.destroy();
      this.socket = socket;
      meterFor().attach(socket);
      return socket;
    };
  }

  private async connect(): Promise<void> {
    if (this.closed) throw new SourceError('unreachable', MSSQL_ERROR_MESSAGES.unreachable);
    let conn: Connection | null = null;
    const meter = new WireMeter(this.limits, () => {
      // With an error, so the driver ends the connect attempt at once.
      this.socket?.destroy(new Error('source sent too much'));
    });
    try {
      const tls = this.dial.mssqlTls(this.creds.host, this.creds.tls);
      const config: ConnectionConfiguration = {
        // The name the user gave: the TLS server name and certificate check, and the login's server name. The
        // connector below decides where the socket goes.
        server: this.creds.host,
        authentication: { type: 'default', options: { userName: this.creds.user, password: this.creds.password } },
        options: {
          port: this.creds.port,
          // No database: a validate that lists the server's databases signs in to master (LISTING_DATABASE).
          database: this.creds.database || LISTING_DATABASE,
          ...tls,
          connector: this.connector(() => meter) as unknown as () => Promise<Socket>,
          connectTimeout: this.opts.connectTimeoutMs ?? 15_000,
          // Our own timers bound every query (run, copyTable); the driver's would cut a long copy.
          requestTimeout: 0,
          cancelTimeout: 5000,
          appName: 'basefyio-migration',
          rowCollectionOnDone: false,
          rowCollectionOnRequestCompletion: false,
          useColumnNames: false,
          useUTC: true,
          multiSubnetFailover: false,
          readOnlyIntent: false,
          maxRetriesOnTransientErrors: 2,
        },
      };
      conn = new Connection(config);
      conn.on('error', () => undefined);
      conn.on('end', () => {
        if (this.conn === conn) this.dead = true;
      });
      const c = conn;
      await new Promise<void>((resolve, reject) => c.connect((err) => (err ? reject(err) : resolve())));
      if (meter.error) throw meter.error;
      meter.signedIn = true;
      this.conn = conn;
      this.meter = meter;
      this.dead = false;
      await this.setup();
    } catch (err) {
      const reason = meter.error ?? err;
      this.dropConnection();
      try {
        conn?.close();
      } catch {
        /* already closed */
      }
      throw classifyMssqlError(reason);
    }
  }

  /** The version, then the read settings: a low deadlock priority, a lock timeout, and the snapshot when the database allows it. */
  private async setup(): Promise<void> {
    const [v] = await this.run(VERSION_SQL);
    this.version = parseVersion(str(v?.version), Number(v?.edition));
    if (!isSupportedVersion(this.version)) throw new SourceError('not_supported', UNSUPPORTED_VERSION);
    // Our reads give way: in a deadlock with the application, the migration's statement is the one chosen to fail.
    await this.exec('SET DEADLOCK_PRIORITY LOW');
    await this.exec('SET LOCK_TIMEOUT 120000');
    const [s] = await this.run(SNAPSHOT_SQL).catch(() => [] as Row[]);
    this.rowVersions = num(s?.rcsi) === 1;
    this.inTransaction = false;
    if (num(s?.si) === 1) {
      try {
        await this.exec('SET TRANSACTION ISOLATION LEVEL SNAPSHOT');
        await this.exec('BEGIN TRANSACTION');
        this.inTransaction = true;
        this.snapshot = !this.reconnected;
        return;
      } catch {
        this.inTransaction = false;
      }
    }
    this.snapshot = false;
    await this.exec('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
  }

  private live(): Connection {
    if (this.closed || !this.conn || this.dead) throw new SourceError('unreachable', MSSQL_ERROR_MESSAGES.unreachable);
    return this.conn;
  }

  /**
   * The connection for the next command: a new one (and a new snapshot, which the report states) after a failed
   * copy or a query that timed out ended the last.
   */
  private async connection(): Promise<Connection> {
    if (this.conn && !this.dead && !this.closed) return this.conn;
    this.dropConnection();
    this.reconnected = true;
    this.snapshot = false;
    await this.connect();
    return this.live();
  }

  /** Throw the connection away (rows of an abandoned answer are still in flight). */
  private dropConnection(only?: Connection): void {
    if (only && this.conn !== only) return;
    const conn = this.conn;
    this.socket?.destroy();
    this.socket = null;
    this.conn = null;
    this.meter = null;
    this.dead = true;
    this.inTransaction = false;
    try {
      conn?.close();
    } catch {
      /* already closed */
    }
  }

  /**
   * A query whose answer is collected: at most maxResponseBytes, and timed on our side. A query the server does not
   * answer in time ends the connection; the next command reconnects.
   */
  private async run(sql: string, timeoutMs = this.limits.queryTimeoutMs): Promise<Row[]> {
    const conn = this.conn && !this.dead ? this.conn : await this.connection();
    const meter = this.meter!;
    meter.expect(this.limits.maxResponseBytes);
    return new Promise<Row[]>((resolve, reject) => {
      let done = false;
      const rows: Row[] = [];
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        this.dropConnection(conn);
        reject(Object.assign(new Error('the source did not answer in time'), { code: 'QUERY_TIMEOUT' }));
      }, timeoutMs);
      timer.unref?.();
      const request = new Request(sql, (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (meter.error) {
          this.dropConnection(conn);
          return reject(meter.error);
        }
        if (err) {
          if (this.dead) this.dropConnection(conn);
          return reject(err);
        }
        resolve(rows);
      });
      request.on('row', (columns: Array<{ value: unknown; metadata: { colName: string } }>) => {
        const row: Row = {};
        for (const c of columns) row[c.metadata.colName] = c.value;
        rows.push(row);
      });
      try {
        conn.execSqlBatch(request);
      } catch (err) {
        done = true;
        clearTimeout(timer);
        this.dropConnection(conn);
        reject(err);
      }
    });
  }

  private async exec(sql: string): Promise<void> {
    await this.run(sql);
  }

  get serverVersion() {
    return this.version;
  }

  /** Our timer on the size read of the database list (the names never wait on it). */
  static DATABASE_SIZES_TIMEOUT_MS = 15_000;

  /**
   * The databases this login may open (the server's own left out), at most MAX_LISTED_DATABASES, with their sizes
   * when the server shows them. Reads only; nothing of any database's tables.
   */
  async databases(): Promise<{ rows: Array<{ name: string; bytes: unknown }>; more: boolean }> {
    const raw = await this.run(DATABASES_SQL);
    const names = raw.slice(0, MAX_LISTED_DATABASES).map((r) => str(r.name)).filter(plausibleDatabaseName);
    const sizes = new Map<string, unknown>();
    if (names.length) {
      try {
        for (const r of await this.run(DATABASE_SIZES_SQL, MssqlSession.DATABASE_SIZES_TIMEOUT_MS)) sizes.set(str(r.name), r.bytes);
      } catch {
        // Sizes are a nicety: the names are listed without them.
      }
    }
    return { rows: names.map((name) => ({ name, bytes: sizes.has(name) ? sizes.get(name) : null })), more: raw.length > MAX_LISTED_DATABASES };
  }

  async summary(): Promise<MssqlSummary> {
    const v = this.version!;
    const [info] = await this.run(VERSION_SQL).catch(() => [] as Row[]);
    const [size] = await this.run(SIZE_SQL).catch(() => [] as Row[]);
    const tables = await this.tables();
    let canWrite = true;
    try {
      const [w] = await this.run(WRITE_ACCESS_SQL);
      canWrite = (num(w?.n) ?? 1) > 0;
    } catch {
      canWrite = true;
    }
    const readOnly = /READ_ONLY/i.test(str(info?.updateability));
    const known = tables.filter((t) => t.rows != null);
    return {
      version: v.label,
      major: v.major,
      edition: v.edition,
      azure: v.azure,
      database: this.creds.database,
      collation: str(info?.collation),
      bytes: num(size?.bytes),
      counts: { units: tables.length, rows: known.length ? known.reduce((n, t) => n + (t.rows ?? 0), 0) : null },
      canWrite: !readOnly && canWrite,
    };
  }

  /** The user tables with keys and sizes, read once per session, under their target names. */
  async tables(): Promise<MssqlTableInfo[]> {
    if (!this.loaded) {
      const rows = await this.run(TABLES_SQL);
      if (rows.length > MAX_SOURCE_TABLES) throw new SourceError('not_supported', TOO_MANY_TABLES);
      const readable = rows.filter((r) => plausibleName(r.sch) && plausibleName(r.name) && Number.isSafeInteger(Number(r.id)));
      const { names, collisions } = targetNames(readable.map((r) => ({ schema: str(r.sch), name: str(r.name) })));
      this.collisions = collisions;
      for (const [i, r] of readable.entries()) {
        const name = names[i];
        if (name === null) continue;
        const info: MssqlTableInfo = {
          schema: 'public',
          name,
          objectId: Number(r.id),
          sourceSchema: str(r.sch),
          sourceName: str(r.name),
          rows: num(r.rows_est),
          bytes: num(r.bytes),
          memoryOptimized: num(r.mem) === 1,
          temporal: num(r.temporal) ?? 0,
          indexes: 0,
          primaryKey: false,
          uniques: 0,
          references: [],
        };
        this.tableInfo.set(name, info);
        this.byId.set(info.objectId, info);
      }
      const indexes = await this.run(INDEX_SUMMARY_SQL).catch(() => [] as Row[]);
      const refs = await this.run(REFERENCES_SQL).catch(() => [] as Row[]);
      for (const ix of indexes) {
        const t = this.byId.get(Number(ix.id));
        if (!t) continue;
        if (num(ix.pk) === 1) t.primaryKey = true;
        else {
          t.indexes = (t.indexes ?? 0) + 1;
          if (num(ix.uq) === 1) t.uniques = (t.uniques ?? 0) + 1;
        }
      }
      for (const ref of refs) {
        const t = this.byId.get(Number(ref.id));
        const target = this.byId.get(Number(ref.ref));
        // As the other relational sources list them: the schema the table lands in, then its name.
        if (t && target && t.references.length < MAX_REFERENCES) t.references.push(`public.${target.name}`);
      }
      this.loaded = true;
    }
    return [...this.tableInfo.values()];
  }

  /** Tables that land under another name (schema_table) because two schemas hold the same name. */
  renamed(): Array<{ from: string; to: string }> {
    return [...this.tableInfo.values()].filter((t) => t.name !== t.sourceName).map((t) => ({ from: `${t.sourceSchema}.${t.sourceName}`, to: t.name }));
  }

  /** Views, routines, triggers, CHECK constraints, sequences, synonyms and types: named (the first 200 of each) and counted. */
  async notMigrated(): Promise<NotMigratedEntry[]> {
    await this.tables();
    const out: NotMigratedEntry[] = [];
    for (const name of this.collisions.slice(0, NOT_MIGRATED_NAMED)) {
      out.push({ kind: 'table', name: name.slice(0, 160), count: 1, reason: 'Another table lands under the same name in the project (schema_table), so this one is not migrated.' });
    }
    for (const q of notMigratedSql()) {
      try {
        const [c] = await this.run(q.count);
        const total = num(c?.n) ?? 0;
        if (!total) continue;
        const names = (await this.run(q.names)).map((r) => str(r.name)).filter(Boolean);
        for (const name of names.slice(0, NOT_MIGRATED_NAMED)) out.push({ kind: q.kind, name: name.slice(0, 160), count: 1, reason: q.reason });
        if (total > names.length) {
          out.push({ kind: q.kind, count: total - names.length, reason: `${q.reason} (beyond the first ${NOT_MIGRATED_NAMED}, which are listed by name)` });
        }
      } catch {
        /* a catalogue view this login cannot read: nothing to list */
      }
    }
    return out;
  }

  async introspect(): Promise<SourceCatalog> {
    const tables = await this.tables();
    return {
      units: tables.map((t) => ({ name: t.name, namespace: t.sourceSchema, kind: 'table', estimatedRows: t.rows, estimatedBytes: t.bytes })),
      notMigrated: await this.notMigrated(),
    };
  }

  /** Columns, indexes and foreign keys of `names` (target names), read in chunks, for the schema plan. */
  async catalog(names: readonly string[]): Promise<MssqlTable[]> {
    await this.tables();
    const out = new Map<number, MssqlTable>();
    for (const name of names) {
      const info = this.tableInfo.get(name);
      if (info) {
        out.set(info.objectId, {
          name, sourceSchema: info.sourceSchema, sourceName: info.sourceName, rows: info.rows, bytes: info.bytes, columns: [], indexes: [], foreignKeys: [],
        });
      }
    }
    const ids = [...out.keys()];
    for (let i = 0; i < ids.length; i += CATALOG_CHUNK) {
      const chunk = ids.slice(i, i + CATALOG_CHUNK);
      for (const r of await this.run(columnsSql(chunk))) {
        const t = out.get(Number(r.id));
        const name = str(r.name);
        if (!t || !plausibleName(name)) continue;
        const system = num(r.udt) !== 1;
        const clr = num(r.clr) === 1;
        const typeName = str(r.type_name).toLowerCase();
        t.columns.push({
          name,
          position: num(r.pos) ?? t.columns.length + 1,
          dataType: system ? typeName : clr ? 'clr' : str(r.base_type).toLowerCase(),
          userType: system ? null : `${str(r.type_schema)}.${str(r.type_name)}`,
          maxLength: typeof r.max_len === 'number' ? r.max_len : null,
          precision: num(r.prec),
          scale: num(r.scale),
          nullable: num(r.nullable) === 1,
          identity: num(r.ident) === 1,
          identitySeed: strOrNull(r.seed),
          identityIncrement: strOrNull(r.incr),
          identityLast: strOrNull(r.last_value),
          computed: num(r.computed) === 1,
          default: strOrNull(r.dflt),
          collation: strOrNull(r.coll),
          generatedAlways: num(r.gen) ?? 0,
        } satisfies MssqlColumn);
      }
      const indexes = new Map<string, MssqlIndex>();
      for (const r of await this.run(indexesSql(chunk))) {
        const t = out.get(Number(r.id));
        const name = str(r.name);
        const col = str(r.col);
        if (!t || !plausibleName(name) || !plausibleName(col)) continue;
        const key = `${t.name}\u0000${str(r.ix)}`;
        let ix = indexes.get(key);
        if (!ix) {
          ix = {
            name,
            unique: num(r.uq) === 1,
            primaryKey: num(r.pk) === 1,
            type: num(r.kind) ?? 0,
            filtered: num(r.filtered) === 1,
            disabled: num(r.disabled) === 1,
            columns: [],
          };
          indexes.set(key, ix);
          t.indexes.push(ix);
        }
        // A clustered columnstore lists every column with key_ordinal 0; only key columns (ordinal > 0) are keys.
        const included = num(r.inc) === 1 || (num(r.ord) ?? 0) === 0;
        ix.columns.push({ name: col, desc: num(r.dsc) === 1, included });
      }
      const fks = new Map<string, MssqlForeignKey>();
      const readKeys = () => this.run(foreignKeysSql(chunk));
      const keyRows = await readKeys().catch(readKeys).catch(() => {
        for (const id of chunk) this.foreignKeysUnread.push(out.get(id)!.name);
        return [] as Row[];
      });
      for (const r of keyRows) {
        const t = out.get(Number(r.id));
        const name = str(r.name);
        if (!t || !plausibleName(name)) continue;
        const key = `${t.name}\u0000${str(r.fk_id)}`;
        let fk = fks.get(key);
        if (!fk) {
          const ref = this.byId.get(Number(r.ref_id));
          fk = {
            name,
            columns: [],
            refTable: ref ? ref.name : null,
            refColumns: [],
            onUpdate: num(r.on_update) ?? 0,
            onDelete: num(r.on_delete) ?? 0,
            disabled: num(r.disabled) === 1,
          };
          fks.set(key, fk);
          t.foreignKeys.push(fk);
        }
        fk.columns.push(str(r.col));
        fk.refColumns.push(str(r.ref_col));
      }
    }
    return [...out.values()];
  }

  private sourceTable(table: string): string {
    const info = this.tableInfo.get(table);
    if (!info) throw new Error(`"${table}" is not a table of the source database`);
    return mssqlTable(info.sourceSchema, info.sourceName);
  }

  /**
   * A table's rows into `COPY public."table" (...) FROM STDIN` on `target` (a connection of the project database, as
   * the project's role), converted value by value (mssql-types.ts). The target's COPY is one statement: a failure
   * leaves the table as it was. The driver is paused while the COPY is behind (back pressure).
   */
  async copyTable(table: string, mappings: readonly ColumnMapping[], target: Pick<PoolClient, 'query'>, opts: CopyOptions = {}): Promise<CopyResult> {
    const from = this.sourceTable(table);
    if (!mappings.length) throw new Error(`"${table}" has no columns to copy`);
    if (!plausiblePgName(table)) throw new Error(`"${table}" cannot be a PostgreSQL table name`);
    const conn = await this.connection();
    const meter = this.meter!;
    const select = mappings.map(selectExpression).join(', ');
    const columns = mappings.map((m) => quoteIdent(m.column)).join(', ');
    let bytes = 0;
    let sourceRows = 0;
    let stall: ReturnType<typeof setTimeout> | undefined;
    const stallMs = this.opts.stallMs ?? 60_000;
    meter.expect(this.limits.maxRowBytes);

    let paused = false;
    let request: Request | null = null;
    const src = new Readable({
      objectMode: true,
      highWaterMark: 256,
      read() {
        if (paused && request) {
          paused = false;
          request.resume();
        }
      },
    });
    src.on('error', () => undefined);
    request = new Request(`SELECT ${select} FROM ${from}`, (err) => {
      if (meter.error) src.destroy(meter.error);
      else if (err) src.destroy(err);
      else src.push(null);
    });
    request.on('row', (cols: Array<{ value: unknown }>) => {
      meter.progress();
      if (!src.push(cols.map((c) => c.value)) && !paused) {
        paused = true;
        request!.pause();
      }
    });
    const dst = target.query(copyFrom(`COPY public.${quoteIdent(table)} (${columns}) FROM STDIN`) as any) as unknown as ReturnType<typeof copyFrom>;
    let pending: string[] = [];
    let pendingBytes = 0;
    const convert = new Transform({
      writableObjectMode: true,
      transform(row: unknown[], _enc, cb) {
        try {
          if (opts.isCancelled?.()) return cb(new CopyStopped('cancelled'));
          const line = copyLine(mappings, row);
          sourceRows++;
          const n = Buffer.byteLength(line);
          bytes += n;
          if (opts.maxBytes && bytes > opts.maxBytes) return cb(new CopyStopped('too_large'));
          opts.onBytes?.(n);
          arm();
          pending.push(line);
          pendingBytes += n;
          if (pendingBytes >= 256 * 1024) {
            const chunk = pending.join('');
            pending = [];
            pendingBytes = 0;
            return cb(null, chunk);
          }
          cb();
        } catch (err) {
          cb(err as Error);
        }
      },
      flush(cb) {
        cb(null, pending.length ? pending.join('') : undefined);
      },
    });
    const arm = () => {
      if (stall) clearTimeout(stall);
      stall = setTimeout(() => convert.destroy(new CopyStopped('stalled')), stallMs);
      stall.unref?.();
    };
    arm();
    try {
      conn.execSqlBatch(request);
      await pipeline(src, convert, dst);
      if (meter.error) throw meter.error;
      return { sourceRows, rows: Number(dst.rowCount ?? 0), bytes };
    } catch (err) {
      const failure = meter.error ?? err;
      // The answer may still be in flight: the connection is thrown away, the next table reconnects.
      this.dropConnection();
      throw failure;
    } finally {
      if (stall) clearTimeout(stall);
    }
  }

  /*
   * count() and rows() are the SourceSession contract every source implements (source.ts); the run copies with
   * copyTable. They read on the same snapshot.
   */
  async count(unit: string): Promise<SourceCount> {
    if (!(await this.tables(), this.tableInfo.has(unit))) return { count: null, method: 'unavailable' };
    try {
      const [r] = await this.run(`SELECT COUNT_BIG(*) AS n FROM ${this.sourceTable(unit)}`, 600_000);
      return { count: num(r?.n), method: 'exact' };
    } catch {
      return { count: null, method: 'unavailable' };
    }
  }

  /** Rows as objects, 1000 at a time; `after` is the number of rows to skip. */
  async *rows(unit: string, after?: Cursor): AsyncIterable<Batch> {
    if (!(await this.tables(), this.tableInfo.has(unit))) return;
    let position = typeof after === 'number' && after > 0 ? Math.floor(after) : 0;
    for (;;) {
      const rows = await this.run(`SELECT * FROM ${this.sourceTable(unit)} ORDER BY (SELECT NULL) OFFSET ${position} ROWS FETCH NEXT 1000 ROWS ONLY`);
      if (!rows.length) return;
      position += rows.length;
      yield { unit, records: rows, cursor: position, bytes: Buffer.byteLength(JSON.stringify(rows)) };
      if (rows.length < 1000) return;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    const conn = this.conn && !this.dead ? this.conn : null;
    if (conn) {
      // Never reconnect to say goodbye: only a live connection rolls back, on a short timer.
      if (this.inTransaction) await this.run('IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION', 2000).catch(() => undefined);
      if (this.conn === conn && !this.dead) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2000);
          timer.unref?.();
          conn.once('end', () => {
            clearTimeout(timer);
            resolve();
          });
          try {
            conn.close();
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
      }
    }
    this.closed = true;
    this.dropConnection();
  }
}

/** The SQL Server source kind (target: the project's relational database; no proposal step). */
export class MssqlSource implements MigrationSource<MssqlCredentials> {
  readonly kind = 'mssql' as const;
  readonly target = 'RELATIONAL' as const;
  readonly requiresProposal = false;

  constructor(private readonly opts: MssqlOpenOptions = {}) {}

  async open(creds: MssqlCredentials, dial: SafeDialer): Promise<MssqlSession> {
    return MssqlSession.open(creds, dial, this.opts);
  }
}
