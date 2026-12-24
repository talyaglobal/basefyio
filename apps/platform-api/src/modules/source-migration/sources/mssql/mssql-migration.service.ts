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
import { Pool } from 'pg';
import { RequestError } from 'tedious';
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
import {
  filterSchemaObjects,
  filterSchemaStatements,
  MAX_SELECTED_TABLES,
  NOT_COPIED_BY_CHOICE,
  schemaObjectOptions,
  type SchemaObjectOptions,
} from '../../../projects/migration-table-selection.util';
import { migrationFeatureGate } from '../../features';
import { publicDns, SafeDialer } from '../../net/safe-dial';
import { CONNECT_FAILURE_MS, connectFailureReason, openWithUniformFailure } from '../../net/connect-failure';
import { enqueueMigration } from '../../job/enqueue';
import { MIGRATION_TEAM_BUSY } from '../../job/team-lock';
import { importCancelKey } from '../../job/cancel-flags';
import { MIGRATIONS_UNAVAILABLE, SourceProbeClient, usesRemoteProbe } from '../../job/remote-probe';
import { foreignKeysUnreadWarning, recordNotMigrated, NOT_MIGRATED_ID_SAMPLE, type ImportProgress, type TableReconciliation } from '../../progress';
import { redactSecrets } from '../../redact';
import { SourceError } from '../../source';
import { CHOOSE_DATABASE, databaseListAnswer, TRUSTED_CERTIFICATE_WARNING, type DatabaseListAnswer } from '../../database-list';
import { COPIED_BEFORE_INTERRUPTION, applyDeferredSchema, applySchemaDump, finalizeSchema, reconcileTables, rowsOfEarlierRun } from '../../targets/relational-target';
import { failedStatementRecorder } from '../postgres/postgres-migration.service';
import { quoteIdent } from '../postgres/postgres-source';
import {
  credentialsFromInput,
  describeCredentials,
  deserializeCredentials,
  MssqlCredentialsError,
  serializeCredentials,
  type MssqlCredentials,
} from './mssql-credentials';
import type { StartMssqlDto, ValidateMssqlDto } from './mssql-migration.dto';
import {
  ADD_DISTINCT_TARGET,
  EXTEND_IF_OWNER,
  MSSQL_JOB_NAME,
  MSSQL_TEAM_LOCK_SETUP_TTL_S,
  MSSQL_TEAM_LOCK_TTL_S,
  mssqlTeamLockKey,
  releaseMssqlTeamLock,
  REPLACE_IF_EQUAL,
  type RedisLike,
} from './mssql-run-keys';
import { MAX_SOURCE_TABLES, SYSTEM_DATABASES } from './mssql-catalog';
import { buildSchema } from './mssql-schema';
import { MssqlValueError } from './mssql-types';
import {
  CopyStopped,
  MSSQL_ERROR_MESSAGES,
  MssqlSource,
  type MssqlOpenOptions,
  type MssqlSession,
  type MssqlTableInfo,
} from './mssql-source';
import { coded } from '../../../../common/errors/coded';
import { migrationRefusal } from '../../migration-error-codes';

export { MSSQL_JOB_NAME };

export interface MssqlJobData {
  kind: 'mssql';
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
  /** A SQL Server migration always creates its project: cancelling deletes it. */
  preserveProjectOnCancel: false;
  /** Picked tables as "public.name" (the name each lands under); absent means every table. */
  tables?: string[];
  includeIndexes: boolean;
  includeForeignKeys: boolean;
  /** The size limit at start (bytes); null for none. */
  maxSourceBytes: number | null;
  lockToken?: string;
}

/** The read-only login the hint recommends (a SQL Server login and a user in the database). */
export const READ_ONLY_USER_HINT =
  "CREATE LOGIN basefyio_reader WITH PASSWORD = '…'; then, in your database: CREATE USER basefyio_reader FOR LOGIN basefyio_reader; ALTER ROLE db_datareader ADD MEMBER basefyio_reader; GRANT VIEW DEFINITION TO basefyio_reader;";

export const WRITE_ACCESS_WARNING = `This login can change data at the source. The migration only reads, but a login that can only read is safer: ${READ_ONLY_USER_HINT}`;

class MigrationCancelledError extends Error {
  constructor() {
    super('Migration cancelled by user');
    this.name = 'MigrationCancelledError';
  }
}

const GIB = 1024 * 1024 * 1024;
/** The same ceiling as the other sources (owner decision 3: Pro 50 GB), applied on top of the plan's database size. */
export const DEFAULT_MAX_SOURCE_BYTES = 50 * GIB;

/** MIGRATION_MSSQL_MAX_SOURCE_BYTES: bytes; unset means 50 GiB; 0 or "off" means no extra cap. */
export function envSourceCap(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = String(env.MIGRATION_MSSQL_MAX_SOURCE_BYTES ?? '').trim().toLowerCase();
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

/**
 * The picked table names, or null for "every table". Entries are "public.<name>" (the name a table lands under: its
 * own, or schema_table); a SQL Server name may hold characters a PostgreSQL bare name cannot, so any name of 1 to 257
 * characters without control characters is taken. Throws on an entry the run cannot honour, so a pick is never half
 * applied.
 */
export function parseMssqlTableSelection(list: readonly string[] | null | undefined): Set<string> | null {
  if (list == null) return null;
  if (!Array.isArray(list)) throw new Error('tables must be a list of "public.table" names');
  if (list.length === 0) throw new Error('Select at least one table to migrate');
  if (list.length > MAX_SELECTED_TABLES) throw new Error(`At most ${MAX_SELECTED_TABLES} tables can be selected`);
  const names = new Set<string>();
  for (const entry of list) {
    const name = typeof entry === 'string' && entry.startsWith('public.') ? entry.slice('public.'.length) : null;
    // eslint-disable-next-line no-control-regex
    if (!name || name.length > 257 || /[\u0000-\u001f\u007f]/.test(name)) {
      throw new Error(`"${String(entry).slice(0, 80)}" is not a public.table name`);
    }
    names.add(name);
  }
  return names;
}

/** A table as a start check reports it (through the probe queue when the worker runs the check). */
export interface MssqlStartCheckTable {
  name: string;
  bytes: number | null;
}

/** The probe's answer as start-check tables: names and sizes only, at most MAX_SOURCE_TABLES. */
export function startCheckTables(value: unknown): MssqlStartCheckTable[] {
  if (!Array.isArray(value) || value.length > MAX_SOURCE_TABLES) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
  return value
    .filter((t): t is { name: string; bytes: unknown } => !!t && typeof (t as { name?: unknown }).name === 'string')
    .map((t) => ({ name: t.name, bytes: typeof t.bytes === 'number' && Number.isFinite(t.bytes) ? t.bytes : null }));
}

/** The warnings a source's connection and catalogue give, before and during a run. */
export function mssqlSourceWarnings(
  creds: MssqlCredentials,
  tables: readonly MssqlTableInfo[],
  read: { snapshot: boolean; rowVersions: boolean },
): string[] {
  const out: string[] = [];
  if (!read.snapshot) {
    out.push(
      read.rowVersions
        ? 'This database does not allow SNAPSHOT isolation, so each table is read as it is at that moment (from row versions, without locks); tables written to during the copy may not match each other. ALTER DATABASE ... SET ALLOW_SNAPSHOT_ISOLATION ON gives one snapshot.'
        : 'This database does not allow SNAPSHOT isolation, so each table is read as it is at that moment, with READ COMMITTED: the copy takes shared locks as it reads and tables written to during the copy may not match each other. ALTER DATABASE ... SET ALLOW_SNAPSHOT_ISOLATION ON gives one snapshot without locks.',
    );
  }
  const memory = tables.filter((t) => t.memoryOptimized).map((t) => t.name);
  if (memory.length && read.snapshot) {
    out.push(
      `${memory.length} memory-optimized table(s) cannot be read inside a SNAPSHOT transaction and may not be copied: ${memory.slice(0, 5).join(', ')}${memory.length > 5 ? ', …' : ''}.`,
    );
  }
  const renamed = tables.filter((t) => t.name !== t.sourceName);
  if (renamed.length) {
    out.push(
      `${renamed.length} table(s) land under schema_table because another schema holds a table of the same name: ${renamed
        .slice(0, 5)
        .map((t) => `${t.sourceSchema}.${t.sourceName} → ${t.name}`)
        .join(', ')}${renamed.length > 5 ? ', …' : ''}.`,
    );
  }
  if (creds.tls.trustCertificate === true) {
    out.push('The connection is encrypted, but the certificate was not verified because you chose to trust it.');
  }
  return out;
}

/** The SQL Server error number of a statement the source refused (tedious RequestError); only the number is shown. */
export function sourceRefusal(err: unknown): number | null {
  return err instanceof RequestError && typeof err.number === 'number' && Number.isInteger(err.number) ? err.number : null;
}

function unseal(value: string | undefined): string {
  if (!value) return '';
  return isEncrypted(value) ? decryptRequired(value) : value;
}

/** A validate answer for a named database (the list answer for none is DatabaseListAnswer). */
export type MssqlValidation = Awaited<ReturnType<MssqlMigrationService['validateDatabaseInSlot']>>;

@Injectable()
export class MssqlMigrationService {
  private readonly logger = new Logger(MssqlMigrationService.name);
  private dialer?: SafeDialer;
  /** Test seam: options for the source sessions. */
  protected sourceOptions: MssqlOpenOptions = {};

  static readonly VALIDATE_WINDOW_S = 60;
  static readonly VALIDATE_USER_MAX = 10;
  static readonly VALIDATE_LIMITED = 'Too many connection checks. Try again in a minute (at most 10 per minute).';
  static readonly TARGET_WINDOW_S = 24 * 60 * 60;
  static readonly TARGET_TEAM_MAX = 20;
  static readonly TARGETS_LIMITED = 'This team has checked 20 different source servers today. Try again tomorrow.';
  static readonly START_WINDOW_S = 600;
  static readonly START_USER_MAX = 5;
  static readonly START_TEAM_MAX = 10;
  static readonly START_LIMITED = 'Too many migrations started. Try again in 10 minutes.';
  static MAX_CONCURRENT_SESSIONS = 4;
  static CONNECT_FAILURE_MS = CONNECT_FAILURE_MS;
  private static sessionsInFlight = 0;
  private static teamsInFlight = new Set<string>();
  static readonly TEAM_BUSY = 'Another connection check or start is running for this team. Try again shortly.';
  private static validatingUsers = new Set<string>();
  static readonly VALIDATE_BUSY = 'A connection check is already running for you. Wait for it to finish, then try again.';
  static readonly CANCEL_POLL_MS = 2000;
  static STOP_GRACE_MS = 30_000;
  static PROGRESS_EVERY_MS = 2000;
  static readonly LIVE_TABLES = 20;
  static readonly JOB_TIMEOUT_MS = 8 * 60 * 60 * 1000;
  static readonly SWITCHED_OFF = 'SQL Server migrations are switched off on this server, so this migration did not start and nothing was copied.';
  static readonly LOCK_LOST =
    'The migration lost its team lock (another start took it), so it stopped before copying anything. Start it again.';
  static readonly STRATEGY = 'SQL Server COPY';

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
    return migrationFeatureGate().isEnabled({ kind: 'source', source: 'mssql' }, { teamId, userId });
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

  private async assertTargetBudget(teamId: string, creds: MssqlCredentials): Promise<void> {
    let ok: unknown;
    try {
      ok = await this.redisClient().eval(
        ADD_DISTINCT_TARGET,
        1,
        `rl:mssql-targets:team:${teamId}`,
        `${creds.host}:${creds.port}`,
        String(MssqlMigrationService.TARGET_WINDOW_S),
        String(MssqlMigrationService.TARGET_TEAM_MAX),
      );
    } catch {
      throw new ServiceUnavailableException(coded('MIGRATION_CHECK_UNAVAILABLE', 'The connection cannot be checked right now. Try again shortly.'));
    }
    if (Number(ok) !== 1) throw new HttpException(migrationRefusal(MssqlMigrationService.TARGETS_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
  }

  /** A source session slot: at most one per team and MAX_CONCURRENT_SESSIONS in all, in this process. */
  private takeSessionSlot(teamId: string, message: string): () => void {
    if (MssqlMigrationService.teamsInFlight.has(teamId)) {
      throw new HttpException(migrationRefusal(MssqlMigrationService.TEAM_BUSY), HttpStatus.TOO_MANY_REQUESTS);
    }
    if (MssqlMigrationService.sessionsInFlight >= MssqlMigrationService.MAX_CONCURRENT_SESSIONS) {
      throw new ServiceUnavailableException(migrationRefusal(message));
    }
    MssqlMigrationService.sessionsInFlight++;
    MssqlMigrationService.teamsInFlight.add(teamId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      MssqlMigrationService.sessionsInFlight--;
      MssqlMigrationService.teamsInFlight.delete(teamId);
    };
  }

  /** The largest source this team may migrate: its plan's database size, capped by MIGRATION_MSSQL_MAX_SOURCE_BYTES. */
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

  private parseCredentials(dto: ValidateMssqlDto, opts: { allowNoDatabase?: boolean } = {}): MssqlCredentials {
    try {
      return credentialsFromInput(dto, opts);
    } catch (err) {
      if (err instanceof MssqlCredentialsError) throw new BadRequestException(migrationRefusal(err.message));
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

  /** A session for a request a user waits on: every pre-sign-in failure reads the same and takes the same time. */
  private openForUser(creds: MssqlCredentials): Promise<MssqlSession> {
    return openWithUniformFailure(() => this.openSession(creds), {
      totalMs: MssqlMigrationService.CONNECT_FAILURE_MS,
      close: (s) => s.close().catch(() => undefined),
    });
  }

  protected async openSession(creds: MssqlCredentials): Promise<MssqlSession> {
    return new MssqlSource(this.sourceOptions).open(creds, this.sourceDialer);
  }

  // ── Validate ─────────────────────────────────────────────

  async validate(dto: ValidateMssqlDto, userId: string) {
    if (!userId) throw new ForbiddenException(coded('MIGRATION_CHECK_MEMBER_ONLY', 'A connection can only be checked by a signed-in user'));
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId, '/projects/migrate/mssql/validate');
    // No database: the answer lists the server's databases to pick from (database-list.ts).
    const creds = this.parseCredentials(dto, { allowNoDatabase: true });
    const users = MssqlMigrationService.validatingUsers;
    if (users.has(userId)) throw new HttpException(migrationRefusal(MssqlMigrationService.VALIDATE_BUSY), HttpStatus.TOO_MANY_REQUESTS);
    const release = this.takeSessionSlot(dto.teamId, 'The connection cannot be checked right now. Try again shortly.');
    users.add(userId);
    try {
      if ((await this.count(`rl:mssql-validate:user:${userId}`, MssqlMigrationService.VALIDATE_WINDOW_S)) > MssqlMigrationService.VALIDATE_USER_MAX) {
        throw new HttpException(migrationRefusal(MssqlMigrationService.VALIDATE_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
      }
      await this.assertTargetBudget(dto.teamId, creds);
      // MIGRATION_WORKER=off: the check runs in the migration worker (job/remote-probe.ts), never in this process.
      if (usesRemoteProbe()) {
        if (!this.probe) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
        return await this.probe.run<MssqlValidation | DatabaseListAnswer>('mssql-validate', {
          teamId: dto.teamId,
          source: serializeCredentials(creds),
        });
      }
      return await this.validateInSlot(dto.teamId, creds);
    } finally {
      users.delete(userId);
      release();
    }
  }

  /** Worker side of a `mssql-validate` probe. */
  async probeValidate(input: Record<string, unknown>) {
    return this.validateInSlot(String(input.teamId ?? ''), deserializeCredentials(String(input.source ?? ''), { allowNoDatabase: true }));
  }

  private async validateInSlot(teamId: string, creds: MssqlCredentials): Promise<MssqlValidation | DatabaseListAnswer> {
    if (!creds.database) return this.listDatabasesInSlot(creds);
    return this.validateDatabaseInSlot(teamId, creds);
  }

  /**
   * A validate without a database: the session signs in to master (the version is checked as always) and lists the
   * databases this login may open. The same uniform connect failure and fixed messages as a validate.
   */
  private async listDatabasesInSlot(creds: MssqlCredentials): Promise<DatabaseListAnswer> {
    let session: MssqlSession | null = null;
    try {
      session = await this.openForUser(creds);
      const { rows, more } = await session.databases();
      return databaseListAnswer({
        host: creds.host,
        user: creds.user,
        version: session.serverVersion?.label,
        rows,
        exclude: SYSTEM_DATABASES,
        sourceCut: more,
        warnings: creds.tls.trustCertificate === true ? [TRUSTED_CERTIFICATE_WARNING] : [],
        verified: creds.tls.trustCertificate !== true,
      });
    } catch (err) {
      this.logFailure(`SQL Server database list for ${describeCredentials(creds)}`, err, [creds.password]);
      if (err instanceof HttpException) throw err;
      throw new BadRequestException(migrationRefusal(err instanceof SourceError ? err.message : MSSQL_ERROR_MESSAGES.unreachable));
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  private async validateDatabaseInSlot(teamId: string, creds: MssqlCredentials) {
    let session: MssqlSession | null = null;
    try {
      session = await this.openForUser(creds);
      const summary = await session.summary();
      const tables = await session.tables();
      const notMigrated = await session.notMigrated();
      const maxSourceBytes = await this.maxSourceBytes(teamId);
      const warnings = mssqlSourceWarnings(creds, tables, session);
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
          source: `${t.sourceSchema}.${t.sourceName}`,
        })),
        notMigrated,
        canWrite: summary.canWrite,
        ...(summary.canWrite ? { writeWarning: WRITE_ACCESS_WARNING } : {}),
        warnings,
        tls: { verified: creds.tls.trustCertificate !== true },
      };
    } catch (err) {
      this.logFailure(`SQL Server validate for ${describeCredentials(creds)}`, err, [creds.password]);
      if (err instanceof HttpException) throw err;
      throw new BadRequestException(migrationRefusal(err instanceof SourceError ? err.message : MSSQL_ERROR_MESSAGES.unreachable));
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  // ── Start ────────────────────────────────────────────────

  async start(dto: StartMssqlDto, userId: string) {
    if (!userId) throw new ForbiddenException(coded('MIGRATION_START_MEMBER_ONLY', 'A migration can only be started by a signed-in user'));
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId, '/projects/migrate/mssql');
    const creds = this.parseCredentials(dto, { allowNoDatabase: true });
    // The list is a choice: a run copies one database, named.
    if (!creds.database) throw new BadRequestException(migrationRefusal(CHOOSE_DATABASE));
    let selection: Set<string> | null;
    try {
      selection = parseMssqlTableSelection(dto.tables);
    } catch (err: any) {
      throw new BadRequestException(migrationRefusal(String(err?.message ?? err)));
    }
    const release = this.takeSessionSlot(dto.teamId, 'The migration cannot be started right now. Try again shortly.');
    try {
      if (
        (await this.count(`rl:mssql-start:user:${userId}`, MssqlMigrationService.START_WINDOW_S)) > MssqlMigrationService.START_USER_MAX ||
        (await this.count(`rl:mssql-start:team:${dto.teamId}`, MssqlMigrationService.START_WINDOW_S)) > MssqlMigrationService.START_TEAM_MAX
      ) {
        throw new HttpException(migrationRefusal(MssqlMigrationService.START_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
      }
      await this.assertTargetBudget(dto.teamId, creds);
      const lockToken = await this.acquireTeamLock(dto.teamId);
      try {
        return await this.startLocked(dto, userId, creds, selection, lockToken);
      } catch (err) {
        await releaseMssqlTeamLock(this.redis?.getClient() as unknown as RedisLike, dto.teamId, lockToken);
        throw err;
      }
    } finally {
      release();
    }
  }

  /** One migration per team (owner decision 3), on the lock common to every source: SET NX, stale lock taken over. */
  private async acquireTeamLock(teamId: string): Promise<string> {
    const busy = () => new ConflictException(migrationRefusal(MIGRATION_TEAM_BUSY));
    const client = this.redisClient();
    const key = mssqlTeamLockKey(teamId);
    const token = randomUUID();
    try {
      const got = await client.set(key, token, 'EX', MSSQL_TEAM_LOCK_SETUP_TTL_S, 'NX');
      if (got === 'OK') return token;
      const held = await client.get(key);
      const jobId = held?.split(':')[1];
      if (held && jobId) {
        const job = await this.queue.getJob(jobId);
        const state = job ? await job.getState() : 'missing';
        const finished = state === 'completed' || state === 'failed';
        const stopping = finished && Date.now() - Number(job?.finishedOn ?? 0) < MssqlMigrationService.STOP_GRACE_MS + 7_000;
        if ((finished && !stopping) || state === 'unknown' || state === 'missing') {
          const replaced = await client.eval(REPLACE_IF_EQUAL, 1, key, held, token, MSSQL_TEAM_LOCK_SETUP_TTL_S);
          if (Number(replaced) === 1) return token;
        }
      }
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new ServiceUnavailableException(coded('MIGRATION_START_UNAVAILABLE', 'The migration cannot be started right now. Try again shortly.'));
    }
    throw busy();
  }

  private async startLocked(dto: StartMssqlDto, userId: string, creds: MssqlCredentials, selection: Set<string> | null, lockToken: string) {
    // Connect and measure before anything is created: bad credentials or a source over the limit leave no project.
    const maxSourceBytes = await this.maxSourceBytes(dto.teamId);
    let tables: MssqlStartCheckTable[];
    if (usesRemoteProbe()) {
      if (!this.probe) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
      tables = startCheckTables(await this.probe.run<unknown>('mssql-start-check', { source: serializeCredentials(creds) }));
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
    const project = await this.projectsService.create({ name: dto.name, teamId: dto.teamId }, userId, 'MSSQL');
    const data: MssqlJobData = {
      kind: 'mssql',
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
    const job = await enqueueMigration(this.queue, MSSQL_JOB_NAME, data, () => this.projectsService.forceDelete(project.id));
    let named: unknown;
    try {
      named = await this.redisClient().eval(REPLACE_IF_EQUAL, 1, mssqlTeamLockKey(dto.teamId), lockToken, `${lockToken}:${String(job.id)}`, MSSQL_TEAM_LOCK_TTL_S);
    } catch {
      named = null;
    }
    if (named !== null && Number(named) === 0) {
      await job.remove().catch(() => undefined);
      await this.projectsService.forceDelete(project.id).catch((err: any) => {
        this.logger.error(`Could not remove project ${project.id} after its SQL Server start lost the team lock: ${err?.message}`);
      });
      throw new ConflictException(coded('MIGRATION_LOCK_FAILED', 'The migration could not hold its team lock, so it was not started. Start it again.'));
    }
    this.logger.log(`SQL Server migration job ${job.id} enqueued for project ${project.id}`);
    return { jobId: job.id, project: { id: project.id, name: project.name, slug: project.slug }, reimport: false };
  }

  /** What a start checks the pick against: the version (refused at open), table names and sizes, nothing else. */
  private async startCheck(creds: MssqlCredentials): Promise<MssqlStartCheckTable[]> {
    let session: MssqlSession | null = null;
    try {
      session = await this.openForUser(creds);
      return (await session.tables()).map((t) => ({ name: t.name, bytes: t.bytes }));
    } catch (err) {
      this.logFailure(`SQL Server start for ${describeCredentials(creds)}`, err, [creds.password]);
      if (err instanceof HttpException) throw err;
      throw new BadRequestException(migrationRefusal(err instanceof SourceError ? err.message : MSSQL_ERROR_MESSAGES.unreachable));
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  /** Worker side of a `mssql-start-check` probe. */
  async probeStartCheck(input: Record<string, unknown>): Promise<MssqlStartCheckTable[]> {
    return this.startCheck(deserializeCredentials(String(input.source ?? '')));
  }

  // ── Run (called by the import processor) ─────────────────

  /** Stops the run when its job is no longer active (the queue monitor failed it); a cancel comes through `cancelled`. */
  private cancelWatcher(
    job: { id?: string | number | null; getState?: () => Promise<string> },
    cancelled: () => boolean,
  ): { isCancelled: () => boolean; ended: () => boolean; stop: () => void } {
    let remote = false;
    let ended = false;
    let busy = false;
    const timer =
      typeof job.getState === 'function'
        ? setInterval(() => {
            if (busy || remote) return;
            busy = true;
            job.getState!()
              .then((state) => {
                if (state === 'failed' || state === 'completed' || state === 'unknown') {
                  ended = true;
                  remote = true;
                }
              })
              .catch(() => undefined)
              .finally(() => {
                busy = false;
              });
          }, MssqlMigrationService.CANCEL_POLL_MS)
        : null;
    timer?.unref?.();
    return { isCancelled: () => remote || cancelled(), ended: () => ended, stop: () => timer && clearInterval(timer) };
  }

  private async sharedCancelSet(jobId: string): Promise<boolean> {
    try {
      return Number(await this.redis?.getDurableClient().exists(importCancelKey(jobId))) > 0;
    } catch {
      return false;
    }
  }

  /** `isCancelledShared`: the import processor's cancel flag for this job (shared across processes through Redis). */
  async process(job: Job<MssqlJobData>, isCancelledShared: () => boolean): Promise<ImportProgress> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stopped = true;
        reject(new Error('Migration timed out after 8 hours'));
      }, MssqlMigrationService.JOB_TIMEOUT_MS);
    });
    const secrets: string[] = [];
    const clean = (t: string) => redactSecrets(t, secrets);
    const watcher = this.cancelWatcher(job, isCancelledShared);
    const isCancelled = () => stopped || watcher.isCancelled();
    const client = this.redis?.getClient() as unknown as RedisLike | undefined;
    let running: Promise<ImportProgress> | null = null;
    try {
      if (!(await this.enabled(job.data.teamId, job.data.userId))) throw new Error(MssqlMigrationService.SWITCHED_OFF);
      if (isCancelledShared() || (await this.sharedCancelSet(String(job.id)))) throw new MigrationCancelledError();
      if (job.data.lockToken && client) {
        const extended = await client.eval(EXTEND_IF_OWNER, 1, mssqlTeamLockKey(job.data.teamId), job.data.lockToken, MSSQL_TEAM_LOCK_TTL_S).catch(() => null);
        if (extended !== null && Number(extended) === 0) throw new Error(MssqlMigrationService.LOCK_LOST);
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
          kind: ProjectActivityKind.MSSQL_MIGRATION_CANCELLED,
          title: 'SQL Server migration cancelled',
          detail: 'The migration was cancelled before completion. The new project and the data copied into it are deleted.',
        });
        throw err;
      }
      const message = clean(String(err?.message ?? err));
      this.logger.error(`[Job ${String(job.id)}] SQL Server migration failed: ${message}`);
      await this.activity.append(projectId, {
        userId,
        kind: ProjectActivityKind.MSSQL_MIGRATION_FAILED,
        title: 'SQL Server migration failed',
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
            grace = setTimeout(r, MssqlMigrationService.STOP_GRACE_MS);
          }),
        ]);
        if (grace !== undefined) clearTimeout(grace);
      }
      watcher.stop();
      await releaseMssqlTeamLock(this.redis?.getClient() as unknown as RedisLike, job.data.teamId, job.data.lockToken);
      try {
        await job.updateData({ ...job.data, source: '', dbPassword: '' });
      } catch (err: any) {
        this.logger.warn(`[Job ${String(job.id)}] Could not clear the source credentials from the job: ${clean(String(err?.message))}`);
      }
    }
  }

  private async run(job: Job<MssqlJobData>, isCancelled: () => boolean, secrets: string[]): Promise<ImportProgress> {
    const d = job.data;
    const sealed = unseal(d.source);
    const dbPassword = unseal(d.dbPassword);
    if (!sealed) throw new Error('The source credentials are no longer on this job. Start the migration again.');
    const creds = deserializeCredentials(sealed);
    secrets.push(creds.password, dbPassword);
    const checkCancelled = () => {
      if (isCancelled()) throw new MigrationCancelledError();
    };
    const STRATEGY = MssqlMigrationService.STRATEGY;
    const progress: ImportProgress = {
      database: { tables: 0, rows: 0, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
      tables: [],
    };
    const live = (): ImportProgress => ({ ...progress, ...(progress.tables ? { tables: progress.tables.slice(-MssqlMigrationService.LIVE_TABLES) } : {}) });
    let lastWrite = 0;
    const report = async (detail: string, percent: number, step: ImportJobProgress['step'] = 'database', always = true) => {
      checkCancelled();
      if (!always && Date.now() - lastWrite < MssqlMigrationService.PROGRESS_EVERY_MS) return;
      lastWrite = Date.now();
      progress.warnings = progress.warnings.map((w) => redactSecrets(w, secrets));
      await job.updateProgress({ step, detail, percent, progress: live(), strategy: STRATEGY } satisfies ImportJobProgress);
    };

    await report('Connecting to the source...', 2);
    let session: MssqlSession;
    try {
      session = await this.openSession(creds);
    } catch (err) {
      this.logFailure(`[Job ${String(job.id)}] SQL Server connect`, err, secrets);
      throw new Error(err instanceof SourceError ? err.message : MSSQL_ERROR_MESSAGES.unreachable);
    }
    const pool = this.targetPool(d, dbPassword);

    try {
      const refused = failedStatementRecorder(progress);
      const tables = await session.tables();
      const selection = parseMssqlTableSelection(d.tables);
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
      for (const w of mssqlSourceWarnings(creds, picked, session)) progress.warnings.push(w);

      // Schema: read the picked tables' columns, keys and indexes, and write the PostgreSQL schema for them.
      await report('Reading the source schema...', 4);
      const catalog = await session.catalog(picked.map((t) => t.name));
      const unread = foreignKeysUnreadWarning(session.foreignKeysUnread);
      if (unread && d.includeForeignKeys) progress.warnings.push(unread);
      checkCancelled();
      const plan = buildSchema(catalog);
      for (const entry of plan.notMigrated) recordNotMigrated(progress, entry);
      for (const w of plan.warnings) progress.warnings.push(w);
      const copyable = picked.filter((t) => plan.mappings.has(t.name));
      for (const s of plan.skippedTables) progress.database.failedTables.push(s.name);

      checkCancelled();
      await report('Creating the tables...', 8);
      const options: SchemaObjectOptions = { includeIndexes: d.includeIndexes, includeForeignKeys: d.includeForeignKeys };
      const keep = new Set(copyable.map((t) => t.name));
      const applied = await applySchemaDump(pool, plan.statements.map((s) => `${s};`).join('\n'), progress, {
        logger: this.logger,
        prepare: async (c) => {
          await c.query("set statement_timeout = '120s'");
          await c.query("set lock_timeout = '60s'");
          await c.query("set idle_in_transaction_session_timeout = '120s'");
        },
        filter: (statements) => this.filterSchema(statements, keep, options, progress),
        onFailure: refused,
      });
      if (copyable.length && applied.applied + applied.skipped === 0) {
        throw new Error('None of the source schema could be created in the project, so nothing was copied.');
      }

      // Data: one table at a time, each one COPY statement into the project.
      const total = copyable.reduce((n, t) => n + (t.bytes ?? 0), 0);
      let moved = 0;
      const percent = () => (total > 0 ? Math.min(88, 10 + Math.floor((moved / total) * 78)) : 50);
      const streamCap = d.maxSourceBytes !== null ? d.maxSourceBytes : undefined;
      const sizeStop = () => new Error(`The copy passed the size this team can migrate (${formatBytes(d.maxSourceBytes ?? 0)}) and was stopped.`);
      let streamed = 0;
      for (const [i, table] of copyable.entries()) {
        checkCancelled();
        if (i > 0 && (await this.targetOverLimit(pool, d.maxSourceBytes))) throw sizeStop();
        await report(`Table ${i + 1} of ${copyable.length}: ${table.name}`, percent(), 'database', i === 0 || i === copyable.length - 1);
        const target = await pool.connect();
        let lastReport = Date.now();
        try {
          await target.query('set statement_timeout = 0');
          const earlier = await rowsOfEarlierRun(job, target, table.name);
          if (earlier !== null) {
            progress.database.rows += earlier;
            progress.database.tables++;
            progress.tables!.push({ ...this.reconciliation(table.name, null, earlier), note: COPIED_BEFORE_INTERRUPTION });
            moved += table.bytes ?? 0;
            continue;
          }
          const res = await session.copyTable(table.name, plan.mappings.get(table.name)!, target, {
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
          progress.tables!.push(this.reconciliation(table.name, res.sourceRows, res.rows));
        } catch (err: any) {
          if (err instanceof CopyStopped && err.reason === 'cancelled') throw new MigrationCancelledError();
          if (err instanceof CopyStopped && err.reason === 'too_large') throw sizeStop();
          checkCancelled();
          this.logger.warn(`[Job ${String(job.id)}] table ${table.name} not copied: ${redactSecrets(String(err?.message ?? err), secrets)}`);
          progress.database.failedTables.push(table.name);
          progress.tables!.push({
            ...this.reconciliation(table.name, null, 0),
            note:
              err instanceof MssqlValueError
                ? `Not copied: ${err.reason.slice(0, 160)}`
                : err instanceof CopyStopped
                  ? 'Not copied: the source stopped sending data'
                  : err instanceof SourceError
                    ? `Not copied: ${err.message}`
                    : sourceRefusal(err)
                      ? `Not copied: the source could not read the table (SQL Server error ${sourceRefusal(err)})`
                      : 'Not copied: the project database refused the rows',
          });
        } finally {
          await target.query('reset statement_timeout').catch(() => undefined);
          target.release();
        }
        moved += table.bytes ?? 0;
      }
      if (await this.targetOverLimit(pool, d.maxSourceBytes)) throw sizeStop();
      if (session.reconnected) {
        progress.warnings.push('The copy reconnected to the source after a table failed; the tables after it were read in a new snapshot.');
      }
      if (progress.database.failedTables.length) {
        progress.warnings.push(
          `${progress.database.failedTables.length} table(s) could not be copied: ${progress.database.failedTables.slice(0, 10).join(', ')}${progress.database.failedTables.length > 10 ? ', …' : ''}.`,
        );
      }

      // Foreign keys after the data; identities last.
      checkCancelled();
      await report('Restoring foreign keys and constraints...', 90, 'verify');
      const copied = new Set(copyable.map((t) => t.name).filter((n) => !progress.database.failedTables.includes(n)));
      await applyDeferredSchema(pool, applied.deferred, progress, this.logger, refused);
      await report('Setting identity sequences...', 93, 'verify');
      await finalizeSchema(pool, progress, this.logger);
      await this.alignIdentities(pool, plan.identities.filter((x) => copied.has(x.table)));

      await report('Verifying...', 96, 'verify');
      await this.verify(pool, copyable.map((t) => t.name), progress);
    } finally {
      await session.close().catch(() => undefined);
      await pool.end().catch(() => undefined);
    }

    progress.warnings = progress.warnings.map((w) => redactSecrets(w, secrets));
    await this.persistLog(d.projectId, progress);
    await this.activity.append(d.projectId, {
      userId: d.userId,
      kind: ProjectActivityKind.MSSQL_MIGRATION_COMPLETED,
      title: 'SQL Server migration completed',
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
    this.logger.log(`SQL Server job ${String(job.id)} complete: ${progress.database.rows} rows in ${progress.database.tables} tables`);
    return progress;
  }

  /** The index / foreign-key choice, as the other relational sources apply it; a key to an unpicked table is left out. */
  private filterSchema(statements: string[], keep: Set<string>, options: SchemaObjectOptions, progress: ImportProgress): string[] {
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

  /** Identity sequences continue after the source's last identity value, when that is ahead of the copied rows. */
  private async alignIdentities(pool: Pool, identities: Array<{ table: string; column: string; last: string }>): Promise<void> {
    if (!identities.length) return;
    const client = await pool.connect();
    try {
      for (const x of identities) {
        if (!/^-?\d{1,20}$/.test(x.last)) continue;
        const wanted = BigInt(x.last);
        if (wanted > 9223372036854775807n || wanted < -9223372036854775808n) continue;
        try {
          const { rows } = await client.query<{ seq: string | null }>('select pg_get_serial_sequence($1, $2) as seq', [`public.${quoteIdent(x.table)}`, x.column]);
          const seq = rows[0]?.seq;
          if (!seq) continue;
          const { rows: cur } = await client.query<{ last: string | null; called: boolean; step: string | null }>(
            `select s.last_value::text as last, s.is_called as called, q.seqincrement::text as step
               from ${seq} s, pg_sequence q where q.seqrelid = $1::regclass`,
            [seq],
          );
          const last = cur[0]?.last;
          const ascending = BigInt(cur[0]?.step ?? '1') > 0n;
          if (last != null && cur[0]?.called && (ascending ? BigInt(last) >= wanted : BigInt(last) <= wanted)) continue;
          await client.query('select setval($1::regclass, $2::bigint, true)', [seq, wanted.toString()]);
        } catch {
          /* an identity the schema could not create is already reported */
        }
      }
    } finally {
      client.release();
    }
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

  private reconciliation(table: string, sourceRows: number | null, importedRows: number, note?: string): TableReconciliation {
    return {
      table,
      sourceRows,
      importedRows,
      destinationRows: null,
      rowCountMismatch: false,
      sourceCountMethod: sourceRows === null ? 'unavailable' : 'direct',
      primaryKey: 'unknown',
      strategy: MssqlMigrationService.STRATEGY,
      ...(note ? { note } : {}),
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
  protected targetPool(d: MssqlJobData, password: string): Pool {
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
      source: 'mssql',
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
