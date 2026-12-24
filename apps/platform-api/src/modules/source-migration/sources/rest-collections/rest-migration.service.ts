import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Job, Queue } from 'bullmq';
import { Pool } from 'pg';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../../prisma/prisma.service';
import type { RedisService } from '../../../redis/redis.service';
import { COUNT_HIT } from '../../../../common/guards/rate-limit.guard';
import { decryptRequired, encryptRequired, isEncrypted } from '../../../../common/crypto/field-crypto';
import { platformPgSsl } from '../../../../common/pg/pg-ssl';
import type { ImportJobProgress } from '../../../queue/import.processor';
import type { ProjectsService } from '../../../projects/projects.service';
import type { ProjectActivityService } from '../../../projects/project-activity.service';
import {
  filterSchemaObjects,
  filterSchemaStatements,
  MAX_SELECTED_TABLES,
  NOT_COPIED_BY_CHOICE,
  schemaObjectOptions,
  type SchemaObjectOptions,
  type SourceTableInfo,
} from '../../../projects/migration-table-selection.util';
import { migrationFeatureGate } from '../../features';
import { publicDns, SafeDialer } from '../../net/safe-dial';
import { CONNECT_FAILURE_MS, connectFailureReason, openWithUniformFailure, SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { enqueueMigration } from '../../job/enqueue';
import { MIGRATION_TEAM_BUSY } from '../../job/team-lock';
import { importCancelKey } from '../../job/cancel-flags';
import { MIGRATIONS_UNAVAILABLE, usesRemoteProbe, type ProbeKind, type SourceProbeClient } from '../../job/remote-probe';
import { recordNotMigrated, NOT_MIGRATED_ID_SAMPLE, type ImportProgress, type NotMigratedEntry, type TableReconciliation } from '../../progress';
import { redactSecrets } from '../../redact';
import { SourceError, type MigrationSourceKind, type SourceSummary } from '../../source';
import { shapeDatabaseList, MAX_LISTED_DATABASES, type RawListedDatabase } from '../../database-list';
import { COPIED_BEFORE_INTERRUPTION, applyDeferredSchema, applySchemaDump, finalizeSchema, reconcileTables, rowsOfEarlierRun } from '../../targets/relational-target';
import { failedStatementRecorder } from '../postgres/postgres-migration.service';
import { quoteIdent } from '../postgres/postgres-source';
import { EXTEND_IF_OWNER, REPLACE_IF_EQUAL, ADD_DISTINCT_TARGET, releasePostgresTeamLock, type RedisLike } from '../postgres/postgres-run-keys';
import { migrationTeamLockKey } from '../../job/team-lock';
import { buildRestSchema, RestValueError, type RestColumn, type RestTable } from './rest-schema';
import { RestCopyStopped, type RestCopyOptions, type RestCopyResult } from './rest-copy';
import { coded } from '../../../../common/errors/coded';
import { migrationRefusal } from '../../migration-error-codes';

/**
 * The run of a source reached over a REST API whose collections have typed fields (PocketBase, Appwrite), into a new
 * project's PostgreSQL database: validate, start and the queued copy. It is the relational sources' flow (MySQL, SQL
 * Server) with the source's catalogue read over HTTPS: the same switch, membership check, rate limits, team lock,
 * size limit, probe queue, schema steps, COPY, verification and report. Each source supplies its profile (names,
 * job, activity kinds) and its session (sign-in, catalogue, pages of records).
 */

/** A collection as the migration screen lists it, under its target name in `public`. */
export interface RestTableInfo extends SourceTableInfo {
  /** Estimated size of its records (bytes of JSON), or null. */
  bytes: number | null;
  /** Where it comes from ("posts", "shop/orders"). */
  source: string;
}

export interface RestSummary extends SourceSummary {
  /** What the screen calls the source ("pb" for pb.example.com, the Appwrite database name). */
  database: string;
}

/** A signed-in, read-only session on one source. */
export interface RestCollectionSession {
  summary(): Promise<RestSummary>;
  tables(): Promise<RestTableInfo[]>;
  /** What the source holds that will not be migrated, known before the copy. */
  notMigrated(): Promise<NotMigratedEntry[]>;
  /** Remarks about the connection and the catalogue, shown at validate and in the report. */
  warnings(): string[];
  /**
   * The databases the source holds when the request named none and the source copies all of them (Appwrite), read
   * with the catalogue (no extra request); null when one database was named or the source has only one.
   */
  listedDatabases?(): RawListedDatabase[] | null;
  /** The schema of `names` (target names). */
  catalog(names: readonly string[]): Promise<RestTable[]>;
  copyTable(name: string, columns: readonly RestColumn[], target: { query: (...args: any[]) => any }, opts: RestCopyOptions): Promise<RestCopyResult>;
  close(): Promise<void>;
}

export interface RestCredentialsCodec<C> {
  fromInput(input: any): C;
  serialize(c: C): string;
  deserialize(text: string): C;
  /** What logs and the job may show (no secret). */
  describe(c: C): string;
  secrets(c: C): string[];
  /** host:port, for the distinct-servers budget. */
  target(c: C): string;
  /** The host shown at validate. */
  host(c: C): string;
  /** The login shown at validate ("admin@example.com", "API key"). */
  user(c: C): string;
  trusted(c: C): boolean;
  /** The error class its parser throws for a bad request. */
  isInputError(err: unknown): boolean;
}

export interface RestSourceProfile<C> {
  kind: MigrationSourceKind;
  /** "PocketBase", "Appwrite". */
  label: string;
  /** Project.importSource. */
  importSource: string;
  jobName: string;
  route: string;
  /** Environment variable of the extra size cap. */
  capEnv: string;
  strategy: string;
  activity: { completed: string; failed: string; cancelled: string };
  writeWarning: string;
  credentials: RestCredentialsCodec<C>;
  /** Team lock TTLs. */
  lockTtlS: number;
  lockSetupTtlS: number;
}

export interface RestJobData {
  kind: MigrationSourceKind;
  projectId: string;
  projectName: string;
  userId: string;
  teamId: string;
  sourceLabel: string;
  /** The source credentials, sealed; cleared after the run. */
  source: string;
  dbHost: string;
  dbPort: number;
  dbUser: string;
  /** The project's own database password, sealed; cleared after the run. */
  dbPassword: string;
  dbName: string;
  preserveProjectOnCancel: false;
  /** Picked tables as "public.name"; absent means every collection. */
  tables?: string[];
  includeIndexes: boolean;
  includeForeignKeys: boolean;
  maxSourceBytes: number | null;
  lockToken?: string;
}

export interface RestStartDto {
  teamId: string;
  name: string;
  tables?: string[];
  includeIndexes?: boolean;
  includeForeignKeys?: boolean;
}

class MigrationCancelledError extends Error {
  constructor() {
    super('Migration cancelled by user');
    this.name = 'MigrationCancelledError';
  }
}

const GIB = 1024 * 1024 * 1024;
/** The same ceiling as the other sources (owner decision 3: Pro 50 GB), applied on top of the plan's database size. */
export const DEFAULT_MAX_SOURCE_BYTES = 50 * GIB;

/** The extra cap from `name`: bytes; unset means 50 GiB; 0 or "off" means none. */
export function envSourceCap(name: string, env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = String(env[name] ?? '').trim().toLowerCase();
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

/** The picked table names ("public.<name>"), or null for every table. Throws on an entry the run cannot honour. */
export function parseRestTableSelection(list: readonly string[] | null | undefined): Set<string> | null {
  if (list == null) return null;
  if (!Array.isArray(list)) throw new Error('tables must be a list of "public.table" names');
  if (list.length === 0) throw new Error('Select at least one table to migrate');
  if (list.length > MAX_SELECTED_TABLES) throw new Error(`At most ${MAX_SELECTED_TABLES} tables can be selected`);
  const names = new Set<string>();
  for (const entry of list) {
    const name = typeof entry === 'string' && entry.startsWith('public.') ? entry.slice('public.'.length) : null;
    // eslint-disable-next-line no-control-regex
    if (!name || name.length > 255 || /[\u0000-\u001f\u007f]/.test(name)) {
      throw new Error(`"${String(entry).slice(0, 80)}" is not a public.table name`);
    }
    names.add(name);
  }
  return names;
}

export interface RestStartCheckTable {
  name: string;
  bytes: number | null;
}

/** The probe's answer as start-check tables: names and sizes only, at most `max`. */
export function startCheckTables(value: unknown, max = 5000): RestStartCheckTable[] {
  if (!Array.isArray(value) || value.length > max) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
  return value
    .filter((t): t is { name: string; bytes: unknown } => !!t && typeof (t as { name?: unknown }).name === 'string')
    .map((t) => ({ name: t.name, bytes: typeof t.bytes === 'number' && Number.isFinite(t.bytes) ? t.bytes : null }));
}

function unseal(value: string | undefined): string {
  if (!value) return '';
  return isEncrypted(value) ? decryptRequired(value) : value;
}

/** Per source kind, in this process: sessions open, teams with one, users with a check running. */
const slots = new Map<string, { sessions: number; teams: Set<string>; validating: Set<string> }>();
function slotsOf(kind: string) {
  let s = slots.get(kind);
  if (!s) {
    s = { sessions: 0, teams: new Set(), validating: new Set() };
    slots.set(kind, s);
  }
  return s;
}

export abstract class RestCollectionMigrationService<C> {
  protected readonly logger: Logger;
  private dialer?: SafeDialer;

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
  static readonly TEAM_BUSY = 'Another connection check or start is running for this team. Try again shortly.';
  static readonly VALIDATE_BUSY = 'A connection check is already running for you. Wait for it to finish, then try again.';
  static readonly CANCEL_POLL_MS = 2000;
  static STOP_GRACE_MS = 30_000;
  static PROGRESS_EVERY_MS = 2000;
  static readonly LIVE_TABLES = 20;
  static readonly JOB_TIMEOUT_MS = 8 * 60 * 60 * 1000;
  static readonly LOCK_LOST =
    'The migration lost its team lock (another start took it), so it stopped before copying anything. Start it again.';

  constructor(
    protected readonly profile: RestSourceProfile<C>,
    private readonly projectsService: ProjectsService,
    private readonly prisma: PrismaService,
    private readonly activity: ProjectActivityService,
    private readonly queue: Queue,
    private readonly redis?: RedisService,
    private readonly probe?: SourceProbeClient,
  ) {
    this.logger = new Logger(`${profile.label.replace(/\s+/g, '')}MigrationService`);
  }

  /** The class of `this`, for the statics a spec may lower (connect failure time, grace). */
  private get statics(): typeof RestCollectionMigrationService {
    return this.constructor as typeof RestCollectionMigrationService;
  }

  protected get sourceDialer(): SafeDialer {
    // Public DNS servers only, cluster names refused before any lookup (net/safe-dial.ts).
    this.dialer ??= new SafeDialer({ warn: (m) => this.logger.warn(m), publicDns: publicDns() });
    return this.dialer;
  }

  /** Open a signed-in session on the source (the subclass's source module). */
  protected abstract openSession(creds: C): Promise<RestCollectionSession>;

  private get switchedOff(): string {
    return `${this.profile.label} migrations are switched off on this server, so this migration did not start and nothing was copied.`;
  }

  // ── Switch, membership, budgets ──────────────────────────

  async enabled(teamId: string, userId: string): Promise<boolean> {
    return migrationFeatureGate().isEnabled({ kind: 'source', source: this.profile.kind }, { teamId, userId });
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

  private async assertTargetBudget(teamId: string, creds: C): Promise<void> {
    let ok: unknown;
    try {
      ok = await this.redisClient().eval(
        ADD_DISTINCT_TARGET,
        1,
        `rl:${this.profile.kind}-targets:team:${teamId}`,
        this.profile.credentials.target(creds),
        String(RestCollectionMigrationService.TARGET_WINDOW_S),
        String(RestCollectionMigrationService.TARGET_TEAM_MAX),
      );
    } catch {
      throw new ServiceUnavailableException(coded('MIGRATION_CHECK_UNAVAILABLE', 'The connection cannot be checked right now. Try again shortly.'));
    }
    if (Number(ok) !== 1) throw new HttpException(migrationRefusal(RestCollectionMigrationService.TARGETS_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
  }

  /** A source session slot: at most one per team and MAX_CONCURRENT_SESSIONS in all, per source, in this process. */
  private takeSessionSlot(teamId: string, message: string): () => void {
    const s = slotsOf(this.profile.kind);
    if (s.teams.has(teamId)) throw new HttpException(migrationRefusal(RestCollectionMigrationService.TEAM_BUSY), HttpStatus.TOO_MANY_REQUESTS);
    if (s.sessions >= this.statics.MAX_CONCURRENT_SESSIONS) throw new ServiceUnavailableException(migrationRefusal(message));
    s.sessions++;
    s.teams.add(teamId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      s.sessions--;
      s.teams.delete(teamId);
    };
  }

  /** The largest source this team may migrate: its plan's database size, capped by the source's env cap. */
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
    const cap = envSourceCap(this.profile.capEnv);
    if (planLimit === null) return cap;
    if (cap === null) return planLimit;
    return Math.min(planLimit, cap);
  }

  private parseCredentials(dto: unknown): C {
    try {
      return this.profile.credentials.fromInput(dto);
    } catch (err) {
      if (this.profile.credentials.isInputError(err)) throw new BadRequestException(migrationRefusal((err as Error).message));
      throw err;
    }
  }

  /** Our log only: the code of a source failure, scrubbed of the secrets. */
  private logFailure(what: string, err: unknown, secrets: string[]): void {
    const code = err instanceof SourceError ? err.code : 'error';
    const reason = connectFailureReason(err);
    const raw = (err as { cause?: unknown })?.cause ?? err;
    this.logger.warn(`${what}: ${code}${reason ? ` (${reason})` : ''}: ${redactSecrets(String((raw as Error)?.message ?? raw), secrets)}`);
  }

  /** A session for a request a user waits on: every pre-sign-in failure reads the same and takes the same time. */
  private openForUser(creds: C): Promise<RestCollectionSession> {
    return openWithUniformFailure(() => this.openSession(creds), {
      totalMs: this.statics.CONNECT_FAILURE_MS,
      close: (s) => s.close().catch(() => undefined),
    });
  }

  private userFacing(err: unknown): HttpException {
    if (err instanceof HttpException) return err;
    return new BadRequestException(migrationRefusal(err instanceof SourceError ? err.message : SOURCE_CONNECT_FAILED));
  }

  // ── Validate ─────────────────────────────────────────────

  async validate(dto: { teamId: string }, userId: string) {
    if (!userId) throw new ForbiddenException(coded('MIGRATION_CHECK_MEMBER_ONLY', 'A connection can only be checked by a signed-in user'));
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId, `${this.profile.route}/validate`);
    const creds = this.parseCredentials(dto);
    const users = slotsOf(this.profile.kind).validating;
    if (users.has(userId)) throw new HttpException(migrationRefusal(RestCollectionMigrationService.VALIDATE_BUSY), HttpStatus.TOO_MANY_REQUESTS);
    const release = this.takeSessionSlot(dto.teamId, 'The connection cannot be checked right now. Try again shortly.');
    users.add(userId);
    try {
      if (
        (await this.count(`rl:${this.profile.kind}-validate:user:${userId}`, RestCollectionMigrationService.VALIDATE_WINDOW_S)) >
        RestCollectionMigrationService.VALIDATE_USER_MAX
      ) {
        throw new HttpException(migrationRefusal(RestCollectionMigrationService.VALIDATE_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
      }
      await this.assertTargetBudget(dto.teamId, creds);
      // MIGRATION_WORKER=off: the check runs in the migration worker (job/remote-probe.ts), never in this process.
      if (usesRemoteProbe()) {
        if (!this.probe) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
        return await this.probe.run<Awaited<ReturnType<RestCollectionMigrationService<C>['validateInSlot']>>>(
          `${this.profile.kind}-validate` as ProbeKind,
          { teamId: dto.teamId, source: this.profile.credentials.serialize(creds) },
        );
      }
      return await this.validateInSlot(dto.teamId, creds);
    } finally {
      users.delete(userId);
      release();
    }
  }

  /** Worker side of a `<kind>-validate` probe. */
  async probeValidate(input: Record<string, unknown>) {
    return this.validateInSlot(String(input.teamId ?? ''), this.profile.credentials.deserialize(String(input.source ?? '')));
  }

  private async validateInSlot(teamId: string, creds: C) {
    const codec = this.profile.credentials;
    let session: RestCollectionSession | null = null;
    try {
      session = await this.openForUser(creds);
      const summary = await session.summary();
      const tables = await session.tables();
      const notMigrated = await session.notMigrated();
      const maxSourceBytes = await this.maxSourceBytes(teamId);
      const warnings = [...session.warnings()];
      if (codec.trusted(creds)) warnings.push('The connection is encrypted, but the certificate was not verified because you chose to trust it.');
      // No database named: every database is copied (as before), and the list lets the user pick one instead.
      const listedRows = session.listedDatabases?.() ?? null;
      const listed = listedRows ? shapeDatabaseList(listedRows) : null;
      const tooLarge = maxSourceBytes !== null && summary.bytes !== null && summary.bytes > maxSourceBytes;
      if (tooLarge) {
        warnings.push(
          `The source holds about ${formatBytes(summary.bytes!)}; this team can migrate up to ${formatBytes(maxSourceBytes!)}. Pick fewer collections, or move to a larger plan.`,
        );
      }
      return {
        valid: true as const,
        host: codec.host(creds),
        database: summary.database,
        user: codec.user(creds),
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
          source: t.source,
        })),
        notMigrated,
        ...(listed ? { databases: listed.databases, databaseLimit: MAX_LISTED_DATABASES, moreDatabases: listed.moreDatabases } : {}),
        canWrite: summary.canWrite,
        ...(summary.canWrite ? { writeWarning: this.profile.writeWarning } : {}),
        warnings,
        tls: { verified: !codec.trusted(creds) },
      };
    } catch (err) {
      this.logFailure(`${this.profile.label} validate for ${codec.describe(creds)}`, err, codec.secrets(creds));
      throw this.userFacing(err);
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  // ── Start ────────────────────────────────────────────────

  async start(dto: RestStartDto, userId: string) {
    if (!userId) throw new ForbiddenException(coded('MIGRATION_START_MEMBER_ONLY', 'A migration can only be started by a signed-in user'));
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId, this.profile.route);
    const creds = this.parseCredentials(dto);
    let selection: Set<string> | null;
    try {
      selection = parseRestTableSelection(dto.tables);
    } catch (err: any) {
      throw new BadRequestException(migrationRefusal(String(err?.message ?? err)));
    }
    const release = this.takeSessionSlot(dto.teamId, 'The migration cannot be started right now. Try again shortly.');
    try {
      const S = RestCollectionMigrationService;
      if (
        (await this.count(`rl:${this.profile.kind}-start:user:${userId}`, S.START_WINDOW_S)) > S.START_USER_MAX ||
        (await this.count(`rl:${this.profile.kind}-start:team:${dto.teamId}`, S.START_WINDOW_S)) > S.START_TEAM_MAX
      ) {
        throw new HttpException(migrationRefusal(S.START_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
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

  /** One migration per team (owner decision 3), on the lock common to every source: SET NX, stale lock taken over. */
  private async acquireTeamLock(teamId: string): Promise<string> {
    const busy = () => new ConflictException(migrationRefusal(MIGRATION_TEAM_BUSY));
    const client = this.redisClient();
    const key = migrationTeamLockKey(teamId);
    const token = randomUUID();
    try {
      const got = await client.set(key, token, 'EX', this.profile.lockSetupTtlS, 'NX');
      if (got === 'OK') return token;
      const held = await client.get(key);
      const jobId = held?.split(':')[1];
      if (held && jobId) {
        const job = await this.queue.getJob(jobId);
        const state = job ? await job.getState() : 'missing';
        const finished = state === 'completed' || state === 'failed';
        const stopping = finished && Date.now() - Number(job?.finishedOn ?? 0) < this.statics.STOP_GRACE_MS + 7_000;
        if ((finished && !stopping) || state === 'unknown' || state === 'missing') {
          const replaced = await client.eval(REPLACE_IF_EQUAL, 1, key, held, token, this.profile.lockSetupTtlS);
          if (Number(replaced) === 1) return token;
        }
      }
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new ServiceUnavailableException(coded('MIGRATION_START_UNAVAILABLE', 'The migration cannot be started right now. Try again shortly.'));
    }
    throw busy();
  }

  private async startLocked(dto: RestStartDto, userId: string, creds: C, selection: Set<string> | null, lockToken: string) {
    const codec = this.profile.credentials;
    // Connect and measure before anything is created: bad credentials or a source over the limit leave no project.
    const maxSourceBytes = await this.maxSourceBytes(dto.teamId);
    let tables: RestStartCheckTable[];
    if (usesRemoteProbe()) {
      if (!this.probe) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
      tables = startCheckTables(await this.probe.run<unknown>(`${this.profile.kind}-start-check` as ProbeKind, { source: codec.serialize(creds) }));
    } else {
      tables = await this.startCheck(creds);
    }
    const picked = selection ? tables.filter((t) => selection.has(t.name)) : tables;
    if (selection && picked.length === 0) throw new BadRequestException(coded('MIGRATION_COLLECTIONS_GONE', 'None of the selected collections exist at the source any more. Test the connection again.'));
    const bytes = picked.reduce((n, t) => n + (t.bytes ?? 0), 0);
    if (maxSourceBytes !== null && bytes > maxSourceBytes) {
      throw new BadRequestException(
        coded('MIGRATION_COLLECTIONS_TOO_LARGE', `The selected collections hold about ${formatBytes(bytes)}; this team can migrate up to ${formatBytes(maxSourceBytes)}. Pick fewer collections, or move to a larger plan.`, { size: formatBytes(bytes), max: formatBytes(maxSourceBytes) }),
      );
    }

    const options = schemaObjectOptions(dto);
    const project = await this.projectsService.create({ name: dto.name, teamId: dto.teamId }, userId, this.profile.importSource as any);
    const data: RestJobData = {
      kind: this.profile.kind,
      projectId: project.id,
      projectName: project.name,
      userId,
      teamId: dto.teamId,
      sourceLabel: codec.describe(creds),
      source: encryptRequired(codec.serialize(creds)),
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
    const job = await enqueueMigration(this.queue, this.profile.jobName, data, () => this.projectsService.forceDelete(project.id));
    let named: unknown;
    try {
      named = await this.redisClient().eval(REPLACE_IF_EQUAL, 1, migrationTeamLockKey(dto.teamId), lockToken, `${lockToken}:${String(job.id)}`, this.profile.lockTtlS);
    } catch {
      named = null;
    }
    if (named !== null && Number(named) === 0) {
      await job.remove().catch(() => undefined);
      await this.projectsService.forceDelete(project.id).catch((err: any) => {
        this.logger.error(`Could not remove project ${project.id} after its ${this.profile.label} start lost the team lock: ${err?.message}`);
      });
      throw new ConflictException(coded('MIGRATION_LOCK_FAILED', 'The migration could not hold its team lock, so it was not started. Start it again.'));
    }
    this.logger.log(`${this.profile.label} migration job ${job.id} enqueued for project ${project.id}`);
    return { jobId: job.id, project: { id: project.id, name: project.name, slug: project.slug }, reimport: false };
  }

  /** What a start checks the pick against: collection names and sizes, nothing else. */
  private async startCheck(creds: C): Promise<RestStartCheckTable[]> {
    let session: RestCollectionSession | null = null;
    try {
      session = await this.openForUser(creds);
      return (await session.tables()).map((t) => ({ name: t.name, bytes: t.bytes }));
    } catch (err) {
      this.logFailure(`${this.profile.label} start for ${this.profile.credentials.describe(creds)}`, err, this.profile.credentials.secrets(creds));
      throw this.userFacing(err);
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  /** Worker side of a `<kind>-start-check` probe. */
  async probeStartCheck(input: Record<string, unknown>): Promise<RestStartCheckTable[]> {
    return this.startCheck(this.profile.credentials.deserialize(String(input.source ?? '')));
  }

  // ── Run (called by the import processor) ─────────────────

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
          }, RestCollectionMigrationService.CANCEL_POLL_MS)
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
  async process(job: Job<RestJobData>, isCancelledShared: () => boolean): Promise<ImportProgress> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stopped = true;
        reject(new Error('Migration timed out after 8 hours'));
      }, RestCollectionMigrationService.JOB_TIMEOUT_MS);
    });
    const secrets: string[] = [];
    const clean = (t: string) => redactSecrets(t, secrets);
    const watcher = this.cancelWatcher(job, isCancelledShared);
    const isCancelled = () => stopped || watcher.isCancelled();
    const client = this.redis?.getClient() as unknown as RedisLike | undefined;
    let running: Promise<ImportProgress> | null = null;
    const label = this.profile.label;
    try {
      if (!(await this.enabled(job.data.teamId, job.data.userId))) throw new Error(this.switchedOff);
      if (isCancelledShared() || (await this.sharedCancelSet(String(job.id)))) throw new MigrationCancelledError();
      if (job.data.lockToken && client) {
        const extended = await client
          .eval(EXTEND_IF_OWNER, 1, migrationTeamLockKey(job.data.teamId), job.data.lockToken, this.profile.lockTtlS)
          .catch(() => null);
        if (extended !== null && Number(extended) === 0) throw new Error(RestCollectionMigrationService.LOCK_LOST);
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
          kind: this.profile.activity.cancelled as any,
          title: `${label} migration cancelled`,
          detail: 'The migration was cancelled before completion. The new project and the data copied into it are deleted.',
        });
        throw err;
      }
      const message = clean(String(err?.message ?? err));
      this.logger.error(`[Job ${String(job.id)}] ${label} migration failed: ${message}`);
      await this.activity.append(projectId, {
        userId,
        kind: this.profile.activity.failed as any,
        title: `${label} migration failed`,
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
            grace = setTimeout(r, this.statics.STOP_GRACE_MS);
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

  private async run(job: Job<RestJobData>, isCancelled: () => boolean, secrets: string[]): Promise<ImportProgress> {
    const d = job.data;
    const codec = this.profile.credentials;
    const label = this.profile.label;
    const sealed = unseal(d.source);
    const dbPassword = unseal(d.dbPassword);
    if (!sealed) throw new Error('The source credentials are no longer on this job. Start the migration again.');
    const creds = codec.deserialize(sealed);
    secrets.push(...codec.secrets(creds), dbPassword);
    const checkCancelled = () => {
      if (isCancelled()) throw new MigrationCancelledError();
    };
    const STRATEGY = this.profile.strategy;
    const progress: ImportProgress = {
      database: { tables: 0, rows: 0, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
      tables: [],
    };
    const live = (): ImportProgress => ({ ...progress, ...(progress.tables ? { tables: progress.tables.slice(-RestCollectionMigrationService.LIVE_TABLES) } : {}) });
    let lastWrite = 0;
    const report = async (detail: string, percent: number, step: ImportJobProgress['step'] = 'database', always = true) => {
      checkCancelled();
      if (!always && Date.now() - lastWrite < this.statics.PROGRESS_EVERY_MS) return;
      lastWrite = Date.now();
      progress.warnings = progress.warnings.map((w) => redactSecrets(w, secrets));
      await job.updateProgress({ step, detail, percent, progress: live(), strategy: STRATEGY } satisfies ImportJobProgress);
    };

    await report('Connecting to the source...', 2);
    let session: RestCollectionSession;
    try {
      session = await this.openSession(creds);
    } catch (err) {
      this.logFailure(`[Job ${String(job.id)}] ${label} connect`, err, secrets);
      throw new Error(err instanceof SourceError ? err.message : SOURCE_CONNECT_FAILED);
    }
    const pool = this.targetPool(d, dbPassword);

    try {
      const refused = failedStatementRecorder(progress);
      const tables = await session.tables();
      const selection = parseRestTableSelection(d.tables);
      const picked = selection ? tables.filter((t) => selection.has(t.name)) : tables;
      if (selection) {
        const gone = [...selection].filter((n) => !tables.some((t) => t.name === n));
        if (gone.length) progress.warnings.push(`${gone.length} selected collection(s) no longer exist at the source: ${gone.slice(0, 10).join(', ')}.`);
        const unpicked = tables.filter((t) => !selection.has(t.name)).map((t) => t.name);
        if (unpicked.length) {
          recordNotMigrated(progress, { kind: 'table', count: unpicked.length, reason: 'Not selected for this migration.', ids: unpicked.slice(0, NOT_MIGRATED_ID_SAMPLE) });
        }
      }
      const bytes = picked.reduce((n, t) => n + (t.bytes ?? 0), 0);
      if (d.maxSourceBytes !== null && bytes > d.maxSourceBytes) {
        throw new Error(`The selected collections hold about ${formatBytes(bytes)}; this team can migrate up to ${formatBytes(d.maxSourceBytes)}.`);
      }
      for (const entry of await session.notMigrated()) recordNotMigrated(progress, entry);
      for (const w of session.warnings()) progress.warnings.push(w);
      if (codec.trusted(creds)) progress.warnings.push('The connection is encrypted, but the certificate was not verified because you chose to trust it.');

      await report('Reading the source schema...', 4);
      const catalog = await session.catalog(picked.map((t) => t.name));
      checkCancelled();
      const plan = buildRestSchema(catalog);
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

      // Data: one collection at a time, each one COPY statement into the project.
      const total = copyable.reduce((n, t) => n + (t.bytes ?? 0), 0);
      let moved = 0;
      const percent = () => (total > 0 ? Math.min(88, 10 + Math.floor((moved / total) * 78)) : 50);
      const streamCap = d.maxSourceBytes !== null ? d.maxSourceBytes : undefined;
      const sizeStop = () => new Error(`The copy passed the size this team can migrate (${formatBytes(d.maxSourceBytes ?? 0)}) and was stopped.`);
      let streamed = 0;
      for (const [i, table] of copyable.entries()) {
        checkCancelled();
        if (i > 0 && (await this.targetOverLimit(pool, d.maxSourceBytes))) throw sizeStop();
        await report(`Collection ${i + 1} of ${copyable.length}: ${table.name}`, percent(), 'database', i === 0 || i === copyable.length - 1);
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
                void job
                  .updateProgress({ step: 'database', detail: `${table.name}: ${formatBytes(streamed)} read`, percent: percent(), progress: live(), strategy: STRATEGY })
                  .catch(() => undefined);
              }
            },
          });
          progress.database.rows += res.rows;
          progress.database.tables++;
          progress.tables!.push(this.reconciliation(table.name, res.sourceRows, res.rows));
        } catch (err: any) {
          if (err instanceof RestCopyStopped && err.reason === 'cancelled') throw new MigrationCancelledError();
          if (err instanceof RestCopyStopped && err.reason === 'too_large') throw sizeStop();
          checkCancelled();
          this.logger.warn(`[Job ${String(job.id)}] collection ${table.name} not copied: ${redactSecrets(String(err?.message ?? err), secrets)}`);
          progress.database.failedTables.push(table.name);
          progress.tables!.push({
            ...this.reconciliation(table.name, null, 0),
            note:
              err instanceof RestValueError
                ? `Not copied: ${err.message.slice(0, 160)}`
                : err instanceof SourceError
                  ? `Not copied: ${err.message}`
                  : 'Not copied: the project database refused the rows',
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
          `${progress.database.failedTables.length} collection(s) could not be copied: ${progress.database.failedTables.slice(0, 10).join(', ')}${progress.database.failedTables.length > 10 ? ', …' : ''}.`,
        );
      }

      // Foreign keys after the data.
      checkCancelled();
      await report('Restoring foreign keys and constraints...', 90, 'verify');
      await applyDeferredSchema(pool, applied.deferred, progress, this.logger, refused);
      await report('Finishing the schema...', 93, 'verify');
      await finalizeSchema(pool, progress, this.logger);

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
      kind: this.profile.activity.completed as any,
      title: `${label} migration completed`,
      detail: `${progress.database.rows} record(s) in ${progress.database.tables} table(s).`,
      metadata: {
        tables: progress.database.tables,
        rows: progress.database.rows,
        failedTables: progress.database.failedTables.length,
        notMigrated: progress.notMigrated?.reduce((n, e) => n + e.count, 0) ?? 0,
        source: d.sourceLabel,
      },
    });
    await job.updateProgress({ step: 'completed', detail: 'Migration complete', percent: 100, progress, strategy: STRATEGY } satisfies ImportJobProgress);
    this.logger.log(`${label} job ${String(job.id)} complete: ${progress.database.rows} rows in ${progress.database.tables} tables`);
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
      strategy: this.profile.strategy,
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
  protected targetPool(d: RestJobData, password: string): Pool {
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
      source: this.profile.kind,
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
