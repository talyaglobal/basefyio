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
import { RealtimeDataService } from '../../../realtime-data/realtime-data.service';
import { migrationFeatureGate } from '../../features';
import { enqueueMigration } from '../../job/enqueue';
import { importCancelKey } from '../../job/cancel-flags';
import { MIGRATION_TEAM_BUSY, migrationTeamLockKey } from '../../job/team-lock';
import { MIGRATIONS_UNAVAILABLE, SourceProbeClient, usesRemoteProbe } from '../../job/remote-probe';
import { publicDns, SafeDialer } from '../../net/safe-dial';
import { CONNECT_FAILURE_MS, connectFailureReason, openWithUniformFailure } from '../../net/connect-failure';
import { recordNotMigrated, type ImportProgress, type TableReconciliation } from '../../progress';
import { redactSecrets } from '../../redact';
import { SourceError } from '../../source';
import { databaseListAnswer, MAX_LISTED_DATABASES, type DatabaseListAnswer } from '../../database-list';
import { DocumentTarget, isDatabaseUnavailable, type DocumentRecord, type PoolLike } from '../../targets/document-target';
import {
  parseApprovedDocumentProposal,
  ProposalError,
  type ApprovedDocumentProposal,
  type DocumentProposalRules,
} from '../firestore/approved-proposal';
import { formatBytes } from '../postgres/postgres-migration.service';
import { uuidV5 } from '../mongodb/mongodb-values';
import {
  couchbaseCredentialsFromInput,
  CouchbaseCredentialsError,
  describeCouchbaseCredentials,
  deserializeCouchbaseCredentials,
  serializeCouchbaseCredentials,
  type CouchbaseCredentials,
} from './couchbase-credentials';
import type { StartCouchbaseDto, ValidateCouchbaseDto } from './couchbase-migration.dto';
import {
  ADD_DISTINCT_TARGET,
  COUCHBASE_JOB_NAME,
  COUCHBASE_TEAM_LOCK_SETUP_TTL_S,
  COUCHBASE_TEAM_LOCK_TTL_S,
  EXTEND_IF_OWNER,
  RELEASE_IF_OWNER,
  REPLACE_IF_EQUAL,
  type RedisLike,
} from './couchbase-run-keys';
import {
  classifyCouchbaseError,
  COUCHBASE_ERROR_MESSAGES,
  couchbaseCollectionNames,
  CouchbaseSource,
  isCouchbaseUnit,
  isTooLarge,
  MAX_UNITS,
  SOURCE_SENT_TOO_MUCH,
  type CouchbaseDocument,
  type CouchbaseOpenOptions,
  type CouchbasePage,
  type CouchbaseSession,
} from './couchbase-source';
import { coded } from '../../../../common/errors/coded';
import { migrationRefusal } from '../../migration-error-codes';

export { COUCHBASE_JOB_NAME };

/** A validate answer for one bucket (with a bucket given); without one the answer is a DatabaseListAnswer. */
export type CouchbaseBucketValidation = Awaited<ReturnType<CouchbaseMigrationService['validateBucketInSlot']>>;

export type ApprovedCouchbaseProposal = ApprovedDocumentProposal<'couchbase'>;

/**
 * How a Couchbase proposal comes back from the browser: "scope.collection" names of the source and the naming rule.
 * The default collection is named after the bucket, so the rules belong to one bucket.
 */
export function couchbaseProposalRules(bucket: string): DocumentProposalRules<'couchbase'> {
  return {
    source: 'couchbase',
    label: 'Couchbase',
    maxUnits: MAX_UNITS,
    isUnit: isCouchbaseUnit,
    names: (units) => couchbaseCollectionNames(bucket, units),
  };
}

export interface CouchbaseJobData {
  kind: 'couchbase';
  projectId: string;
  projectName: string;
  userId: string;
  teamId: string;
  /** `user@host:port/bucket` (no password), for logs and the activity entry. */
  sourceLabel: string;
  /** The source credentials, sealed; cleared after the run. */
  source: string;
  dbHost: string;
  dbPort: number;
  dbUser: string;
  /** The project's own database password, sealed; cleared after the run. */
  dbPassword: string;
  dbName: string;
  /** A Couchbase migration always creates its project: cancelling deletes it. */
  preserveProjectOnCancel: false;
  proposal: ApprovedCouchbaseProposal;
  /** The size limit at start (bytes); null for none. */
  maxSourceBytes: number | null;
  lockToken?: string;
}

/** What a start check reads from the source: each readable collection's name and estimated size. */
export interface StartCheckUnit {
  name: string;
  estimatedBytes: number;
}

/** The read-only login the hint recommends (Couchbase Server roles; Capella offers the same as "Read" access). */
export const COUCHBASE_READ_ONLY_HINT = 'Roles on the bucket: Data Reader (data_reader) and Query Select (query_select)';

export const COUCHBASE_WRITE_ACCESS_WARNING =
  'This user can change data at the source. The migration only reads (every statement is sent read-only), but a user with only the Data Reader and Query Select roles on this bucket is safer.';

class MigrationCancelledError extends Error {
  constructor() {
    super('Migration cancelled by user');
    this.name = 'MigrationCancelledError';
  }
}

const GIB = 1024 * 1024 * 1024;
/** The owner's ceiling (Pro 50 GB); configurable, applied on top of the team plan's database size. */
export const DEFAULT_COUCHBASE_MAX_SOURCE_BYTES = 50 * GIB;

/** MIGRATION_COUCHBASE_MAX_SOURCE_BYTES: bytes; unset means 50 GiB; 0 or "off" means no extra cap. */
export function couchbaseEnvSourceCap(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = String(env.MIGRATION_COUCHBASE_MAX_SOURCE_BYTES ?? '').trim().toLowerCase();
  if (!raw) return DEFAULT_COUCHBASE_MAX_SOURCE_BYTES;
  if (raw === 'off' || raw === '0') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_COUCHBASE_MAX_SOURCE_BYTES;
}

function unseal(value: string | undefined): string {
  if (!value) return '';
  return isEncrypted(value) ? decryptRequired(value) : value;
}

/** Field every migrated document carries: its Couchbase key. The reconciliation counts it. */
export const COUCHBASE_ID_FIELD = '_id';
/** Where a document's own `_id` field goes when it differs from the key (the key takes `_id`). */
export const COUCHBASE_SOURCE_ID_FIELD = '_source_id';

/** Namespace for row ids derived from Couchbase keys (a fixed random uuid). */
export const COUCHBASE_ID_NAMESPACE = '7c1e4b92-3f5a-4d08-9a6e-b2d4c8f01e53';

/** The row id of one source document: bucket, collection and key, within the project. A re-run hits the same row. */
export function couchbaseRowId(projectId: string, bucket: string, unit: string, key: string): string {
  return uuidV5(`${projectId}\u0000${bucket}\u0000${unit}\u0000${key}`, COUCHBASE_ID_NAMESPACE);
}

/** A key as the report shows it. */
function displayKey(key: string): string {
  return key.length > 120 ? `${key.slice(0, 117)}...` : key;
}

/**
 * The document as it is written: its JSON with the key as `_id`. A document that has its own `_id` field with
 * another value keeps it as `_source_id`; when that name is taken too, the value is reported, never dropped quietly.
 */
export function couchbaseDocumentData(key: string, doc: Record<string, unknown>): { data: Record<string, unknown>; lostOwnId: boolean; movedOwnId: boolean } {
  const own = Object.prototype.hasOwnProperty.call(doc, COUCHBASE_ID_FIELD) ? doc[COUCHBASE_ID_FIELD] : undefined;
  const { [COUCHBASE_ID_FIELD]: _drop, ...rest } = doc;
  const data: Record<string, unknown> = { [COUCHBASE_ID_FIELD]: key, ...rest };
  if (own === undefined || own === key) return { data, lostOwnId: false, movedOwnId: false };
  if (Object.prototype.hasOwnProperty.call(rest, COUCHBASE_SOURCE_ID_FIELD)) return { data, lostOwnId: true, movedOwnId: false };
  data[COUCHBASE_SOURCE_ID_FIELD] = own;
  return { data, lostOwnId: false, movedOwnId: true };
}

@Injectable()
export class CouchbaseMigrationService {
  private readonly logger = new Logger(CouchbaseMigrationService.name);
  private dialer?: SafeDialer;
  /** Test seam: options for the source sessions (a spec's fake cluster). */
  protected sourceOptions: CouchbaseOpenOptions = {};

  /** Validate calls: per user per minute. */
  static readonly VALIDATE_WINDOW_S = 60;
  static readonly VALIDATE_USER_MAX = 10;
  static readonly VALIDATE_LIMITED = 'Too many connection checks. Try again in a minute (at most 10 per minute).';
  /** Distinct source clusters per team per day. */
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
  private static teamsInFlight = new Set<string>();
  static readonly TEAM_BUSY = 'Another connection check or start is running for this team. Try again shortly.';
  private static validatingUsers = new Set<string>();
  static readonly VALIDATE_BUSY = 'A connection check is already running for you. Wait for it to finish, then try again.';
  /** A connection check (listing, sampling) that takes longer is stopped. */
  static VALIDATE_DEADLINE_MS = 120_000;
  static readonly VALIDATE_TOO_SLOW =
    'The check took longer than 2 minutes and was stopped. Try again, or sample fewer documents per collection.';
  static readonly CANCEL_POLL_MS = 2000;
  static STOP_GRACE_MS = 30_000;
  static readonly JOB_TIMEOUT_MS = 8 * 60 * 60 * 1000;
  /** A read that fails mid-copy is retried this often (a new connection, from the last key). */
  static READ_RETRIES = 3;
  static RETRY_BASE_MS = 2000;
  static readonly SWITCHED_OFF =
    'Couchbase migrations are switched off on this server, so this migration did not start and nothing was copied.';
  static readonly LOCK_LOST =
    'The migration lost its team lock (another start took it), so it stopped before copying anything. Start it again.';
  static readonly STRATEGY = 'Couchbase Query by key';

  constructor(
    private readonly projectsService: ProjectsService,
    private readonly prisma: PrismaService,
    private readonly activity: ProjectActivityService,
    private readonly realtime: RealtimeDataService,
    @InjectQueue(IMPORT_QUEUE) private readonly queue: Queue,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly probe?: SourceProbeClient,
  ) {}

  /** The probe client when source checks run in the migration worker (MIGRATION_WORKER=off); null in this process. */
  private remoteProbe(): SourceProbeClient | null {
    if (!usesRemoteProbe()) return null;
    if (!this.probe) throw new ServiceUnavailableException(migrationRefusal(MIGRATIONS_UNAVAILABLE));
    return this.probe;
  }

  protected get sourceDialer(): SafeDialer {
    // Public DNS servers only, cluster names refused before any lookup (net/safe-dial.ts).
    this.dialer ??= new SafeDialer({ warn: (m) => this.logger.warn(m), publicDns: publicDns() });
    return this.dialer;
  }

  // ── Switch, membership, budgets ──────────────────────────

  /** Whether the Couchbase source is switched on for this team (MIGRATION_SOURCE_COUCHBASE). */
  async enabled(teamId: string, userId: string): Promise<boolean> {
    return migrationFeatureGate().isEnabled({ kind: 'source', source: 'couchbase' }, { teamId, userId });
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

  private async assertTargetBudget(teamId: string, creds: CouchbaseCredentials): Promise<void> {
    let ok: unknown;
    try {
      ok = await this.redisClient().eval(
        ADD_DISTINCT_TARGET,
        1,
        `rl:couchbase-targets:team:${teamId}`,
        `${creds.hosts[0] ?? ''}:${creds.port}`.slice(0, 512),
        String(CouchbaseMigrationService.TARGET_WINDOW_S),
        String(CouchbaseMigrationService.TARGET_TEAM_MAX),
      );
    } catch {
      throw new ServiceUnavailableException(coded('MIGRATION_CHECK_UNAVAILABLE', 'The connection cannot be checked right now. Try again shortly.'));
    }
    if (Number(ok) !== 1) throw new HttpException(migrationRefusal(CouchbaseMigrationService.TARGETS_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
  }

  /** A source session slot: at most one per team and MAX_CONCURRENT_SESSIONS in all, in this process. */
  private takeSessionSlot(teamId: string, message: string): () => void {
    if (CouchbaseMigrationService.teamsInFlight.has(teamId)) {
      throw new HttpException(migrationRefusal(CouchbaseMigrationService.TEAM_BUSY), HttpStatus.TOO_MANY_REQUESTS);
    }
    if (CouchbaseMigrationService.sessionsInFlight >= CouchbaseMigrationService.MAX_CONCURRENT_SESSIONS) {
      throw new ServiceUnavailableException(migrationRefusal(message));
    }
    CouchbaseMigrationService.sessionsInFlight++;
    CouchbaseMigrationService.teamsInFlight.add(teamId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      CouchbaseMigrationService.sessionsInFlight--;
      CouchbaseMigrationService.teamsInFlight.delete(teamId);
    };
  }

  /**
   * The largest source this team may migrate: the database size of its plan as the `plans` table holds it, capped
   * by MIGRATION_COUCHBASE_MAX_SOURCE_BYTES (default 50 GiB). Null: no limit.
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
    const cap = couchbaseEnvSourceCap();
    if (planLimit === null) return cap;
    if (cap === null) return planLimit;
    return Math.min(planLimit, cap);
  }

  /** `allowNoBucket`: a validate may go without a bucket (it lists them); a start always names one. */
  private parseCredentials(dto: ValidateCouchbaseDto | StartCouchbaseDto, opts: { allowNoBucket?: boolean } = {}): CouchbaseCredentials {
    try {
      return couchbaseCredentialsFromInput(dto, opts);
    } catch (err) {
      if (err instanceof CouchbaseCredentialsError) throw new BadRequestException(migrationRefusal(err.message));
      throw err;
    }
  }

  /** Our log only: the code of a source failure and the server's text, scrubbed of the password. */
  private logFailure(what: string, err: unknown, secrets: string[]): void {
    const code = err instanceof SourceError ? err.code : 'error';
    const reason = connectFailureReason(err);
    const raw = (err as { cause?: unknown; serverText?: unknown })?.serverText ?? (err as { cause?: unknown })?.cause ?? err;
    this.logger.warn(`${what}: ${code}${reason ? ` (${reason})` : ''}: ${redactSecrets(String((raw as Error)?.message ?? raw), secrets)}`);
  }

  private openSession(creds: CouchbaseCredentials): Promise<CouchbaseSession> {
    return new CouchbaseSource(this.sourceOptions).open(creds, this.sourceDialer);
  }

  /** A session for a request a user waits on: every failure before sign-in reads the same, after the same time. */
  private openForUser(creds: CouchbaseCredentials): Promise<CouchbaseSession> {
    return openWithUniformFailure(() => this.openSession(creds), {
      totalMs: CouchbaseMigrationService.CONNECT_FAILURE_MS,
      close: (s) => s.close().catch(() => undefined),
    });
  }

  /** A failure as the user reads it: the source's fixed message, never the server's own text. */
  private userMessage(err: unknown): string {
    return err instanceof SourceError ? err.message : classifyCouchbaseError(err).message;
  }

  // ── Validate ─────────────────────────────────────────────

  async validate(dto: ValidateCouchbaseDto, userId: string) {
    if (!userId) throw new ForbiddenException(coded('MIGRATION_CHECK_MEMBER_ONLY', 'A connection can only be checked by a signed-in user'));
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId, '/projects/migrate/couchbase/validate');
    // No bucket: the answer lists the buckets this login can see (chooseDatabase), nothing of a bucket is read.
    const creds = this.parseCredentials(dto, { allowNoBucket: true });
    const users = CouchbaseMigrationService.validatingUsers;
    if (users.has(userId)) throw new HttpException(migrationRefusal(CouchbaseMigrationService.VALIDATE_BUSY), HttpStatus.TOO_MANY_REQUESTS);
    const release = this.takeSessionSlot(dto.teamId, 'The connection cannot be checked right now. Try again shortly.');
    users.add(userId);
    try {
      if ((await this.count(`rl:couchbase-validate:user:${userId}`, CouchbaseMigrationService.VALIDATE_WINDOW_S)) > CouchbaseMigrationService.VALIDATE_USER_MAX) {
        throw new HttpException(migrationRefusal(CouchbaseMigrationService.VALIDATE_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
      }
      await this.assertTargetBudget(dto.teamId, creds);
      const probe = this.remoteProbe();
      if (probe) {
        return await probe.run<Awaited<ReturnType<CouchbaseMigrationService['validateInSlot']>>>('couchbase-validate', {
          teamId: dto.teamId,
          sampleSize: dto.sampleSize,
          source: serializeCouchbaseCredentials(creds),
        });
      }
      return await this.validateInSlot(dto, creds);
    } finally {
      users.delete(userId);
      release();
    }
  }

  /** Worker side of a `couchbase-validate` probe: the same check, stopped before the api stops waiting. */
  async probeValidate(input: Record<string, unknown>, ctx: { remainingMs: number }) {
    const creds = deserializeCouchbaseCredentials(String(input.source ?? ''), { allowNoBucket: true });
    const dto = { teamId: String(input.teamId ?? ''), sampleSize: input.sampleSize } as ValidateCouchbaseDto;
    const deadlineMs = Math.max(1000, Math.min(CouchbaseMigrationService.VALIDATE_DEADLINE_MS, ctx.remainingMs - 1000));
    return this.validateInSlot(dto, creds, deadlineMs);
  }

  private async validateInSlot(dto: ValidateCouchbaseDto, creds: CouchbaseCredentials, deadlineMs = CouchbaseMigrationService.VALIDATE_DEADLINE_MS) {
    if (!creds.bucket) return this.listBucketsInSlot(creds, deadlineMs);
    return this.validateBucketInSlot(dto, creds, deadlineMs);
  }

  /**
   * A validate without a bucket: sign in, then one read-only statement for the buckets this login can see (at most
   * MAX_LISTED_DATABASES). Same dialer, limits, deadline and fixed messages as a full validate.
   */
  private async listBucketsInSlot(creds: CouchbaseCredentials, deadlineMs: number): Promise<DatabaseListAnswer> {
    let session: CouchbaseSession | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new HttpException(migrationRefusal(CouchbaseMigrationService.VALIDATE_TOO_SLOW), HttpStatus.GATEWAY_TIMEOUT));
      }, deadlineMs);
    });
    const work = (async () => {
      session = await this.openForUser(creds);
      if (timedOut) return null;
      const s: CouchbaseSession = session;
      return { rows: await s.buckets(MAX_LISTED_DATABASES), version: s.serverVersion?.label ?? 'Couchbase Server' };
    })();
    work.catch(() => undefined);
    try {
      const got = await Promise.race([work, deadline]);
      if (!got) throw new HttpException(migrationRefusal(CouchbaseMigrationService.VALIDATE_TOO_SLOW), HttpStatus.GATEWAY_TIMEOUT);
      return databaseListAnswer({
        host: `${creds.hosts.join(', ')}:${creds.port}`,
        user: creds.username,
        version: got.version,
        rows: got.rows,
        warnings: this.sourceWarnings(creds),
        verified: creds.tls.trustCertificate !== true,
      });
    } catch (err) {
      this.logFailure(`Couchbase bucket list for ${describeCouchbaseCredentials(creds)}`, err, [creds.password]);
      if (err instanceof HttpException) throw err;
      throw new BadRequestException(migrationRefusal(this.userMessage(err)));
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      const close = () => (session as CouchbaseSession | null)?.close().catch(() => undefined);
      void work.then(close, close);
      await close();
    }
  }

  private async validateBucketInSlot(dto: ValidateCouchbaseDto, creds: CouchbaseCredentials, deadlineMs: number) {
    let session: CouchbaseSession | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new HttpException(migrationRefusal(CouchbaseMigrationService.VALIDATE_TOO_SLOW), HttpStatus.GATEWAY_TIMEOUT));
      }, deadlineMs);
    });
    const work = (async () => {
      session = await this.openForUser(creds);
      if (timedOut) return null;
      const s: CouchbaseSession = session;
      const summary = await s.summary();
      const catalog = await s.introspect();
      const proposal = await s.propose({ sampleSize: dto.sampleSize });
      const maxSourceBytes = await this.maxSourceBytes(dto.teamId);
      return { summary, catalog, proposal, maxSourceBytes, version: s.serverVersion?.label ?? 'Couchbase Server' };
    })();
    work.catch(() => undefined);
    try {
      const got = await Promise.race([work, deadline]);
      if (!got) throw new HttpException(migrationRefusal(CouchbaseMigrationService.VALIDATE_TOO_SLOW), HttpStatus.GATEWAY_TIMEOUT);
      const { summary, catalog, proposal, maxSourceBytes } = got;
      const warnings = this.sourceWarnings(creds);
      if (!catalog.units.length) {
        warnings.push('No collection of this bucket can be read; see Not migrated for what each one needs.');
      }
      const tooLarge = maxSourceBytes !== null && summary.bytes !== null && summary.bytes > maxSourceBytes;
      if (tooLarge) {
        warnings.push(
          `The bucket holds about ${formatBytes(summary.bytes!)}; this team can migrate up to ${formatBytes(maxSourceBytes!)}. Untick collections, or move to a larger plan.`,
        );
      }
      return {
        valid: true as const,
        host: `${creds.hosts.join(', ')}:${creds.port}`,
        bucket: summary.bucket,
        user: creds.username,
        version: summary.version,
        sizeBytes: summary.bytes,
        maxSourceBytes,
        tooLarge,
        collectionCount: catalog.units.length,
        estimatedDocuments: summary.counts.rows,
        collections: catalog.units.map((u) => ({
          unit: u.name,
          kind: 'collection' as const,
          estimatedRows: u.estimatedRows,
          estimatedBytes: u.estimatedBytes,
        })),
        proposal,
        canWrite: summary.canWrite,
        ...(summary.canWrite ? { writeWarning: COUCHBASE_WRITE_ACCESS_WARNING } : {}),
        warnings,
        tls: { verified: creds.tls.trustCertificate !== true },
      };
    } catch (err) {
      this.logFailure(`Couchbase validate for ${describeCouchbaseCredentials(creds)}`, err, [creds.password]);
      if (err instanceof HttpException) throw err;
      throw new BadRequestException(migrationRefusal(this.userMessage(err)));
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      const close = () => (session as CouchbaseSession | null)?.close().catch(() => undefined);
      void work.then(close, close);
      await close();
    }
  }

  private sourceWarnings(creds: CouchbaseCredentials): string[] {
    const out: string[] = [];
    if (creds.tls.trustCertificate === true) {
      out.push('The connection is encrypted, but the certificate was not verified because you chose to trust it.');
    }
    return out;
  }

  // ── Start ────────────────────────────────────────────────

  private parseProposal(raw: unknown, bucket: string): ApprovedCouchbaseProposal {
    try {
      return parseApprovedDocumentProposal(raw, couchbaseProposalRules(bucket));
    } catch (err) {
      if (err instanceof ProposalError) throw new BadRequestException(migrationRefusal(err.message));
      throw err;
    }
  }

  async start(dto: StartCouchbaseDto, userId: string) {
    if (!userId) throw new ForbiddenException(coded('MIGRATION_START_MEMBER_ONLY', 'A migration can only be started by a signed-in user'));
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId, '/projects/migrate/couchbase');
    const creds = this.parseCredentials(dto);
    const proposal = this.parseProposal(dto.proposal, creds.bucket);
    const release = this.takeSessionSlot(dto.teamId, 'The migration cannot be started right now. Try again shortly.');
    try {
      if ((await this.count(`rl:couchbase-start:user:${userId}`, CouchbaseMigrationService.START_WINDOW_S)) > CouchbaseMigrationService.START_USER_MAX
        || (await this.count(`rl:couchbase-start:team:${dto.teamId}`, CouchbaseMigrationService.START_WINDOW_S)) > CouchbaseMigrationService.START_TEAM_MAX) {
        throw new HttpException(migrationRefusal(CouchbaseMigrationService.START_LIMITED), HttpStatus.TOO_MANY_REQUESTS);
      }
      await this.assertTargetBudget(dto.teamId, creds);
      // The team lock common to every source (job/team-lock.ts).
      const lockToken = await this.acquireTeamLock(dto.teamId);
      try {
        return await this.startLocked(dto, userId, creds, proposal, lockToken);
      } catch (err) {
        await this.releaseTeamLock(dto.teamId, lockToken);
        throw err;
      }
    } finally {
      release();
    }
  }

  /** One migration per team, as the other sources do it: SET NX, a stale lock taken over. */
  private async acquireTeamLock(teamId: string): Promise<string> {
    const busy = () => new ConflictException(migrationRefusal(MIGRATION_TEAM_BUSY));
    const client = this.redisClient();
    const key = migrationTeamLockKey(teamId);
    const token = randomUUID();
    try {
      const got = await client.set(key, token, 'EX', COUCHBASE_TEAM_LOCK_SETUP_TTL_S, 'NX');
      if (got === 'OK') return token;
      const held = await client.get(key);
      const jobId = held?.split(':')[1];
      if (held && jobId) {
        const job = await this.queue.getJob(jobId);
        const state = job ? await job.getState() : 'missing';
        const finished = state === 'completed' || state === 'failed';
        const stopping = finished && Date.now() - Number(job?.finishedOn ?? 0) < CouchbaseMigrationService.STOP_GRACE_MS + 7_000;
        if ((finished && !stopping) || state === 'unknown' || state === 'missing') {
          const replaced = await client.eval(REPLACE_IF_EQUAL, 1, key, held, token, COUCHBASE_TEAM_LOCK_SETUP_TTL_S);
          if (Number(replaced) === 1) return token;
        }
      }
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new ServiceUnavailableException(coded('MIGRATION_START_UNAVAILABLE', 'The migration cannot be started right now. Try again shortly.'));
    }
    throw busy();
  }

  /** Frees the team lock when this caller still owns it. Best effort: the TTL frees it anyway. */
  private async releaseTeamLock(teamId: string | undefined, token: string | undefined): Promise<void> {
    const client = this.redis?.getClient() as unknown as RedisLike | undefined;
    if (!client || !teamId || !token) return;
    try {
      await client.eval(RELEASE_IF_OWNER, 1, migrationTeamLockKey(teamId), token);
    } catch {
      /* the TTL is the backstop */
    }
  }

  private async startLocked(dto: StartCouchbaseDto, userId: string, creds: CouchbaseCredentials, proposal: ApprovedCouchbaseProposal, lockToken: string) {
    // Connect and measure before anything is created: bad credentials or a source over the limit leave no project.
    const maxSourceBytes = await this.maxSourceBytes(dto.teamId);
    const probe = this.remoteProbe();
    const units: StartCheckUnit[] = probe
      ? await probe.run<StartCheckUnit[]>('couchbase-start-check', { source: serializeCouchbaseCredentials(creds) })
      : await this.startCheck(creds);
    const byName = new Map(units.map((u) => [u.name, u]));
    const missing = proposal.units.filter((u) => !byName.has(u.source));
    if (missing.length === proposal.units.length) {
      throw new BadRequestException(coded('MIGRATION_COLLECTIONS_UNREADABLE', 'None of the approved collections can be read at the source any more. Test the connection again.'));
    }
    const bytes = proposal.units.reduce((n, u) => n + (byName.get(u.source)?.estimatedBytes ?? 0), 0);
    if (maxSourceBytes !== null && bytes > maxSourceBytes) {
      throw new BadRequestException(
        coded('MIGRATION_APPROVED_TOO_LARGE', `The approved collections hold about ${formatBytes(bytes)}; this team can migrate up to ${formatBytes(maxSourceBytes)}. Untick collections, or move to a larger plan.`, { size: formatBytes(bytes), max: formatBytes(maxSourceBytes) }),
      );
    }

    const project = await this.projectsService.create({ name: dto.name, teamId: dto.teamId }, userId, 'COUCHBASE');
    const data: CouchbaseJobData = {
      kind: 'couchbase',
      projectId: project.id,
      projectName: project.name,
      userId,
      teamId: dto.teamId,
      sourceLabel: describeCouchbaseCredentials(creds),
      source: encryptRequired(serializeCouchbaseCredentials(creds)),
      dbHost: project.dbHost,
      dbPort: project.dbPort,
      dbUser: project.dbUser,
      dbPassword: encryptRequired(project.dbPassword),
      dbName: project.dbName,
      preserveProjectOnCancel: false,
      proposal,
      maxSourceBytes,
      lockToken,
    };
    const job = await enqueueMigration(this.queue, COUCHBASE_JOB_NAME, data, () => this.projectsService.forceDelete(project.id));
    let named: unknown;
    try {
      named = await this.redisClient().eval(
        REPLACE_IF_EQUAL,
        1,
        migrationTeamLockKey(dto.teamId),
        lockToken,
        `${lockToken}:${String(job.id)}`,
        COUCHBASE_TEAM_LOCK_TTL_S,
      );
    } catch {
      named = null;
    }
    if (named !== null && Number(named) === 0) {
      await job.remove().catch(() => undefined);
      await this.projectsService.forceDelete(project.id).catch((err: any) => {
        this.logger.error(`Could not remove project ${project.id} after its Couchbase start lost the team lock: ${err?.message}`);
      });
      throw new ConflictException(coded('MIGRATION_LOCK_FAILED', 'The migration could not hold its team lock, so it was not started. Start it again.'));
    }
    this.logger.log(`Couchbase migration job ${job.id} enqueued for project ${project.id} (${proposal.units.length} collection(s))`);
    return { jobId: job.id, project: { id: project.id, name: project.name, slug: project.slug }, reimport: false };
  }

  /** The readable collections a start checks against the approved proposal: names and estimated sizes. */
  private async startCheck(creds: CouchbaseCredentials): Promise<StartCheckUnit[]> {
    let session: CouchbaseSession | null = null;
    try {
      session = await this.openForUser(creds);
      const catalog = await session.introspect();
      return catalog.units.map((u) => ({ name: u.name, estimatedBytes: u.estimatedBytes ?? 0 }));
    } catch (err) {
      this.logFailure(`Couchbase start for ${describeCouchbaseCredentials(creds)}`, err, [creds.password]);
      if (err instanceof HttpException) throw err;
      throw new BadRequestException(migrationRefusal(err instanceof SourceError ? err.message : COUCHBASE_ERROR_MESSAGES.unreachable));
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  /** Worker side of a `couchbase-start-check` probe. */
  async probeStartCheck(input: Record<string, unknown>, _ctx?: { remainingMs: number }): Promise<StartCheckUnit[]> {
    return this.startCheck(deserializeCouchbaseCredentials(String(input.source ?? '')));
  }

  // ── Run (called by the import processor) ─────────────────

  /** Stops the run when its job is no longer active (the queue monitor failed it); a cancel arrives through `cancelled`. */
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
          }, CouchbaseMigrationService.CANCEL_POLL_MS)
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
  async process(job: Job<CouchbaseJobData>, isCancelledShared: () => boolean): Promise<ImportProgress> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stopped = true;
        reject(new Error('Migration timed out after 8 hours'));
      }, CouchbaseMigrationService.JOB_TIMEOUT_MS);
    });
    const secrets: string[] = [];
    const clean = (t: string) => redactSecrets(t, secrets);
    const watcher = this.cancelWatcher(job, isCancelledShared);
    const isCancelled = () => stopped || watcher.isCancelled();
    const client = this.redis?.getClient() as unknown as RedisLike | undefined;
    let running: Promise<ImportProgress> | null = null;
    try {
      if (!(await this.enabled(job.data.teamId, job.data.userId))) throw new Error(CouchbaseMigrationService.SWITCHED_OFF);
      if (isCancelledShared() || (await this.sharedCancelSet(String(job.id)))) throw new MigrationCancelledError();
      if (job.data.lockToken && client) {
        const extended = await client
          .eval(EXTEND_IF_OWNER, 1, migrationTeamLockKey(job.data.teamId), job.data.lockToken, COUCHBASE_TEAM_LOCK_TTL_S)
          .catch(() => null);
        if (extended !== null && Number(extended) === 0) throw new Error(CouchbaseMigrationService.LOCK_LOST);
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
          kind: ProjectActivityKind.COUCHBASE_MIGRATION_CANCELLED,
          title: 'Couchbase migration cancelled',
          detail: 'The migration was cancelled before completion. The new project and the documents copied into it are deleted.',
        });
        throw err;
      }
      const message = clean(String(err?.message ?? err));
      this.logger.error(`[Job ${String(job.id)}] Couchbase migration failed: ${message}`);
      await this.activity.append(projectId, {
        userId,
        kind: ProjectActivityKind.COUCHBASE_MIGRATION_FAILED,
        title: 'Couchbase migration failed',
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
            grace = setTimeout(r, CouchbaseMigrationService.STOP_GRACE_MS);
          }),
        ]);
        if (grace !== undefined) clearTimeout(grace);
      }
      watcher.stop();
      await this.releaseTeamLock(job.data.teamId, job.data.lockToken);
      try {
        await job.updateData({ ...job.data, source: '', dbPassword: '' });
      } catch (err: any) {
        this.logger.warn(`[Job ${String(job.id)}] Could not clear the source credentials from the job: ${clean(String(err?.message))}`);
      }
    }
  }

  private async run(job: Job<CouchbaseJobData>, isCancelled: () => boolean, secrets: string[]): Promise<ImportProgress> {
    const d = job.data;
    const sealed = unseal(d.source);
    const dbPassword = unseal(d.dbPassword);
    if (!sealed) throw new Error('The source credentials are no longer on this job. Start the migration again.');
    const creds = deserializeCouchbaseCredentials(sealed);
    secrets.push(creds.password, dbPassword);
    const checkCancelled = () => {
      if (isCancelled()) throw new MigrationCancelledError();
    };
    const STRATEGY = CouchbaseMigrationService.STRATEGY;
    const progress: ImportProgress = {
      database: { tables: 0, rows: 0, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
      tables: [],
    };
    if (d.proposal.skipped.length) {
      recordNotMigrated(progress, { kind: 'collection', count: d.proposal.skipped.length, reason: 'Not selected for this migration.', ids: d.proposal.skipped });
    }
    const report = async (detail: string, percent: number, step: ImportJobProgress['step'] = 'database') => {
      checkCancelled();
      progress.warnings = progress.warnings.map((w) => redactSecrets(w, secrets));
      await job.updateProgress({ step, detail, percent, progress, strategy: STRATEGY } satisfies ImportJobProgress);
    };

    await report('Connecting to the source...', 2);
    const connect = async (): Promise<CouchbaseSession> => {
      try {
        return await this.openSession(creds);
      } catch (err) {
        this.logFailure(`[Job ${String(job.id)}] Couchbase connect`, err, secrets);
        throw new Error(err instanceof SourceError ? err.message : COUCHBASE_ERROR_MESSAGES.unreachable);
      }
    };
    let session = await connect();
    const pool = this.targetPool(d, dbPassword);
    const target = new DocumentTarget(pool);
    const written = new Set<string>();

    try {
      const catalog = await session.introspect();
      for (const entry of catalog.notMigrated) recordNotMigrated(progress, { ...entry });
      const byName = new Map(catalog.units.map((u) => [u.name, u]));
      const units = d.proposal.units.filter((u) => byName.has(u.source));
      const gone = d.proposal.units.filter((u) => !byName.has(u.source)).map((u) => u.source);
      if (gone.length) {
        progress.warnings.push(`${gone.length} approved collection(s) can no longer be read at the source: ${gone.slice(0, 10).join(', ')}.`);
      }
      const totalBytes = units.reduce((n, u) => n + (byName.get(u.source)?.estimatedBytes ?? 0), 0);
      if (d.maxSourceBytes !== null && totalBytes > d.maxSourceBytes) {
        throw new Error(`The approved collections hold about ${formatBytes(totalBytes)}; this team can migrate up to ${formatBytes(d.maxSourceBytes)}.`);
      }
      const expected = units.reduce((n, u) => n + (byName.get(u.source)?.estimatedRows ?? 0), 0);
      let done = 0;
      const percent = () => (expected > 0 ? Math.min(94, 5 + Math.floor((done / expected) * 89)) : 50);
      // The size estimate comes from a sample; twice the limit of what is read is the backstop for the run.
      const streamCap = d.maxSourceBytes !== null ? d.maxSourceBytes * 2 : null;
      let streamed = 0;

      for (const [i, unit] of units.entries()) {
        checkCancelled();
        await report(`Collection ${i + 1} of ${units.length}: ${unit.source} → ${unit.target}`, percent());
        let ensured: { created: boolean; clash?: string };
        try {
          ensured = await target.ensureCollection(unit.target);
        } catch (err: any) {
          if (isDatabaseUnavailable(err)) throw err;
          this.logger.warn(`[Job ${String(job.id)}] collection ${unit.target} not created: ${redactSecrets(String(err?.message), secrets)}`);
          progress.database.failedTables.push(unit.target);
          recordNotMigrated(progress, { kind: 'collection', name: unit.source, count: 1, reason: `The collection "${unit.target}" could not be created in the project, so it was not written.` });
          progress.tables!.push(this.reconciliation(unit.target, null, 0, null, 'Not written: the collection could not be created'));
          continue;
        }
        if (ensured.clash) {
          progress.database.failedTables.push(unit.target);
          recordNotMigrated(progress, {
            kind: 'collection',
            name: unit.source,
            count: 1,
            reason: `A table named "${unit.target}" already exists in the project, so the collection was not written.`,
          });
          progress.tables!.push(this.reconciliation(unit.target, null, 0, null, 'Not written: a table has this name'));
          continue;
        }
        written.add(unit.target);

        let read = 0;
        let imported = 0;
        let skipped = 0;
        let bigNumbers = 0;
        let movedIds = 0;
        let after = '';
        let retries = 0;
        const skip = (doc: CouchbaseDocument, reason: string) => {
          skipped++;
          recordNotMigrated(progress, { kind: 'document', name: unit.target, count: 1, reason, ids: [displayKey(doc.id)] });
        };
        const handle = async (page: CouchbasePage) => {
          checkCancelled();
          bigNumbers += page.bigNumbers;
          const records: DocumentRecord[] = [];
          for (const doc of page.documents) {
            read++;
            done++;
            streamed += doc.size;
            if (doc.skip === 'oversized') {
              skip(doc, 'Document is larger than the 1024 KB the document store holds; skipped.');
              continue;
            }
            if (doc.skip === 'binary') {
              skip(doc, 'The document is not JSON (a binary value); skipped.');
              continue;
            }
            if (doc.skip || !doc.doc) {
              skip(doc, 'The document is a bare JSON value, not an object; skipped.');
              continue;
            }
            const mapped = couchbaseDocumentData(doc.id, doc.doc);
            if (mapped.movedOwnId) movedIds++;
            if (mapped.lostOwnId) {
              recordNotMigrated(progress, {
                kind: 'field',
                name: unit.target,
                count: 1,
                reason: `The document's own "_id" field was replaced by its key, and "${COUCHBASE_SOURCE_ID_FIELD}" was already taken, so its value is not in the copy.`,
                ids: [displayKey(doc.id)],
              });
            }
            records.push({ id: couchbaseRowId(d.projectId, creds.bucket, unit.source, doc.id), sourceId: displayKey(doc.id), data: mapped.data, createdAt: null });
          }
          if (records.length) {
            const res = await target.insertMany(unit.target, records);
            imported += res.written;
            skipped += res.skipped.length;
            progress.database.rows += res.written;
            for (const s of res.skipped) {
              recordNotMigrated(progress, { kind: 'document', name: unit.target, count: 1, reason: `${s.reason}; skipped.`, ids: [s.sourceId] });
            }
          }
          after = page.cursor;
          retries = 0;
          if (streamCap !== null && streamed > streamCap) {
            throw new Error(`The copy passed the size this team can migrate (${formatBytes(d.maxSourceBytes ?? 0)}) and was stopped.`);
          }
          await report(`${unit.source}: ${imported.toLocaleString('en-US')} document(s) copied`, percent());
        };

        // Read errors (a node that went away, a timeout) reconnect and continue after the last key written.
        for (;;) {
          const pages = session.pages(unit.source, after)[Symbol.asyncIterator]();
          let readError: unknown = null;
          for (;;) {
            let next: IteratorResult<CouchbasePage>;
            try {
              next = await pages.next();
            } catch (err) {
              readError = err;
              break;
            }
            if (next.done) break;
            await handle(next.value);
          }
          if (!readError) break;
          checkCancelled();
          this.logFailure(`[Job ${String(job.id)}] Couchbase read of ${unit.source}`, readError, secrets);
          // A single document's answer above the limit: reading again would only get the same answer.
          if (isTooLarge(readError)) throw new Error(SOURCE_SENT_TOO_MUCH);
          const kind = classifyCouchbaseError(readError);
          if (kind.code === 'auth_failed' || kind.code === 'not_allowed') throw new Error(kind.message);
          if (++retries > CouchbaseMigrationService.READ_RETRIES) {
            throw new Error(`Reading the collection ${unit.source} failed ${CouchbaseMigrationService.READ_RETRIES + 1} times, so the migration stopped. ${COUCHBASE_ERROR_MESSAGES.unreachable}`);
          }
          await new Promise((r) => setTimeout(r, CouchbaseMigrationService.RETRY_BASE_MS * 2 ** (retries - 1)));
          checkCancelled();
          await session.close().catch(() => undefined);
          session = await connect();
        }

        if (bigNumbers) {
          progress.warnings.push(`${unit.target}: ${bigNumbers} number(s) beyond what JSON holds exactly (integers past 2^53, more than 15 digits) were kept as text.`);
        }
        if (movedIds) {
          progress.warnings.push(`${unit.target}: ${movedIds} document(s) had their own "_id" field; it is kept as "${COUCHBASE_SOURCE_ID_FIELD}", and "_id" holds the key.`);
        }
        progress.database.tables++;

        const destinationRows = await target.countWith(unit.target, COUCHBASE_ID_FIELD).catch(() => null);
        progress.tables!.push(
          this.reconciliation(unit.target, read, imported, destinationRows, skipped ? `${skipped} document(s) skipped, listed under Not migrated` : undefined),
        );
      }

      // Realtime on for every migrated collection, so db.<collection>.on(...) works right away. A binding that fails
      // is reported; it never fails the migration.
      await report('Switching realtime on...', 95, 'verify');
      for (const name of written) {
        try {
          await this.realtime.setBinding(d.projectId, 'collection', name, true);
        } catch (err: any) {
          progress.warnings.push(`Realtime could not be switched on for ${name}; switch it on in the Realtime page.`);
          this.logger.warn(`Realtime binding for ${name} failed: ${redactSecrets(String(err?.message), secrets)}`);
        }
      }

      const rowsInTarget = progress.tables!.reduce((n, t) => n + (t.destinationRows ?? 0), 0);
      progress.verification = {
        tablesInTarget: written.size,
        rowsInTarget,
        emptyTables: progress.tables!.filter((t) => t.destinationRows === 0).map((t) => t.table),
        matchesReported: progress.tables!.every((t) => !t.rowCountMismatch),
        checkedAt: new Date().toISOString(),
      };
    } finally {
      await session.close().catch(() => undefined);
      await pool.end().catch(() => undefined);
    }

    progress.warnings = progress.warnings.map((w) => redactSecrets(w, secrets));
    await this.persistLog(d.projectId, progress);
    await this.activity.append(d.projectId, {
      userId: d.userId,
      kind: ProjectActivityKind.COUCHBASE_MIGRATION_COMPLETED,
      title: 'Couchbase migration completed',
      detail: `${progress.database.rows} document(s) in ${progress.database.tables} collection(s); realtime on for each.`,
      metadata: {
        collections: progress.database.tables,
        documents: progress.database.rows,
        notMigrated: progress.notMigrated?.reduce((n, e) => n + e.count, 0) ?? 0,
        source: d.sourceLabel,
      },
    });
    await job.updateProgress({ step: 'completed', detail: 'Migration complete', percent: 100, progress, strategy: STRATEGY } satisfies ImportJobProgress);
    this.logger.log(`Couchbase job ${String(job.id)} complete: ${progress.database.rows} documents in ${progress.database.tables} collections`);
    return progress;
  }

  /** The project database the documents go into, as the project's own user. */
  protected targetPool(d: CouchbaseJobData, password: string): PoolLike & { end(): Promise<void> } {
    const pool = new Pool({
      host: d.dbHost,
      port: d.dbPort,
      user: d.dbUser,
      password,
      database: d.dbName,
      ssl: platformPgSsl(d.dbHost),
      max: 2,
      connectionTimeoutMillis: 15_000,
      statement_timeout: 120_000,
    });
    pool.on('error', () => undefined);
    return pool as unknown as PoolLike & { end(): Promise<void> };
  }

  private reconciliation(
    table: string,
    sourceRows: number | null,
    importedRows: number,
    destinationRows: number | null,
    note?: string,
  ): TableReconciliation {
    return {
      table,
      sourceRows,
      importedRows,
      destinationRows,
      rowCountMismatch: sourceRows !== null && destinationRows !== null && sourceRows !== destinationRows,
      // Every document was read, so the source count is exact.
      sourceCountMethod: sourceRows === null ? 'unavailable' : 'direct',
      primaryKey: 'present',
      strategy: CouchbaseMigrationService.STRATEGY,
      ...(note ? { note } : {}),
    };
  }

  /** The report the project overview reads (the same column as the other imports, marked with its source). */
  private async persistLog(projectId: string, progress: ImportProgress): Promise<void> {
    const payload = {
      source: 'couchbase',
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
