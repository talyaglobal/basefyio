import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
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
import { MIGRATION_TEAM_BUSY } from '../../job/team-lock';
import { SafeDialer } from '../../net/safe-dial';
import { recordNotMigrated, type ImportProgress, type TableReconciliation } from '../../progress';
import { redactSecrets } from '../../redact';
import { SourceError } from '../../source';
import { DocumentTarget, isDatabaseUnavailable, type PoolLike } from '../../targets/document-target';
import { parseApprovedProposal, ProposalError, type ApprovedProposal } from './approved-proposal';
import { MAX_SINGLE_DOCUMENT_BYTES, MigrationCancelledError } from './firestore-client';
import { unitCollections } from './firestore-naming';
import {
  FIRESTORE_ID_FIELD,
  FirestoreSource,
  mapDocument,
  SECURITY_RULES_NOT_MIGRATED,
  type FirestoreSession,
} from './firestore-source';
import type { StartFirestoreDto, ValidateFirestoreDto } from './firestore-migration.dto';
import {
  parseServiceAccount,
  serializeServiceAccount,
  ServiceAccountError,
  type ServiceAccountCredentials,
} from './service-account';

import {
  FIRESTORE_CANCEL_TTL_S,
  FIRESTORE_JOB_NAME,
  FIRESTORE_TEAM_LOCK_TTL_S,
  FIRESTORE_TEAM_LOCK_SETUP_TTL_S,
  EXTEND_IF_OWNER,
  firestoreCancelKey,
  firestoreTeamLockKey,
  releaseFirestoreTeamLock,
  REPLACE_IF_EQUAL,
  type RedisLike,
} from './firestore-run-keys';
import { coded } from '../../../../common/errors/coded';
import { migrationRefusal } from '../../migration-error-codes';

/** Job name on the shared import queue; the import processor hands these jobs to this service. */
export { FIRESTORE_JOB_NAME };

/**
 * Test seam for the Firestore HTTP transport (a fetch). No module of the application provides it, and no
 * environment variable selects it: a spec passes its fake server's fetch here.
 */
export const FIRESTORE_TRANSPORT = Symbol('FIRESTORE_TRANSPORT');

export interface FirestoreJobData {
  kind: 'firestore';
  projectId: string;
  projectName: string;
  userId: string;
  teamId: string;
  /** The Firebase project the documents come from (not secret). */
  sourceProjectId: string;
  /** The reduced key file (project_id, client_email, private_key), sealed; cleared after the run. */
  serviceAccount: string;
  dbHost: string;
  dbPort: number;
  dbUser: string;
  /** The project's own database password, sealed; cleared after the run. */
  dbPassword: string;
  dbName: string;
  /** When true, cancelling keeps the project (re-run into an existing one). */
  preserveProjectOnCancel: boolean;
  proposal: ApprovedProposal;
  /** Owner token of the team lock (firestore-run-keys.ts); the job releases it when it ends. */
  lockToken?: string;
}

/** All a caller learns when a source does not answer: never why (SEC-48). */
export const CREDENTIALS_DID_NOT_CONNECT = 'could not connect with these credentials';

function unseal(value: string | undefined): string {
  if (!value) return '';
  return isEncrypted(value) ? decryptRequired(value) : value;
}

@Injectable()
export class FirestoreMigrationService {
  private readonly logger = new Logger(FirestoreMigrationService.name);
  private readonly source = new FirestoreSource();
  private dialer?: SafeDialer;

  /** Validate calls (each mints a Google token and reads the source): per user and per team, every 10 minutes. */
  static readonly VALIDATE_WINDOW_S = 600;
  static readonly VALIDATE_USER_MAX = 5;
  static readonly VALIDATE_TEAM_MAX = 10;
  static readonly VALIDATE_LIMITED =
    'Too many Firestore connection checks. Try again in 10 minutes (at most 5 per user and 10 per team every 10 minutes).';
  /** Starts (each signs in to Google and may create a project): per user and per team, every 10 minutes. */
  static readonly START_USER_MAX = 5;
  static readonly START_TEAM_MAX = 10;
  static readonly START_LIMITED =
    'Too many Firestore migrations started. Try again in 10 minutes (at most 5 per user and 10 per team every 10 minutes).';
  /**
   * Firestore validations and starts running at once in this process (each holds Google responses in memory);
   * more answer 503 with the generic message instead of queueing.
   */
  static MAX_CONCURRENT_SESSIONS = 2;
  private static sessionsInFlight = 0;
  /** One connection check per user at a time (in this process). */
  private static validatingUsers = new Set<string>();
  static readonly VALIDATE_BUSY = 'A connection check is already running for you. Wait for it to finish, then try again.';
  /** Overall time a connection check (or a start's sign-in) may take before it is stopped. */
  static VALIDATE_DEADLINE_MS = 90_000;
  static readonly VALIDATE_TOO_SLOW =
    'The Firestore check took longer than 90 seconds and was stopped. Try again, or sample fewer documents per collection.';
  static readonly LOCK_LOST =
    'The migration lost its team lock (it was taken over by another start), so it stopped before copying anything. Start it again.';
  /** How often a running job looks for a cancel made on another replica. */
  static readonly CANCEL_POLL_MS = 2000;
  /** Least time between two progress reports while a subcollection walk finds nothing to copy. */
  static readonly HEARTBEAT_MS = 5000;
  /** Same ceiling as the Supabase import. */
  static readonly JOB_TIMEOUT_MS = 8 * 60 * 60 * 1000;
  /** Documents per Firestore page during the copy. */
  static readonly PAGE_SIZE = 100;

  constructor(
    private readonly projectsService: ProjectsService,
    private readonly prisma: PrismaService,
    private readonly activity: ProjectActivityService,
    private readonly realtime: RealtimeDataService,
    @InjectQueue(IMPORT_QUEUE) private readonly queue: Queue,
    @Optional() private readonly redis?: RedisService,
    @Optional() @Inject(FIRESTORE_TRANSPORT) private readonly transport?: typeof fetch,
  ) {}

  private get sourceDialer(): SafeDialer {
    this.dialer ??= new SafeDialer({ warn: (m) => this.logger.warn(m) });
    return this.dialer;
  }

  // ── Feature switch ───────────────────────────────────────

  /** Whether the Firestore source is switched on for this team (MIGRATION_SOURCE_FIRESTORE; a plan gate later). */
  async enabled(teamId: string, userId: string): Promise<boolean> {
    return migrationFeatureGate().isEnabled({ kind: 'source', source: 'firestore' }, { teamId, userId });
  }

  /** What the dashboard may offer: off means the card is not shown at all. */
  async sources(userId: string, teamId?: string): Promise<{ firestore: boolean }> {
    if (teamId) await this.assertMember(teamId, userId);
    return { firestore: await this.enabled(teamId ?? '', userId) };
  }

  /** Off answers 404, the same as a route that does not exist. */
  private async assertEnabled(teamId: string, userId: string): Promise<void> {
    if (!(await this.enabled(teamId, userId))) throw new NotFoundException('Cannot POST /projects/migrate/firestore');
  }

  private async assertMember(teamId: string, userId: string): Promise<void> {
    const member = await this.prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId } } });
    if (!member) throw new NotFoundException(coded('TEAM_NOT_FOUND', 'Team not found'));
  }

  /**
   * Count one validate call against the user and every team they belong to (as SEC-48 does for database
   * passwords): each call signs in to Google with the uploaded key, and a burst of bad keys must not get our
   * address throttled. Without Redis the check fails closed.
   */
  private async assertValidateBudget(userId: string): Promise<void> {
    const teams = await this.prisma.teamMember.findMany({ where: { userId }, select: { teamId: true } });
    await this.assertBudget('firestore-validate', userId, teams.map((t) => t.teamId), {
      userMax: FirestoreMigrationService.VALIDATE_USER_MAX,
      teamMax: FirestoreMigrationService.VALIDATE_TEAM_MAX,
      message: FirestoreMigrationService.VALIDATE_LIMITED,
    });
  }

  /** The same counters for starts: each one signs in to Google and may create a project. */
  private async assertStartBudget(userId: string, teamId: string): Promise<void> {
    await this.assertBudget('firestore-start', userId, [teamId], {
      userMax: FirestoreMigrationService.START_USER_MAX,
      teamMax: FirestoreMigrationService.START_TEAM_MAX,
      message: FirestoreMigrationService.START_LIMITED,
    });
  }

  private async assertBudget(
    prefix: string,
    userId: string,
    teamIds: string[],
    limits: { userMax: number; teamMax: number; message: string },
  ): Promise<void> {
    const window = String(FirestoreMigrationService.VALIDATE_WINDOW_S);
    const count = async (key: string): Promise<number> => {
      try {
        if (!this.redis) throw new Error('no redis');
        return Number(await this.redis.getClient().eval(COUNT_HIT, 1, key, window));
      } catch {
        throw new ServiceUnavailableException(coded('MIGRATION_CHECK_UNAVAILABLE', 'The connection cannot be checked right now. Try again shortly.'));
      }
    };
    const limited = () => new HttpException(migrationRefusal(limits.message), HttpStatus.TOO_MANY_REQUESTS);
    if ((await count(`rl:${prefix}:user:${userId}`)) > limits.userMax) throw limited();
    for (const teamId of teamIds) {
      if ((await count(`rl:${prefix}:team:${teamId}`)) > limits.teamMax) throw limited();
    }
  }

  private redisClient(): RedisLike {
    if (!this.redis) throw new ServiceUnavailableException(coded('MIGRATION_START_UNAVAILABLE', 'The migration cannot be started right now. Try again shortly.'));
    return this.redis.getClient() as unknown as RedisLike;
  }

  /**
   * One Firestore migration per team (owner decision 3), atomically: SET NX on the team's lock. A lock whose job
   * has ended (or is gone) is stale and taken over; one still being set up by another start request is not, and
   * neither is one whose job ended so recently that its run may still be stopping (it is failed first and stops
   * within a cancel poll plus the stop grace). If the queue cannot be read the answer is 503, never a takeover.
   */
  private async acquireTeamLock(teamId: string): Promise<string> {
    const busy = () => new ConflictException(migrationRefusal(MIGRATION_TEAM_BUSY));
    const client = this.redisClient();
    const key = firestoreTeamLockKey(teamId);
    const token = randomUUID();
    let got: unknown;
    try {
      got = await client.set(key, token, 'EX', FIRESTORE_TEAM_LOCK_SETUP_TTL_S, 'NX');
      if (got === 'OK') return token;
      const held = await client.get(key);
      const jobId = held?.split(':')[1];
      if (held && jobId) {
        const job = await this.queue.getJob(jobId);
        const state = job ? await job.getState() : 'missing';
        const finished = state === 'completed' || state === 'failed';
        const stopping = finished && Date.now() - Number(job?.finishedOn ?? 0) < FirestoreMigrationService.recentFinishMs();
        if ((finished && !stopping) || state === 'unknown' || state === 'missing') {
          const replaced = await client.eval(REPLACE_IF_EQUAL, 1, key, held, token, FIRESTORE_TEAM_LOCK_SETUP_TTL_S);
          if (Number(replaced) === 1) return token;
        }
      }
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new ServiceUnavailableException(coded('MIGRATION_START_UNAVAILABLE', 'The migration cannot be started right now. Try again shortly.'));
    }
    throw busy();
  }

  /** A job that finished less than this long ago may still be stopping: its lock stays busy. */
  static recentFinishMs(): number {
    return FirestoreMigrationService.STOP_GRACE_MS + FirestoreMigrationService.CANCEL_POLL_MS + 5_000;
  }

  private parseKeyFile(text: string): ServiceAccountCredentials {
    try {
      return parseServiceAccount(text);
    } catch (err) {
      if (err instanceof ServiceAccountError) throw new BadRequestException(migrationRefusal(err.message));
      throw err;
    }
  }

  private async openSession(creds: ServiceAccountCredentials, isCancelled?: () => boolean): Promise<FirestoreSession> {
    return this.source.open(creds, this.sourceDialer, { transport: this.transport, isCancelled });
  }

  /** Our log only: the code of a source failure, scrubbed of the key. */
  private logFailure(what: string, err: unknown, secrets: string[]): void {
    const code = err instanceof SourceError ? err.code : 'error';
    const msg = redactSecrets(String((err as Error)?.message ?? err), secrets);
    this.logger.warn(`${what}: ${code}: ${msg}`);
  }

  // ── Validate ─────────────────────────────────────────────

  /** Take one of this process's session slots, or refuse with the generic "try again" message. */
  private takeSessionSlot(message: string): () => void {
    if (FirestoreMigrationService.sessionsInFlight >= FirestoreMigrationService.MAX_CONCURRENT_SESSIONS) {
      throw new ServiceUnavailableException(migrationRefusal(message));
    }
    FirestoreMigrationService.sessionsInFlight++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      FirestoreMigrationService.sessionsInFlight--;
    };
  }

  async validate(dto: ValidateFirestoreDto, userId: string) {
    if (!userId) throw new ForbiddenException(coded('MIGRATION_CHECK_MEMBER_ONLY', 'A connection can only be checked by a signed-in user'));
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId);
    const users = FirestoreMigrationService.validatingUsers;
    if (users.has(userId)) throw new HttpException(migrationRefusal(FirestoreMigrationService.VALIDATE_BUSY), HttpStatus.TOO_MANY_REQUESTS);
    const release = this.takeSessionSlot('The connection cannot be checked right now. Try again shortly.');
    users.add(userId);
    try {
      await this.assertValidateBudget(userId);
      return await this.validateInSlot(dto);
    } finally {
      users.delete(userId);
      release();
    }
  }

  private async validateInSlot(dto: ValidateFirestoreDto) {
    const creds = this.parseKeyFile(dto.serviceAccount);
    const deadline = Date.now() + FirestoreMigrationService.VALIDATE_DEADLINE_MS;
    const tooSlow = () => Date.now() > deadline;

    let session: FirestoreSession | null = null;
    try {
      session = await this.openSession(creds, tooSlow);
      const proposal = await session.propose({ sampleSize: dto.sampleSize });
      const catalog = await session.introspect();
      return {
        valid: true,
        sourceProjectId: creds.projectId,
        projectName: creds.projectId,
        collections: catalog.units.map((u) => ({
          unit: u.name,
          kind: u.kind,
          ...(u.namespace ? { parent: u.namespace } : {}),
          estimatedRows: u.estimatedRows,
          estimatedBytes: u.estimatedBytes,
        })),
        proposal,
      };
    } catch (err) {
      this.logFailure(`Firestore validate for "${creds.projectId}"`, err, [creds.privateKey, ...(session?.secrets() ?? [])]);
      // Only a key that signed in can run this long; the caller uploaded it, so saying so tells them nothing new.
      if (err instanceof MigrationCancelledError && tooSlow()) {
        throw new HttpException(migrationRefusal(FirestoreMigrationService.VALIDATE_TOO_SLOW), HttpStatus.GATEWAY_TIMEOUT);
      }
      throw new BadRequestException(migrationRefusal(CREDENTIALS_DID_NOT_CONNECT));
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  // ── Start ────────────────────────────────────────────────

  async start(dto: StartFirestoreDto, userId: string) {
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId);
    const creds = this.parseKeyFile(dto.serviceAccount);
    let proposal: ApprovedProposal;
    try {
      proposal = parseApprovedProposal(dto.proposal);
    } catch (err) {
      if (err instanceof ProposalError) throw new BadRequestException(migrationRefusal(err.message));
      throw err;
    }
    const release = this.takeSessionSlot('The migration cannot be started right now. Try again shortly.');
    try {
      await this.assertStartBudget(userId, dto.teamId);
      const lockToken = await this.acquireTeamLock(dto.teamId);
      try {
        return await this.startLocked(dto, userId, creds, proposal, lockToken);
      } catch (err) {
        await releaseFirestoreTeamLock(this.redis?.getClient() as unknown as RedisLike, dto.teamId, lockToken);
        throw err;
      }
    } finally {
      release();
    }
  }

  private async startLocked(
    dto: StartFirestoreDto,
    userId: string,
    creds: ServiceAccountCredentials,
    proposal: ApprovedProposal,
    lockToken: string,
  ) {
    // The key must still sign in before anything is created, so a bad key leaves no project behind.
    let session: FirestoreSession | null = null;
    const deadline = Date.now() + FirestoreMigrationService.VALIDATE_DEADLINE_MS;
    try {
      session = await this.openSession(creds, () => Date.now() > deadline);
    } catch (err) {
      this.logFailure(`Firestore start for "${creds.projectId}"`, err, [creds.privateKey]);
      throw new BadRequestException(migrationRefusal(CREDENTIALS_DID_NOT_CONNECT));
    } finally {
      await session?.close().catch(() => undefined);
    }

    let project: { id: string; name: string; slug: string; dbHost: string; dbPort: number; dbUser: string; dbPassword: string; dbName: string };
    let preserveProjectOnCancel = false;
    if (dto.existingProjectId) {
      const existing = await this.projectsService.getProjectForSupabaseImport(dto.existingProjectId, userId);
      if (existing.teamId !== dto.teamId) throw new ForbiddenException(coded('IMPORT_PROJECT_OTHER_TEAM', 'Project does not belong to the selected team'));
      preserveProjectOnCancel = true;
      project = existing;
    } else {
      project = await this.projectsService.create({ name: dto.name, teamId: dto.teamId }, userId, 'FIRESTORE');
    }

    const data: FirestoreJobData = {
      kind: 'firestore',
      projectId: project.id,
      projectName: project.name,
      userId,
      teamId: dto.teamId,
      sourceProjectId: creds.projectId,
      // Only the three fields, sealed while the job waits; the worker opens them in memory and clears them after.
      serviceAccount: encryptRequired(serializeServiceAccount(creds)),
      dbHost: project.dbHost,
      dbPort: project.dbPort,
      dbUser: project.dbUser,
      dbPassword: encryptRequired(project.dbPassword),
      dbName: project.dbName,
      preserveProjectOnCancel,
      proposal,
      lockToken,
    };
    const job = await enqueueMigration(this.queue, FIRESTORE_JOB_NAME, data, preserveProjectOnCancel ? undefined : () => this.projectsService.forceDelete(project.id));
    // The lock now names its job, so a later start can tell a live lock from one a dead worker left.
    let named: unknown;
    try {
      named = await this.redisClient().eval(
        REPLACE_IF_EQUAL,
        1,
        firestoreTeamLockKey(dto.teamId),
        lockToken,
        `${lockToken}:${String(job.id)}`,
        FIRESTORE_TEAM_LOCK_TTL_S,
      );
    } catch {
      named = null; // Redis did not answer: the job checks the lock again when it starts.
    }
    if (named !== null && Number(named) === 0) {
      // The setup lock expired or was taken over while the project was created: this run must not go ahead.
      await job.remove().catch(() => undefined);
      if (!preserveProjectOnCancel) {
        await this.projectsService.forceDelete(project.id).catch((err: any) => {
          this.logger.error(`Could not remove project ${project.id} after its Firestore start lost the team lock: ${err?.message}`);
        });
      }
      throw new ConflictException(coded('MIGRATION_LOCK_FAILED', 'The migration could not hold its team lock, so it was not started. Start it again.'));
    }
    this.logger.log(`Firestore migration job ${job.id} enqueued for project ${project.id} (${proposal.units.length} collection(s))`);
    return {
      jobId: job.id,
      project: { id: project.id, name: project.name, slug: project.slug },
      reimport: preserveProjectOnCancel,
    };
  }

  // ── Run (called by the import processor) ─────────────────

  /** Switched off while queued: the job refuses to start (the switch is read again by the worker). */
  static readonly SWITCHED_OFF =
    'Firestore migrations are switched off on this server, so this migration did not start and nothing was copied. Start it again once the feature is available.';

  /**
   * A cancel made on any replica: the shared in-memory flag of this process, or the Redis flag the cancel route
   * sets, polled in the background so `isCancelled` stays synchronous.
   */
  private cancelWatcher(
    job: { id?: string | number | null; getState?: () => Promise<string> },
    local: () => boolean,
  ): { isCancelled: () => boolean; ended: () => boolean; stop: () => void } {
    let remote = false;
    let ended = false;
    let busy = false;
    const jobId = String(job.id);
    const client = this.redis?.getClient() as unknown as RedisLike | undefined;
    // Also stops when the job is no longer active: the stale monitor (on any replica) failed it, or it was
    // removed. The run must not go on writing after its team lock is gone.
    const check = async () => {
      if (client && (await client.get(firestoreCancelKey(jobId)))) return true;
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
      client || typeof job.getState === 'function'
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
          }, FirestoreMigrationService.CANCEL_POLL_MS)
        : null;
    timer?.unref?.();
    return { isCancelled: () => remote || local(), ended: () => ended, stop: () => timer && clearInterval(timer) };
  }

  /** How long the end of a job waits for a stopped run to wind down before its lock and key are released. */
  static STOP_GRACE_MS = 30_000;

  async process(job: Job<FirestoreJobData>, isCancelledLocal: () => boolean): Promise<ImportProgress> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Set when the job ends for any reason (timeout, failure): the run sees it as a cancel, stops at its next
    // check and aborts the request in flight.
    let stopped = false;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stopped = true;
        reject(new Error('Migration timed out after 8 hours'));
      }, FirestoreMigrationService.JOB_TIMEOUT_MS);
    });
    const secrets: string[] = [];
    const clean = (t: string) => redactSecrets(t, secrets);
    const watcher = this.cancelWatcher(job, isCancelledLocal);
    const isCancelled = () => stopped || watcher.isCancelled();
    const client = this.redis?.getClient() as unknown as RedisLike | undefined;
    let running: Promise<ImportProgress> | null = null;
    try {
      if (!(await this.enabled(job.data.teamId, job.data.userId))) throw new Error(FirestoreMigrationService.SWITCHED_OFF);
      // A cancel that arrived while the job waited (possibly on another replica) stops it before anything runs.
      const early = await client?.get(firestoreCancelKey(String(job.id))).catch(() => null);
      if (early) throw new MigrationCancelledError();
      // The lock lives as long as the run may: a job that waited in the queue gets the full TTL again.
      if (job.data.lockToken && client) {
        const extended = await client
          .eval(EXTEND_IF_OWNER, 1, firestoreTeamLockKey(job.data.teamId), job.data.lockToken, FIRESTORE_TEAM_LOCK_TTL_S)
          .catch(() => null); // Redis did not answer: the TTL set at start still covers the run.
        // Another start holds the team now (this job's lock expired or was taken over): two runs must not overlap.
        if (extended !== null && Number(extended) === 0) throw new Error(FirestoreMigrationService.LOCK_LOST);
      }
      running = this.run(job, isCancelled, secrets);
      return await Promise.race([running, timeout]);
    } catch (caught: any) {
      const { projectId, userId } = job.data;
      // Stopped because the job ended elsewhere (the queue monitor failed it): a failure, not a user's cancel.
      const err =
        caught instanceof MigrationCancelledError && watcher.ended()
          ? new Error('The migration was stopped because its job was no longer active (failed by the queue monitor). Start it again.')
          : caught;
      if (err instanceof MigrationCancelledError) {
        await job.updateProgress({ step: 'failed', detail: 'Migration cancelled by user', percent: 0, error: 'Cancelled' } satisfies ImportJobProgress).catch(() => undefined);
        await this.activity.append(projectId, {
          userId,
          kind: ProjectActivityKind.FIRESTORE_MIGRATION_CANCELLED,
          title: 'Firestore migration cancelled',
          // Cancel deletes a project the migration created; a re-run into an existing project keeps what it wrote.
          detail: job.data.preserveProjectOnCancel
            ? 'The migration was cancelled before completion. The project is kept; documents copied before the cancel stay in it.'
            : 'The migration was cancelled before completion. The new project and the documents copied into it are deleted.',
        });
        throw err;
      }
      const message = clean(String(err?.message ?? err));
      this.logger.error(`[Job ${String(job.id)}] Firestore migration failed: ${message}`);
      await this.activity.append(projectId, {
        userId,
        kind: ProjectActivityKind.FIRESTORE_MIGRATION_FAILED,
        title: 'Firestore migration failed',
        detail: message.slice(0, 2000),
      });
      const out = new Error(message);
      out.stack = undefined;
      throw out;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      // Wait (bounded) for a stopped run to wind down, so nothing is written after the lock is released.
      stopped = true;
      if (running) {
        let grace: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          running.catch(() => undefined),
          new Promise<void>((r) => {
            grace = setTimeout(r, FirestoreMigrationService.STOP_GRACE_MS);
          }),
        ]);
        if (grace !== undefined) clearTimeout(grace);
      }
      watcher.stop();
      await releaseFirestoreTeamLock(this.redis?.getClient() as unknown as RedisLike, job.data.teamId, job.data.lockToken);
      try {
        await job.updateData({ ...job.data, serviceAccount: '', dbPassword: '' });
      } catch (err: any) {
        this.logger.warn(`[Job ${String(job.id)}] Could not clear the source credentials from the job: ${clean(String(err?.message))}`);
      }
    }
  }

  private async run(job: Job<FirestoreJobData>, isCancelled: () => boolean, secrets: string[]): Promise<ImportProgress> {
    const d = job.data;
    const keyFile = unseal(d.serviceAccount);
    const dbPassword = unseal(d.dbPassword);
    if (!keyFile) throw new Error('The source credentials are no longer on this job. Start the migration again.');
    const creds = parseServiceAccount(keyFile);
    secrets.push(creds.privateKey, dbPassword);
    const checkCancelled = () => {
      if (isCancelled()) throw new MigrationCancelledError();
    };

    const progress: ImportProgress = {
      database: { tables: 0, rows: 0, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
      tables: [],
    };
    recordNotMigrated(progress, { ...SECURITY_RULES_NOT_MIGRATED });
    for (const gap of d.proposal.gaps ?? []) recordNotMigrated(progress, { ...gap });
    if (d.proposal.skipped.length) {
      recordNotMigrated(progress, {
        kind: 'collection',
        count: d.proposal.skipped.length,
        reason: 'Not selected for this migration.',
        ids: d.proposal.skipped,
      });
    }
    const report = async (detail: string, percent: number, step: ImportJobProgress['step'] = 'database') => {
      checkCancelled();
      progress.warnings = progress.warnings.map((w) => redactSecrets(w, secrets));
      await job.updateProgress({ step, detail, percent, progress, strategy: 'Firestore REST' } satisfies ImportJobProgress);
    };

    await report('Connecting to Firestore...', 2);
    let session: FirestoreSession;
    try {
      session = await this.openSession(creds, isCancelled);
    } catch (err) {
      if (err instanceof MigrationCancelledError) throw err;
      this.logFailure(`[Job ${String(job.id)}] Firestore connect`, err, secrets);
      throw new Error(`Firestore ${CREDENTIALS_DID_NOT_CONNECT}.`);
    }
    for (const s of session.secrets()) secrets.push(s);

    const pool = this.targetPool(d, dbPassword);
    const target = new DocumentTarget(pool);
    const written = new Set<string>();

    try {
      // Exact source counts first (root collections), so the bar has a total.
      const sourceCounts = new Map<string, number | null>();
      for (const u of d.proposal.units) {
        checkCancelled();
        const c = (unitCollections(u.source)?.length ?? 0) === 1 ? await session.count(u.source) : { count: null };
        sourceCounts.set(u.source, c.count);
      }
      const expected = [...sourceCounts.values()].reduce<number>((n, c) => n + (c ?? 0), 0);
      let done = 0;
      const percent = () => (expected > 0 ? Math.min(94, 5 + Math.floor((done / expected) * 89)) : 50);

      for (const [i, unit] of d.proposal.units.entries()) {
        checkCancelled();
        await report(`Collection ${i + 1} of ${d.proposal.units.length}: ${unit.source} → ${unit.target}`, percent());
        let ensured: { created: boolean; clash?: string };
        try {
          ensured = await target.ensureCollection(unit.target);
        } catch (err: any) {
          // A database that is gone stops the run; a collection the database refuses stops only that collection.
          if (isDatabaseUnavailable(err)) throw err;
          this.logger.warn(`[Job ${String(job.id)}] collection ${unit.target} not created: ${redactSecrets(String(err?.message), secrets)}`);
          progress.database.failedTables.push(unit.target);
          recordNotMigrated(progress, {
            kind: 'collection',
            name: unit.source,
            count: 1,
            reason: `The collection "${unit.target}" could not be created in the project, so it was not written.`,
          });
          progress.tables!.push(this.reconciliation(unit.target, sourceCounts.get(unit.source) ?? null, 0, null, 'Not written: the collection could not be created'));
          continue;
        }
        if (ensured.clash) {
          progress.database.failedTables.push(unit.target);
          recordNotMigrated(progress, {
            kind: 'collection',
            name: unit.source,
            count: 1,
            reason: `A table named "${unit.target}" already exists in the project, so the collection was not written. Rename the table and run the migration again.`,
          });
          progress.tables!.push(this.reconciliation(unit.target, sourceCounts.get(unit.source) ?? null, 0, null, 'Not written: a table has this name'));
          continue;
        }
        written.add(unit.target);

        let imported = 0;
        let skipped = 0;
        let subTotal: number | null = (unitCollections(unit.source)?.length ?? 0) > 1 ? 0 : null;
        let bigNumbers = 0;
        let lastReport = Date.now();
        for await (const page of session.documents(unit.source, { pageSize: FirestoreMigrationService.PAGE_SIZE })) {
          checkCancelled();
          // A long walk over parents without this subcollection still reports, so the stale monitor sees progress.
          if (page.parentsWalked !== undefined && Date.now() - lastReport >= FirestoreMigrationService.HEARTBEAT_MS) {
            lastReport = Date.now();
            await report(
              `${unit.source}: ${page.parentsWalked.toLocaleString('en-US')} parent document(s) looked at, ${imported.toLocaleString('en-US')} document(s) copied`,
              percent(),
            );
          }
          if (page.parentCount && subTotal !== null) {
            subTotal = page.parentCount.count === null ? null : subTotal + page.parentCount.count;
          } else if (page.parentCount) {
            subTotal = null;
          }
          for (const path of page.oversized ?? []) {
            skipped++;
            done++;
            recordNotMigrated(progress, {
              kind: 'document',
              name: unit.target,
              count: 1,
              reason: `The document is larger than the ${MAX_SINGLE_DOCUMENT_BYTES / (1024 * 1024)} MB the migration reads at once; skipped.`,
              ids: [path],
            });
          }
          if (!page.documents.length) continue;
          const mapped = page.documents.map((doc) => mapDocument(d.sourceProjectId, doc));
          for (const m of mapped) {
            for (const issue of m.issues) {
              if (issue.kind === 'integer' || issue.kind === 'double') bigNumbers++;
              else if (issue.kind === 'unknown-type') {
                recordNotMigrated(progress, {
                  kind: 'field',
                  name: unit.target,
                  count: 1,
                  reason: `Values of the Firestore type "${String(issue.type).slice(0, 40)}" are not supported and were left out of the document.`,
                  ids: [m.path],
                });
              } else if (issue.kind === 'reserved-field') {
                recordNotMigrated(progress, {
                  kind: 'field',
                  name: unit.target,
                  count: 1,
                  reason: `The document's own "${issue.path}" field was replaced by the migration's field of the same name.`,
                  ids: [m.path],
                });
              }
            }
          }
          const res = await target.insertMany(unit.target, mapped.map((m) => m.record));
          imported += res.written;
          skipped += res.skipped.length;
          for (const s of res.skipped) {
            recordNotMigrated(progress, { kind: 'document', name: unit.target, count: 1, reason: `${s.reason}; skipped.`, ids: [s.sourceId] });
          }
          progress.database.rows += res.written;
          done += page.documents.length;
          lastReport = Date.now();
          await report(`${unit.source}: ${imported.toLocaleString('en-US')} document(s) copied`, percent());
        }
        if (bigNumbers) {
          progress.warnings.push(
            `${unit.target}: ${bigNumbers} number(s) beyond what JSON holds exactly (integers past 2^53, NaN or Infinity) were kept as text.`,
          );
        }
        progress.database.tables++;

        const sourceRows = subTotal !== null ? subTotal : sourceCounts.get(unit.source) ?? null;
        const destinationRows = await target.countWith(unit.target, FIRESTORE_ID_FIELD).catch(() => null);
        progress.tables!.push(
          this.reconciliation(
            unit.target,
            sourceRows,
            imported,
            destinationRows,
            skipped ? `${skipped} document(s) skipped, listed under Not migrated` : undefined,
          ),
        );
      }

      // Realtime on for every migrated collection, so db.<collection>.on(...) works right away.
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
      kind: ProjectActivityKind.FIRESTORE_MIGRATION_COMPLETED,
      title: 'Firestore migration completed',
      detail: `${progress.database.rows} document(s) in ${progress.database.tables} collection(s); realtime on for each.`,
      metadata: {
        collections: progress.database.tables,
        documents: progress.database.rows,
        notMigrated: progress.notMigrated?.reduce((n, e) => n + e.count, 0) ?? 0,
        sourceProjectId: d.sourceProjectId,
      },
    });
    await job.updateProgress({ step: 'completed', detail: 'Migration complete', percent: 100, progress } satisfies ImportJobProgress);
    this.logger.log(`Firestore job ${String(job.id)} complete: ${progress.database.rows} documents in ${progress.database.tables} collections`);
    return progress;
  }

  /** The project database the documents go into, as the project's own user. */
  protected targetPool(d: FirestoreJobData, password: string): PoolLike & { end(): Promise<void> } {
    return new Pool({
      host: d.dbHost,
      port: d.dbPort,
      user: d.dbUser,
      password,
      database: d.dbName,
      ssl: platformPgSsl(d.dbHost),
      max: 2,
      statement_timeout: 120_000,
    }) as unknown as PoolLike & { end(): Promise<void> };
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
      sourceCountMethod: sourceRows === null ? 'unavailable' : 'rest',
      primaryKey: 'present',
      strategy: 'Firestore REST',
      ...(note ? { note } : {}),
    };
  }

  /** The report the project overview reads (the same column as the Supabase import, marked with its source). */
  private async persistLog(projectId: string, progress: ImportProgress): Promise<void> {
    const payload = {
      source: 'firestore',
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
