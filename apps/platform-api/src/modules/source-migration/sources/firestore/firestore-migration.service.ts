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
import { SafeDialer } from '../../net/safe-dial';
import { recordNotMigrated, type ImportProgress, type TableReconciliation } from '../../progress';
import { redactSecrets } from '../../redact';
import { SourceError } from '../../source';
import { DocumentTarget, type PoolLike } from '../../targets/document-target';
import { parseApprovedProposal, ProposalError, type ApprovedProposal } from './approved-proposal';
import { MigrationCancelledError } from './firestore-client';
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

/** Job name on the shared import queue; the import processor hands these jobs to this service. */
export const FIRESTORE_JOB_NAME = 'firestore-import';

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
    if (!member) throw new NotFoundException('Team not found');
  }

  /**
   * Count one validate call against the user and every team they belong to (as SEC-48 does for database
   * passwords): each call signs in to Google with the uploaded key, and a burst of bad keys must not get our
   * address throttled. Without Redis the check fails closed.
   */
  private async assertValidateBudget(userId: string): Promise<void> {
    const window = String(FirestoreMigrationService.VALIDATE_WINDOW_S);
    const count = async (key: string): Promise<number> => {
      try {
        if (!this.redis) throw new Error('no redis');
        return Number(await this.redis.getClient().eval(COUNT_HIT, 1, key, window));
      } catch {
        throw new ServiceUnavailableException('The connection cannot be checked right now. Try again shortly.');
      }
    };
    const limited = () => new HttpException(FirestoreMigrationService.VALIDATE_LIMITED, HttpStatus.TOO_MANY_REQUESTS);
    if ((await count(`rl:firestore-validate:user:${userId}`)) > FirestoreMigrationService.VALIDATE_USER_MAX) throw limited();
    const teams = await this.prisma.teamMember.findMany({ where: { userId }, select: { teamId: true } });
    for (const { teamId } of teams) {
      if ((await count(`rl:firestore-validate:team:${teamId}`)) > FirestoreMigrationService.VALIDATE_TEAM_MAX) throw limited();
    }
  }

  private parseKeyFile(text: string): ServiceAccountCredentials {
    try {
      return parseServiceAccount(text);
    } catch (err) {
      if (err instanceof ServiceAccountError) throw new BadRequestException(err.message);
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

  async validate(dto: ValidateFirestoreDto, userId: string) {
    if (!userId) throw new ForbiddenException('A connection can only be checked by a signed-in user');
    await this.assertMember(dto.teamId, userId);
    await this.assertEnabled(dto.teamId, userId);
    await this.assertValidateBudget(userId);
    const creds = this.parseKeyFile(dto.serviceAccount);

    let session: FirestoreSession | null = null;
    try {
      session = await this.openSession(creds);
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
      throw new BadRequestException(CREDENTIALS_DID_NOT_CONNECT);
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
      if (err instanceof ProposalError) throw new BadRequestException(err.message);
      throw err;
    }

    // One running migration per team (owner decision 3).
    const running = await this.queue.getJobs(['active', 'waiting', 'delayed']);
    if (running.some((j) => j?.name === FIRESTORE_JOB_NAME && (j.data as FirestoreJobData)?.teamId === dto.teamId)) {
      throw new ConflictException('A Firestore migration is already running for this team. Wait for it to finish.');
    }

    // The key must still sign in before anything is created, so a bad key leaves no project behind.
    let session: FirestoreSession | null = null;
    try {
      session = await this.openSession(creds);
    } catch (err) {
      this.logFailure(`Firestore start for "${creds.projectId}"`, err, [creds.privateKey]);
      throw new BadRequestException(CREDENTIALS_DID_NOT_CONNECT);
    } finally {
      await session?.close().catch(() => undefined);
    }

    let project: { id: string; name: string; slug: string; dbHost: string; dbPort: number; dbUser: string; dbPassword: string; dbName: string };
    let preserveProjectOnCancel = false;
    if (dto.existingProjectId) {
      const existing = await this.projectsService.getProjectForSupabaseImport(dto.existingProjectId, userId);
      if (existing.teamId !== dto.teamId) throw new ForbiddenException('Project does not belong to the selected team');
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
    };
    const job = await this.queue.add(FIRESTORE_JOB_NAME, data, {
      attempts: 1,
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 7200 },
    });
    this.logger.log(`Firestore migration job ${job.id} enqueued for project ${project.id} (${proposal.units.length} collection(s))`);
    return {
      jobId: job.id,
      project: { id: project.id, name: project.name, slug: project.slug },
      reimport: preserveProjectOnCancel,
    };
  }

  // ── Run (called by the import processor) ─────────────────

  async process(job: Job<FirestoreJobData>, isCancelled: () => boolean): Promise<ImportProgress> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Migration timed out after 8 hours')), FirestoreMigrationService.JOB_TIMEOUT_MS);
    });
    const secrets: string[] = [];
    const clean = (t: string) => redactSecrets(t, secrets);
    try {
      return await Promise.race([this.run(job, isCancelled, secrets), timeout]);
    } catch (err: any) {
      const { projectId, userId } = job.data;
      if (err instanceof MigrationCancelledError) {
        await job.updateProgress({ step: 'failed', detail: 'Migration cancelled by user', percent: 0, error: 'Cancelled' } satisfies ImportJobProgress).catch(() => undefined);
        await this.activity.append(projectId, {
          userId,
          kind: ProjectActivityKind.FIRESTORE_MIGRATION_CANCELLED,
          title: 'Firestore migration cancelled',
          detail: 'The migration was cancelled before completion. Documents already copied are kept.',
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
        const ensured = await target.ensureCollection(unit.target);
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
        for await (const page of session.documents(unit.source, { pageSize: FirestoreMigrationService.PAGE_SIZE })) {
          checkCancelled();
          if (page.parentCount && subTotal !== null) {
            subTotal = page.parentCount.count === null ? null : subTotal + page.parentCount.count;
          } else if (page.parentCount) {
            subTotal = null;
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
