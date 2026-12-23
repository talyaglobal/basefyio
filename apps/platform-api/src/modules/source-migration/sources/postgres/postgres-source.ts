import { Pool, type PoolClient, type PoolConfig } from 'pg';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { from as copyFrom, to as copyTo } from 'pg-copy-streams';
import { SafeDialError, type SafeDialer } from '../../net/safe-dial';
import type { PgWireLimits } from '../../net/pg-wire-meter';
import { connectFailure, SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { dumpSchemaWithChild, type PgDumpResult } from '../../schema/pg-dump-child';
import type { PgDumpBinary } from '../../schema/pg-dump-binaries';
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
import { ALLOWED_EXTENSIONS } from '../../../projects/project-database.service';
import type { SourceTableInfo } from '../../../projects/migration-table-selection.util';
import type { PostgresCredentials } from './postgres-credentials';
import { MAX_LISTED_DATABASES } from '../../database-list';
import {
  COPY_COLUMNS_SQL,
  DATABASE_NAMES_SQL,
  DATABASES_SQL,
  EXTENSIONS_SQL,
  MAINTENANCE_DATABASES,
  MAX_SOURCE_TABLES,
  MIN_SOURCE_VERSION_NUM,
  NOT_MIGRATED_NAMED,
  NOT_MIGRATED_SQL,
  SEQUENCES_SQL,
  SUMMARY_SQL,
  TABLES_SQL,
  VERSION_SQL,
  versionLabel,
} from './postgres-catalog';

/**
 * A PostgreSQL database as a migration source (plan: migration-sources, section 2(a)).
 *
 * Every connection goes through the safe dialer (`pgPoolConfig`): the name is resolved and checked on each
 * connect, the socket goes to the checked address, TLS is required and verified against the name unless the user
 * explicitly chose to trust the certificate. Every transaction is READ ONLY and the sessions default to read
 * only, so nothing this code sends can change the source.
 *
 * One snapshot for the whole copy: a holder connection opens a REPEATABLE READ READ ONLY transaction and exports
 * its snapshot; each table is copied on a worker connection that imports it (`SET TRANSACTION SNAPSHOT`), and the
 * schema dump reads it too (`pg_dump --snapshot`). A worker that fails mid-table is thrown away and the next table
 * gets a fresh one on the same snapshot. Where a server cannot export snapshots (some poolers, old standbys) each
 * table is read in its own transaction and the report says so.
 */

/** Fixed texts the user sees for each failure; never server text (plan, section 3, Credentials). */
export const POSTGRES_ERROR_MESSAGES: Record<SourceErrorCode, string> = {
  // Every failure before sign-in has one text and one code (net/connect-failure.ts).
  unreachable: SOURCE_CONNECT_FAILED,
  tls_failed: SOURCE_CONNECT_FAILED,
  auth_failed: 'The server refused the user name, password or database name.',
  not_supported: 'This server version cannot be migrated.',
  timeout: SOURCE_CONNECT_FAILED,
  not_allowed: SOURCE_CONNECT_FAILED,
};

const TLS_CODE = /^(?:ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH)/;
const NET_CODES = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT']);

/**
 * A driver or dialer error as a fixed code. Everything before sign-in (an address we refuse, a name that does not
 * resolve, refused, reset or timed out, any TLS failure) is the one connect failure, so the answers cannot be used
 * to map which hosts and ports exist (plan, section 3, Abuse cases); the reason is kept for our log.
 */
export function classifyPostgresError(err: unknown): SourceError {
  if (err instanceof SourceError) return err;
  if (err instanceof SafeDialError) return connectFailure(`dial:${err.code}`, err);
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code : '';
  const message = String(e?.message ?? '');
  if (code === '28P01' || code === '28000' || code === '3D000' || code === '42501' || code === '53300') {
    const out = new SourceError('auth_failed', POSTGRES_ERROR_MESSAGES.auth_failed);
    // Our side only: which refusal it was (a listing tries the next maintenance database on a missing one).
    (out as { sqlState?: string }).sqlState = code;
    return out;
  }
  if (TLS_CODE.test(code) || /does not support SSL|certificate|self[- ]signed|Hostname\/IP does not match|SSL/i.test(message)) {
    return connectFailure('tls', err);
  }
  if (NET_CODES.has(code) || /timeout|timed out|terminated|ended unexpectedly/i.test(message)) {
    return connectFailure(`network:${code || 'timeout'}`, err);
  }
  return connectFailure('network', err);
}

export interface PostgresOpenOptions {
  /** Connect timeout per connection, ms (plan: 10 s). */
  connectTimeoutMs?: number;
  /** Statement timeout for catalogue reads, ms (plan: 120 s). The table copies have none: a stall timer ends them. */
  statementTimeoutMs?: number;
  /** A copy whose source sends nothing for this long is stopped (plan: idle 60 s). */
  stallMs?: number;
  /** Test seam for the schema dump (the pg_dump child). */
  dumpSchema?: typeof dumpSchemaWithChild;
  /** Extensions a project may have (default: the platform's allowlist). */
  allowedExtensions?: ReadonlySet<string>;
  /** Largest single protocol message the source may send (default MIGRATION_PG_MAX_MESSAGE_BYTES, 8 MiB). */
  maxMessageBytes?: number;
  /** Largest answer to one query, COPY aside (default MIGRATION_PG_MAX_RESPONSE_BYTES, 32 MiB). */
  maxResponseBytes?: number;
  /** Our own timer on every query but a COPY (default MIGRATION_PG_QUERY_TIMEOUT_MS, 130 s). */
  queryTimeoutMs?: number;
}

/** After sign-in, a source that sends more than a migration reads in one answer (net/pg-wire-meter.ts). */
export const SOURCE_SENT_TOO_MUCH = 'The source sent more data than allowed.';

const MIB = 1024 * 1024;
export const DEFAULT_PG_MAX_MESSAGE_BYTES = 8 * MIB;
export const DEFAULT_PG_MAX_RESPONSE_BYTES = 32 * MIB;
export const DEFAULT_PG_QUERY_TIMEOUT_MS = 130_000;

function envInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(String(raw ?? '').trim());
  return String(raw ?? '').trim() && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/**
 * What a source connection may receive (net/pg-wire-meter.ts). A limit hit before sign-in is the single connect
 * failure; after it, too much data reads as SOURCE_SENT_TOO_MUCH and a query with no answer as the connect failure.
 */
export function pgWireLimits(opts: PostgresOpenOptions = {}, env: NodeJS.ProcessEnv = process.env): PgWireLimits {
  return {
    maxMessageBytes: opts.maxMessageBytes ?? envInt(env.MIGRATION_PG_MAX_MESSAGE_BYTES, DEFAULT_PG_MAX_MESSAGE_BYTES, 64 * 1024, 256 * MIB),
    maxResponseBytes: opts.maxResponseBytes ?? envInt(env.MIGRATION_PG_MAX_RESPONSE_BYTES, DEFAULT_PG_MAX_RESPONSE_BYTES, MIB, 1024 * MIB),
    queryTimeoutMs: opts.queryTimeoutMs ?? envInt(env.MIGRATION_PG_QUERY_TIMEOUT_MS, DEFAULT_PG_QUERY_TIMEOUT_MS, 1000, 30 * 60_000),
    error: (kind, signedIn) => {
      if (!signedIn || kind === 'timeout' || kind === 'protocol') return connectFailure(`wire:${kind}${signedIn ? '' : ':before-sign-in'}`);
      const err = new SourceError('unreachable', SOURCE_SENT_TOO_MUCH);
      (err as { reason?: string }).reason = `wire:${kind}`;
      return err;
    },
  };
}

export interface PostgresTableInfo extends SourceTableInfo {
  /** 'r' table, 'p' partitioned table. */
  kind: 'r' | 'p';
  bytes: number | null;
  /** Partitions of a partitioned table (their rows are copied through it). */
  partitions: string[];
  /** Row-level security hides rows from this login: only what it can see is read. */
  rlsFiltered: boolean;
}

export interface PostgresSummary extends SourceSummary {
  versionNum: number;
  major: number;
  encoding: string;
  database: string;
  inRecovery: boolean;
}

export interface CopyResult {
  /** Rows the source sent. */
  sourceRows: number;
  /** Rows the target accepted. */
  rows: number;
  bytes: number;
}

export interface CopyOptions {
  isCancelled?: () => boolean;
  /** Stop when this many bytes have passed (the size cap). */
  maxBytes?: number;
  onBytes?: (n: number) => void;
}

export class CopyStopped extends Error {
  constructor(readonly reason: 'cancelled' | 'too_large' | 'stalled') {
    super(reason === 'cancelled' ? 'cancelled' : reason === 'too_large' ? 'size limit reached' : 'the source stopped sending data');
    this.name = 'CopyStopped';
  }
}

const SNAPSHOT_ID = /^[0-9A-Fa-f]{1,16}(?:-[0-9A-Fa-f]{1,16}){1,3}$/;

export function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/** A name a server can really have: not empty, no NUL, at most 63 bytes (NAMEDATALEN - 1). */
function plausibleName(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && !v.includes('\u0000') && Buffer.byteLength(v) <= 63;
}

/** Most references kept per table in the listing (the pick and the warnings need no more). */
const MAX_REFERENCES = 200;

export const TOO_MANY_TABLES = `The source has more than ${MAX_SOURCE_TABLES} tables in its public schema; a migration can copy up to ${MAX_SOURCE_TABLES}.`;

/** A count or size from the source; a negative one (which could offset another table's) reads as unknown. */
function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export class PostgresSession implements SourceSession {
  private worker: PoolClient | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private tableInfo = new Map<string, PostgresTableInfo>();
  private closed = false;
  /** The exported snapshot every read shares, or null when the server could not export one. */
  snapshot: string | null = null;

  private constructor(
    private readonly creds: PostgresCredentials,
    private readonly dial: SafeDialer,
    private readonly opts: PostgresOpenOptions,
    private readonly holderPool: Pool,
    private readonly workerPool: Pool,
    private holder: PoolClient,
  ) {}

  static async open(creds: PostgresCredentials, dial: SafeDialer, opts: PostgresOpenOptions = {}): Promise<PostgresSession> {
    const base = {
      host: creds.host,
      port: creds.port,
      user: creds.user,
      password: creds.password,
      database: creds.database,
      max: 1,
      connectionTimeoutMillis: opts.connectTimeoutMs ?? 10_000,
      idleTimeoutMillis: 60_000,
      application_name: 'basefyio-migration',
      keepAlive: true,
    };
    // Both pools meter what the source sends and time every query but a COPY on our side: a hostile server ignores
    // statement_timeout and can announce messages of 2 GiB (net/pg-wire-meter.ts).
    const statementTimeoutMs = opts.statementTimeoutMs ?? 120_000;
    // Our timer defaults to MIGRATION_PG_QUERY_TIMEOUT_MS (130 s: the 120 s statement_timeout and some slack); a
    // caller that sets its own statement timeout gets 10 s more than that.
    const wire = pgWireLimits(
      opts.statementTimeoutMs !== undefined && opts.queryTimeoutMs === undefined ? { ...opts, queryTimeoutMs: statementTimeoutMs + 10_000 } : opts,
    );
    const holderPool = new Pool(dial.pgPoolConfig({ ...base, statement_timeout: statementTimeoutMs } as PoolConfig & { host: string; port: number }, creds.tls, wire));
    const workerPool = new Pool(dial.pgPoolConfig({ ...base, statement_timeout: 0 } as PoolConfig & { host: string; port: number }, creds.tls, wire));
    // A pool reports a dropped idle client on its own; without a listener that would crash the process.
    holderPool.on('error', () => undefined);
    workerPool.on('error', () => undefined);
    let holder: PoolClient | null = null;
    try {
      holder = await holderPool.connect();
      holder.on('error', () => undefined);
      await holder.query('set default_transaction_read_only = on');
      await holder.query('begin isolation level repeatable read read only');
      const session = new PostgresSession(creds, dial, opts, holderPool, workerPool, holder);
      await session.exportSnapshot();
      session.startHeartbeat();
      return session;
    } catch (err) {
      holder?.release(true);
      await holderPool.end().catch(() => undefined);
      await workerPool.end().catch(() => undefined);
      throw classifyPostgresError(err);
    }
  }

  private async exportSnapshot(): Promise<void> {
    // Not in a savepoint: a snapshot cannot be exported from a subtransaction. A refused export aborts the
    // transaction, so a fresh one is opened for the catalogue reads.
    try {
      const { rows } = await this.holder.query<{ id: string }>('select pg_export_snapshot() as id');
      const id = rows[0]?.id;
      this.snapshot = typeof id === 'string' && SNAPSHOT_ID.test(id) ? id : null;
    } catch {
      this.snapshot = null;
      await this.holder.query('rollback');
      await this.holder.query('begin isolation level repeatable read read only');
    }
  }

  /** The holder idles in its transaction for hours; a ping keeps it (and the snapshot) from being dropped as idle. */
  private startHeartbeat(): void {
    this.heartbeat = setInterval(() => {
      this.holder.query('select 1').catch(() => undefined);
    }, 30_000);
    this.heartbeat.unref?.();
  }

  secrets(): string[] {
    return [this.creds.password];
  }

  async summary(): Promise<PostgresSummary> {
    const { rows } = await this.holder.query(SUMMARY_SQL);
    const r = rows[0] ?? {};
    const versionNum = Number(r.version_num);
    const tables = await this.tables();
    const known = tables.filter((t) => t.rows != null);
    return {
      version: versionLabel(r.version, versionNum),
      versionNum,
      major: Math.floor(versionNum / 10000),
      encoding: String(r.encoding ?? ''),
      database: String(r.database ?? this.creds.database),
      inRecovery: r.in_recovery === true,
      bytes: num(r.bytes),
      counts: {
        units: tables.length,
        rows: known.length ? known.reduce((n, t) => n + (t.rows ?? 0), 0) : null,
      },
      // A standby cannot be written to, whatever the login may do on the primary.
      canWrite: r.in_recovery !== true && (r.superuser === true || r.table_write === true),
    };
  }

  /** The `public` tables with their keys, sizes and partitions, read once per session. */
  async tables(): Promise<PostgresTableInfo[]> {
    if (this.tableInfo.size === 0) {
      const { rows } = await this.holder.query(TABLES_SQL);
      // TABLES_SQL reads one row past the cap, so a source over it is told apart without reading all of it.
      if (rows.length > MAX_SOURCE_TABLES) throw new SourceError('not_supported', TOO_MANY_TABLES);
      for (const r of rows) {
        if (!plausibleName(r.name)) continue;
        this.tableInfo.set(String(r.name), {
          schema: 'public',
          name: String(r.name),
          kind: r.kind === 'p' ? 'p' : 'r',
          rows: num(r.rows),
          bytes: num(r.bytes),
          indexes: Number(r.indexes ?? 0),
          primaryKey: !!r.primary_key,
          uniques: Number(r.uniques ?? 0),
          references: Array.isArray(r.references) ? r.references.slice(0, MAX_REFERENCES).map(String) : [],
          partitions: Array.isArray(r.partitions) ? r.partitions.map(String) : [],
          rlsFiltered: r.rls_filtered === true,
        });
      }
    }
    return [...this.tableInfo.values()];
  }

  async extensions(): Promise<Array<{ name: string; schema: string }>> {
    const { rows } = await this.holder.query(EXTENSIONS_SQL);
    return rows.map((r) => ({ name: String(r.name), schema: String(r.schema) }));
  }

  /** What the source holds that this migration will not bring, known before the copy. */
  async notMigrated(): Promise<NotMigratedEntry[]> {
    const out: NotMigratedEntry[] = [];
    const read = async <T>(sql: string): Promise<T[]> => {
      await this.holder.query('savepoint nm');
      try {
        const { rows } = await this.holder.query(sql);
        await this.holder.query('release savepoint nm');
        return rows as T[];
      } catch {
        await this.holder.query('rollback to savepoint nm');
        return [];
      }
    };
    const allowed = this.opts.allowedExtensions ?? ALLOWED_EXTENSIONS;

    // Names over all kinds stop at NOT_MIGRATED_NAMED; each list's rest is one counted entry (each query reads at
    // most that many rows and the full count in `total`).
    let named = 0;
    const listed = <T,>(
      kind: string,
      rows: T[],
      entry: (row: T) => NotMigratedEntry,
      rest: string,
      extra = 0,
    ) => {
      let unnamed = extra;
      for (const row of rows) {
        if (named < NOT_MIGRATED_NAMED) {
          named++;
          out.push(entry(row));
        } else {
          unnamed++;
        }
      }
      const total = Number((rows[0] as { total?: unknown } | undefined)?.total);
      if (Number.isFinite(total) && total > rows.length) unnamed += Math.floor(total - rows.length);
      if (unnamed > 0) out.push({ kind, count: unnamed, reason: `${rest} (beyond the first ${NOT_MIGRATED_NAMED} objects, which are listed by name)` });
    };

    const [roles] = await read<{ n: number }>(NOT_MIGRATED_SQL.roles);
    if (roles?.n) out.push({ kind: 'role', count: Number(roles.n), reason: 'Roles and their grants are not migrated; the project has its own roles.' });
    listed(
      'schema',
      await read<{ name: string; tables: number; total: number }>(NOT_MIGRATED_SQL.schemas),
      (s) => ({ kind: 'schema', name: String(s.name), count: Number(s.tables), reason: 'Only the public schema is migrated.' }),
      'Only the public schema is migrated',
    );
    const foreignExts = (await this.extensions().catch(() => [] as Array<{ name: string; schema: string }>)).filter((e) => !allowed.has(e.name));
    listed('extension', foreignExts, (e) => ({ kind: 'extension', name: e.name, count: 1, reason: 'Not available in a basefyio project.' }), 'Not available in a basefyio project');
    const [lo] = await read<{ n: number }>(NOT_MIGRATED_SQL.largeObjects);
    if (lo?.n) out.push({ kind: 'large_object', count: Number(lo.n), reason: 'Large objects are not migrated.' });
    listed(
      'foreign table',
      await read<{ name: string; total: number }>(NOT_MIGRATED_SQL.foreignTables),
      (f) => ({ kind: 'foreign table', name: String(f.name), count: 1, reason: 'Foreign tables point at another server and are not migrated.' }),
      'Foreign tables point at another server and are not migrated',
    );
    listed(
      'function',
      await read<{ name: string; language: string; total: number }>(NOT_MIGRATED_SQL.functions),
      (f) => ({
        kind: 'function',
        name: String(f.name),
        count: 1,
        reason: `Written in ${String(f.language).slice(0, 30)}, which a project database does not run.`,
      }),
      'Written in a language a project database does not run',
    );
    listed(
      'policy',
      await read<{ name: string; total: number }>(NOT_MIGRATED_SQL.policies),
      (p) => ({ kind: 'policy', name: String(p.name), count: 1, reason: 'It names roles that exist only at the source.' }),
      'It names roles that exist only at the source',
    );
    const [et] = await read<{ n: number }>(NOT_MIGRATED_SQL.eventTriggers);
    if (et?.n) out.push({ kind: 'event trigger', count: Number(et.n), reason: 'Event triggers need a superuser and are not migrated.' });
    const [pub] = await read<{ n: number }>(NOT_MIGRATED_SQL.publications);
    if (pub?.n) out.push({ kind: 'publication', count: Number(pub.n), reason: 'Replication publications are not migrated.' });
    return out;
  }

  async introspect(): Promise<SourceCatalog> {
    const tables = await this.tables();
    return {
      units: tables.map((t) => ({
        name: `public.${t.name}`,
        namespace: 'public',
        kind: 'table',
        estimatedRows: t.rows,
        estimatedBytes: t.bytes,
      })),
      notMigrated: await this.notMigrated(),
    };
  }

  async sequences(): Promise<Array<{ name: string; lastValue: string }>> {
    await this.holder.query('savepoint seq');
    try {
      const { rows } = await this.holder.query(SEQUENCES_SQL);
      await this.holder.query('release savepoint seq');
      return rows.map((r) => ({ name: String(r.name), lastValue: String(r.last_value) }));
    } catch {
      await this.holder.query('rollback to savepoint seq');
      return [];
    }
  }

  /**
   * The `public` schema as `pg_dump --schema-only` writes it, without the tables in `excludeTables`
   * ("public.name"), read at the copy's snapshot when there is one. `client` is the pg_dump picked for the
   * source's version (pickPgDump); without it the one on PATH runs.
   */
  async dumpSchema(sourceMajor: number, excludeTables: readonly string[] = [], client?: PgDumpBinary): Promise<PgDumpResult> {
    const target = await this.dial.check(this.creds.host, this.creds.port);
    const dump = this.opts.dumpSchema ?? dumpSchemaWithChild;
    const args = (snapshot?: string) => ({
      password: this.creds.password,
      tls: this.creds.tls,
      sourceMajor,
      schemas: ['public'],
      excludeTables,
      ...(client ? { bin: client.bin, clientMajor: async () => client.major } : {}),
      ...(snapshot ? { snapshot } : {}),
    });
    const target2 = { ...target, user: this.creds.user, database: this.creds.database };
    if (this.snapshot) {
      const first = await dump(target2, args(this.snapshot));
      if (first.sql) return first;
    }
    // Without the snapshot (a pooler may not carry it to pg_dump's connection): the schema is read as it is now.
    return dump({ ...(await this.dial.check(this.creds.host, this.creds.port)), user: this.creds.user, database: this.creds.database }, args());
  }

  private async workerClient(): Promise<PoolClient> {
    if (this.closed) throw new SourceError('unreachable', POSTGRES_ERROR_MESSAGES.unreachable);
    if (this.worker) return this.worker;
    let client: PoolClient;
    try {
      client = await this.workerPool.connect();
    } catch (err) {
      throw classifyPostgresError(err);
    }
    client.on('error', () => undefined);
    await client.query('set default_transaction_read_only = on');
    this.worker = client;
    return client;
  }

  /** Throw the worker away (after a failure mid-statement its protocol state is unknown). */
  private dropWorker(): void {
    if (!this.worker) return;
    this.worker.release(true);
    this.worker = null;
  }

  /** A READ ONLY transaction on the worker, on the shared snapshot when there is one. */
  private async beginOnSnapshot(client: PoolClient): Promise<void> {
    await client.query('begin isolation level repeatable read read only');
    // The id was checked against SNAPSHOT_ID when exported; SET TRANSACTION SNAPSHOT takes no parameters.
    if (this.snapshot) await client.query(`set transaction snapshot '${this.snapshot}'`);
  }

  /**
   * The columns a COPY carries, quoted here: the source sends names only (COPY_COLUMNS_SQL), never SQL that is
   * pasted into a statement. Null when there are none, or when the answer is not a list of names a server can have.
   */
  async copyColumns(table: string): Promise<string | null> {
    const { rows } = await this.holder.query<{ columns: unknown }>(COPY_COLUMNS_SQL, [table]);
    const names = rows[0]?.columns;
    if (!Array.isArray(names) || names.length === 0 || names.length > 1600 || !names.every(plausibleName)) return null;
    return names.map(quoteIdent).join(', ');
  }

  /**
   * `COPY (SELECT …) TO STDOUT` at the source piped into `COPY … FROM STDIN` on `target` (a connection of the
   * project database, as the project's role). Text format, so values pass through each server's own type input
   * and output; generated columns are left to the target. The target's COPY is one statement: a failure leaves
   * the table as it was.
   */
  async copyTable(table: string, target: Pick<PoolClient, 'query'>, opts: CopyOptions = {}): Promise<CopyResult> {
    const info = (await this.tables(), this.tableInfo.get(table));
    if (!info) throw new Error(`"${table}" is not a table of the source's public schema`);
    const columns = await this.copyColumns(table);
    if (!columns) throw new Error(`"${table}" has no columns to copy`);
    const ident = `public.${quoteIdent(table)}`;
    // ONLY for a plain table: rows of tables that inherit from it are theirs. A partitioned table is read whole.
    const fromClause = `${info.kind === 'r' ? 'ONLY ' : ''}${ident}`;

    const client = await this.workerClient();
    let bytes = 0;
    let stall: ReturnType<typeof setTimeout> | undefined;
    const stallMs = this.opts.stallMs ?? 60_000;
    try {
      await this.beginOnSnapshot(client);
      const src = client.query(copyTo(`COPY (SELECT ${columns} FROM ${fromClause}) TO STDOUT`));
      // Until the pipeline owns it, an error on the source stream (the worker dropped below) must not go unheard.
      src.on('error', () => undefined);
      const dst = target.query(copyFrom(`COPY ${ident} (${columns}) FROM STDIN`) as any) as unknown as ReturnType<typeof copyFrom>;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          bytes += chunk.length;
          if (opts.isCancelled?.()) return cb(new CopyStopped('cancelled'));
          if (opts.maxBytes && bytes > opts.maxBytes) return cb(new CopyStopped('too_large'));
          opts.onBytes?.(chunk.length);
          arm();
          cb(null, chunk);
        },
      });
      const arm = () => {
        if (stall) clearTimeout(stall);
        stall = setTimeout(() => meter.destroy(new CopyStopped('stalled')), stallMs);
        stall.unref?.();
      };
      arm();
      await pipeline(src, meter, dst);
      await client.query('commit');
      return { sourceRows: src.rowCount, rows: dst.rowCount, bytes };
    } catch (err) {
      this.dropWorker();
      throw err;
    } finally {
      if (stall) clearTimeout(stall);
    }
  }

  /*
   * count(), rows() and introspect() are the SourceSession contract every source implements (source.ts); the
   * PostgreSQL run itself does not call them (it copies with COPY and reconciles from COPY's row counts). They stay
   * so this source can be driven through the shared contract like the other one, read on the same snapshot as the
   * copy, and postgres-migration.pg.spec.ts exercises each against a real server (exact count, batches, resume).
   */
  async count(unit: string): Promise<SourceCount> {
    const table = unit.replace(/^public\./, '');
    const info = (await this.tables(), this.tableInfo.get(table));
    if (!info) return { count: null, method: 'unavailable' };
    const client = await this.workerClient();
    try {
      await this.beginOnSnapshot(client);
      const { rows } = await client.query(`select count(*)::bigint as n from ${info.kind === 'r' ? 'ONLY ' : ''}public.${quoteIdent(table)}`);
      await client.query('commit');
      return { count: Number(rows[0]?.n ?? 0), method: 'exact' };
    } catch {
      this.dropWorker();
      return { count: null, method: 'unavailable' };
    }
  }

  /** Rows as objects, 1000 at a time, through a cursor on the snapshot; `after` is the number of rows to skip. */
  async *rows(unit: string, after?: Cursor): AsyncIterable<Batch> {
    const table = unit.replace(/^public\./, '');
    const info = (await this.tables(), this.tableInfo.get(table));
    if (!info) return;
    const client = await this.workerClient();
    let position = typeof after === 'number' && after > 0 ? Math.floor(after) : 0;
    let finished = false;
    try {
      await this.beginOnSnapshot(client);
      await client.query(`declare mig_rows no scroll cursor for select * from ${info.kind === 'r' ? 'ONLY ' : ''}public.${quoteIdent(table)}`);
      if (position > 0) await client.query(`move forward ${position} from mig_rows`);
      for (;;) {
        const { rows } = await client.query(`fetch 1000 from mig_rows`);
        if (!rows.length) break;
        position += rows.length;
        yield { unit, records: rows, cursor: position, bytes: Buffer.byteLength(JSON.stringify(rows)) };
      }
      await client.query('commit');
      finished = true;
    } finally {
      // A failure, or a reader that stopped early: the transaction and its cursor are still open on the worker.
      if (!finished) this.dropWorker();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.dropWorker();
    await this.holder.query('rollback').catch(() => undefined);
    this.holder.release();
    await this.holderPool.end().catch(() => undefined);
    await this.workerPool.end().catch(() => undefined);
  }
}

/** What a validate without a database reads: the version and the databases this login may connect to. */
export interface PostgresDatabaseListing {
  version: string;
  versionNum: number;
  major: number;
  rows: Array<{ name: unknown; bytes?: unknown }>;
  /** The server has more than MAX_LISTED_DATABASES of them (one row past the cap came back). */
  more: boolean;
}

/** SQLSTATEs that mean "not this database" rather than "not this login": the next maintenance database is tried. */
const TRY_NEXT_DATABASE = new Set(['3D000', '42501', '28000']);

/**
 * The databases on the server, read without naming one: one connection (through the safe dialer, metered and timed
 * like every other) to a maintenance database (MAINTENANCE_DATABASES, in order), the session made read only, then
 * two catalogue reads. Nothing of any database's own tables is read.
 */
export async function listPostgresDatabases(creds: PostgresCredentials, dial: SafeDialer, opts: PostgresOpenOptions = {}): Promise<PostgresDatabaseListing> {
  const statementTimeoutMs = opts.statementTimeoutMs ?? 120_000;
  const wire = pgWireLimits(
    opts.statementTimeoutMs !== undefined && opts.queryTimeoutMs === undefined ? { ...opts, queryTimeoutMs: statementTimeoutMs + 10_000 } : opts,
  );
  let last: SourceError | null = null;
  for (const database of MAINTENANCE_DATABASES) {
    const pool = new Pool(
      dial.pgPoolConfig(
        {
          host: creds.host,
          port: creds.port,
          user: creds.user,
          password: creds.password,
          database,
          max: 1,
          connectionTimeoutMillis: opts.connectTimeoutMs ?? 10_000,
          idleTimeoutMillis: 10_000,
          application_name: 'basefyio-migration',
          statement_timeout: statementTimeoutMs,
        } as PoolConfig & { host: string; port: number },
        creds.tls,
        wire,
      ),
    );
    pool.on('error', () => undefined);
    let client: PoolClient | null = null;
    try {
      try {
        client = await pool.connect();
      } catch (err) {
        last = classifyPostgresError(err);
        if (last.code === 'auth_failed' && TRY_NEXT_DATABASE.has(String((last as { sqlState?: string }).sqlState ?? ''))) continue;
        throw last;
      }
      client.on('error', () => undefined);
      await client.query('set default_transaction_read_only = on');
      const { rows: v } = await client.query(VERSION_SQL);
      const versionNum = Number(v[0]?.version_num);
      let rows: Array<{ name: unknown; bytes?: unknown }>;
      try {
        rows = (await client.query(DATABASES_SQL)).rows;
      } catch (err) {
        // A size the server cannot read (a database dropped meanwhile) must not hide the list: the names alone.
        if (err instanceof SourceError) throw err;
        rows = (await client.query(DATABASE_NAMES_SQL)).rows;
      }
      return {
        version: versionLabel(v[0]?.version, versionNum),
        versionNum,
        major: Math.floor(versionNum / 10000),
        rows: rows.slice(0, MAX_LISTED_DATABASES),
        more: rows.length > MAX_LISTED_DATABASES,
      };
    } catch (err) {
      throw classifyPostgresError(err);
    } finally {
      client?.release(true);
      await pool.end().catch(() => undefined);
    }
  }
  throw last ?? new SourceError('auth_failed', POSTGRES_ERROR_MESSAGES.auth_failed);
}

/** The PostgreSQL source kind (target: the project's relational database; no proposal step). */
export class PostgresSource implements MigrationSource<PostgresCredentials> {
  readonly kind = 'postgres' as const;
  readonly target = 'RELATIONAL' as const;
  readonly requiresProposal = false;

  constructor(private readonly opts: PostgresOpenOptions = {}) {}

  async open(creds: PostgresCredentials, dial: SafeDialer): Promise<PostgresSession> {
    return PostgresSession.open(creds, dial, this.opts);
  }
}

export function isSupportedVersion(versionNum: number): boolean {
  return Number.isFinite(versionNum) && versionNum >= MIN_SOURCE_VERSION_NUM;
}
