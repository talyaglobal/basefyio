import { createConnection, type Connection } from 'mysql2';
import type { Socket } from 'net';
import { Transform } from 'stream';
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
import type { MysqlCredentials } from './mysql-credentials';
import { MAX_LISTED_DATABASES, plausibleDatabaseName } from '../../database-list';
import {
  CATALOG_CHUNK,
  columnsSql,
  databaseSizesSql,
  DATABASES_SQL,
  foreignKeysSql,
  indexSummarySql,
  isSupportedVersion,
  MAX_SOURCE_TABLES,
  mysqlIdent,
  NOT_MIGRATED_NAMED,
  notMigratedSql,
  parseVersion,
  referencesSql,
  SETTINGS_SQL,
  sizeSql,
  statisticsSql,
  tablesSql,
  UNSUPPORTED_VERSION,
  VERSION_SQL,
  writeAccessSql,
} from './mysql-catalog';
import type { MysqlForeignKey, MysqlIndex, MysqlTable } from './mysql-schema';
import { copyLine, type ColumnMapping, type MysqlColumn, type ValueStats } from './mysql-types';

/**
 * A MySQL database as a migration source (plan: migration-sources, section 2(c)); also MariaDB, PlanetScale and
 * other servers that speak the MySQL protocol.
 *
 * The connection: the safe dialer resolves and checks the name and opens the TCP socket to the checked address;
 * mysql2 then runs on that socket and upgrades it to TLS before it sends the user name (a server that does not offer
 * TLS is refused, verification against the name the user gave unless the user chose to trust the certificate).
 * LOCAL INFILE, multiple statements and compression are off; the parser is the driver's static one (no code
 * generated from column definitions a server sends); every value is read as raw bytes. What the server sends is
 * metered: before sign-in, between two rows of a copy, and for each catalogue answer (see MysqlWireLimits).
 *
 * Read only and one snapshot: the session runs `START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY` and reads
 * every table on that one connection. A table whose copy fails ends the connection (its rows are still in flight);
 * the next table reconnects in a new snapshot, and the report says so.
 */

export const MYSQL_ERROR_MESSAGES: Record<SourceErrorCode, string> = {
  unreachable: SOURCE_CONNECT_FAILED,
  tls_failed: SOURCE_CONNECT_FAILED,
  auth_failed: 'The server refused the user name, password or database name.',
  not_supported: UNSUPPORTED_VERSION,
  timeout: SOURCE_CONNECT_FAILED,
  not_allowed: SOURCE_CONNECT_FAILED,
};

/** After sign-in, a source that sends more than a migration reads in one answer. */
export const SOURCE_SENT_TOO_MUCH = 'The source sent more data than allowed.';

const AUTH_ERRNOS = new Set([1044, 1045, 1049, 1130, 1131, 1132, 1203, 1040, 1251, 3159, 1698, 1227, 1142, 1143, 3118]);
const AUTH_CODES = new Set([
  'ER_ACCESS_DENIED_ERROR',
  'ER_DBACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
  'ER_HOST_NOT_PRIVILEGED',
  'ER_NOT_SUPPORTED_AUTH_MODE',
  'ER_TOO_MANY_USER_CONNECTIONS',
  'ER_CON_COUNT_ERROR',
  'ER_ACCESS_DENIED_NO_PASSWORD_ERROR',
  'ER_ACCOUNT_HAS_BEEN_LOCKED',
  'AUTH_SWITCH_PLUGIN_ERROR',
]);
const TLS_CODE = /^(?:ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH|ERR_OSSL|HANDSHAKE_NO_SSL_SUPPORT|HANDSHAKE_SSL_ERROR)/;
const NET_CODES = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST']);

/**
 * A driver or dialer error as a fixed code. Every failure before sign-in (a refused address, a name that does not
 * resolve, refused, reset or silent, any TLS failure, a server without TLS) is the one connect failure, so the
 * answers cannot map hosts and ports; the reason is kept for our log. A refused login is told apart, as for the
 * other sources.
 */
export function classifyMysqlError(err: unknown): SourceError {
  if (err instanceof SourceError) return err;
  if (err instanceof SafeDialError) return connectFailure(`dial:${err.code}`, err);
  const e = err as { code?: unknown; errno?: unknown; message?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code : '';
  const errno = typeof e?.errno === 'number' ? e.errno : -1;
  const message = String(e?.message ?? '');
  if (AUTH_CODES.has(code) || AUTH_ERRNOS.has(errno)) return new SourceError('auth_failed', MYSQL_ERROR_MESSAGES.auth_failed);
  if (TLS_CODE.test(code) || /certificate|self[- ]signed|does not support secure connection|SSL|TLS/i.test(message)) return connectFailure('tls', err);
  if (NET_CODES.has(code) || /timeout|timed out|closed the connection|ended unexpectedly/i.test(message)) {
    return connectFailure(`network:${code || 'timeout'}`, err);
  }
  return connectFailure('network', err);
}

export interface MysqlWireLimits {
  /** What the server may send before sign-in completes (greeting, auth switches). */
  handshakeBytes: number;
  /** The largest answer to one catalogue query. */
  maxResponseBytes: number;
  /** The most bytes a copy may receive between two rows: the largest row. */
  maxRowBytes: number;
  /** Our own timer on catalogue queries (a server may never answer). */
  queryTimeoutMs: number;
}

const MIB = 1024 * 1024;
export const DEFAULT_MYSQL_MAX_RESPONSE_BYTES = 32 * MIB;
export const DEFAULT_MYSQL_MAX_ROW_BYTES = 64 * MIB;
export const DEFAULT_MYSQL_QUERY_TIMEOUT_MS = 130_000;

function envInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(String(raw ?? '').trim());
  return String(raw ?? '').trim() && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function mysqlWireLimits(over: Partial<MysqlWireLimits> = {}, env: NodeJS.ProcessEnv = process.env): MysqlWireLimits {
  return {
    handshakeBytes: over.handshakeBytes ?? MIB,
    maxResponseBytes: over.maxResponseBytes ?? envInt(env.MIGRATION_MYSQL_MAX_RESPONSE_BYTES, DEFAULT_MYSQL_MAX_RESPONSE_BYTES, MIB, 1024 * MIB),
    maxRowBytes: over.maxRowBytes ?? envInt(env.MIGRATION_MYSQL_MAX_ROW_BYTES, DEFAULT_MYSQL_MAX_ROW_BYTES, MIB, 1024 * MIB),
    queryTimeoutMs: over.queryTimeoutMs ?? envInt(env.MIGRATION_MYSQL_QUERY_TIMEOUT_MS, DEFAULT_MYSQL_QUERY_TIMEOUT_MS, 1000, 30 * 60_000),
  };
}

/**
 * Counts what the server sends, at the driver's packet parser (after TLS), against the current limit. Past it the
 * connection is torn down at once; the driver's own error is replaced by ours. mysql2 assembles a packet (and a
 * packet split over 16 MiB frames) in memory before it parses it, so the count, not the packet length a server
 * announces, is what bounds memory.
 */
export class WireMeter {
  private count = 0;
  private limit: number;
  signedIn = false;
  error: SourceError | null = null;

  constructor(
    private readonly limits: MysqlWireLimits,
    private readonly onTrip: () => void,
  ) {
    this.limit = limits.handshakeBytes;
  }

  private proxy: object | null = null;

  /**
   * Put the meter in front of the connection's packet parser. The parser swaps its own `execute` as it moves between
   * header and payload states, so wrapping that method would be undone by the first partial packet; the
   * connection's reference to the parser is replaced instead (both the plain and the TLS stream call
   * `packetParser.execute`). Fails closed if the driver no longer has a parser where we expect it.
   */
  attach(conn: Connection): void {
    const holder = conn as unknown as { packetParser?: { execute?: (chunk: Buffer) => void } };
    const parser = holder.packetParser;
    if (!parser || typeof parser.execute !== 'function') throw new Error('the MySQL driver cannot be metered');
    const metered = (chunk: Buffer) => {
      if (this.error) return;
      this.count += chunk.length;
      if (this.count > this.limit) return this.trip(`wire:too-large${this.signedIn ? '' : ':before-sign-in'}`);
      parser.execute!(chunk);
    };
    this.proxy = new Proxy(parser, {
      get(target, prop) {
        if (prop === 'execute') return metered;
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    holder.packetParser = this.proxy as typeof parser;
  }

  /** Fails closed if the driver replaced its parser (it does so only for compression, which is off). */
  assertAttached(conn: Connection): void {
    if (!this.proxy || (conn as unknown as { packetParser?: unknown }).packetParser !== this.proxy) {
      throw new Error('the MySQL driver cannot be metered');
    }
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

export interface MysqlOpenOptions {
  connectTimeoutMs?: number;
  /** A copy whose source sends nothing for this long is stopped (plan: idle 60 s). */
  stallMs?: number;
  limits?: Partial<MysqlWireLimits>;
}

export interface MysqlTableInfo extends SourceTableInfo {
  bytes: number | null;
  autoIncrement: string | null;
  /** Storage engine, lower case ("innodb", "myisam"). */
  engine: string;
}

export interface MysqlSummary extends SourceSummary {
  major: number;
  minor: number;
  mariadb: boolean;
  vitess: boolean;
  database: string;
  charset: string;
}

export interface CopyResult {
  sourceRows: number;
  rows: number;
  bytes: number;
  zeroDates: number;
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
  if (v === null || v === undefined) return null;
  const n = Number(Buffer.isBuffer(v) ? v.toString('latin1') : v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function str(v: unknown): string {
  if (v === null || v === undefined) return '';
  return Buffer.isBuffer(v) ? v.toString('utf8') : String(v);
}

function strOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : str(v);
}

/** A name a MySQL server can really have: 1 to 64 characters, no NUL. */
function plausibleName(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 64 && !v.includes('\u0000');
}

const MAX_REFERENCES = 200;

/** The driver's current stream (the TLS socket once upgraded). */
const streamOf = (conn: Connection) => (conn as unknown as { stream?: { destroy?: () => void } }).stream;

export class MysqlSession implements SourceSession {
  private conn: Connection | null = null;
  private socket: Socket | null = null;
  private meter: WireMeter | null = null;
  private closed = false;
  private tableInfo = new Map<string, MysqlTableInfo>();
  /** Picked tables whose foreign keys the server did not list, also not on a second try; the report names them. */
  readonly foreignKeysUnread: string[] = [];
  private version: ReturnType<typeof parseVersion> | null = null;
  private readonly limits: MysqlWireLimits;
  /** All reads share one consistent snapshot (false: the server refused it, or a reconnect started a new one). */
  snapshot = false;
  /** The session reconnected after a failed table (a new snapshot from then on). */
  reconnected = false;

  private constructor(
    private readonly creds: MysqlCredentials,
    private readonly dial: SafeDialer,
    private readonly opts: MysqlOpenOptions,
  ) {
    this.limits = mysqlWireLimits(opts.limits);
  }

  static async open(creds: MysqlCredentials, dial: SafeDialer, opts: MysqlOpenOptions = {}): Promise<MysqlSession> {
    const session = new MysqlSession(creds, dial, opts);
    await session.connect();
    return session;
  }

  secrets(): string[] {
    return [this.creds.password];
  }

  private async connect(): Promise<void> {
    if (this.closed) throw new SourceError('unreachable', MYSQL_ERROR_MESSAGES.unreachable);
    let conn: Connection | null = null;
    let socket: Socket | null = null;
    let meter: WireMeter | null = null;
    try {
      const dialed = await this.dial.connectTcp(this.creds.host, this.creds.port);
      socket = dialed.socket;
      socket.on('error', () => undefined);
      socket.setKeepAlive(true, 30_000);
      const ssl = this.dial.mysqlSsl(dialed.target.host, this.creds.tls);
      const verified = !!ssl && ssl.rejectUnauthorized === true;
      const sock = socket;
      conn = createConnection({
        // The checked socket; the name only names the server for TLS (SNI and the certificate check).
        stream: sock,
        host: dialed.target.host,
        port: this.creds.port,
        user: this.creds.user,
        password: this.creds.password,
        // No database: a validate that lists the server's databases signs in without selecting one.
        ...(this.creds.database ? { database: this.creds.database } : {}),
        ...(ssl ? { ssl } : {}),
        connectTimeout: this.opts.connectTimeoutMs ?? 10_000,
        // The server may ask for a local file (LOCAL INFILE): the capability is not offered, and with no stream
        // factory the driver never opens one.
        flags: ['-LOCAL_FILES', '-MULTI_STATEMENTS'],
        multipleStatements: false,
        compress: false,
        // The static parsers: no code generated from what a server announces.
        disableEval: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
        dateStrings: true,
        jsonStrings: true,
        decimalNumbers: false,
        timezone: 'Z',
        charset: 'UTF8MB4_UNICODE_CI',
        // A password in the clear only inside TLS whose certificate was verified (plan, section 3).
        enableCleartextPlugin: verified,
        allowPublicKeyRetrieval: false,
        connectAttributes: { program_name: 'basefyio-migration' },
      } as Parameters<typeof createConnection>[0]);
      conn.on('error', () => undefined);
      const c = conn;
      meter = new WireMeter(this.limits, () => {
        streamOf(c)?.destroy?.();
        sock.destroy();
      });
      meter.attach(conn);
      await new Promise<void>((resolve, reject) => c.connect((err) => (err ? reject(err) : resolve())));
      meter.assertAttached(conn);
      meter.signedIn = true;
      this.conn = conn;
      this.socket = socket;
      this.meter = meter;
      await this.setup();
    } catch (err) {
      const reason = meter?.error ?? err;
      socket?.destroy();
      this.conn = null;
      this.socket = null;
      throw classifyMysqlError(reason);
    }
  }

  /** UTC, a longer write timeout (a paused copy), the version, and the read-only snapshot. */
  private async setup(): Promise<void> {
    await this.exec("SET SESSION time_zone = '+00:00'");
    await this.exec('SET SESSION net_write_timeout = 600').catch(() => undefined);
    const [v] = await this.run<{ version: unknown }>(VERSION_SQL);
    const settings = (await this.run<{ comment: unknown }>(SETTINGS_SQL).catch(() => []))[0];
    this.version = parseVersion(str(v?.version), str(settings?.comment));
    if (!isSupportedVersion(this.version)) throw new SourceError('not_supported', UNSUPPORTED_VERSION);
    // Vitess (PlanetScale) caps the rows of one answer unless the session streams.
    if (this.version.vitess) await this.exec("SET workload = 'olap'").catch(() => undefined);
    await this.exec('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ').catch(() => undefined);
    try {
      await this.exec('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      this.snapshot = !this.reconnected;
    } catch {
      this.snapshot = false;
      try {
        await this.exec('START TRANSACTION READ ONLY');
      } catch {
        await this.exec('SET SESSION TRANSACTION READ ONLY');
      }
    }
  }

  private live(): Connection {
    if (this.closed || !this.conn) throw new SourceError('unreachable', MYSQL_ERROR_MESSAGES.unreachable);
    return this.conn;
  }

  /** The current connection can still take a command. */
  private alive(): boolean {
    const state = (this.conn as unknown as { state?: string } | null)?.state;
    return !!this.conn && state !== 'error' && state !== 'disconnected';
  }

  /**
   * The connection for the next command: a new one (and a new snapshot, which the report states) after a failed
   * copy or a query that timed out ended the last.
   */
  private async connection(): Promise<Connection> {
    if (this.alive()) return this.conn!;
    this.dropConnection();
    this.reconnected = true;
    this.snapshot = false;
    await this.connect();
    return this.live();
  }

  /** Throw the connection away (rows of an abandoned answer are still in flight). */
  private dropConnection(only?: Connection): void {
    if (only && this.conn !== only) return;
    const socket = this.socket;
    if (this.conn) streamOf(this.conn)?.destroy?.();
    socket?.destroy();
    this.conn = null;
    this.socket = null;
    this.meter = null;
  }

  /**
   * A catalogue query: buffered, at most maxResponseBytes, and timed on our side. A query the server does not answer
   * in time ends the connection (the driver would queue every later command behind it); the next command reconnects.
   */
  private async run<T = Record<string, unknown>>(sql: string, timeoutMs = this.limits.queryTimeoutMs): Promise<T[]> {
    const conn = await this.connection();
    const meter = this.meter!;
    meter.assertAttached(conn);
    meter.expect(this.limits.maxResponseBytes);
    return new Promise<T[]>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        this.dropConnection(conn);
        reject(Object.assign(new Error('the source did not answer in time'), { code: 'QUERY_TIMEOUT' }));
      }, timeoutMs);
      timer.unref?.();
      conn.query({ sql, rowsAsArray: false }, (err, rows) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (meter.error) {
          this.dropConnection(conn);
          return reject(meter.error);
        }
        if (err) {
          if ((err as { fatal?: boolean }).fatal) this.dropConnection(conn);
          return reject(err);
        }
        resolve(Array.isArray(rows) ? (rows as T[]) : []);
      });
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
   * The databases this login can see (the server's own schemas left out), at most MAX_LISTED_DATABASES, with their
   * sizes when information_schema answers in time. Reads only; nothing of any database's tables.
   */
  async databases(): Promise<{ rows: Array<{ name: string; bytes: unknown }>; more: boolean }> {
    const raw = await this.run<{ name: unknown }>(DATABASES_SQL);
    const names = raw.slice(0, MAX_LISTED_DATABASES).map((r) => str(r.name)).filter(plausibleDatabaseName);
    const sizes = new Map<string, unknown>();
    let sized = false;
    if (names.length) {
      try {
        for (const r of await this.run<{ name: unknown; bytes: unknown }>(databaseSizesSql(names), MysqlSession.DATABASE_SIZES_TIMEOUT_MS)) {
          sizes.set(str(r.name), r.bytes);
        }
        sized = true;
      } catch {
        // Sizes are a nicety: the names are listed without them.
      }
    }
    // A database the size read answered nothing for has no base table this login can see: 0 bytes.
    return { rows: names.map((name) => ({ name, bytes: sizes.has(name) ? sizes.get(name) : sized ? 0 : null })), more: raw.length > MAX_LISTED_DATABASES };
  }

  async summary(): Promise<MysqlSummary> {
    const v = this.version!;
    const settings = (await this.run<{ ro: unknown; charset: unknown }>(SETTINGS_SQL).catch(() => []))[0];
    const [size] = await this.run<{ bytes: unknown; rows_est: unknown }>(sizeSql(this.creds.database)).catch(() => []);
    const tables = await this.tables();
    let canWrite = true;
    try {
      const [w] = await this.run<{ n: unknown }>(writeAccessSql(this.creds.database));
      canWrite = (num(w?.n) ?? 1) > 0;
    } catch {
      canWrite = true;
    }
    const readOnly = str(settings?.ro) === '1';
    const known = tables.filter((t) => t.rows != null);
    return {
      version: v.label,
      major: v.major,
      minor: v.minor,
      mariadb: v.mariadb,
      vitess: v.vitess,
      database: this.creds.database,
      charset: str(settings?.charset),
      bytes: num(size?.bytes),
      counts: { units: tables.length, rows: known.length ? known.reduce((n, t) => n + (t.rows ?? 0), 0) : null },
      canWrite: !readOnly && canWrite,
    };
  }

  /** The base tables with keys and sizes, read once per session. */
  async tables(): Promise<MysqlTableInfo[]> {
    if (this.tableInfo.size === 0) {
      const db = this.creds.database;
      const rows = await this.run<Record<string, unknown>>(tablesSql(db));
      if (rows.length > MAX_SOURCE_TABLES) throw new SourceError('not_supported', TOO_MANY_TABLES);
      const indexes = await this.run<Record<string, unknown>>(indexSummarySql(db)).catch(() => [] as Record<string, unknown>[]);
      const refs = await this.run<Record<string, unknown>>(referencesSql(db)).catch(() => [] as Record<string, unknown>[]);
      for (const r of rows) {
        const name = str(r.name);
        if (!plausibleName(name)) continue;
        this.tableInfo.set(name, {
          schema: 'public',
          name,
          rows: num(r.rows_est),
          bytes: num(r.bytes),
          autoIncrement: /^\d{1,20}$/.test(str(r.auto_inc)) ? str(r.auto_inc) : null,
          engine: str(r.engine).toLowerCase().slice(0, 32),
          indexes: 0,
          primaryKey: false,
          uniques: 0,
          references: [],
        });
      }
      for (const ix of indexes) {
        const t = this.tableInfo.get(str(ix.t));
        if (!t) continue;
        const name = str(ix.i);
        if (name === 'PRIMARY') t.primaryKey = true;
        else {
          t.indexes = (t.indexes ?? 0) + 1;
          if (num(ix.non_unique) === 0) t.uniques = (t.uniques ?? 0) + 1;
        }
      }
      for (const ref of refs) {
        const t = this.tableInfo.get(str(ref.t));
        const target = str(ref.r);
        // As the other relational sources list them: the schema the table lands in, then its name.
        if (t && plausibleName(target) && t.references.length < MAX_REFERENCES) t.references.push(`public.${target}`);
      }
    }
    return [...this.tableInfo.values()];
  }

  /** Views, routines, triggers, events and CHECK constraints: named (the first 200 of each) and counted. */
  async notMigrated(): Promise<NotMigratedEntry[]> {
    const out: NotMigratedEntry[] = [];
    for (const q of notMigratedSql(this.creds.database)) {
      try {
        const [c] = await this.run<{ n: unknown }>(q.count);
        const total = num(c?.n) ?? 0;
        if (!total) continue;
        const names = (await this.run<{ name: unknown }>(q.names)).map((r) => str(r.name)).filter(Boolean);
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
      units: tables.map((t) => ({ name: t.name, namespace: this.creds.database, kind: 'table', estimatedRows: t.rows, estimatedBytes: t.bytes })),
      notMigrated: await this.notMigrated(),
    };
  }

  /** Columns, indexes and foreign keys of `names`, read in chunks, for the schema plan. */
  async catalog(names: readonly string[]): Promise<MysqlTable[]> {
    await this.tables();
    const db = this.creds.database;
    const out = new Map<string, MysqlTable>();
    for (const name of names) {
      const info = this.tableInfo.get(name);
      if (info) out.set(name, { name, rows: info.rows, bytes: info.bytes, autoIncrement: info.autoIncrement, columns: [], indexes: [], foreignKeys: [] });
    }
    const list = [...out.keys()];
    let withExpression = true;
    for (let i = 0; i < list.length; i += CATALOG_CHUNK) {
      const chunk = list.slice(i, i + CATALOG_CHUNK);
      for (const r of await this.run<Record<string, unknown>>(columnsSql(db, chunk))) {
        const t = out.get(str(r.t));
        const name = str(r.name);
        if (!t || !plausibleName(name)) continue;
        t.columns.push({
          name,
          position: num(r.pos) ?? t.columns.length + 1,
          dataType: str(r.data_type).toLowerCase(),
          columnType: str(r.column_type),
          nullable: str(r.nullable).toUpperCase() === 'YES',
          default: strOrNull(r.dflt),
          extra: str(r.extra).toLowerCase(),
          charLength: num(r.char_len),
          precision: num(r.num_prec),
          scale: num(r.num_scale),
          datetimePrecision: num(r.dt_prec),
          collation: strOrNull(r.coll),
        } satisfies MysqlColumn);
      }
      let stats: Record<string, unknown>[];
      try {
        stats = await this.run(statisticsSql(db, chunk, withExpression));
      } catch (err) {
        if (!withExpression) throw err;
        // Before MySQL 8.0.13 (and on MariaDB) STATISTICS has no EXPRESSION column.
        withExpression = false;
        stats = await this.run(statisticsSql(db, chunk, false));
      }
      const indexes = new Map<string, MysqlIndex>();
      for (const r of stats) {
        const t = out.get(str(r.t));
        const name = str(r.i);
        if (!t || !plausibleName(name)) continue;
        const key = `${t.name}\u0000${name}`;
        let ix = indexes.get(key);
        if (!ix) {
          ix = { name, unique: num(r.non_unique) === 0, type: str(r.type) || 'BTREE', columns: [] };
          indexes.set(key, ix);
          t.indexes.push(ix);
        }
        const col = strOrNull(r.col);
        ix.columns.push({ name: col && r.expr == null ? col : null, subPart: num(r.sub_part), desc: str(r.coll).toUpperCase() === 'D' });
      }
      const fks = new Map<string, MysqlForeignKey>();
      const readKeys = () => this.run<Record<string, unknown>>(foreignKeysSql(db, chunk));
      const keyRows = await readKeys().catch(readKeys).catch(() => {
        this.foreignKeysUnread.push(...chunk);
        return [] as Record<string, unknown>[];
      });
      for (const r of keyRows) {
        const t = out.get(str(r.t));
        const name = str(r.name);
        if (!t || !plausibleName(name)) continue;
        const key = `${t.name}\u0000${name}`;
        let fk = fks.get(key);
        if (!fk) {
          fk = { name, columns: [], refSchema: str(r.ref_schema), refTable: str(r.ref_table), refColumns: [], onUpdate: str(r.on_update), onDelete: str(r.on_delete) };
          fks.set(key, fk);
          t.foreignKeys.push(fk);
        }
        fk.columns.push(str(r.col));
        fk.refColumns.push(str(r.ref_col));
      }
    }
    return [...out.values()];
  }

  /**
   * The tinyint(1) columns of `table` that hold only 0, 1 and NULL (they become boolean). One scan of the table on
   * the snapshot, stopped by the server after 5 minutes (MySQL's MAX_EXECUTION_TIME hint; MariaDB's
   * max_statement_time); a column that is not checked in time stays smallint.
   */
  async booleanColumns(table: string, candidates: readonly string[]): Promise<Set<string>> {
    if (!candidates.length) return new Set();
    const v = this.version!;
    const checks = candidates.map((c, i) => `MAX(${mysqlIdent(c)} NOT IN (0, 1)) AS ${mysqlIdent(`b${i}`)}`).join(', ');
    const from = `${mysqlIdent(this.creds.database)}.${mysqlIdent(table)}`;
    const sql = v.mariadb
      ? `SET STATEMENT max_statement_time = 300 FOR SELECT ${checks} FROM ${from}`
      : `SELECT /*+ MAX_EXECUTION_TIME(300000) */ ${checks} FROM ${from}`;
    try {
      const [row] = await this.run<Record<string, unknown>>(sql, 320_000);
      return new Set(candidates.filter((_c, i) => row && row[`b${i}`] !== undefined && num(row[`b${i}`]) !== 1));
    } catch {
      return new Set();
    }
  }

  /**
   * A table's rows into `COPY public."table" (...) FROM STDIN` on `target` (a connection of the project database, as
   * the project's role), converted value by value (mysql-types.ts). The target's COPY is one statement: a failure
   * leaves the table as it was.
   */
  async copyTable(table: string, mappings: readonly ColumnMapping[], target: Pick<PoolClient, 'query'>, opts: CopyOptions = {}): Promise<CopyResult> {
    if (!this.tableInfo.has(table)) throw new Error(`"${table}" is not a table of the source database`);
    if (!mappings.length) throw new Error(`"${table}" has no columns to copy`);
    const conn = await this.connection();
    const meter = this.meter!;
    meter.assertAttached(conn);
    const select = mappings.map((m) => (m.readAsText ? `ST_AsText(${mysqlIdent(m.column)})` : mysqlIdent(m.column))).join(', ');
    const columns = mappings.map((m) => quoteIdent(m.column)).join(', ');
    const stats: ValueStats = { zeroDates: 0 };
    let bytes = 0;
    let sourceRows = 0;
    let stall: ReturnType<typeof setTimeout> | undefined;
    const stallMs = this.opts.stallMs ?? 60_000;
    meter.expect(this.limits.maxRowBytes);
    const query = conn.query({ sql: `SELECT ${select} FROM ${mysqlIdent(this.creds.database)}.${mysqlIdent(table)}`, rowsAsArray: true, typeCast: false });
    query.on('result', () => meter.progress());
    const src = query.stream({ highWaterMark: 256 });
    src.on('error', () => undefined);
    const dst = target.query(copyFrom(`COPY public.${quoteIdent(table)} (${columns}) FROM STDIN`) as any) as unknown as ReturnType<typeof copyFrom>;
    let pending: string[] = [];
    let pendingBytes = 0;
    const convert = new Transform({
      writableObjectMode: true,
      transform(row: Array<Buffer | null>, _enc, cb) {
        try {
          if (opts.isCancelled?.()) return cb(new CopyStopped('cancelled'));
          const line = copyLine(mappings, row, stats);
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
      await pipeline(src, convert, dst);
      if (meter.error) throw meter.error;
      return { sourceRows, rows: Number(dst.rowCount ?? 0), bytes, zeroDates: stats.zeroDates };
    } catch (err) {
      const failure = meter.error ?? err;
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
      await this.connection();
      const [r] = await this.run<{ n: unknown }>(`SELECT COUNT(*) AS n FROM ${mysqlIdent(this.creds.database)}.${mysqlIdent(unit)}`, 600_000);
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
      await this.connection();
      const rows = await this.run<Record<string, unknown>>(
        `SELECT * FROM ${mysqlIdent(this.creds.database)}.${mysqlIdent(unit)} LIMIT 1000 OFFSET ${position}`,
      );
      if (!rows.length) return;
      position += rows.length;
      yield { unit, records: rows, cursor: position, bytes: Buffer.byteLength(JSON.stringify(rows)) };
      if (rows.length < 1000) return;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    const conn = this.alive() ? this.conn : null;
    if (conn) {
      // Never reconnect to say goodbye: only a live connection rolls back, on a short timer.
      await this.run('ROLLBACK', 2000).catch(() => undefined);
      if (this.conn === conn && this.alive()) await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2000);
        timer.unref?.();
        conn.end(() => {
          clearTimeout(timer);
          resolve();
        });
      }).catch(() => undefined);
    }
    this.closed = true;
    this.dropConnection();
  }
}

/** The MySQL source kind (target: the project's relational database; no proposal step). */
export class MysqlSource implements MigrationSource<MysqlCredentials> {
  readonly kind = 'mysql' as const;
  readonly target = 'RELATIONAL' as const;
  readonly requiresProposal = false;

  constructor(private readonly opts: MysqlOpenOptions = {}) {}

  async open(creds: MysqlCredentials, dial: SafeDialer): Promise<MysqlSession> {
    return MysqlSession.open(creds, dial, this.opts);
  }
}
