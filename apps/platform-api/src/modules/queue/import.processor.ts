import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Job } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SupabaseImportService, ImportProgress } from '../projects/supabase-import.service';
import { redactorFor } from '../source-migration/redact';
import { IMPORT_QUEUE } from './queue.module';
import { decryptRequired, isEncrypted } from '../../common/crypto/field-crypto';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from '../projects/project-activity.service';
import {
  FIRESTORE_JOB_NAME,
  FirestoreMigrationService,
  type FirestoreJobData,
} from '../source-migration/sources/firestore/firestore-migration.service';
import {
  POSTGRES_JOB_NAME,
  PostgresMigrationService,
  type PostgresJobData,
} from '../source-migration/sources/postgres/postgres-migration.service';
import {
  MONGODB_JOB_NAME,
  MongoMigrationService,
  type MongoJobData,
} from '../source-migration/sources/mongodb/mongodb-migration.service';
import {
  MYSQL_JOB_NAME,
  MysqlMigrationService,
  type MysqlJobData,
} from '../source-migration/sources/mysql/mysql-migration.service';
import {
  MSSQL_JOB_NAME,
  MssqlMigrationService,
  type MssqlJobData,
} from '../source-migration/sources/mssql/mssql-migration.service';
import {
  POCKETBASE_JOB_NAME,
  PocketbaseMigrationService,
  type PocketbaseJobData,
} from '../source-migration/sources/pocketbase/pocketbase-migration.service';
import {
  APPWRITE_JOB_NAME,
  AppwriteMigrationService,
  type AppwriteJobData,
} from '../source-migration/sources/appwrite/appwrite-migration.service';
import {
  COUCHBASE_JOB_NAME,
  CouchbaseMigrationService,
  type CouchbaseJobData,
} from '../source-migration/sources/couchbase/couchbase-migration.service';

class CancelledError extends Error {
  constructor() {
    super('Import cancelled by user');
    this.name = 'CancelledError';
  }
}

/**
 * The source credentials and the new project's database password arrive sealed (AES-256-GCM); a
 * job queued before sealing existed carries them as they were.
 */
function unsealSourceSecret(value: string | undefined): string | undefined {
  if (!value) return value;
  return isEncrypted(value) ? decryptRequired(value) : value;
}

export interface ImportJobData {
  projectId: string;
  projectName: string;
  /** User who started the import (activity log attribution). */
  userId?: string;
  baseUrl: string;
  serviceRoleKey: string;
  /** Source Supabase DB password for direct PG copy (bypasses PostgREST 403 on some tables). */
  supabaseDatabasePassword?: string;
  dbHost: string;
  dbPort: number;
  dbUser: string;
  /** The new project's own database password, sealed like the source's (SEC-49); plain in a job queued before that. */
  dbPassword: string;
  dbName: string;
  keycloakRealm: string;
  /** When true, cancelImport must not delete the project (re-import into existing project). */
  preserveProjectOnCancel?: boolean;
  /**
   * 'full' rebuilds the project from the source. 'sync' leaves what is already
   * here and fetches only what the source has gained since — the difference
   * between hours and minutes once a project has been imported once.
   */
  mode?: 'full' | 'sync';
  /**
   * Sync only: add the source's primary key to tables imported without one
   * before comparing them, so they can be matched row by row. Opt-in.
   */
  repairKeys?: boolean;
  /** Picked source tables as "public.table"; absent means every table. */
  tables?: string[];
  /** Copy the source's non-unique indexes (schema copy only). Absent (a job queued before the choice) means true. */
  includeIndexes?: boolean;
  /** Copy the source's foreign keys (schema copy only). Absent means true. */
  includeForeignKeys?: boolean;
}

export interface ImportJobProgress {
  step: 'database' | 'auth' | 'storage' | 'verify' | 'completed' | 'failed';
  detail: string;
  percent: number;
  progress?: ImportProgress;
  error?: string;
  /** Active fetch strategy label (e.g. "PostgREST", "Direct SQL", "HTTP REST", "CSV") */
  strategy?: string;
}

@Injectable()
@Processor(IMPORT_QUEUE, {
  concurrency: 2,
  lockDuration: 60_000,
  stalledInterval: 15_000,
  maxStalledCount: 2,
})
export class ImportProcessor extends WorkerHost {
  private readonly logger = new Logger(ImportProcessor.name);

  constructor(
    private readonly importService: SupabaseImportService,
    private readonly prisma: PrismaService,
    private readonly activity: ProjectActivityService,
    // Firestore migrations share this queue and worker, so nothing new runs in the cluster.
    @Optional() private readonly firestore?: FirestoreMigrationService,
    @Optional() private readonly postgres?: PostgresMigrationService,
    @Optional() private readonly mongodb?: MongoMigrationService,
    @Optional() private readonly mysql?: MysqlMigrationService,
    @Optional() private readonly couchbase?: CouchbaseMigrationService,
    @Optional() private readonly mssql?: MssqlMigrationService,
    @Optional() private readonly pocketbase?: PocketbaseMigrationService,
    @Optional() private readonly appwrite?: AppwriteMigrationService,
  ) {
    super();
  }

  @OnWorkerEvent('ready')
  onReady() {
    this.logger.log('Supabase import worker is ready');
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.error(`Supabase import worker error: ${error.message}`, error.stack);
  }

  async process(job: Job<ImportJobData>): Promise<ImportProgress> {
    // A cancel may be answered on another pod (MIGRATION_WORKER set): copy it into the flag checked below.
    const stopCancelWatch = this.importService.watchJobCancel(String(job.id));
    try {
      return await this.processJob(job);
    } finally {
      stopCancelWatch();
    }
  }

  private async processJob(job: Job<ImportJobData>): Promise<ImportProgress> {
    if (job.name === FIRESTORE_JOB_NAME) {
      if (!this.firestore) throw new Error('Firestore migrations are not available on this worker');
      // Cancel goes through the same route and flag as a Supabase import.
      const jobId = String(job.id);
      return this.firestore.process(job as unknown as Job<FirestoreJobData>, () => this.importService.isJobCancelled(jobId));
    }
    if (job.name === POSTGRES_JOB_NAME) {
      if (!this.postgres) throw new Error('PostgreSQL migrations are not available on this worker');
      const jobId = String(job.id);
      return this.postgres.process(job as unknown as Job<PostgresJobData>, () => this.importService.isJobCancelled(jobId));
    }
    if (job.name === MONGODB_JOB_NAME) {
      if (!this.mongodb) throw new Error('MongoDB migrations are not available on this worker');
      const jobId = String(job.id);
      return this.mongodb.process(job as unknown as Job<MongoJobData>, () => this.importService.isJobCancelled(jobId));
    }
    if (job.name === MYSQL_JOB_NAME) {
      if (!this.mysql) throw new Error('MySQL migrations are not available on this worker');
      const jobId = String(job.id);
      return this.mysql.process(job as unknown as Job<MysqlJobData>, () => this.importService.isJobCancelled(jobId));
    }
    if (job.name === MSSQL_JOB_NAME) {
      if (!this.mssql) throw new Error('SQL Server migrations are not available on this worker');
      const jobId = String(job.id);
      return this.mssql.process(job as unknown as Job<MssqlJobData>, () => this.importService.isJobCancelled(jobId));
    }
    if (job.name === POCKETBASE_JOB_NAME) {
      if (!this.pocketbase) throw new Error('PocketBase migrations are not available on this worker');
      const jobId = String(job.id);
      return this.pocketbase.process(job as unknown as Job<PocketbaseJobData>, () => this.importService.isJobCancelled(jobId));
    }
    if (job.name === APPWRITE_JOB_NAME) {
      if (!this.appwrite) throw new Error('Appwrite migrations are not available on this worker');
      const jobId = String(job.id);
      return this.appwrite.process(job as unknown as Job<AppwriteJobData>, () => this.importService.isJobCancelled(jobId));
    }
    if (job.name === COUCHBASE_JOB_NAME) {
      if (!this.couchbase) throw new Error('Couchbase migrations are not available on this worker');
      const jobId = String(job.id);
      return this.couchbase.process(job as unknown as Job<CouchbaseJobData>, () => this.importService.isJobCancelled(jobId));
    }
    // A large source (tens of GB of storage, millions of rows) legitimately runs
    // for hours. The previous 45-minute cap aborted healthy imports part-way and
    // left the project half-populated, which is worse than either finishing or
    // failing outright. Genuinely wedged jobs are caught separately by the
    // queue health monitor, which watches for a lack of *progress* rather than
    // elapsed time.
    const JOB_TIMEOUT_MS = 8 * 60 * 60 * 1000; // 8 hours
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    // The run itself stops too, at its next step: it must not go on writing into a project the
    // customer was told has failed and may be importing again.
    const deadline = new AbortController();
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        const err = new Error('Import job timed out after 8 hours');
        deadline.abort(err);
        reject(err);
      }, JOB_TIMEOUT_MS);
    });

    try {
      return await Promise.race([this.runImport(job, deadline.signal), timeoutPromise]);
    } catch (err: any) {
      const uid = job.data.userId;
      const pid = job.data.projectId;
      if (err instanceof CancelledError) {
        await this.activity.append(pid, {
          userId: uid,
          kind: ProjectActivityKind.SUPABASE_IMPORT_CANCELLED,
          title: 'Supabase import cancelled',
          detail: 'Import was cancelled before completion.',
        });
      } else {
        await this.activity.append(pid, {
          userId: uid,
          kind: ProjectActivityKind.SUPABASE_IMPORT_FAILED,
          title: 'Supabase import failed',
          detail: err?.message?.slice(0, 2000) ?? String(err),
        });
      }
      throw err;
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      // Whatever the outcome, the source's credentials and the project's database password do not
      // stay in the queue after the run.
      try {
        await job.updateData({ ...job.data, serviceRoleKey: '', supabaseDatabasePassword: undefined, dbPassword: '' });
      } catch (err: any) {
        this.logger.warn(`[Job ${String(job.id)}] Could not clear the source credentials from the job: ${err?.message}`);
      }
    }
  }

  /**
   * Keep the sync's own report beside the full-import snapshot.
   *
   * A sync's totals mean "rows added", not "rows in the project", so they must
   * not replace the import log the overview reads. They go under `lastSync`,
   * where the dashboard can show which tables still differ after a reload.
   */
  private async persistSyncLog(projectId: string, progress: ImportProgress): Promise<void> {
    try {
      const row = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: { supabaseImportLog: true },
      });
      const existing = row?.supabaseImportLog;
      const current =
        existing && typeof existing === 'object' && !Array.isArray(existing)
          ? (existing as Record<string, unknown>)
          : {};
      const lastSync = {
        database: progress.database,
        auth: progress.auth,
        storage: progress.storage,
        warnings: progress.warnings,
        ...(progress.tables ? { tables: progress.tables } : {}),
        ...(progress.verification ? { verification: progress.verification } : {}),
        completedAt: new Date().toISOString(),
      };
      await this.prisma.project.update({
        where: { id: projectId },
        // Interface-typed arrays (TableReconciliation[]) have no index
        // signature, so Prisma's JSON type needs the detour through unknown.
        data: { supabaseImportLog: { ...current, lastSync } as unknown as Prisma.InputJsonValue },
      });
    } catch (err: any) {
      this.logger.warn(`Could not persist the sync log for project ${projectId}: ${err.message}`);
    }
  }

  private async runImport(job: Job<ImportJobData>, deadline?: AbortSignal): Promise<ImportProgress> {
    const jobId = String(job.id);
    const { baseUrl, projectId, projectName } = job.data;
    // The source's credentials sit encrypted in the job while it waits; they are opened here, in memory only.
    const serviceRoleKey = unsealSourceSecret(job.data.serviceRoleKey) as string;
    const supabaseDatabasePassword = unsealSourceSecret(job.data.supabaseDatabasePassword);
    const dbPassword = unsealSourceSecret(job.data.dbPassword) as string;
    // Nothing this run writes down (log lines, warnings, the failure reason) may carry these secrets.
    const clean = redactorFor(serviceRoleKey, supabaseDatabasePassword, dbPassword);
    const scrubError = (err: any) => {
      if (err && typeof err.message === 'string') err.message = clean(err.message);
      if (err && typeof err.stack === 'string') err.stack = clean(err.stack);
      return err;
    };

    this.logger.log(
      `[Job ${jobId}] Starting import for "${projectName}" (project=${projectId}, db=${job.data.dbName}@${job.data.dbHost}:${job.data.dbPort})`,
    );

    const headers = {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    };

    const project = {
      id: projectId,
      dbHost: job.data.dbHost,
      dbPort: job.data.dbPort,
      dbUser: job.data.dbUser,
      dbPassword,
      dbName: job.data.dbName,
      keycloakRealm: job.data.keycloakRealm,
      supabaseDatabasePassword,
    };

    const progress: ImportProgress = {
      database: { tables: 0, rows: 0, failedTables: [] },
      auth: { users: 0, skipped: 0 },
      storage: { buckets: 0, objects: 0 },
      warnings: [],
    };

    const checkCancelled = () => {
      if (deadline?.aborted) throw deadline.reason;
      if (this.importService.isJobCancelled(jobId)) {
        throw new CancelledError();
      }
    };

    const onProgress = async (update: ImportJobProgress) => {
      checkCancelled();
      // The panel reads warnings from here while the job runs.
      if (update.progress) update.progress.warnings = update.progress.warnings.map(clean);
      await job.updateProgress(update);
    };

    // A sync leaves everything already here in place and fetches only what the
    // source has gained. It reuses the auth step unchanged, which has always
    // skipped identities that exist.
    if (job.data.mode === 'sync') {
      try {
        await onProgress({ step: 'database', detail: 'Comparing tables...', percent: 5 });
        await this.importService.runSyncImport(
          baseUrl, headers, project, progress, jobId,
          async (detail: string, percent: number, strategy?: string) => {
            await onProgress({ step: 'database', detail, percent, strategy });
          },
          { repairKeys: !!job.data.repairKeys, tables: job.data.tables },
        );

        checkCancelled();
        await onProgress({ step: 'auth', detail: 'Checking for new users...', percent: 76 });
        await this.importService.runAuthImport(
          baseUrl, headers, project, progress, projectName,
          async (detail: string, percent: number) => {
            await onProgress({ step: 'auth', detail, percent: Math.min(percent, 77) });
          },
        );

        checkCancelled();
        await onProgress({ step: 'storage', detail: 'Comparing storage...', percent: 78 });
        await this.importService.runStorageSync(
          baseUrl, headers, project, progress, jobId,
          async (detail: string, percent: number) => {
            await onProgress({ step: 'storage', detail, percent });
          },
        );

        checkCancelled();
        await onProgress({ step: 'verify', detail: 'Verifying...', percent: 97 });
        await this.importService.verifyImport(project, progress);

        progress.warnings = progress.warnings.map(clean);
        await job.updateProgress({
          step: 'completed',
          detail: `Sync complete: ${progress.database.rows} row(s), ${progress.storage.objects} file(s), ${progress.auth.users} user(s) added`,
          percent: 100,
          progress,
        });

        this.logger.log(
          `Sync job ${jobId} complete: ${progress.database.rows} rows across ${progress.database.tables} table(s), ` +
          `${progress.auth.users} users, ${progress.storage.objects} objects`,
        );

        await this.activity.append(projectId, {
          userId: job.data.userId,
          kind: ProjectActivityKind.SUPABASE_IMPORT_COMPLETED,
          title: 'Supabase sync completed',
          detail: `${progress.database.rows} row(s) across ${progress.database.tables} table(s); ${progress.auth.users} user(s); ${progress.storage.objects} file(s).`,
        });

        await this.persistSyncLog(projectId, progress);

        return progress;
      } catch (err: any) {
        if (err instanceof CancelledError) throw err;
        scrubError(err);
        this.logger.error(`Sync failed: ${err.message}`, err.stack);
        throw err;
      }
    }

    try {
      // Database import
      try {
        await onProgress({ step: 'database', detail: 'Starting database import...', percent: 5 });
        await this.importService.runDatabaseImport(
          baseUrl, headers, project, progress,
          async (detail: string, percent: number, strategy?: string) => {
            await onProgress({ step: 'database', detail, percent, strategy });
          },
          {
            tables: job.data.tables,
            includeIndexes: job.data.includeIndexes,
            includeForeignKeys: job.data.includeForeignKeys,
          },
        );
        checkCancelled();
        await onProgress({
          step: 'database',
          detail: `${progress.database.tables} tables, ${progress.database.rows} rows`,
          percent: 50,
          progress,
        });
      } catch (err: any) {
        if (err instanceof CancelledError) throw err;
        scrubError(err);
        this.logger.error(`DB import failed: ${err.message}`, err.stack);
        progress.warnings.push(`Database import partially failed: ${err.message}`);
      }

      checkCancelled();

      // Auth import
      try {
        await onProgress({ step: 'auth', detail: 'Importing auth users...', percent: 55 });
        await this.importService.runAuthImport(
          baseUrl, headers, project, progress, projectName,
          async (detail: string, percent: number) => {
            await onProgress({ step: 'auth', detail, percent });
          },
        );
        checkCancelled();
        await onProgress({
          step: 'auth',
          detail: `${progress.auth.users} users imported`,
          percent: 80,
          progress,
        });
      } catch (err: any) {
        if (err instanceof CancelledError) throw err;
        scrubError(err);
        this.logger.error(`Auth import failed: ${err.message}`, err.stack);
        progress.warnings.push(`Auth import failed: ${err.message}`);
      }

      checkCancelled();

      // Storage import
      try {
        await onProgress({ step: 'storage', detail: 'Importing storage files...', percent: 85 });
        await this.importService.runStorageImport(
          baseUrl, headers, project, progress, jobId,
          async (detail: string, percent: number) => {
            await onProgress({ step: 'storage', detail, percent });
          },
        );
        checkCancelled();
        await onProgress({
          step: 'storage',
          detail: `${progress.storage.buckets} buckets, ${progress.storage.objects} objects`,
          percent: 95,
          progress,
        });
      } catch (err: any) {
        if (err instanceof CancelledError) throw err;
        scrubError(err);
        this.logger.error(`Storage import failed: ${err.message}`, err.stack);
        progress.warnings.push(`Storage import failed: ${err.message}`);
      }

      checkCancelled();

      // Read back what landed. Everything reported so far is what the importer
      // believed it sent; this is the only number that reflects the database.
      try {
        await onProgress({ step: 'verify', detail: 'Verifying imported data...', percent: 97 });
        await this.importService.verifyImport(project, progress);
        const v = progress.verification;
        await onProgress({
          step: 'verify',
          detail: v
            ? `${v.tablesInTarget} tables, ${v.rowsInTarget} rows verified in the destination`
            : 'Verification unavailable',
          percent: 98,
          progress,
        });
      } catch (err: any) {
        if (err instanceof CancelledError) throw err;
        scrubError(err);
        this.logger.warn(`Import verification failed: ${err.message}`);
        progress.warnings.push(`Verification failed: ${err.message}`);
      }

      checkCancelled();

    } catch (err: any) {
      if (err instanceof CancelledError) {
        this.logger.log(`[Job ${jobId}] Cancelled by user`);
        await job.updateProgress({
          step: 'failed',
          detail: 'Import cancelled by user',
          percent: 0,
          error: 'Cancelled',
        });
        throw err;
      }
      scrubError(err);
      this.logger.error(`[Job ${jobId}] Unhandled error: ${err.message}`, err.stack);
      throw err;
    }

    this.logger.log(
      `Import job ${jobId} complete: ` +
      `${progress.database.tables} tables, ${progress.database.rows} rows, ` +
      `${progress.auth.users} users, ${progress.storage.buckets} buckets, ` +
      `${progress.storage.objects} objects`,
    );

    progress.warnings = progress.warnings.map(clean);
    const logPayload = {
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
        await this.prisma.project.update({
          where: { id: projectId },
          data: { supabaseImportLog: logPayload },
        });
        this.logger.log(`Import log persisted for project ${projectId}`);
        await this.activity.append(projectId, {
          userId: job.data.userId,
          kind: ProjectActivityKind.SUPABASE_IMPORT_COMPLETED,
          title: 'Supabase import completed',
          detail: `${progress.database.tables} tables, ${progress.database.rows} rows; ${progress.auth.users} users; ${progress.storage.buckets} buckets, ${progress.storage.objects} objects.`,
          metadata: {
            tables: progress.database.tables,
            rows: progress.database.rows,
            authUsers: progress.auth.users,
            storageBuckets: progress.storage.buckets,
            storageObjects: progress.storage.objects,
            warningCount: progress.warnings.length,
          },
        });
        break;
      } catch (err: any) {
        this.logger.warn(
          `Failed to persist import log for project ${projectId} (attempt ${attempt}/3): ${err.message}`,
        );
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, attempt * 1000));
        }
      }
    }

    await job.updateProgress({
      step: 'completed',
      detail: 'Import complete',
      percent: 100,
      progress,
    });

    return progress;
  }
}
