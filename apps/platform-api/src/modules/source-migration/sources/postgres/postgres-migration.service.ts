import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { InjectQueue } from '@nestjs/bullmq';
import type { Job, Queue } from 'bullmq';
import { Pool, type PoolClient } from 'pg';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../prisma/prisma.service';
import { RedisService } from '../../../redis/redis.service';
import { COUNT_HIT } from '../../../../common/guards/rate-limit.guard';
import { decryptRequired, encryptRequired, isEncrypted } from '../../../../common/crypto/field-crypto';
import { platformPgSsl } from '../../../../common/pg/pg-ssl';
import { IMPORT_QUEUE } from '../../../queue/queue.module';
import type { ImportJobProgress } from '../../../queue/import.processor';
import { ProjectsService } from '../../../projects/projects.service';
import { ProjectActivityKind, ProjectActivityService } from '../../../projects/project-activity.service';
import { installAllowedExtensions } from '../../../projects/project-extension-install';
import {
  filterSchemaObjects,
  filterSchemaStatements,
  NOT_COPIED_BY_CHOICE,
  parseTableSelection,
  schemaObjectOptions,
  statementHead,
  TABLE_REF_PATTERN,
  type SchemaObjectOptions,
} from '../../../projects/migration-table-selection.util';
import { migrationFeatureGate } from '../../features';
import { publicDns, SafeDialer } from '../../net/safe-dial';
import { CONNECT_FAILURE_MS, connectFailureReason, openWithUniformFailure } from '../../net/connect-failure';
import { enqueueMigration } from '../../job/enqueue';
import { MIGRATION_TEAM_BUSY } from '../../job/team-lock';
import { importCancelKey } from '../../job/cancel-flags';
import { MIGRATIONS_UNAVAILABLE, SourceProbeClient, usesRemoteProbe } from '../../job/remote-probe';
import { installedPgDumps, MIN_SOURCE_MAJOR, pickPgDump, type PgDumpBinary } from '../../schema/pg-dump-binaries';
import { recordNotMigrated, NOT_MIGRATED_ID_SAMPLE, type ImportProgress, type TableReconciliation } from '../../progress';
import { redactSecrets } from '../../redact';
import { SourceError } from '../../source';
import { CHOOSE_DATABASE, databaseListAnswer, type DatabaseListAnswer } from '../../database-list';
import { COPIED_BEFORE_INTERRUPTION, applyDeferredSchema, applySchemaDump, finalizeSchema, reconcileTables, rowsOfEarlierRun } from '../../targets/relational-target';
import {
  credentialsFromInput,
  describeCredentials,
  deserializeCredentials,
  PostgresCredentialsError,
  serializeCredentials,
  type PostgresCredentials,
} from './postgres-credentials';
import type { StartPostgresDto, ValidatePostgresDto } from './postgres-migration.dto';
import {
  ADD_DISTINCT_TARGET,
  EXTEND_IF_OWNER,
  POSTGRES_JOB_NAME,
  POSTGRES_TEAM_LOCK_SETUP_TTL_S,
  POSTGRES_TEAM_LOCK_TTL_S,
  postgresTeamLockKey,
  releasePostgresTeamLock,
  REPLACE_IF_EQUAL,
  type RedisLike,
} from './postgres-run-keys';
import { MAX_SOURCE_TABLES } from './postgres-catalog';
import {
  CopyStopped,
  isSupportedVersion,
  listPostgresDatabases,
  POSTGRES_ERROR_MESSAGES,
  PostgresSource,
  quoteIdent,
  type PostgresOpenOptions,
  type PostgresSession,
  type PostgresTableInfo,
} from './postgres-source';
import { coded } from '../../../../common/errors/coded';
import { migrationRefusal } from '../../migration-error-codes';

export { POSTGRES_JOB_NAME };

export interface PostgresJobData {
  kind: 'postgres';
  projectId: string;
  projectName: string;
  userId: string;
  teamId: string;
  /** `user@host:port/database` (no password), for logs and the activity entry. */
  sourceLabel: string;
  /** The source credentials, sealed; cleared after the run. */
  source: string;
  dbHost: string;
  dbPort: number;
  dbUser: string;
  /** The project's own database password, sealed; cleared after the run. */
  dbPassword: string;
  dbName: string;
  /** A PostgreSQL migration always creates its project: cancelling deletes it. */
  preserveProjectOnCancel: false;
  /** Picked tables as "public.name"; absent means every table. */
  tables?: string[];
  includeIndexes: boolean;
  includeForeignKeys: boolean;
  /** The size limit at start (bytes); null for none. */
  maxSourceBytes: number | null;
  lockToken?: string;
}

/** The read-only login the hint recommends (PostgreSQL 14 and newer have pg_read_all_data). */
export const READ_ONLY_ROLE_HINT =
  "CREATE ROLE basefyio_reader LOGIN PASSWORD '…'; GRANT pg_read_all_data TO basefyio_reader; (PostgreSQL 14 or newer)";

export const WRITE_ACCESS_WARNING =
  `This login can change data at the source. The migration only reads, but a login that can only read is safer: ${READ_ONLY_ROLE_HINT}`;

class MigrationCancelledError extends Error {
  constructor() {
    super('Migration cancelled by user');
    this.name = 'MigrationCancelledError';
  }
}

const GIB = 1024 * 1024 * 1024;
/** The owner's ceiling (decision 3: Pro 50 GB); configurable, applied on top of the team plan's database size. */
export const DEFAULT_MAX_SOURCE_BYTES = 50 * GIB;

/** MIGRATION_POSTGRES_MAX_SOURCE_BYTES: bytes; unset means 50 GiB; 0 or "off" means no extra cap. */
export function envSourceCap(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = String(env.MIGRATION_POSTGRES_MAX_SOURCE_BYTES ?? '').trim().toLowerCase();
  if (!raw) return DEFAULT_MAX_SOURCE_BYTES;
  if (raw === 'off' || raw === '0') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_SOURCE_BYTES;
}

export function formatBytes(n: number): string {
  if (n >= GIB) return `${(n / GIB).toFixed(n >= 10 * GIB ? 0 : 1)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(0)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} bytes`;
}

/** Rows of every picked table, with partitions of picked partitioned tables (their statements go with them). */
export function expandWithPartitions(picked: Iterable<string>, tables: PostgresTableInfo[]): Set<string> {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const out = new Set<string>();
  for (const name of picked) {
    out.add(name);
    for (const p of byName.get(name)?.partitions ?? []) out.add(p);
  }
  return out;
}

const PG_IDENT = String.raw`(?:"(?:[^"]|""){1,128}"|[A-Za-z_][A-Za-z0-9_$]{0,127})`;
// CREATE POLICY name ON table [AS kind] [FOR command] TO roles ...: the TO clause in its place, never a "TO" inside
// the USING expression.
const POLICY_WITH_ROLES = new RegExp(
  String.raw`^\s*CREATE\s+POLICY\s+${PG_IDENT}\s+ON\s+${PG_IDENT}(?:\s*\.\s*${PG_IDENT})?(?:\s+AS\s+[A-Za-z]+)?(?:\s+FOR\s+[A-Za-z]+)?\s+TO\s+(${PG_IDENT}(?:\s*,\s*${PG_IDENT}){0,63})`,
  'i',
);
const NEUTRAL_ROLES = new Set(['public', 'current_user', 'current_role', 'session_user']);
const FOREIGN_LANGUAGE = /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s[\s\S]*?\bLANGUAGE\s+"?([A-Za-z0-9_]+)"?/i;
const SAFE_LANGUAGES = new Set(['sql', 'plpgsql']);

/**
 * Statements left out of the schema: a policy that names roles of the source (roles are not migrated, so it could
 * never attach), and a function in a language a project database does not run (C, untrusted procedural
 * languages). Both are listed under "Not migrated" from the catalogue.
 */
export function isLeftOutStatement(raw: string): boolean {
  const head = statementHead(raw);
  const policy = POLICY_WITH_ROLES.exec(head);
  if (policy) {
    const roles = policy[1].split(',').map((r) => r.trim().replace(/^"|"$/g, '').toLowerCase());
    if (roles.some((r) => !NEUTRAL_ROLES.has(r))) return true;
  }
  const fn = FOREIGN_LANGUAGE.exec(head);
  if (fn && !SAFE_LANGUAGES.has(fn[1].toLowerCase())) return true;
  return false;
}

/** The major version in a server_version_num ("170002" -> 17), or null. */
export function majorOf(versionNum: unknown): number | null {
  const n = Number(versionNum);
  return Number.isFinite(n) && n >= 100000 ? Math.floor(n / 10000) : null;
}

/** Why a source's version cannot be migrated, with the range this server supports. */
export function unsupportedVersionMessage(sourceMajor: number, installed: readonly PgDumpBinary[]): string {
  if (!installed.length) return 'The schema copy is not available on this server right now.';
  const newest = installed[installed.length - 1].major;
  const label = Number.isFinite(sourceMajor) && sourceMajor > 0 ? `PostgreSQL ${sourceMajor}` : 'a PostgreSQL version this server does not know';
  return `The source runs ${label}; this server can copy from PostgreSQL ${MIN_SOURCE_MAJOR} to ${newest}.`;
}

/** The warning for a source newer than the project's server, or null when it is not newer. */
export function newerSourceWarning(sourceMajor: number, destinationMajor: number | null): string | null {
  if (destinationMajor === null || sourceMajor <= destinationMajor) return null;
  return (
    `The source runs PostgreSQL ${sourceMajor}, which is newer than the PostgreSQL ${destinationMajor} of your new project. ` +
    `Tables and data copy as usual, but an object that uses a feature added after PostgreSQL ${destinationMajor} may not copy; ` +
    'each one that does not is listed by name under Not migrated.'
  );
}

const OBJECT_NAME = String.raw`((?:"(?:[^"]|""){1,128}"|[A-Za-z_][A-Za-z0-9_$]{0,127})(?:\s*\.\s*(?:"(?:[^"]|""){1,128}"|[A-Za-z_][A-Za-z0-9_$]{0,127}))?)`;
const CREATE_OBJECT = new RegExp(
  String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:UNIQUE\s+|UNLOGGED\s+|CONSTRAINT\s+)?` +
    String.raw`(MATERIALIZED\s+VIEW|TABLE|INDEX|VIEW|FUNCTION|PROCEDURE|AGGREGATE|TYPE|DOMAIN|SEQUENCE|TRIGGER|POLICY|RULE|COLLATION|STATISTICS|TEXT\s+SEARCH\s+[A-Za-z]+|OPERATOR\s+CLASS|OPERATOR\s+FAMILY)\s+` +
    String.raw`(?:IF\s+NOT\s+EXISTS\s+)?(?:CONCURRENTLY\s+)?${OBJECT_NAME}`,
  'i',
);
const ADD_CONSTRAINT = new RegExp(String.raw`^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${OBJECT_NAME}\s+ADD\s+CONSTRAINT\s+${OBJECT_NAME}`, 'i');
const ALTER_OBJECT = new RegExp(String.raw`^\s*ALTER\s+(TABLE|SEQUENCE|VIEW|MATERIALIZED\s+VIEW|FUNCTION|TYPE|DOMAIN|INDEX)\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${OBJECT_NAME}`, 'i');
const COMMENT_ON = /^\s*COMMENT\s+ON\s+([A-Za-z]+(?:\s+(?:VIEW|CLASS|FAMILY))?)\s/i;

/** `public."Order Totals"` -> `Order Totals`: each identifier unquoted, the public schema dropped. */
const displayName = (raw: string) =>
  (raw.match(/"(?:[^"]|"")+"|[^\s."]+/g) ?? [])
    .map((part) => (part.startsWith('"') ? part.slice(1, -1).replace(/""/g, '"') : part))
    .filter((part, i, all) => !(i === 0 && all.length > 1 && part === 'public'))
    .join('.')
    .slice(0, 128);

/** What a schema statement creates or changes, by kind and name, for the "Not migrated" list. Never server text. */
export function statementObject(raw: string): { kind: string; name?: string } {
  const head = statementHead(raw);
  const create = CREATE_OBJECT.exec(head);
  if (create) return { kind: create[1].replace(/\s+/g, ' ').toLowerCase(), name: displayName(create[2]) };
  const constraint = ADD_CONSTRAINT.exec(head);
  if (constraint) return { kind: 'constraint', name: `${displayName(constraint[1])}.${displayName(constraint[2])}` };
  const alter = ALTER_OBJECT.exec(head);
  if (alter) return { kind: `${alter[1].replace(/\s+/g, ' ').toLowerCase()} change`, name: displayName(alter[2]) };
  const comment = COMMENT_ON.exec(head);
  if (comment) return { kind: 'comment' };
  return { kind: 'schema statement' };
}

/** Named entries per run; the rest are counted in one entry, so a broken schema cannot flood the report. */
export const FAILED_STATEMENTS_NAMED = 50;
export const REFUSED_BY_PROJECT = 'The project database refused it.';

/** Records each schema statement the project refused under "Not migrated", by kind and name. */
export function failedStatementRecorder(progress: ImportProgress): (raw: string) => void {
  let named = 0;
  return (raw) => {
    if (named < FAILED_STATEMENTS_NAMED) {
      named++;
      recordNotMigrated(progress, { ...statementObject(raw), count: 1, reason: REFUSED_BY_PROJECT });
    } else {
      recordNotMigrated(progress, { kind: 'schema statement', count: 1, reason: 'The project database refused it (beyond the first 50, which are listed by name).' });
    }
  };
}

/** A table as a start check reports it (through the probe queue when the worker runs the check). */
export interface PostgresStartCheckTable {
  name: string;
  bytes: number | null;
}

/** The probe's answer as start-check tables: names and sizes only, at most MAX_SOURCE_TABLES. */
export function startCheckTables(value: unknown): PostgresStartCheckTable[] {
  if (!Array.isArray(value) || value.length > MAX_SOURCE_TABLES) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
  return value
    .filter((t): t is { name: string; bytes: unknown } => !!t && typeof (t as { name?: unknown }).name === 'string')
    .map((t) => ({ name: t.name, bytes: typeof t.bytes === 'number' && Number.isFinite(t.bytes) ? t.bytes : null }));
}

/**
 * Statements of a dump that would undo the limits the migration sets on its target connection (pg_dump writes
 * `SET statement_timeout = 0;` and the like at the top): left out of the replay.
 */
const TIMEOUT_SETTINGS = String.raw`(?:statement_timeout|lock_timeout|idle_in_transaction_session_timeout|idle_session_timeout|transaction_timeout)`;
const TIMEOUT_OVERRIDE = new RegExp(
  String.raw`^\s*(?:(?:SET|RESET)\s+(?:SESSION\s+|LOCAL\s+)?"?${TIMEOUT_SETTINGS}"?\b|RESET\s+ALL\b|SELECT\s+(?:pg_catalog\s*\.\s*)?set_config\s*\(\s*'${TIMEOUT_SETTINGS}')`,
  'i',
);

export function isTimeoutOverride(raw: string): boolean {
  return TIMEOUT_OVERRIDE.test(statementHead(raw));
}

function unseal(value: string | undefined): string {
  if (!value) return '';
  return isEncrypted(value) ? decryptRequired(value) : value;
}

/** A validate answer for a named database (the list answer for none is DatabaseListAnswer). */
export type PostgresValidation = Awaited<ReturnType<PostgresMigrationService['validateDatabaseInSlot']>>;

@Injectable()
export class PostgresMigrationService {
  private readonly logger = new Logger(PostgresMigrationService.name);
  private dialer?: SafeDialer;
  /** Test seam: options for the source sessions (a spec's schema dumper). */
  protected sourceOptions: PostgresOpenOptions = {};
  /** Test seam: the pg_dump clients of this process. */
  protected pgDumps: () => Promise<PgDumpBinary[]> = installedPgDumps;
  /** Test seam: the read behind a validate without a database. */
  protected listDatabases: typeof listPostgresDatabases = listPostgresDatabases;

  /** Validate calls: per user per minute (plan, section 3). */
  static readonly VALIDATE_WINDOW_S = 60;
  static readonly VALIDATE_USER_MAX = 10;
  static readonly VALIDATE_LIMITED = 'Too many connection checks. Try again in a minute (at most 10 per minute).';
  /** Distinct source addresses per team per day (plan, section 3). */
  static readonly TARGET_WINDOW_S = 24 * 60 * 60;
  static readonly TARGET_TEAM_MAX = 20;
  static readonly TARGETS_LIMITED = 'This team has checked 20 different source servers today. Try again tomorrow.';
  /** Starts: per user and per team, every 10 minutes. */
  static readonly START_WINDOW_S = 600;
  static readonly START_USER_MAX = 5;
  static readonly START_TEAM_MAX = 10;
  static readonly START_LIMITED = 'Too many migrations started. Try again in 10 minutes.';
  /** Validations and starts open at once in this process; more answer 503 instead of queueing. */
  static MAX_CONCURRENT_SESSIONS = 4;
  /** Every pre-sign-in failure of a validate or start answers after this long (net/connect-failure.ts). */
  static CONNECT_FAILURE_MS = CONNECT_FAILURE_MS;
  private static sessionsInFlight = 0;
  /** Teams with a session open in this process: one at a time per team, so one team cannot hold every slot. */
  private static teamsInFlight = new Set<string>();
  static readonly TEAM_BUSY = 'Another connection check or start is running for this team. Try again shortly.';
  private static validatingUsers = new Set<string>();
  static readonly VALIDATE_BUSY = 'A connection check is already running for you. Wait for it to finish, then try again.';
  static readonly CANCEL_POLL_MS = 2000;
  static STOP_GRACE_MS = 30_000;
  /** Live progress: at most one write per this many ms between tables, with the last LIVE_TABLES tables. */
  static PROGRESS_EVERY_MS = 2000;
  static readonly LIVE_TABLES = 20;
  /** Owner decision 3: wall time 8 h. */
  static readonly JOB_TIMEOUT_MS = 8 * 60 * 60 * 1000;
  static readonly SWITCHED_OFF =
    'PostgreSQL migrations are switched off on this server, so this migration did not start and nothing was copied.';
  static readonly LOCK_LOST =
    'The migration lost its team lock (another start took it), so it stopped before copying anything. Start it again.';

  constructor(
    private readonly projectsService: ProjectsService,
    private readonly prisma: PrismaService,
    private readonly activity: ProjectActivityService,
    @InjectQueue(IMPORT_QUEUE) private readonly queue: Queue,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly probe?: SourceProbeClient,
  ) {}

  protected get sourceDialer(): SafeDialer {
    // Public DNS servers only, cluster names refused before any lookup (net/safe-dial.ts).
    this.dialer ??= new SafeDialer({ warn: (m) => this.logger.warn(m), publicDns: publicDns() });
    return this.dialer;
  }

  // ── Switch, membership, budgets ──────────────────────────

  async enabled(teamId: string, userId: string): Promise<boolean> {
    return migrationFeatureGate().isEnabled({ kind: 'source', source: 'postgres' }, { teamId, userId });
  }

  private async assertEnabled(teamId: string, userId: string, route: string): Promise<void> {
    if (!(await this.enabled(teamId, userId))) throw new NotFoundException(`Cannot POST ${route}`);
  }

  private async assertMember(teamId: string, userId: string): Promise<void> {
    const member = await this.prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId } } });
    if (!member) throw new NotFoundException(coded('TEAM_NOT_FOUND', 'Team not found'));
  }

  private redisClient(): RedisLike {
    if (!this.redis) throw new ServiceUnavailableException(coded('MIGRATION_START_UNAVAILABLE', 'The migration cannot be started right now. Try again shortly.'));
    return this.redis.getClient() as unknown as RedisLike;
  }

  /** Counters fail closed: without Redis no source is dialled. */
  private async count(key: string, windowS: number): Promise<number> {
    try {
      return Number(await this.redisClient().eval(COUNT_HIT, 1, key, String(windowS)));
    } catch {
      throw new ServiceUnavailableException(coded('MIGRATION_CHECK_UNAVAILABLE', 'The connection cannot be checked right now. Try again shortly.'));
    }
  }

  private async assertTargetBudget(teamId: string, creds: PostgresCredentials): Promise<void> {
    let ok: unknown;
    try {
      ok = await this.redisClient().eval(
        ADD_DISTINCT_TARGET,
        1,
        `rl:postgres-targets:team:${teamId}`,
        `${creds.host}:${creds.port}`,
        String(PostgresMigrationService.TARGET_WINDOW_S),
        String(PostgresMigrationService.TARGET_TEAM_MAX),
      );
    } catch {
      throw new ServiceUnavailableException(coded('MIGRATION_CHECK_UNAVAILABLE', 'The connection cannot be checked right now. Try again shortly.'));
    }
    if (Number(ok) !== 1) throw new HttpException(migrationRefusal(PostgresMigrationService.TARGETS_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
  }

  /** A source session slot: at most one per team and MAX_CONCURRENT_SESSIONS in all, in this process. */
  private takeSessionSlot(teamId: string, message: string): () => void {
    if (PostgresMigrationService.teamsInFlight.has(teamId)) {
      throw new HttpException(migrationRefusal(PostgresMigrationService.TEAM_BUSY), HttpStatus.TOO_MANY_REQUESTS);
    }
    if (PostgresMigrationService.sessionsInFlight >= PostgresMigrationService.MAX_CONCURRENT_SESSIONS) {
      throw new ServiceUnavailableException(migrationRefusal(message));
    }
    PostgresMigrationService.sessionsInFlight++;
    PostgresMigrationService.teamsInFlight.add(teamId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      PostgresMigrationService.sessionsInFlight--;
      PostgresMigrationService.teamsInFlight.delete(teamId);
    };
  }

  /**
   * The largest source this team may migrate: the database size of its plan as the `plans` table holds it (the
   * new project cannot hold more), capped by MIGRATION_POSTGRES_MAX_SOURCE_BYTES (default 50 GiB). Null: no limit.
   */
  async maxSourceBytes(teamId: string): Promise<number | null> {
    let planLimit: number | null = null;
    try {
      const sub = await this.prisma.subscription.findUnique({ where: { teamId }, include: { plan: true } });
      const plan = sub?.plan ?? (await this.prisma.plan.findUnique({ where: { name: 'free' } }));
      const raw = plan?.maxDbSizeBytes;
      planLimit = raw === null || raw === undefined ? null : Number(raw);
    } catch (err: any) {
      this.logger.warn(`Could not read the plan of team ${teamId} for the migration limit: ${err?.message}`);
    }
    const cap = envSourceCap();
    if (planLimit === null) return cap;
    if (cap === null) return planLimit;
    return Math.min(planLimit, cap);
  }

  private parseCredentials(dto: ValidatePostgresDto, opts: { allowNoDatabase?: boolean } = {}): PostgresCredentials {
    try {
      return credentialsFromInput(dto, opts);
    } catch (err) {
      if (err instanceof PostgresCredentialsError) throw new BadRequestException(migrationRefusal(err.message));
      throw err;
    }
  }

  /** Our log only: the code of a source failure, scrubbed of the password. */
  private logFailure(what: string, err: unknown, secrets: string[]): void {
    const code = err instanceof SourceError ? err.code : 'error';
    const reason = connectFailureReason(err);
    const raw = (err as { cause?: unknown })?.cause ?? err;
    this.logger.warn(`${what}: ${code}${reason ? ` (${reason})` : ''}: ${redactSecrets(String((raw as Error)?.message ?? raw), secrets)}`);
  }

  /**
   * A session for a request a user waits on (validate, start): every failure before sign-in reads the same and
   * answers after the same time, so the answers cannot map hosts and ports (net/connect-failure.ts).
   */
  private openForUser(creds: PostgresCredentials): Promise<PostgresSession> {
    return openWithUniformFailure(() => this.openSession(creds), {
      totalMs: PostgresMigrationService.CONNECT_FAILURE_MS,
      close: (s) => s.close().catch(() => undefined),
    });
  }

  private async openSession(creds: PostgresCredentials): Promise<PostgresSession> {
    return new PostgresSource(this.sourceOptions).open(creds, this.sourceDialer);
  }

  /**
   * The pg_dump that reads this source: the oldest installed client at least as new as the source. Refused only
   * when the source is older than 12 or newer than every client here, with the range this server supports.
   */
  private async assertVersion(major: number, versionNum: number): Promise<PgDumpBinary> {
    const installed = await this.pgDumps();
    if (!isSupportedVersion(versionNum)) {
      throw new SourceError('not_supported', unsupportedVersionMessage(major, installed));
    }
    const client = pickPgDump(installed, major);
    if (!client) throw new SourceError('not_supported', unsupportedVersionMessage(major, installed));
    return client;
  }

  /** The major version of the project's server (null when it cannot be read). */
  private async targetMajor(pool: Pool): Promise<number | null> {
    try {
      const { rows } = await pool.query<{ v: string }>(`select current_setting('server_version_num') as v`);
      return majorOf(rows[0]?.v);
    } catch {
      return null;
    }
  }

  /** The major version of the platform's own PostgreSQL, where new projects are created (null when unreadable). */
  private async platformMajor(): Promise<number | null> {
    try {
      const rows = await this.prisma.$queryRaw<Array<{ v: string }>>`select current_setting('server_version_num') as v`;
      return majorOf(rows[0]?.v);
    } catch {
      return null;
    }
  }

  // ── Validate ─────────────────────────────────────────────

  async validate(dto: ValidatePostgresDto, userId: string) {
    if (!userId) throw new ForbiddenException(coded('MIGRATION_CHECK_MEMBER_ONLY', 'A connection can only be checked by a signed-in user'));
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId, '/projects/migrate/postgres/validate');
    // No database: the answer lists the server's databases to pick from (database-list.ts).
    const creds = this.parseCredentials(dto, { allowNoDatabase: true });
    const users = PostgresMigrationService.validatingUsers;
    if (users.has(userId)) throw new HttpException(migrationRefusal(PostgresMigrationService.VALIDATE_BUSY), HttpStatus.TOO_MANY_REQUESTS);
    const release = this.takeSessionSlot(dto.teamId, 'The connection cannot be checked right now. Try again shortly.');
    users.add(userId);
    try {
      if ((await this.count(`rl:postgres-validate:user:${userId}`, PostgresMigrationService.VALIDATE_WINDOW_S)) > PostgresMigrationService.VALIDATE_USER_MAX) {
        throw new HttpException(migrationRefusal(PostgresMigrationService.VALIDATE_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
      }
      await this.assertTargetBudget(dto.teamId, creds);
      // MIGRATION_WORKER=off: the check runs in the migration worker (job/remote-probe.ts), never in this process.
      if (usesRemoteProbe()) {
        if (!this.probe) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
        return await this.probe.run<PostgresValidation | DatabaseListAnswer>('postgres-validate', { teamId: dto.teamId, source: serializeCredentials(creds) });
      }
      return await this.validateInSlot(dto.teamId, creds);
    } finally {
      users.delete(userId);
      release();
    }
  }

  /** Worker side of a `postgres-validate` probe. */
  async probeValidate(input: Record<string, unknown>) {
    return this.validateInSlot(String(input.teamId ?? ''), deserializeCredentials(String(input.source ?? ''), { allowNoDatabase: true }));
  }

  private async validateInSlot(teamId: string, creds: PostgresCredentials): Promise<PostgresValidation | DatabaseListAnswer> {
    if (!creds.database) return this.listDatabasesInSlot(creds);
    return this.validateDatabaseInSlot(teamId, creds);
  }

  /**
   * A validate without a database: the databases this login may connect to, read from a maintenance database
   * (listPostgresDatabases). The same uniform connect failure, fixed messages and version check as a validate.
   */
  private async listDatabasesInSlot(creds: PostgresCredentials): Promise<DatabaseListAnswer> {
    try {
      const listing = await openWithUniformFailure(() => this.listDatabases(creds, this.sourceDialer, this.sourceOptions), {
        totalMs: PostgresMigrationService.CONNECT_FAILURE_MS,
      });
      await this.assertVersion(listing.major, listing.versionNum);
      const warnings: string[] = [];
      if (creds.tls.trustCertificate === true) {
        warnings.push('The connection is encrypted, but the certificate was not verified because you chose to trust it.');
      }
      return databaseListAnswer({
        host: creds.host,
        user: creds.user,
        version: listing.version,
        rows: listing.rows,
        sourceCut: listing.more,
        warnings,
        verified: creds.tls.trustCertificate !== true,
      });
    } catch (err) {
      this.logFailure(`PostgreSQL database list for ${describeCredentials(creds)}`, err, [creds.password]);
      if (err instanceof HttpException) throw err;
      const code = err instanceof SourceError ? err : null;
      throw new BadRequestException(migrationRefusal(code ? code.message : POSTGRES_ERROR_MESSAGES.unreachable));
    }
  }

  private async validateDatabaseInSlot(teamId: string, creds: PostgresCredentials) {
    let session: PostgresSession | null = null;
    try {
      session = await this.openForUser(creds);
      const summary = await session.summary();
      await this.assertVersion(summary.major, summary.versionNum);
      const tables = await session.tables();
      const notMigrated = await session.notMigrated();
      const maxSourceBytes = await this.maxSourceBytes(teamId);
      const warnings = this.sourceWarnings(creds, summary.encoding, tables, session.snapshot !== null);
      const newer = newerSourceWarning(summary.major, await this.platformMajor());
      if (newer) warnings.unshift(newer);
      const tooLarge = maxSourceBytes !== null && summary.bytes !== null && summary.bytes > maxSourceBytes;
      if (tooLarge) {
        warnings.push(
          `The source database holds ${formatBytes(summary.bytes!)}; this team can migrate up to ${formatBytes(maxSourceBytes!)}. Pick fewer tables, or move to a larger plan.`,
        );
      }
      return {
        valid: true as const,
        host: creds.host,
        database: summary.database,
        user: creds.user,
        version: summary.version,
        sizeBytes: summary.bytes,
        maxSourceBytes,
        tooLarge,
        tableCount: tables.length,
        estimatedRows: summary.counts.rows,
        tables: tables.map((t) => ({
          schema: t.schema,
          name: t.name,
          rows: t.rows,
          indexes: t.indexes,
          primaryKey: t.primaryKey,
          uniques: t.uniques,
          references: t.references,
          bytes: t.bytes,
        })),
        notMigrated,
        canWrite: summary.canWrite,
        ...(summary.canWrite ? { writeWarning: WRITE_ACCESS_WARNING } : {}),
        warnings,
        tls: { verified: creds.tls.trustCertificate !== true },
      };
    } catch (err) {
      this.logFailure(`PostgreSQL validate for ${describeCredentials(creds)}`, err, [creds.password]);
      if (err instanceof HttpException) throw err;
      const code = err instanceof SourceError ? err : null;
      throw new BadRequestException(migrationRefusal(code ? code.message : POSTGRES_ERROR_MESSAGES.unreachable));
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  private sourceWarnings(creds: PostgresCredentials, encoding: string, tables: PostgresTableInfo[], snapshot: boolean): string[] {
    const out: string[] = [];
    if (creds.port === 6432 || /(^|[.-])pooler[.-]/.test(creds.host)) {
      out.push('This looks like a pooled connection. If the schema copy fails, use the direct connection of the server.');
    }
    if (encoding && encoding.toUpperCase() !== 'UTF8') {
      out.push(`The source uses the ${encoding.slice(0, 20)} encoding; text is converted to UTF-8, and a value that cannot be converted stops the copy of its table.`);
    }
    if (!snapshot) {
      out.push('This server does not share a snapshot, so each table is read in its own transaction; tables written to during the copy may not match each other.');
    }
    const filtered = tables.filter((t) => t.rlsFiltered).map((t) => t.name);
    if (filtered.length) {
      out.push(
        `Row-level security hides rows of ${filtered.length} table(s) from this login, so only the rows it can see are copied: ${filtered.slice(0, 5).join(', ')}${filtered.length > 5 ? ', …' : ''}.`,
      );
    }
    if (creds.tls.trustCertificate === true) {
      out.push('The connection is encrypted, but the certificate was not verified because you chose to trust it.');
    }
    return out;
  }

  // ── Start ────────────────────────────────────────────────

  async start(dto: StartPostgresDto, userId: string) {
    if (!userId) throw new ForbiddenException(coded('MIGRATION_START_MEMBER_ONLY', 'A migration can only be started by a signed-in user'));
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId, '/projects/migrate/postgres');
    const creds = this.parseCredentials(dto, { allowNoDatabase: true });
    // The list is a choice: a run copies one database, named.
    if (!creds.database) throw new BadRequestException(migrationRefusal(CHOOSE_DATABASE));
    let selection: Set<string> | null;
    try {
      selection = parseTableSelection(dto.tables);
    } catch (err: any) {
      throw new BadRequestException(migrationRefusal(String(err?.message ?? err)));
    }
    const release = this.takeSessionSlot(dto.teamId, 'The migration cannot be started right now. Try again shortly.');
    try {
      if ((await this.count(`rl:postgres-start:user:${userId}`, PostgresMigrationService.START_WINDOW_S)) > PostgresMigrationService.START_USER_MAX
        || (await this.count(`rl:postgres-start:team:${dto.teamId}`, PostgresMigrationService.START_WINDOW_S)) > PostgresMigrationService.START_TEAM_MAX) {
        throw new HttpException(migrationRefusal(PostgresMigrationService.START_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
      }
      await this.assertTargetBudget(dto.teamId, creds);
      const lockToken = await this.acquireTeamLock(dto.teamId);
      try {
        return await this.startLocked(dto, userId, creds, selection, lockToken);
      } catch (err) {
        await releasePostgresTeamLock(this.redis?.getClient() as unknown as RedisLike, dto.teamId, lockToken);
        throw err;
      }
    } finally {
      release();
    }
  }

  /** One migration per team (owner decision 3), as the other optional source does it: SET NX, stale lock taken over. */
  private async acquireTeamLock(teamId: string): Promise<string> {
    const busy = () => new ConflictException(migrationRefusal(MIGRATION_TEAM_BUSY));
    const client = this.redisClient();
    const key = postgresTeamLockKey(teamId);
    const token = randomUUID();
    try {
      const got = await client.set(key, token, 'EX', POSTGRES_TEAM_LOCK_SETUP_TTL_S, 'NX');
      if (got === 'OK') return token;
      const held = await client.get(key);
      const jobId = held?.split(':')[1];
      if (held && jobId) {
        const job = await this.queue.getJob(jobId);
        const state = job ? await job.getState() : 'missing';
        const finished = state === 'completed' || state === 'failed';
        const stopping = finished && Date.now() - Number(job?.finishedOn ?? 0) < PostgresMigrationService.STOP_GRACE_MS + 7_000;
        if ((finished && !stopping) || state === 'unknown' || state === 'missing') {
          const replaced = await client.eval(REPLACE_IF_EQUAL, 1, key, held, token, POSTGRES_TEAM_LOCK_SETUP_TTL_S);
          if (Number(replaced) === 1) return token;
        }
      }
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new ServiceUnavailableException(coded('MIGRATION_START_UNAVAILABLE', 'The migration cannot be started right now. Try again shortly.'));
    }
    throw busy();
  }

  private async startLocked(
    dto: StartPostgresDto,
    userId: string,
    creds: PostgresCredentials,
    selection: Set<string> | null,
    lockToken: string,
  ) {
    // Connect and measure before anything is created: bad credentials or a source over the limit leave no project.
    // MIGRATION_WORKER=off: the source is read in the migration worker (job/remote-probe.ts), never in this process.
    const maxSourceBytes = await this.maxSourceBytes(dto.teamId);
    let tables: PostgresStartCheckTable[];
    if (usesRemoteProbe()) {
      if (!this.probe) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
      tables = startCheckTables(await this.probe.run<unknown>('postgres-start-check', { source: serializeCredentials(creds) }));
    } else {
      tables = await this.startCheck(creds);
    }
    const picked = selection ? tables.filter((t) => selection.has(t.name)) : tables;
    if (selection && picked.length === 0) throw new BadRequestException(coded('MIGRATION_TABLES_GONE', 'None of the selected tables exist at the source any more. Test the connection again.'));
    const bytes = picked.reduce((n, t) => n + (t.bytes ?? 0), 0);
    if (maxSourceBytes !== null && bytes > maxSourceBytes) {
      throw new BadRequestException(
        coded('MIGRATION_TABLES_TOO_LARGE', `The selected tables hold ${formatBytes(bytes)}; this team can migrate up to ${formatBytes(maxSourceBytes)}. Pick fewer tables, or move to a larger plan.`, { size: formatBytes(bytes), max: formatBytes(maxSourceBytes) }),
      );
    }

    const options = schemaObjectOptions(dto);
    const project = await this.projectsService.create({ name: dto.name, teamId: dto.teamId }, userId, 'POSTGRES');
    const data: PostgresJobData = {
      kind: 'postgres',
      projectId: project.id,
      projectName: project.name,
      userId,
      teamId: dto.teamId,
      sourceLabel: describeCredentials(creds),
      source: encryptRequired(serializeCredentials(creds)),
      dbHost: project.dbHost,
      dbPort: project.dbPort,
      dbUser: project.dbUser,
      dbPassword: encryptRequired(project.dbPassword),
      dbName: project.dbName,
      preserveProjectOnCancel: false,
      ...(selection ? { tables: [...selection].map((t) => `public.${t}`) } : {}),
      includeIndexes: options.includeIndexes,
      includeForeignKeys: options.includeForeignKeys,
      maxSourceBytes,
      lockToken,
    };
    const job = await enqueueMigration(this.queue, POSTGRES_JOB_NAME, data, () => this.projectsService.forceDelete(project.id));
    let named: unknown;
    try {
      named = await this.redisClient().eval(
        REPLACE_IF_EQUAL,
        1,
        postgresTeamLockKey(dto.teamId),
        lockToken,
        `${lockToken}:${String(job.id)}`,
        POSTGRES_TEAM_LOCK_TTL_S,
      );
    } catch {
      named = null;
    }
    if (named !== null && Number(named) === 0) {
      await job.remove().catch(() => undefined);
      await this.projectsService.forceDelete(project.id).catch((err: any) => {
        this.logger.error(`Could not remove project ${project.id} after its PostgreSQL start lost the team lock: ${err?.message}`);
      });
      throw new ConflictException(coded('MIGRATION_LOCK_FAILED', 'The migration could not hold its team lock, so it was not started. Start it again.'));
    }
    this.logger.log(`PostgreSQL migration job ${job.id} enqueued for project ${project.id}`);
    return { jobId: job.id, project: { id: project.id, name: project.name, slug: project.slug }, reimport: false };
  }

  /** What a start checks the pick against: the version (refused here), table names and sizes, nothing else. */
  private async startCheck(creds: PostgresCredentials): Promise<PostgresStartCheckTable[]> {
    let session: PostgresSession | null = null;
    try {
      session = await this.openForUser(creds);
      const summary = await session.summary();
      await this.assertVersion(summary.major, summary.versionNum);
      return (await session.tables()).map((t) => ({ name: t.name, bytes: t.bytes }));
    } catch (err) {
      this.logFailure(`PostgreSQL start for ${describeCredentials(creds)}`, err, [creds.password]);
      if (err instanceof HttpException) throw err;
      throw new BadRequestException(migrationRefusal(err instanceof SourceError ? err.message : POSTGRES_ERROR_MESSAGES.unreachable));
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  /** Worker side of a `postgres-start-check` probe. */
  async probeStartCheck(input: Record<string, unknown>): Promise<PostgresStartCheckTable[]> {
    return this.startCheck(deserializeCredentials(String(input.source ?? '')));
  }

  // ── Run (called by the import processor) ─────────────────

  /**
   * Stops the run when its job is no longer active (the queue monitor failed it). A cancel arrives through
   * `cancelled`: the import processor's shared flag (job/cancel-flags.ts), which it copies from Redis while the job
   * runs, so a cancel answered on an api pod reaches a run in the migration worker.
   */
  private cancelWatcher(
    job: { id?: string | number | null; getState?: () => Promise<string> },
    cancelled: () => boolean,
  ): { isCancelled: () => boolean; ended: () => boolean; stop: () => void } {
    let remote = false;
    let ended = false;
    let busy = false;
    const check = async () => {
      if (typeof job.getState === 'function') {
        const state = await job.getState();
        if (state === 'failed' || state === 'completed' || state === 'unknown') {
          ended = true;
          return true;
        }
      }
      return false;
    };
    const timer =
      typeof job.getState === 'function'
        ? setInterval(() => {
            if (busy || remote) return;
            busy = true;
            check()
              .then((stop) => {
                if (stop) remote = true;
              })
              .catch(() => undefined)
              .finally(() => {
                busy = false;
              });
          }, PostgresMigrationService.CANCEL_POLL_MS)
        : null;
    timer?.unref?.();
    return { isCancelled: () => remote || cancelled(), ended: () => ended, stop: () => timer && clearInterval(timer) };
  }

  /** Whether the shared cancel flag of a job is set; an unanswered read is not a cancel (the watcher retries). */
  private async sharedCancelSet(jobId: string): Promise<boolean> {
    try {
      return Number(await this.redis?.getDurableClient().exists(importCancelKey(jobId))) > 0;
    } catch {
      return false;
    }
  }

  /** `isCancelledShared`: the import processor's cancel flag for this job (shared across processes through Redis). */
  async process(job: Job<PostgresJobData>, isCancelledShared: () => boolean): Promise<ImportProgress> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stopped = true;
        reject(new Error('Migration timed out after 8 hours'));
      }, PostgresMigrationService.JOB_TIMEOUT_MS);
    });
    const secrets: string[] = [];
    const clean = (t: string) => redactSecrets(t, secrets);
    const watcher = this.cancelWatcher(job, isCancelledShared);
    const isCancelled = () => stopped || watcher.isCancelled();
    const client = this.redis?.getClient() as unknown as RedisLike | undefined;
    let running: Promise<ImportProgress> | null = null;
    try {
      if (!(await this.enabled(job.data.teamId, job.data.userId))) throw new Error(PostgresMigrationService.SWITCHED_OFF);
      // A cancel answered before this run started (on any pod): read the shared flag once, before the processor's
      // watcher has had its first answer.
      if (isCancelledShared() || (await this.sharedCancelSet(String(job.id)))) throw new MigrationCancelledError();
      if (job.data.lockToken && client) {
        const extended = await client
          .eval(EXTEND_IF_OWNER, 1, postgresTeamLockKey(job.data.teamId), job.data.lockToken, POSTGRES_TEAM_LOCK_TTL_S)
          .catch(() => null);
        if (extended !== null && Number(extended) === 0) throw new Error(PostgresMigrationService.LOCK_LOST);
      }
      running = this.run(job, isCancelled, secrets);
      return await Promise.race([running, timeout]);
    } catch (caught: any) {
      const { projectId, userId } = job.data;
      const err =
        caught instanceof MigrationCancelledError && watcher.ended()
          ? new Error('The migration was stopped because its job was no longer active (failed by the queue monitor). Start it again.')
          : caught;
      if (err instanceof MigrationCancelledError) {
        await job.updateProgress({ step: 'failed', detail: 'Migration cancelled by user', percent: 0, error: 'Cancelled' } satisfies ImportJobProgress).catch(() => undefined);
        await this.activity.append(projectId, {
          userId,
          kind: ProjectActivityKind.POSTGRES_MIGRATION_CANCELLED,
          title: 'PostgreSQL migration cancelled',
          detail: 'The migration was cancelled before completion. The new project and the data copied into it are deleted.',
        });
        throw err;
      }
      const message = clean(String(err?.message ?? err));
      this.logger.error(`[Job ${String(job.id)}] PostgreSQL migration failed: ${message}`);
      await this.activity.append(projectId, {
        userId,
        kind: ProjectActivityKind.POSTGRES_MIGRATION_FAILED,
        title: 'PostgreSQL migration failed',
        detail: message.slice(0, 2000),
      });
      const out = new Error(message);
      out.stack = undefined;
      throw out;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      stopped = true;
      if (running) {
        let grace: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          running.catch(() => undefined),
          new Promise<void>((r) => {
            grace = setTimeout(r, PostgresMigrationService.STOP_GRACE_MS);
          }),
        ]);
        if (grace !== undefined) clearTimeout(grace);
      }
      watcher.stop();
      await releasePostgresTeamLock(this.redis?.getClient() as unknown as RedisLike, job.data.teamId, job.data.lockToken);
      try {
        await job.updateData({ ...job.data, source: '', dbPassword: '' });
      } catch (err: any) {
        this.logger.warn(`[Job ${String(job.id)}] Could not clear the source credentials from the job: ${clean(String(err?.message))}`);
      }
    }
  }

  private async run(job: Job<PostgresJobData>, isCancelled: () => boolean, secrets: string[]): Promise<ImportProgress> {
    const d = job.data;
    const sealed = unseal(d.source);
    const dbPassword = unseal(d.dbPassword);
    if (!sealed) throw new Error('The source credentials are no longer on this job. Start the migration again.');
    const creds = deserializeCredentials(sealed);
    secrets.push(creds.password, dbPassword);
    const checkCancelled = () => {
      if (isCancelled()) throw new MigrationCancelledError();
    };
    const STRATEGY = 'PostgreSQL COPY';
    const progress: ImportProgress = {
      database: { tables: 0, rows: 0, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
      tables: [],
    };
    // While the run goes on, the job carries the last tables only: the whole report goes out once, at the end, so a
    // source with thousands of tables does not rewrite a growing report into Redis for each one.
    const live = (): ImportProgress => ({ ...progress, ...(progress.tables ? { tables: progress.tables.slice(-PostgresMigrationService.LIVE_TABLES) } : {}) });
    let lastWrite = 0;
    const report = async (detail: string, percent: number, step: ImportJobProgress['step'] = 'database', always = true) => {
      checkCancelled();
      if (!always && Date.now() - lastWrite < PostgresMigrationService.PROGRESS_EVERY_MS) return;
      lastWrite = Date.now();
      progress.warnings = progress.warnings.map((w) => redactSecrets(w, secrets));
      await job.updateProgress({ step, detail, percent, progress: live(), strategy: STRATEGY } satisfies ImportJobProgress);
    };

    await report('Connecting to the source...', 2);
    let session: PostgresSession;
    try {
      session = await this.openSession(creds);
    } catch (err) {
      this.logFailure(`[Job ${String(job.id)}] PostgreSQL connect`, err, secrets);
      throw new Error(err instanceof SourceError ? err.message : POSTGRES_ERROR_MESSAGES.unreachable);
    }
    const pool = this.targetPool(d, dbPassword);

    try {
      const summary = await session.summary();
      const client = await this.assertVersion(summary.major, summary.versionNum);
      const newer = newerSourceWarning(summary.major, await this.targetMajor(pool));
      if (newer) progress.warnings.push(newer);
      const refused = failedStatementRecorder(progress);
      const tables = await session.tables();
      const selection = parseTableSelection(d.tables);
      const picked = selection ? tables.filter((t) => selection.has(t.name)) : tables;
      if (selection) {
        const gone = [...selection].filter((n) => !tables.some((t) => t.name === n));
        if (gone.length) progress.warnings.push(`${gone.length} selected table(s) no longer exist at the source: ${gone.slice(0, 10).join(', ')}.`);
        const unpicked = tables.filter((t) => !selection.has(t.name)).map((t) => t.name);
        if (unpicked.length) {
          recordNotMigrated(progress, { kind: 'table', count: unpicked.length, reason: 'Not selected for this migration.', ids: unpicked.slice(0, NOT_MIGRATED_ID_SAMPLE) });
        }
      }
      const bytes = picked.reduce((n, t) => n + (t.bytes ?? 0), 0);
      if (d.maxSourceBytes !== null && bytes > d.maxSourceBytes) {
        throw new Error(`The selected tables hold ${formatBytes(bytes)}; this team can migrate up to ${formatBytes(d.maxSourceBytes)}.`);
      }
      for (const entry of await session.notMigrated()) recordNotMigrated(progress, entry);
      for (const w of this.sourceWarnings(creds, summary.encoding, picked, session.snapshot !== null)) progress.warnings.push(w);

      // Extensions first: the tables' column types may come from them. Only the platform's allowlist is created.
      await report('Preparing the project database...', 4);
      const exts = (await session.extensions()).map((e) => e.name);
      if (exts.length) {
        const res = await installAllowedExtensions({ dbHost: d.dbHost, dbPort: d.dbPort, dbName: d.dbName, dbUser: d.dbUser }, exts);
        for (const p of res.problems) progress.warnings.push(`Extension: ${p}`);
      }

      // Schema: the unselected tables (and their partitions) are left out of the dump.
      await report('Reading the source schema...', 6);
      const keep = expandWithPartitions(picked.map((t) => t.name), tables);
      const exclude = selection
        ? [...expandWithPartitions(tables.filter((t) => !selection.has(t.name)).map((t) => t.name), tables)]
            .filter((n) => !keep.has(n))
            .map((n) => `public.${n}`)
            .filter((ref) => TABLE_REF_PATTERN.test(ref))
        : [];
      const dump = await session.dumpSchema(summary.major, exclude, client);
      if (!dump.sql) {
        this.logger.warn(`[Job ${String(job.id)}] schema dump failed: ${redactSecrets(String(dump.reason), secrets)}`);
        throw new Error('The schema could not be read from the source, so nothing was copied. Check that the login can read the schema, then start again.');
      }
      checkCancelled();
      await report('Creating the tables...', 8);
      const options: SchemaObjectOptions = { includeIndexes: d.includeIndexes, includeForeignKeys: d.includeForeignKeys };
      const applied = await applySchemaDump(pool, dump.sql, progress, {
        logger: this.logger,
        prepare: async (client) => {
          await client.query("set statement_timeout = '120s'");
          await client.query("set lock_timeout = '60s'");
          await client.query("set idle_in_transaction_session_timeout = '120s'");
        },
        leaveOut: {
          test: isLeftOutStatement,
          warning: (n) => `${n} schema statement(s) were left out: policies naming roles of the source, and functions in languages a project database does not run (listed under Not migrated).`,
        },
        // The dump's own `SET statement_timeout = 0` and the like would cancel the limits set in `prepare`.
        filter: (statements) => this.filterSchema(statements.filter((st) => !isTimeoutOverride(st)), selection ? keep : null, options, progress),
        onFailure: refused,
      });
      if (applied.applied + applied.skipped === 0) {
        throw new Error('None of the source schema could be created in the project, so nothing was copied.');
      }

      // Data: one table at a time, each one COPY statement into the project.
      const total = picked.reduce((n, t) => n + (t.bytes ?? 0), 0);
      let moved = 0;
      const percent = () => (total > 0 ? Math.min(88, 10 + Math.floor((moved / total) * 78)) : 50);
      // The sizes the source reported are not trusted: what it streams may not pass the limit (the rows, summed over
      // the run), and the project database is measured between tables.
      const streamCap = d.maxSourceBytes !== null ? d.maxSourceBytes : undefined;
      const sizeStop = () => new Error(`The copy passed the size this team can migrate (${formatBytes(d.maxSourceBytes ?? 0)}) and was stopped.`);
      let streamed = 0;
      for (const [i, table] of picked.entries()) {
        checkCancelled();
        if (i > 0 && (await this.targetOverLimit(pool, d.maxSourceBytes))) throw sizeStop();
        await report(`Table ${i + 1} of ${picked.length}: ${table.name}`, percent(), 'database', i === 0 || i === picked.length - 1);
        const target = await pool.connect();
        let lastReport = Date.now();
        try {
          await target.query('set statement_timeout = 0');
          const earlier = await rowsOfEarlierRun(job, target, table.name);
          if (earlier !== null) {
            progress.database.rows += earlier;
            progress.database.tables++;
            progress.tables!.push({ ...this.reconciliation(table, null, earlier), note: COPIED_BEFORE_INTERRUPTION });
            moved += table.bytes ?? 0;
            continue;
          }
          const res = await session.copyTable(table.name, target, {
            isCancelled,
            maxBytes: streamCap !== undefined ? Math.max(1, streamCap - streamed) : undefined,
            onBytes: (n) => {
              streamed += n;
              if (Date.now() - lastReport > 5000) {
                lastReport = Date.now();
                void job.updateProgress({ step: 'database', detail: `${table.name}: ${formatBytes(streamed)} read`, percent: percent(), progress: live(), strategy: STRATEGY }).catch(() => undefined);
              }
            },
          });
          progress.database.rows += res.rows;
          progress.database.tables++;
          progress.tables!.push(this.reconciliation(table, res.sourceRows, res.rows));
        } catch (err: any) {
          if (err instanceof CopyStopped && err.reason === 'cancelled') throw new MigrationCancelledError();
          if (err instanceof CopyStopped && err.reason === 'too_large') throw sizeStop();
          checkCancelled();
          this.logger.warn(`[Job ${String(job.id)}] table ${table.name} not copied: ${redactSecrets(String(err?.message ?? err), secrets)}`);
          progress.database.failedTables.push(table.name);
          progress.tables!.push({
            ...this.reconciliation(table, null, 0),
            note: err instanceof CopyStopped ? 'Not copied: the source stopped sending data' : 'Not copied: the project database refused the rows',
          });
        } finally {
          await target.query('reset statement_timeout').catch(() => undefined);
          target.release();
        }
        moved += table.bytes ?? 0;
      }
      if (await this.targetOverLimit(pool, d.maxSourceBytes)) throw sizeStop();
      if (progress.database.failedTables.length) {
        progress.warnings.push(
          `${progress.database.failedTables.length} table(s) could not be copied: ${progress.database.failedTables.slice(0, 10).join(', ')}${progress.database.failedTables.length > 10 ? ', …' : ''}.`,
        );
      }

      // Foreign keys and triggers after the data, sequences last.
      checkCancelled();
      await report('Restoring foreign keys and triggers...', 90, 'verify');
      await applyDeferredSchema(pool, applied.deferred, progress, this.logger, refused);
      await report('Setting sequences...', 93, 'verify');
      await finalizeSchema(pool, progress, this.logger);
      await this.applySourceSequences(pool, await session.sequences(), progress);

      await report('Verifying...', 96, 'verify');
      await this.verify(pool, picked.map((t) => t.name), progress);
    } finally {
      await session.close().catch(() => undefined);
      await pool.end().catch(() => undefined);
    }

    progress.warnings = progress.warnings.map((w) => redactSecrets(w, secrets));
    await this.persistLog(d.projectId, progress);
    await this.activity.append(d.projectId, {
      userId: d.userId,
      kind: ProjectActivityKind.POSTGRES_MIGRATION_COMPLETED,
      title: 'PostgreSQL migration completed',
      detail: `${progress.database.rows} row(s) in ${progress.database.tables} table(s).`,
      metadata: {
        tables: progress.database.tables,
        rows: progress.database.rows,
        failedTables: progress.database.failedTables.length,
        notMigrated: progress.notMigrated?.reduce((n, e) => n + e.count, 0) ?? 0,
        source: d.sourceLabel,
      },
    });
    await job.updateProgress({ step: 'completed', detail: 'Migration complete', percent: 100, progress, strategy: STRATEGY } satisfies ImportJobProgress);
    this.logger.log(`PostgreSQL job ${String(job.id)} complete: ${progress.database.rows} rows in ${progress.database.tables} tables`);
    return progress;
  }

  /** The pick (with partitions) and the index / foreign-key choice, as the Supabase schema copy applies them. */
  private filterSchema(statements: string[], keep: Set<string> | null, options: SchemaObjectOptions, progress: ImportProgress): string[] {
    const picked = filterSchemaStatements(statements, keep);
    const dropped = picked.droppedForeignKeys;
    if (dropped.length > 0 && options.includeForeignKeys) {
      const pairs = dropped.slice(0, 10).map((k) => `${k.from} → ${k.to}`);
      progress.warnings.push(
        `${dropped.length} foreign key(s) were left out because the table they reference was not selected: ${pairs.join(', ')}${dropped.length > 10 ? ', …' : ''}`,
      );
    }
    const chosen = filterSchemaObjects(picked.kept, options);
    const foreignKeys = chosen.skippedForeignKeys + (options.includeForeignKeys ? 0 : dropped.length);
    if (chosen.skippedIndexes > 0) recordNotMigrated(progress, { kind: 'index', count: chosen.skippedIndexes, reason: NOT_COPIED_BY_CHOICE });
    if (foreignKeys > 0) recordNotMigrated(progress, { kind: 'foreign key', count: foreignKeys, reason: NOT_COPIED_BY_CHOICE });
    return chosen.kept;
  }

  /**
   * Sequences end where the source's are, when that is ahead of what finalizeSchema derived from the rows (a
   * source that deleted its newest rows still must not hand out their ids again).
   */
  private async applySourceSequences(pool: Pool, sequences: Array<{ name: string; lastValue: string }>, progress: ImportProgress): Promise<void> {
    if (!sequences.length) return;
    const client = await pool.connect();
    let set = 0;
    try {
      for (const s of sequences) {
        if (!/^-?\d{1,19}$/.test(s.lastValue)) continue;
        const name = `public.${quoteIdent(s.name)}`;
        try {
          const { rows } = await client.query<{ last: string | null }>(
            `select last_value::text as last from pg_sequences where schemaname = 'public' and sequencename = $1`,
            [s.name],
          );
          const current = rows[0]?.last;
          if (current != null && BigInt(current) >= BigInt(s.lastValue)) continue;
          await client.query('select setval($1::regclass, $2::bigint, true)', [name, s.lastValue]);
          set++;
        } catch {
          /* a sequence the schema could not create is already reported */
        }
      }
    } finally {
      client.release();
    }
    if (set) this.logger.log(`${set} sequence(s) set to the source's position`);
    void progress;
  }

  /** Count what arrived, table by table, and settle the report against the source's counts. */
  private async verify(pool: Pool, tables: string[], progress: ImportProgress): Promise<void> {
    const counts = new Map<string, number>();
    const client = await pool.connect();
    try {
      for (const name of tables) {
        try {
          const { rows } = await client.query<{ n: string }>(`select count(*)::bigint as n from public.${quoteIdent(name)}`);
          counts.set(name, Number(rows[0]?.n ?? 0));
        } catch {
          /* a table that was not created is already listed as failed */
        }
      }
      let keyed: Set<string> | null = null;
      try {
        const { rows } = await client.query<{ name: string }>(
          `select c.relname as name from pg_constraint k join pg_class c on c.oid = k.conrelid
             join pg_namespace n on n.oid = c.relnamespace
            where k.contype = 'p' and n.nspname = 'public'`,
        );
        keyed = new Set(rows.map((r) => r.name));
      } catch {
        keyed = null;
      }
      reconcileTables(progress, counts, keyed);
      const rowsInTarget = [...counts.values()].reduce((a, b) => a + b, 0);
      progress.verification = {
        tablesInTarget: counts.size,
        rowsInTarget,
        emptyTables: [...counts].filter(([, n]) => n === 0).map(([t]) => t),
        matchesReported: rowsInTarget === progress.database.rows,
        checkedAt: new Date().toISOString(),
      };
    } finally {
      client.release();
    }
  }

  private reconciliation(table: PostgresTableInfo, sourceRows: number | null, importedRows: number): TableReconciliation {
    return {
      table: table.name,
      sourceRows,
      importedRows,
      destinationRows: null,
      rowCountMismatch: false,
      sourceCountMethod: sourceRows === null ? 'unavailable' : 'direct',
      primaryKey: 'unknown',
      strategy: 'PostgreSQL COPY',
    };
  }

  /** Whether the project database has grown past `limit` (a size that cannot be read is not a stop). */
  protected async targetOverLimit(pool: Pool, limit: number | null): Promise<boolean> {
    if (limit === null) return false;
    try {
      const { rows } = await pool.query<{ bytes: string }>('select pg_database_size(current_database())::bigint as bytes');
      const bytes = Number(rows[0]?.bytes);
      return Number.isFinite(bytes) && bytes > limit;
    } catch {
      return false;
    }
  }

  /** The project database, as the project's own role. */
  protected targetPool(d: PostgresJobData, password: string): Pool {
    const pool = new Pool({
      host: d.dbHost,
      port: d.dbPort,
      user: d.dbUser,
      password,
      database: d.dbName,
      ssl: platformPgSsl(d.dbHost),
      max: 2,
      connectionTimeoutMillis: 15_000,
      idle_in_transaction_session_timeout: 120_000,
      statement_timeout: 120_000,
    });
    pool.on('error', () => undefined);
    return pool;
  }

  private async persistLog(projectId: string, progress: ImportProgress): Promise<void> {
    const payload = {
      source: 'postgres',
      database: progress.database,
      auth: progress.auth,
      storage: progress.storage,
      warnings: progress.warnings,
      ...(progress.tables ? { tables: progress.tables } : {}),
      ...(progress.verification ? { verification: progress.verification } : {}),
      ...(progress.notMigrated?.length ? { notMigrated: progress.notMigrated } : {}),
      completedAt: new Date().toISOString(),
    } as unknown as Prisma.InputJsonValue;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await this.prisma.project.update({ where: { id: projectId }, data: { supabaseImportLog: payload } });
        return;
      } catch (err: any) {
        this.logger.warn(`Could not persist the migration log for ${projectId} (attempt ${attempt}/3): ${err?.message}`);
        if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1000));
      }
    }
  }
}

export type { PoolClient };
