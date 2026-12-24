import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  OnModuleInit,
  OnModuleDestroy,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
import {
  FIRESTORE_CANCEL_TTL_S,
  FIRESTORE_JOB_NAME,
  firestoreCancelKey,
  firestoreJobNeverRan,
  releaseFirestoreTeamLock,
  RELEASE_IF_OWNER,
  type RedisLike,
} from '../source-migration/sources/firestore/firestore-run-keys';
import {
  POSTGRES_JOB_NAME,
  postgresJobNeverRan,
  releasePostgresTeamLock,
} from '../source-migration/sources/postgres/postgres-run-keys';
import { MONGODB_JOB_NAME, mongodbJobNeverRan } from '../source-migration/sources/mongodb/mongodb-run-keys';
import { MYSQL_JOB_NAME, mysqlJobNeverRan } from '../source-migration/sources/mysql/mysql-run-keys';
import { COUCHBASE_JOB_NAME, couchbaseJobNeverRan } from '../source-migration/sources/couchbase/couchbase-run-keys';
import { MSSQL_JOB_NAME, mssqlJobNeverRan } from '../source-migration/sources/mssql/mssql-run-keys';
import { POCKETBASE_JOB_NAME, pocketbaseJobNeverRan } from '../source-migration/sources/pocketbase/pocketbase-run-keys';
import { APPWRITE_JOB_NAME, appwriteJobNeverRan } from '../source-migration/sources/appwrite/appwrite-run-keys';
import { migrationTeamLockKey } from '../source-migration/job/team-lock';
import { COUNT_HIT } from '../../common/guards/rate-limit.guard';
import { BootTaskService } from '../cluster/boot-task.service';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { firstValueFrom, from, switchMap } from 'rxjs';
import { resolveSafeUrl, pinnedLookup } from '../flows/flow-url-guard';
import { createPinnedFetch } from '../flows/pinned-fetch';
import { MAY_HOLD_INEXACT_NUMBER, parseJsonExact, RawJson } from '../../common/pg/exact-values';
import * as Papa from 'papaparse';
import {
  boundSourceRequest,
  DEFAULT_SOURCE_IDLE_MS,
  formatLimit,
  isResponseTooLarge,
  limitObjectStream,
  ObjectCopyStopped,
  objectWallMs,
  sourceMaxObjectBytes,
  sourceMaxResponseBytes,
  sourceMaxRowBytes,
  sourceQueryTimeoutMs,
  sourceRequestMaxMs,
  sourceUndeclaredObjectBytes,
  statedSize,
  StorageBudget,
} from '../source-migration/net/source-limits';
import { Pool, type PoolConfig } from 'pg';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import Docker = require('dockerode');
import { dockerConnectionFromEnv, dockerodeOptions } from '../../common/docker/docker-connection';
import { readFile, unlink, writeFile } from 'fs/promises';
import { rootCertificates } from 'tls';
import { join } from 'path';
import { ProjectsService } from './projects.service';
import {
  KeycloakAdminService,
  type ImportedRealmUser,
  type ImportedRealmUserResult,
} from '../auth/keycloak-admin.service';
import { AuthBanExpiryService, banEnd } from './auth-ban-expiry.service';
import { ImportedPasswordService, type PasswordHashEntry } from './imported-password.service';
import { BucketNameInUseException, StorageService } from '../storage/storage.service';
import {
  DESTINATION_UID_RETURN_SQL,
  DEST_UPSERT_BUCKET_SQL,
  DEST_UPSERT_OBJECT_SQL,
  SOURCE_STORAGE_BUCKETS_SQL,
  SOURCE_STORAGE_OBJECTS_LEGACY_SQL,
  SOURCE_STORAGE_OBJECTS_SQL,
  SOURCE_STORAGE_POLICIES_SQL,
  type SourceStorageBucket,
  type SourceStorageObject,
  type SourceStoragePolicy,
  buildStoragePolicyStatements,
  createRoleIfAbsentSql,
  destBucketParams,
  destObjectParams,
  extraRolesIn,
  logicalBucketName,
  ownerMetaFor,
} from './supabase-storage-catalog';
import { PrismaService } from '../../prisma/prisma.service';
import { IMPORT_QUEUE } from '../queue/queue.module';
import type { ImportJobData } from '../queue/import.processor';
import { ProjectActivityKind, ProjectActivityService } from './project-activity.service';
import { Prisma } from '@prisma/client';
import {
  SupabaseImportKeysService,
  type PrimaryKeyRepairSummary,
} from './supabase-import-keys.service';
import type { RepairImportKeysDto } from './dto/repair-import-keys.dto';
import {
  isAlreadyPresentError,
  makeIdempotent,
  referencesAuthUsers,
  runStatementGroup,
  sanitizeSchemaDump,
} from './supabase-schema-dump.util';
import { SOURCE_ROW_BATCH, SOURCE_ROW_KEY, SOURCE_ROW_ORDER, localNameOf, pageWidthSql, planPageReads, possibleLocalNames, quoteName, rowWidthSql, sourceNameOf, sourceSelectList, withTransientRetry } from './supabase-copy.util';
import { describeKeycloakError, isTransientUserError } from './supabase-user-error.util';
import { KeycloakUnavailableError, isKeycloakUnavailable } from '../../common/auth/keycloak-resilience';
import { LOCK_STATEMENT_STATS_SQL } from './statement-stats-access';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { encryptRequired } from '../../common/crypto/field-crypto';
import {
  recordNotMigrated,
  type ImportProgress,
  type SourceCountMethod,
  type TableReconciliation,
} from '../source-migration/progress';
import {
  cleanStaleActiveJobs as sweepStaleJobs,
  jobLockHeld,
  mayReadJob as mayReadMigrationJob,
  readJobStatus,
  stopJob,
} from '../source-migration/job/import-jobs';
import { JobCancelFlags } from '../source-migration/job/cancel-flags';
import { migrationWorkerMode } from '../source-migration/worker/migration-worker-mode';
import {
  applyDeferredSchema as applyDeferredTargetSchema,
  applySchemaDump,
  finalizeSchema as finalizeTargetSchema,
  reconcileTables as reconcileTargetTables,
  splitSqlStatements as splitDumpStatements,
} from '../source-migration/targets/relational-target';
import { SafeDialer, safeDialEnabled, type SourceTls } from '../source-migration/net/safe-dial';
import {
  dumpSchemaWithChild,
  excludeTableArgs,
  pgDumpChildEnabled,
  pgDumpConnInfo,
} from '../source-migration/schema/pg-dump-child';
import { newerPgDumpFor } from '../source-migration/schema/pg-dump-binaries';
import { SUPABASE_ROOT_CA_2021, isSupabaseProjectRef } from '../source-migration/sources/supabase/supabase-source';
import {
  filterSchemaObjects,
  filterSchemaStatements,
  NOT_COPIED_BY_CHOICE,
  parseTableSelection,
  schemaObjectOptions,
  type SchemaObjectOptions,
  SUPPORTED_SOURCE_SCHEMA,
  TABLE_REF_PATTERN,
  SOURCE_CATALOG_SQL,
  sourceTablesFromCatalogRows,
  sourceTablesFromOpenApi,
  type SourceTableInfo,
} from './migration-table-selection.util';
import { coded } from '../../common/errors/coded';

/** Known built-in PostgreSQL base type identifiers (without [] suffix).
 *  Anything NOT in this set is treated as a custom/enum type and falls back
 *  to text / text[] during import so the CREATE TABLE doesn't fail. */
const KNOWN_PG_BASE_TYPES = new Set([
  'uuid', 'text', 'varchar', 'char', 'bpchar', 'name',
  'integer', 'int', 'int2', 'int4', 'int8', 'bigint', 'smallint',
  'serial', 'bigserial', 'smallserial',
  'real', 'float4', 'float8', 'double precision', 'numeric', 'decimal', 'money',
  'boolean', 'bool',
  'bytea', 'bit', 'varbit',
  'json', 'jsonb', 'xml',
  'date', 'time', 'timetz', 'timestamp', 'timestamptz', 'interval',
  'inet', 'cidr', 'macaddr', 'macaddr8',
  'tsvector', 'tsquery',
  'point', 'line', 'lseg', 'box', 'path', 'polygon', 'circle',
  'oid', 'regclass', 'regtype', 'xid', 'cid',
]);

// The report types moved to the shared migration module; re-exported so existing imports keep working.
export type {
  ImportProgress,
  NotMigratedEntry,
  PrimaryKeyState,
  SourceCountMethod,
  TableReconciliation,
} from '../source-migration/progress';

/** Longest a single source count may take before it is given up on. */
const SOURCE_COUNT_CEILING_MS = 15_000;

/** Postgres's answer to a wrong password: definitive, never worth another try. */
const isPasswordRejected = (err: unknown): boolean => (err as { code?: unknown })?.code === '28P01';

/** A serial default as the API describes it: `nextval('items_id_seq'::regclass)`. */
const SEQUENCE_DEFAULT_RE = /^nextval\('(?:public\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?'::regclass\)$/;

/** Index of the CSV read in fetchPageWithFallback; its rows carry json as text. */
const CSV_STRATEGY = 4;

/** Where a page read over the REST API begins, besides its offset: an order that does not change, and the last key read. */
interface RestPageStart {
  order?: string[];
  after?: { column: string; value: string };
}

/** A key column whose name can stand as a filter of its own in a REST request. */
const FILTERABLE_COLUMN_RE = /^(?!(?:select|order|limit|offset|columns|and|or|not|on_conflict)$)[A-Za-z_][A-Za-z0-9_]*$/;

/** A column in a REST request's `select` or `order`; anything but a plain name is quoted. */
const restName = (name: string): string =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name.replace(/[\\"]/g, '\\$&')}"`;

/** A key value of a row read exactly, as text; undefined when it is not a plain value. */
const keyText = (value: any): string | undefined => {
  if (RawJson.isRawJSON(value)) return value.rawJSON;
  return ['string', 'number', 'boolean'].includes(typeof value) ? String(value) : undefined;
};

/** Rows this database refused during a copy: how many, and the first reason. */
class RefusedRows {
  private count = 0;
  private reason = '';
  add(err: any): void {
    if (this.count++ === 0) this.reason = String(err?.message ?? err);
  }
  message(table: string): string | null {
    return this.count ? `Table "${table}": ${this.count} row(s) were refused and not copied (${this.reason}).` : null;
  }
}

/** The text of a REST client's last answer, kept only when it may hold a number the client's own JSON.parse rounds. */
const lastAnswer = new WeakMap<object, { text?: string }>();

/** Rows are read with every digit: JSON.parse would round an id above 2^53. An answer that is not JSON stays text, as axios leaves it. */
const exactRows = {
  responseType: 'text' as const,
  transformResponse: (body: unknown) => {
    if (typeof body !== 'string' || !body) return body;
    try {
      return parseJsonExact(body);
    } catch {
      return body;
    }
  },
};

interface SupabaseColumn {
  /** Its name at the source, where an earlier import shortened it here. */
  source_name?: string;
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
  character_maximum_length: number | null;
  udt_name: string;
  /** Part of the table's primary key (from the API's schema description). */
  is_primary_key?: boolean;
}

interface SupabaseTable {
  table_name: string;
  table_schema: string;
}

/** Why no direct Postgres route to the source opened, in one line, password never included. */
export interface SourceRouteFailure {
  /** `direct: <reason>; pooler: <commonest reason>, N of M candidates` */
  summary: string;
  /** Some route answered 28P01: the password itself is wrong. */
  passwordRejected: boolean;
}

interface SourceRoute {
  pool: Pool | null;
  failure: SourceRouteFailure | null;
}

interface SupabaseUser {
  id: string;
  email: string;
  phone: string;
  role: string;
  created_at: string;
  user_metadata?: Record<string, any>;
  app_metadata?: Record<string, any>;
  email_confirmed_at?: string;
  banned_until?: string | null;
  deleted_at?: string | null;
}

interface SupabaseBucket {
  id: string;
  name: string;
  public: boolean;
  created_at: string;
}

interface SupabaseStorageObject {
  name: string;
  id?: string;
  metadata?: { size?: number; mimetype?: string };
}

/** The source database's `storage` catalog, read when the password is known. */
interface SourceStorageCatalog {
  buckets: SourceStorageBucket[];
  /** Keyed `<source bucket id>/<object name>`. */
  objects: Map<string, SourceStorageObject>;
  policies: SourceStoragePolicy[];
}

/**
 * The source database's major version, which picks the pg_dump client.
 *
 * `show server_version` answers in a column called `server_version`, so reading
 * `rows[0].v` was always empty: every import reported an "unreadable server
 * version" and skipped copying the schema, leaving no functions, views,
 * triggers, foreign keys, policies or sequences behind. `current_setting` lets
 * the column be named.
 */
export async function readSourceMajorVersion(pool: {
  query: (sql: string) => Promise<{ rows: Array<Record<string, unknown>> }>;
}): Promise<{ major: number | null; raw: string }> {
  const { rows } = await pool.query(`select current_setting('server_version') as v`);
  const raw = String(rows?.[0]?.v ?? '');
  const major = parseInt(raw, 10);
  return { major: Number.isFinite(major) ? major : null, raw };
}

/** The plan's storage is used up, as opposed to a problem with one file. */
function isStorageLimit(err: any): boolean {
  return err?.status === 402 || err?.response?.statusCode === 402 || /quota|storage limit/i.test(err?.message || '');
}

/** A sync compares this many primary keys at a time, and reads at most this many missing rows at once. */
const SYNC_KEY_PAGE = 5000;
const SYNC_ROW_PAGE = 1000;

@Injectable()
export class SupabaseImportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SupabaseImportService.name);
  /**
   * Cancel flags: in memory for the processor's checks, and in Redis (durable instance) so a cancel answered on one
   * pod reaches the job on another (the migration worker, or a sibling api replica). When Redis cannot be read,
   * only the in-memory flag counts and the job keeps running.
   */
  private readonly cancelFlags = new JobCancelFlags(() => this.redis?.getDurableClient(), this.logger);
  /** When the "nobody is consuming" warning was last logged (MIGRATION_WORKER=off). */
  private lastNoWorkerWarnAt = 0;
  private lastQueueHealthCheckAt = 0;
  private healthMonitorInterval: ReturnType<typeof setInterval> | null = null;
  /**
   * Absolute ceiling for a single import. A 32 GB source legitimately runs for
   * hours, so the old 50-minute cap failed healthy jobs part-way through and
   * left the project half-populated — the worst possible outcome for a migration.
   */
  private static readonly STALE_JOB_THRESHOLD_MS = 8 * 60 * 60 * 1000; // 8h

  /**
   * A job is only stuck if it stops *advancing*. Progress is reported after
   * every table and every batch of objects, so half an hour of complete silence
   * means something is genuinely wedged — while a slow-but-moving import is left
   * alone no matter how long it takes.
   */
  private static readonly NO_PROGRESS_THRESHOLD_MS = 30 * 60 * 1000; // 30m

  /**
   * Objects copied in parallel. Bodies stream through, so this buys throughput
   * without heap; kept modest so an import cannot starve the API of sockets.
   */
  private static readonly STORAGE_CONCURRENCY = 6;

  /** Last observed progress per job, used to tell "slow" from "stuck". */
  private readonly jobProgressSeen = new Map<string, { signature: string; at: number }>();

  /** Staging area for a schema dump, shared with the container that writes it. */
  private static readonly SCHEMA_SCRATCH_ROOT = '/pitr-scratch';
  private static readonly SCHEMA_SCRATCH_VOLUME =
    process.env.PITR_SCRATCH_VOLUME || 'kolaybase_pitr_scratch';

  /** GoTrue's admin listing fails outright above this page size. */
  private static readonly AUTH_USERS_PER_PAGE = 100;

  /** Which host and user actually reached a given source project. */
  private readonly sourceConnByRef = new Map<string, { host: string; user: string }>();

  /**
   * Every request to the source project goes through here (SEC-1218-23). The source URL is typed in by
   * the user, so it is resolved on each call, must be a public address, and the request connects to
   * that address; a redirect is never followed (a public server answering 302 to an internal URL).
   */
  private get safeHttp() {
    return {
      // Every answer read into memory is capped (on its decompressed bytes) and has a wall-clock limit
      // (source-limits.ts); an object download sets its own limits.
      get: (url: string, config?: any) =>
        from(resolveSafeUrl(url)).pipe(
          switchMap((pinned) =>
            this.http.get(url, { ...boundSourceRequest(config), maxRedirects: 0, lookup: pinnedLookup(pinned) as any, proxy: false } as any),
          ),
        ),
      post: (url: string, data?: any, config?: any) =>
        from(resolveSafeUrl(url)).pipe(
          switchMap((pinned) =>
            this.http.post(url, data, { ...boundSourceRequest(config), maxRedirects: 0, lookup: pinnedLookup(pinned) as any, proxy: false } as any),
          ),
        ),
    };
  }

  /** The source URL a user typed: a public http(s) address, checked before any client is built from it. */
  private async assertPublicSourceUrl(url: string): Promise<void> {
    await resolveSafeUrl(url);
  }

  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
    private readonly projectsService: ProjectsService,
    private readonly keycloak: KeycloakAdminService,
    private readonly storage: StorageService,
    private readonly prisma: PrismaService,
    private readonly activity: ProjectActivityService,
    private readonly keys: SupabaseImportKeysService,
    private readonly importedPasswords: ImportedPasswordService,
    @InjectQueue(IMPORT_QUEUE) private readonly importQueue: Queue,
    // Optional so a hand-built instance in a test needs no cluster module.
    @Optional() private readonly bootTasks?: BootTaskService,
    // Counts password checks; without it they are refused (fails closed).
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly bans?: AuthBanExpiryService,
  ) {}

  private async notifyAutoCancelledJob(
    job: { id?: string | number; name?: string; data?: Partial<ImportJobData> },
    reason: string,
  ) {
    const projectId = job.data?.projectId;
    if (!projectId) return;
    // The queue also carries Firestore migrations; their notice names them. Their team lock is freed here only
    // for a job that never ran: one that ran may still be stopping, and frees its lock itself when it has.
    const firestore = (job as { name?: string }).name === FIRESTORE_JOB_NAME;
    if (firestore && firestoreJobNeverRan(job as { processedOn?: number })) {
      const d = job.data as { teamId?: string; lockToken?: string } | undefined;
      await releaseFirestoreTeamLock(this.redis?.getClient() as unknown as RedisLike, d?.teamId, d?.lockToken);
    }
    // PostgreSQL migrations share the queue the same way.
    const postgres = (job as { name?: string }).name === POSTGRES_JOB_NAME;
    if (postgres && postgresJobNeverRan(job as { processedOn?: number })) {
      const d = job.data as { teamId?: string; lockToken?: string } | undefined;
      await releasePostgresTeamLock(this.redis?.getClient() as unknown as RedisLike, d?.teamId, d?.lockToken);
    }
    // MongoDB migrations too: they hold the team lock common to every source.
    const mongodb = (job as { name?: string }).name === MONGODB_JOB_NAME;
    if (mongodb && mongodbJobNeverRan(job as { processedOn?: number })) {
      const d = job.data as { teamId?: string; lockToken?: string } | undefined;
      await this.releaseSourceTeamLock(d?.teamId, d?.lockToken);
    }
    // And MySQL migrations.
    const mysql = (job as { name?: string }).name === MYSQL_JOB_NAME;
    if (mysql && mysqlJobNeverRan(job as { processedOn?: number })) {
      const d = job.data as { teamId?: string; lockToken?: string } | undefined;
      await this.releaseSourceTeamLock(d?.teamId, d?.lockToken);
    }
    // And SQL Server migrations.
    const mssql = (job as { name?: string }).name === MSSQL_JOB_NAME;
    if (mssql && mssqlJobNeverRan(job as { processedOn?: number })) {
      const d = job.data as { teamId?: string; lockToken?: string } | undefined;
      await this.releaseSourceTeamLock(d?.teamId, d?.lockToken);
    }
    // And PocketBase migrations.
    const pocketbase = (job as { name?: string }).name === POCKETBASE_JOB_NAME;
    if (pocketbase && pocketbaseJobNeverRan(job as { processedOn?: number })) {
      const d = job.data as { teamId?: string; lockToken?: string } | undefined;
      await this.releaseSourceTeamLock(d?.teamId, d?.lockToken);
    }
    // And Appwrite migrations.
    const appwrite = (job as { name?: string }).name === APPWRITE_JOB_NAME;
    if (appwrite && appwriteJobNeverRan(job as { processedOn?: number })) {
      const d = job.data as { teamId?: string; lockToken?: string } | undefined;
      await this.releaseSourceTeamLock(d?.teamId, d?.lockToken);
    }
    // And Couchbase migrations.
    const couchbase = (job as { name?: string }).name === COUCHBASE_JOB_NAME;
    if (couchbase && couchbaseJobNeverRan(job as { processedOn?: number })) {
      const d = job.data as { teamId?: string; lockToken?: string } | undefined;
      await this.releaseSourceTeamLock(d?.teamId, d?.lockToken);
    }
    await this.activity.append(projectId, {
      userId: job.data?.userId ?? null,
      kind: firestore
        ? ProjectActivityKind.FIRESTORE_MIGRATION_CANCELLED
        : postgres
          ? ProjectActivityKind.POSTGRES_MIGRATION_CANCELLED
          : mongodb
            ? ProjectActivityKind.MONGODB_MIGRATION_CANCELLED
            : mysql
              ? ProjectActivityKind.MYSQL_MIGRATION_CANCELLED
              : mssql
                ? ProjectActivityKind.MSSQL_MIGRATION_CANCELLED
                : pocketbase
                  ? ProjectActivityKind.POCKETBASE_MIGRATION_CANCELLED
                  : appwrite
                    ? ProjectActivityKind.APPWRITE_MIGRATION_CANCELLED
                    : couchbase
                      ? ProjectActivityKind.COUCHBASE_MIGRATION_CANCELLED
                      : ProjectActivityKind.SUPABASE_IMPORT_CANCELLED,
      title: firestore
        ? 'Firestore migration auto-cancelled'
        : postgres
          ? 'PostgreSQL migration auto-cancelled'
          : mongodb
            ? 'MongoDB migration auto-cancelled'
            : mysql
              ? 'MySQL migration auto-cancelled'
              : mssql
                ? 'SQL Server migration auto-cancelled'
                : pocketbase
                  ? 'PocketBase migration auto-cancelled'
                  : appwrite
                    ? 'Appwrite migration auto-cancelled'
                    : couchbase
                      ? 'Couchbase migration auto-cancelled'
                      : 'Supabase import auto-cancelled',
      detail: reason,
      metadata: {
        reason,
        autoCancelled: true,
        source: 'queue-recovery',
        jobId: String(job.id ?? ''),
        projectName: job.data?.projectName ?? null,
      },
    });
  }

  async onModuleInit() {
    await this.cleanStaleActiveJobs();
    this.startQueueHealthMonitor();
  }

  onModuleDestroy() {
    if (this.healthMonitorInterval) {
      clearInterval(this.healthMonitorInterval);
      this.healthMonitorInterval = null;
    }
  }

  /**
   * Jobs a dead process left "active" are failed and their owners told —
   * but only jobs active long enough to be orphans. A job a sibling replica
   * started a minute ago is not stale, and failing every active job on boot
   * would cancel a running import on every deploy once there is more than
   * one process. The first replica to boot does the sweep; the others skip.
   */
  private async cleanStaleActiveJobs() {
    await sweepStaleJobs(this.importQueue, {
      logger: this.logger,
      staleAfterMs: Number.parseInt(process.env.IMPORT_STALE_AFTER_MS ?? '', 10) || 30 * 60_000,
      notify: (job, reason) => this.notifyAutoCancelledJob(job, reason),
      claim: async () => (await this.bootTasks?.claim('import-stale-jobs')) ?? true,
      // A long job is not an orphan while its consumer still holds the lock: a pod booting must not fail what the
      // migration worker or a sibling replica is running. Once the lock has lapsed (the consumer died) it is swept.
      isLocked: (job: { id?: string | number }) => jobLockHeld(this.importQueue as any, job.id),
    });
  }

  private startQueueHealthMonitor() {
    this.healthMonitorInterval = setInterval(() => void this.checkQueueHealth(), 60_000);
  }

  /**
   * One pass of the queue health monitor. Progress lives on the job in Redis, so the pass judges a job the same
   * way whichever process runs it (api pod or migration worker): a job is failed only after it stopped advancing
   * for NO_PROGRESS_THRESHOLD_MS as seen by this process, or ran past the ceiling.
   */
  private async checkQueueHealth(): Promise<void> {
    try {
      await this.ensureImportQueueRunning(true);

      const [activeJobs, waitingCount] = await Promise.all([
        this.importQueue.getActive(),
        this.importQueue.getWaitingCount(),
      ]);

      if (waitingCount > 0 || activeJobs.length > 0) {
        this.logger.log(
          `Import queue health: active=${activeJobs.length}, waiting=${waitingCount}`,
        );
      }
      // Never holds up the stale checks below.
      if (waitingCount > 0) await this.warnWhenNoWorkerConsumes().catch(() => undefined);

      const now = Date.now();
      const liveIds = new Set(activeJobs.map((j) => String(j.id)));
      for (const id of this.jobProgressSeen.keys()) {
        if (!liveIds.has(id)) this.jobProgressSeen.delete(id);
      }

      for (const job of activeJobs) {
        const id = String(job.id);
        const processedOn = job.processedOn || job.timestamp || 0;

        // Progress is an object; stringify it so any advance — a new table, a
        // new batch of objects — counts as movement.
        const signature = JSON.stringify(job.progress ?? null);
        const seen = this.jobProgressSeen.get(id);
        if (!seen || seen.signature !== signature) {
          this.jobProgressSeen.set(id, { signature, at: now });
        }
        const stalledFor = now - (this.jobProgressSeen.get(id)?.at ?? now);
        const ranFor = processedOn ? now - processedOn : 0;

        const stalled = stalledFor > SupabaseImportService.NO_PROGRESS_THRESHOLD_MS;
        const overran = ranFor > SupabaseImportService.STALE_JOB_THRESHOLD_MS;
        if (!stalled && !overran) continue;

        const why = stalled
          ? `no progress for ${Math.round(stalledFor / 60_000)} min`
          : `exceeded the ${Math.round(SupabaseImportService.STALE_JOB_THRESHOLD_MS / 3_600_000)}h ceiling`;
        try {
          await job.moveToFailed(
            new Error(`Import job stopped making progress (${why})`),
            job.token || '0',
            true,
          );
          await this.notifyAutoCancelledJob(
            job,
            `Import was auto-cancelled because it ${why}. Anything already copied is kept; re-running the import resumes from a clean slate.`,
          );
          this.logger.warn(
            `Force-failed import job ${id}: ${why} (active for ${Math.round(ranFor / 60_000)} min)`,
          );
          this.jobProgressSeen.delete(id);
        } catch {
          // Job may have already completed or been handled
        }
      }
    } catch (err: any) {
      this.logger.warn(`Import queue health monitor error: ${err.message}`);
    }
  }

  /**
   * MIGRATION_WORKER=off: this process does not run imports, so a job left waiting means no worker took it. Says so
   * in the log (at most every 10 min) once the oldest waiting job has waited IMPORT_WORKER_WAIT_WARN_MS (10 min), so
   * a missing worker never leaves imports queued silently. The dashboard already shows such a job as "Queued,
   * waiting for a worker".
   */
  private async warnWhenNoWorkerConsumes(now = Date.now()): Promise<void> {
    if (migrationWorkerMode() !== 'off') return;
    const waitMs = Number.parseInt(process.env.IMPORT_WORKER_WAIT_WARN_MS ?? '', 10) || 10 * 60_000;
    if (now - this.lastNoWorkerWarnAt < 10 * 60_000) return;
    const [oldest] = await this.importQueue.getWaiting(0, 0);
    const waitedMs = oldest ? now - (oldest.timestamp ?? now) : 0;
    if (waitedMs < waitMs) return;
    let workers: number | null = null;
    try {
      workers = await this.importQueue.getWorkersCount();
    } catch {
      workers = null; // CLIENT LIST may be refused by a managed Redis
    }
    if (workers !== null && workers > 0) return; // consumed, just busy
    this.lastNoWorkerWarnAt = now;
    this.logger.warn(
      `Import queue: a job has waited ${Math.round(waitedMs / 60_000)} min and ` +
        (workers === 0 ? 'no worker is consuming the queue' : 'the queue\'s consumers cannot be listed') +
        '. This process has MIGRATION_WORKER=off; check the migration-worker Deployment.',
    );
  }

  isJobCancelled(jobId: string): boolean {
    return this.cancelFlags.isCancelled(jobId);
  }

  /**
   * While a job runs here, copy a cancel answered on another pod into the in-memory flag the processor polls.
   * Returns the stop function.
   */
  watchJobCancel(jobId: string): () => void {
    return this.cancelFlags.watch(jobId);
  }

  private async markJobCancelled(jobId: string): Promise<void> {
    await this.cancelFlags.mark(jobId);
  }

  private async ensureImportQueueRunning(force = false) {
    const now = Date.now();
    if (!force && now - this.lastQueueHealthCheckAt < 10_000) {
      return;
    }
    this.lastQueueHealthCheckAt = now;
    try {
      const paused = await this.importQueue.isPaused();
      if (paused) {
        this.logger.warn('Import queue was paused; resuming automatically');
        await this.importQueue.resume();
      }
    } catch (err: any) {
      this.logger.warn(`Import queue health check failed: ${err.message}`);
    }
  }

  /**
   * Enqueue a Supabase import job. Returns immediately with jobId + project.
   */
  async importProject(
    supabaseUrl: string,
    serviceRoleKey: string,
    projectName: string,
    teamId: string,
    userId: string,
    supabaseDatabasePassword?: string,
    existingProjectId?: string,
    mode: 'full' | 'sync' = 'full',
    repairKeys = false,
    tables?: string[],
    schemaObjects: SchemaObjectOptions = { includeIndexes: true, includeForeignKeys: true },
  ) {
    if (typeof supabaseUrl !== 'string') throw new BadRequestException('supabaseUrl must be a text');
    // Checked before anything is created, so a pick the import cannot honour never leaves a project behind.
    let selection: Set<string> | null;
    try {
      selection = parseTableSelection(tables);
    } catch (err: any) {
      throw new BadRequestException(err.message);
    }
    await this.assertPublicSourceUrl(supabaseUrl);
    const baseUrl = supabaseUrl.replace(/\/+$/, '');
    const headers = {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    };

    await this.validateConnection(baseUrl, headers);

    const finalName = projectName || await this.fetchProjectName(baseUrl, headers);

    let project: {
      id: string;
      name: string;
      slug: string;
      dbHost: string;
      dbPort: number;
      dbUser: string;
      dbPassword: string;
      dbName: string;
      keycloakRealm: string;
    };
    let preserveProjectOnCancel = false;

    // A sync only makes sense against something already imported: it compares
    // the two sides and fetches the difference, and there is no difference to
    // measure against a project that does not exist yet.
    if (mode === 'sync' && !existingProjectId) {
      throw new BadRequestException(
        coded('SOURCE_SYNC_NOT_IMPORTED', 'Syncing updates an existing project. Run a full import first.'),
      );
    }

    if (existingProjectId) {
      const existing = await this.projectsService.getProjectForSupabaseImport(
        existingProjectId,
        userId,
      );
      if (existing.teamId !== teamId) {
        throw new ForbiddenException(
          coded('IMPORT_PROJECT_OTHER_TEAM', 'Project does not belong to the selected team'),
        );
      }
      preserveProjectOnCancel = true;
      project = {
        id: existing.id,
        name: existing.name,
        slug: existing.slug,
        dbHost: existing.dbHost,
        dbPort: existing.dbPort,
        dbUser: existing.dbUser,
        dbPassword: existing.dbPassword,
        dbName: existing.dbName,
        keycloakRealm: existing.keycloakRealm,
      };
    } else {
      const created = await this.projectsService.create(
        { name: finalName, teamId },
        userId,
        'SUPABASE',
      );
      project = {
        id: created.id,
        name: created.name,
        slug: created.slug,
        dbHost: created.dbHost,
        dbPort: created.dbPort,
        dbUser: created.dbUser,
        dbPassword: created.dbPassword,
        dbName: created.dbName,
        keycloakRealm: created.keycloakRealm,
      };
    }

    const jobData: ImportJobData = {
      projectId: project.id,
      projectName: project.name,
      userId,
      baseUrl,
      // Sealed while the job waits in the queue; the worker opens it in memory and clears it afterwards.
      serviceRoleKey: encryptRequired(serviceRoleKey),
      supabaseDatabasePassword: supabaseDatabasePassword?.trim() ? encryptRequired(supabaseDatabasePassword.trim()) : undefined,
      dbHost: project.dbHost,
      dbPort: project.dbPort,
      dbUser: project.dbUser,
      // The new project's own password, sealed the same way (SEC-49).
      dbPassword: encryptRequired(project.dbPassword),
      dbName: project.dbName,
      keycloakRealm: project.keycloakRealm,
      preserveProjectOnCancel,
      mode,
      repairKeys: mode === 'sync' && repairKeys,
      // Absent means every table, as for clients that predate the pick.
      ...(selection ? { tables: [...selection] } : {}),
      // Only a direct connection copies the schema; without one these are moot (primary keys only).
      includeIndexes: schemaObjects.includeIndexes,
      includeForeignKeys: schemaObjects.includeForeignKeys,
    };

    // Managed Redis/BullMQ deployments may leave queues paused after restarts.
    // Self-heal queue state before enqueue.
    await this.ensureImportQueueRunning(true);

    const job = await this.importQueue.add('supabase-import', jobData, {
      attempts: 1,
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 7200 },
      // 45-minute hard timeout — prevents the job from hanging indefinitely
      // on slow production networks / Supabase rate limiting.
    });

    this.logger.log(`Import job ${job.id} enqueued for project "${finalName}"`);

    return {
      jobId: job.id,
      project: {
        id: project.id,
        name: project.name,
        slug: project.slug,
      },
      reimport: preserveProjectOnCancel,
    };
  }

  async fetchProjectName(
    baseUrl: string,
    headers: Record<string, string>,
  ): Promise<string> {
    // Try fetching project name from Supabase auth settings
    try {
      const { data } = await firstValueFrom(
        this.safeHttp.get(`${baseUrl}/auth/v1/settings`, {
          headers: { ...headers, Accept: 'application/json' },
          timeout: 10000,
        }),
      );
      // Some Supabase projects expose site_url or external_url with the project name
      const siteUrl: string = data?.SITE_URL || data?.site_url || '';
      if (siteUrl) {
        const host = new URL(siteUrl).hostname;
        if (host && host !== 'localhost' && !host.includes('supabase')) {
          return host.split('.')[0];
        }
      }
    } catch {
      // auth/v1/settings may not be accessible
    }

    // Try decoding the service role JWT to extract the 'ref' field
    try {
      const token = headers['Authorization']?.replace('Bearer ', '') || headers['apikey'];
      if (token) {
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString());
        // The payload is whatever the user pasted: only a well-formed ref is taken from it.
        if (isSupabaseProjectRef(payload.ref)) {
          return payload.ref;
        }
        // iss is like https://ref.supabase.co/auth/v1
        if (payload.iss) {
          const issHost = new URL(payload.iss).hostname;
          const ref = issHost.split('.')[0];
          if (ref && ref.length < 30) {
            return ref;
          }
        }
      }
    } catch {
      // JWT decode failed
    }

    // Fallback: extract ref from URL hostname
    try {
      const ref = new URL(baseUrl).hostname.split('.')[0];
      return ref || 'imported-project';
    } catch {
      return 'imported-project';
    }
  }

  async validateAndGetInfo(
    supabaseUrl: string,
    serviceRoleKey: string,
    databasePassword?: string,
    userId?: string,
  ): Promise<{
    valid: boolean;
    projectName: string;
    tableCount: number;
    /** Every table the import can copy, with what the source says about it. */
    tables: SourceTableInfo[];
    /** 'direct' when the list came from the source catalogue, 'api' when only the API answered. */
    catalog: 'direct' | 'api';
    /** Set when a database password was given and did not open a direct connection; never says why. */
    directError?: string;
  }> {
    if (typeof supabaseUrl !== 'string' || typeof serviceRoleKey !== 'string') {
      throw new BadRequestException('supabaseUrl and serviceRoleKey must be text');
    }
    const pwd = typeof databasePassword === 'string' ? databasePassword.trim() : '';
    // A password is only ever tried on the database the URL names, and only
    // when the key does not claim another project. Checked before anything
    // goes over the network, then counted against the user and their teams.
    let ref: string | null = null;
    if (pwd) {
      ref = SupabaseImportService.supabaseRefFromUrl(supabaseUrl);
      if (!ref) {
        throw new BadRequestException(
          coded('SOURCE_PASSWORD_NEEDS_PROJECT_URL', 'A database password can only be used with a project URL of the form https://<project-ref>.supabase.co'),
        );
      }
      const claim = SupabaseImportService.supabaseRefClaim(serviceRoleKey);
      if (claim !== undefined && claim !== ref) {
        throw new BadRequestException(coded('SOURCE_KEY_OTHER_PROJECT', 'The service role key belongs to a different project than the URL'));
      }
      await this.assertPasswordCheckBudget(userId);
    }
    try {
      await this.assertPublicSourceUrl(supabaseUrl);
    } catch {
      throw new BadRequestException(coded('SOURCE_URL_NOT_PUBLIC', 'The Supabase URL must be a public http(s) address'));
    }
    const baseUrl = supabaseUrl.replace(/\/+$/, '');
    const headers = {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    };

    await this.validateConnection(baseUrl, headers);
    const openApi = await this.fetchOpenApiSpec(baseUrl, headers);
    const tables = this.extractTablesFromOpenApi(openApi);

    // With the database password, the source's own catalogue lists the tables
    // with their row estimates, indexes and keys; the API description has
    // names and keys only. The password is used for this read and not kept.
    let listed = sourceTablesFromOpenApi(openApi, (d) => this.keys.isPrimaryKeyNote(d));
    let catalog: 'direct' | 'api' = 'api';
    let directError: string | undefined;
    if (pwd && ref) {
      // The reason stays in our log. The caller learns only that these
      // credentials did not connect, not whether the password was wrong,
      // the project unknown or the route down.
      const route = await this.openSupabaseSourceRoute(ref, pwd);
      if (!route.pool) {
        directError = SupabaseImportService.CREDENTIALS_DID_NOT_CONNECT;
      } else {
        try {
          const { rows } = await route.pool.query(SOURCE_CATALOG_SQL);
          listed = sourceTablesFromCatalogRows(rows);
          catalog = 'direct';
        } catch (err: any) {
          this.logger.warn(
            `Source catalogue read failed for "${ref}": ${SupabaseImportService.describeConnectionError(err, pwd)}`,
          );
          directError = SupabaseImportService.CREDENTIALS_DID_NOT_CONNECT;
        } finally {
          await route.pool.end().catch(() => undefined);
        }
      }
    }

    const genericTitles = ['standard public schema', 'postgrest api', 'public', 'postgres'];
    const openApiTitle = openApi?.info?.title?.trim();
    const isGenericTitle = !openApiTitle || genericTitles.includes(openApiTitle.toLowerCase());
    const projectName = isGenericTitle
      ? await this.fetchProjectName(baseUrl, headers)
      : openApiTitle;

    return {
      valid: true,
      projectName,
      tableCount: catalog === 'direct' ? listed.length : tables.length,
      tables: listed,
      catalog,
      ...(directError ? { directError } : {}),
    };
  }

  /**
   * The job's status for `userId`, or null when the job is unknown or not theirs: the user who
   * started it, or a member of its project's team. The project row is read whatever its status,
   * so a failed import whose project was removed still reports why to its team. A stranger gets
   * the same null as for an unknown id, so a guessed id is not confirmed.
   */
  async getJobStatus(jobId: string, userId: string) {
    await this.ensureImportQueueRunning();
    return readJobStatus(this.importQueue, jobId, userId, (data, uid) => this.mayReadJob(data as ImportJobData, uid));
  }

  /** Frees the team lock common to every source (job/team-lock.ts) when the caller still owns it. Best effort: the
   * TTL frees it anyway. */
  private async releaseSourceTeamLock(teamId: string | undefined, token: string | undefined): Promise<void> {
    const client = this.redis?.getClient() as unknown as RedisLike | undefined;
    if (!client || !teamId || !token) return;
    await client.eval(RELEASE_IF_OWNER, 1, migrationTeamLockKey(teamId), token).catch(() => undefined);
  }

  private async mayReadJob(data: ImportJobData | undefined, userId: string): Promise<boolean> {
    return mayReadMigrationJob(this.prisma, data, userId);
  }

  async cancelImport(jobId: string, userId: string) {
    const job = await this.importQueue.getJob(String(jobId));
    if (!job) throw new Error('Job not found');

    const projectId = (job.data as ImportJobData).projectId;

    // userId was accepted and never used. Cancelling runs forceDelete on the
    // job’s project, so any signed-in account that knew a job id could
    // permanently destroy another customer's project — database, realm and
    // row. findOne asserts team membership and throws NotFound otherwise,
    // which is also the right answer for a job that is not yours: it should
    // not confirm the id exists.
    const project = await this.projectsService.findOne(projectId, userId);

    // Membership alone is not enough: cancelling a new-project import deletes the project
    // outright (no trash). Only the person who started the import, or someone who may delete
    // the project (owner, creator, canDeleteProjects, the rule remove() applies), may cancel.
    const starter = (job.data as ImportJobData).userId;
    if (!(project as { canManage?: boolean }).canManage && !(starter && starter === userId)) {
      throw new ForbiddenException(coded('IMPORT_CANCEL_ROLE', 'Only the person who started this import, or someone who may delete the project, can cancel it'));
    }

    // Only an import still in progress can be cancelled. A finished one (completed or failed,
    // kept for an hour or two) is left alone: "cancel" must never delete a project whose
    // import already ran. Delete the project instead if it is not wanted.
    const stateBefore = await job.getState();
    if (stateBefore !== 'waiting' && stateBefore !== 'delayed' && stateBefore !== 'active') {
      throw new ConflictException(coded('IMPORT_ALREADY_FINISHED', 'This import has already finished, so there is nothing to cancel. Delete the project if you do not want it.'));
    }

    await this.markJobCancelled(String(jobId));
    this.logger.log(`Marked job ${jobId} as cancelled, waiting for processor to stop...`);
    const firestoreJob = job.name === FIRESTORE_JOB_NAME;
    if (firestoreJob) {
      // A Firestore run may be on another replica: it polls this flag as well as the in-memory one.
      await this.redis
        ?.getClient()
        .set(firestoreCancelKey(String(jobId)), '1', 'EX', FIRESTORE_CANCEL_TTL_S)
        .catch(() => undefined);
    }
    // A PostgreSQL, MongoDB, MySQL, SQL Server, PocketBase, Appwrite or Couchbase run reads only the shared flag set above (job/cancel-flags.ts), wherever it runs.
    const postgresJob = job.name === POSTGRES_JOB_NAME;
    const mongodbJob = job.name === MONGODB_JOB_NAME;
    const mysqlJob = job.name === MYSQL_JOB_NAME;
    const couchbaseJob = job.name === COUCHBASE_JOB_NAME;
    const mssqlJob = job.name === MSSQL_JOB_NAME;
    const pocketbaseJob = job.name === POCKETBASE_JOB_NAME;
    const appwriteJob = job.name === APPWRITE_JOB_NAME;

    // A waiting job is removed; an active one gets 3 s to notice the flag, then is failed.
    const stopped = await stopJob(job, 3000);
    if (firestoreJob && stopped === 'removed') {
      // A job removed before it ran never releases its team lock itself. One that was running may still be
      // stopping after it is failed; it releases its own lock once it has.
      const d = job.data as { teamId?: string; lockToken?: string };
      await releaseFirestoreTeamLock(this.redis?.getClient() as unknown as RedisLike, d.teamId, d.lockToken);
    }
    if (postgresJob && stopped === 'removed') {
      const d = job.data as { teamId?: string; lockToken?: string };
      await releasePostgresTeamLock(this.redis?.getClient() as unknown as RedisLike, d.teamId, d.lockToken);
    }
    if ((mongodbJob || mysqlJob || mssqlJob || pocketbaseJob || appwriteJob || couchbaseJob) && stopped === 'removed') {
      const d = job.data as { teamId?: string; lockToken?: string };
      await this.releaseSourceTeamLock(d.teamId, d.lockToken);
    }

    const data = job.data as ImportJobData;
    // The run may have finished during the grace period (the move to failed then does nothing):
    // a completed import keeps its project.
    const finishedAnyway =
      stopped === 'none' || (stopped === 'failed' && (await job.getState().catch(() => 'unknown')) === 'completed');
    if (finishedAnyway) {
      this.logger.warn(`Cancel of job ${jobId} arrived as it finished; project ${projectId} left intact`);
      return { message: 'The import finished before it could be cancelled; the project was kept' };
    }
    if (!data.preserveProjectOnCancel) {
      try {
        await this.projectsService.forceDelete(projectId);
        this.logger.log(`Cancelled import job ${jobId}, project ${projectId} deleted`);
      } catch (err: any) {
        // Not a warning: a half-removed project is left behind and someone has
        // to know it needs finishing.
        this.logger.error(
          `Cleanup after cancelling job ${jobId} did not finish for project ${projectId}: ${err.message}`,
          err.stack,
        );
      }
    } else {
      this.logger.log(
        `Cancelled re-import job ${jobId}; project ${projectId} left intact`,
      );
    }

    return { message: 'Import cancelled' };
  }

  // ── Public methods called by ImportProcessor ─────────────

  async runDatabaseImport(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
    progress: ImportProgress,
    onProgress?: (detail: string, percent: number, strategy?: string) => Promise<void>,
    options?: { tables?: string[]; includeIndexes?: boolean; includeForeignKeys?: boolean },
  ) {
    const selection = parseTableSelection(options?.tables);
    await this.importDatabase(baseUrl, headers, project, progress, onProgress, selection, schemaObjectOptions(options));
    // A pick names exactly what to copy; the migration history table is not part of it.
    if (!selection) {
      await this.importNonPublicSchemaTables(baseUrl, headers, project, progress, onProgress);
    }
  }

  async runAuthImport(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
    progress: ImportProgress,
    projectName: string,
    onProgress?: (detail: string, percent: number) => Promise<void>,
  ) {
    return this.importAuth(baseUrl, headers, project, progress, projectName, onProgress);
  }

  /**
   * Count what the destination database actually holds, table by table.
   *
   * Every other number in the report is what the importer believed it sent.
   * This one is read back from the target, so a batch that was rejected, or a
   * table that RLS quietly emptied, shows up as a hard mismatch instead of a
   * clean-looking success. Failure to verify is reported, never fatal — the data
   * is already in place by this point.
   */
  async verifyImport(project: any, progress: ImportProgress): Promise<void> {
    const pool = new Pool({
      host: project.dbHost || 'postgres',
      ssl: platformPgSsl(project.dbHost || 'postgres'),
      port: project.dbPort || 5432,
      database: project.dbName,
      user: project.dbUser,
      password: project.dbPassword,
      max: 2,
      statement_timeout: 120_000,
      connectionTimeoutMillis: 15_000,
    });

    try {
      const { rows: tables } = await pool.query<{ name: string }>(
        `select table_name as name
           from information_schema.tables
          where table_schema = 'public' and table_type = 'BASE TABLE'
          order by table_name`,
      );

      let rowsInTarget = 0;
      const emptyTables: string[] = [];
      const destinationCounts = new Map<string, number>();

      for (const { name } of tables) {
        // Identifier comes from the catalogue, but quote it anyway rather than
        // trusting that to stay true.
        const ident = `"public"."${name.replace(/"/g, '""')}"`;
        try {
          const { rows } = await pool.query<{ n: string }>(`select count(*) as n from ${ident}`);
          const n = Number(rows[0]?.n ?? 0);
          rowsInTarget += n;
          destinationCounts.set(name, n);
          if (n === 0) emptyTables.push(name);
        } catch (err: any) {
          progress.warnings.push(`Verification: could not count "${name}": ${err.message}`);
        }
      }

      // Which tables can be matched row by row later. One catalogue query for
      // all of them; a failure here leaves the key state unknown, not wrong.
      let keyedTables: Set<string> | null = null;
      try {
        keyedTables = await this.keys.listKeyedTables(pool);
      } catch (err: any) {
        this.logger.warn(`Could not read primary keys for verification: ${err.message}`);
      }
      this.reconcileTables(progress, destinationCounts, keyedTables);

      const matchesReported = rowsInTarget === progress.database.rows;
      progress.verification = {
        tablesInTarget: tables.length,
        rowsInTarget,
        emptyTables,
        matchesReported,
        checkedAt: new Date().toISOString(),
      };

      if (!matchesReported) {
        progress.warnings.push(
          `Verification: import reported ${progress.database.rows} rows, the database holds ${rowsInTarget}.`,
        );
      }
      if (emptyTables.length) {
        progress.warnings.push(
          `Verification: ${emptyTables.length} table(s) imported empty — ${emptyTables
            .slice(0, 10)
            .join(', ')}${emptyTables.length > 10 ? ', …' : ''}. If the source has rows there, the database password was likely missing and RLS blocked the read.`,
        );
      }

      this.logger.log(
        `Import verification for "${project.name}": ${tables.length} tables, ${rowsInTarget} rows in target (reported ${progress.database.rows})`,
      );
    } catch (err: any) {
      progress.warnings.push(`Verification could not run: ${err.message}`);
    } finally {
      await pool.end().catch(() => undefined);
    }

    await this.verifyStorage(project, progress);
  }

  /**
   * Settle the per-table report against what the destination holds.
   *
   * The copy loop recorded what the source reported and what it believed it
   * wrote; this adds what is actually there, names every table that differs,
   * and every table that has no key — the two facts a person needs before
   * trusting a migration or planning a sync. An estimated source count is
   * shown but never called a mismatch.
   */
  private reconcileTables(
    progress: ImportProgress,
    destinationCounts: Map<string, number>,
    keyedTables: Set<string> | null,
  ): void {
    reconcileTargetTables(progress, destinationCounts, keyedTables);
  }

  /**
   * Count the objects the destination actually holds.
   *
   * Separate from the database check on purpose: storage can fail on its own
   * (a quota stop, a rejected upload) while every table arrives intact, and the
   * copy loop's tally only records what it believed it sent.
   */
  private async verifyStorage(project: any, progress: ImportProgress): Promise<void> {
    try {
      const buckets = await this.storage.listBuckets(project.id);
      const objectsInTarget = buckets.reduce((n, b) => n + b.objectCount, 0);
      const expected = progress.storage.expectedObjects ?? progress.storage.objects;

      progress.verification = {
        tablesInTarget: progress.verification?.tablesInTarget ?? 0,
        rowsInTarget: progress.verification?.rowsInTarget ?? 0,
        emptyTables: progress.verification?.emptyTables ?? [],
        matchesReported: progress.verification?.matchesReported ?? false,
        checkedAt: progress.verification?.checkedAt ?? new Date().toISOString(),
        bucketsInTarget: buckets.length,
        objectsInTarget,
      };

      if (expected > objectsInTarget) {
        progress.warnings.push(
          `Verification: the source listed ${expected} storage object(s), the destination holds ${objectsInTarget}.`,
        );
      }

      this.logger.log(
        `Storage verification for project ${project.id}: ${buckets.length} bucket(s), ` +
          `${objectsInTarget} object(s) in target (source listed ${expected})`,
      );
    } catch (err: any) {
      progress.warnings.push(`Verification: storage could not be counted: ${err.message}`);
    }
  }

  /**
   * Put the source's primary keys on tables that were imported without one.
   *
   * The platform keeps neither the source URL nor its keys, so they are
   * re-entered, exactly as for a re-import. With a database password the key
   * comes from the source catalogue; without one, from the API's schema
   * description, which names the key for every published table. The DDL
   * itself is guarded in SupabaseImportKeysService: unique and non-null rows
   * only, short lock timeout, one transaction per table, a time budget.
   */
  async repairImportedPrimaryKeys(
    projectId: string,
    userId: string,
    dto: RepairImportKeysDto,
  ): Promise<PrimaryKeyRepairSummary> {
    const project = await this.projectsService.getProjectForSupabaseImport(projectId, userId);
    await this.assertPublicSourceUrl(dto.supabaseUrl);
    const baseUrl = dto.supabaseUrl.replace(/\/+$/, '');
    const headers = {
      apikey: dto.serviceRoleKey,
      Authorization: `Bearer ${dto.serviceRoleKey}`,
    };
    await this.validateConnection(baseUrl, headers);

    const sourceKeys = new Map<string, string[]>();
    let sourcePool: Pool | null = null;
    const pwd = dto.databasePassword?.trim();
    if (pwd) {
      const ref = this.resolveSupabaseProjectRef(baseUrl, dto.serviceRoleKey);
      if (ref) sourcePool = await this.openSupabaseSourcePool(ref, pwd);
    }
    try {
      if (sourcePool) {
        for (const [table, columns] of await this.keys.keysFromSourceCatalog(sourcePool)) {
          sourceKeys.set(table, columns);
        }
      }
      // The schema description covers what the catalogue could not — or all of
      // it, when there is no database connection.
      try {
        const openApi = await this.fetchOpenApiSpec(baseUrl, headers);
        for (const [table, columns] of this.keys.keysFromOpenApi(openApi)) {
          if (!sourceKeys.has(table)) sourceKeys.set(table, columns);
        }
      } catch (err: any) {
        if (!sourcePool) {
          throw new BadRequestException(coded('SOURCE_SCHEMA_UNREADABLE', `Could not read the source schema: ${err.message}`, { reason: err.message }));
        }
        this.logger.warn(`Schema description unavailable, using the catalogue alone: ${err.message}`);
      }
    } finally {
      if (sourcePool) await sourcePool.end().catch(() => undefined);
    }

    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      database: project.dbName,
      user: project.dbUser,
      password: project.dbPassword,
      max: 1,
      connectionTimeoutMillis: 15_000,
      statement_timeout: 120_000,
    });
    let summary: PrimaryKeyRepairSummary;
    try {
      await this.connectPoolWithRetry(pool, project.dbName, 2);
      const client = await pool.connect();
      try {
        summary = await this.keys.repairPrimaryKeys(client, sourceKeys, {
          dryRun: !!dto.dryRun,
          tables: dto.tables,
          budgetMs: 60_000,
        });
      } finally {
        client.release();
      }
    } finally {
      await pool.end().catch(() => undefined);
    }

    if (!dto.dryRun && summary.added > 0) {
      const added = summary.results.filter((r) => r.status === 'added');
      await this.recordRepairedKeys(project.id, added.map((r) => r.table));
      await this.activity.append(project.id, {
        userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: 'Primary keys added after import',
        detail: added
          .map((r) => `${r.table} (${r.columns.join(', ')})`)
          .join(', ')
          .slice(0, 2000),
        metadata: { added: summary.added, skipped: summary.skipped, failed: summary.failed },
      });
    }
    return summary;
  }

  /** Mark repaired tables in the stored import log so the dashboard agrees with the database. */
  private async recordRepairedKeys(projectId: string, tables: string[]): Promise<void> {
    try {
      const row = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: { supabaseImportLog: true },
      });
      const log = row?.supabaseImportLog;
      if (!log || typeof log !== 'object' || Array.isArray(log)) return;

      const mark = (list: unknown) =>
        Array.isArray(list)
          ? list.map((e: any) =>
              e && typeof e === 'object' && tables.includes(e.table) ? { ...e, primaryKey: 'added' } : e,
            )
          : list;
      const next: Record<string, unknown> = { ...(log as Record<string, unknown>) };
      if (Array.isArray(next.tables)) next.tables = mark(next.tables);
      const lastSync = next.lastSync;
      if (lastSync && typeof lastSync === 'object' && Array.isArray((lastSync as any).tables)) {
        next.lastSync = { ...(lastSync as Record<string, unknown>), tables: mark((lastSync as any).tables) };
      }
      await this.prisma.project.update({
        where: { id: projectId },
        data: { supabaseImportLog: next as Prisma.InputJsonValue },
      });
    } catch (err: any) {
      this.logger.warn(`Could not record repaired keys on the import log: ${err.message}`);
    }
  }

  /**
   * Fetch what the source has gained, and leave the rest alone.
   *
   * A full import rebuilds every table from nothing, which on a large project
   * costs hours — and by the time it finishes, a live source has moved on
   * again. Most of that work is spent re-copying rows that are already here.
   *
   * This compares the two sides and transfers only the difference. It leans on
   * the primary keys the schema copy now brings across: with a key, a row can
   * be recognised, so an insert that would duplicate is simply ignored and the
   * pass can be repeated as often as you like without changing the result.
   */
  async runSyncImport(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
    progress: ImportProgress,
    jobId = '',
    onProgress?: (detail: string, percent: number, strategy?: string) => Promise<void>,
    options?: { repairKeys?: boolean; tables?: string[] },
  ): Promise<void> {
    const selection = parseTableSelection(options?.tables);
    const pwd: string | undefined = project.supabaseDatabasePassword;
    const jwt = headers['Authorization']?.replace(/^Bearer\s+/i, '') || headers['apikey'];
    const ref = this.resolveSupabaseProjectRef(baseUrl, jwt || '');

    if (!pwd || !ref) {
      throw new BadRequestException(
        coded('SOURCE_SYNC_NEEDS_PASSWORD', 'Syncing needs the source database password: rows are matched by primary key over a direct connection, which the API key alone cannot open.'),
      );
    }

    const sourcePool = await this.openSupabaseSourcePool(ref, pwd);
    if (!sourcePool) {
      throw new BadRequestException(
        coded('SOURCE_DATABASE_UNREACHABLE', 'Could not reach the source database. Check the database password and that the project is running.'),
      );
    }

    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      connectionTimeoutMillis: 15_000,
      statement_timeout: 300_000,
    });

    try {
      await this.connectPoolWithRetry(pool, project.dbName);

      const ordered = await this.tablesInDependencyOrder(pool);
      // The selection holds the source's names; a table here may have the shortened one.
      const selected = selection && new Set([...selection].map((name) => localNameOf(name, [...selection], ordered) ?? name));
      const tables = selected ? ordered.filter((name) => selected.has(name)) : ordered;
      const entries = (progress.tables ??= []);
      const repaired = new Set<string>();

      // A table that arrived without its key cannot be compared. The source's
      // own catalogue knows the key, so it can be added here first — only when
      // asked, since building the index locks the table for a moment, and only
      // where the rows here are unique on it.
      if (options?.repairKeys) {
        if (onProgress) await onProgress('Adding missing primary keys...', 4, 'Direct SQL');
        try {
          const sourceKeys = await this.keys.keysFromSourceCatalog(sourcePool);
          // One connection for the whole repair: each key is added in a transaction with its own time limits.
          const client = await pool.connect();
          const summary = await this.keys
            .repairPrimaryKeys(client, sourceKeys, { budgetMs: 10 * 60_000 })
            .finally(() => client.release());
          for (const r of summary.results) {
            if (r.status === 'added') {
              repaired.add(r.table);
            } else if (r.status !== 'present' && r.status !== 'no_source_key') {
              progress.warnings.push(
                `Table "${r.table}": primary key not added — ${this.keys.describe(r)}.`,
              );
            }
          }
          if (summary.added > 0) {
            this.logger.log(`Sync: added a primary key to ${summary.added} table(s)`);
          }
        } catch (err: any) {
          progress.warnings.push(`Primary keys could not be repaired: ${err.message}`);
        }
      }

      let examined = 0;
      let changed = 0;
      const refused: string[] = [];

      const record = (name: string, patch: Partial<TableReconciliation>): TableReconciliation => {
        let entry = entries.find((e) => e.table === name);
        if (!entry) {
          entry = {
            table: name,
            sourceRows: null,
            importedRows: 0,
            destinationRows: null,
            rowCountMismatch: false,
            sourceCountMethod: 'unavailable',
            primaryKey: repaired.has(name) ? 'added' : 'unknown',
          };
          entries.push(entry);
        }
        Object.assign(entry, patch);
        return entry;
      };

      const level = async (name: string): Promise<void> => {
        // A large table takes longer than the queue's no-progress window: report while it is being copied.
        let lastReport = Date.now();
        const working = async (rows: number) => {
          if (!onProgress || Date.now() - lastReport < 5_000) return;
          lastReport = Date.now();
          await onProgress(
            `Comparing "${name}" (${examined}/${tables.length}), ${rows} row(s) copied`,
            5 + Math.round((examined / Math.max(tables.length, 1)) * 70),
            'Direct SQL',
          );
        };
        const { copied, sourceRows, destinationRows, skippedRows } = await this.syncTable(sourcePool, pool, name, working);
        if (skippedRows) {
          progress.warnings.push(
            `Table "${name}": ${skippedRows} row(s) larger than ${formatLimit(sourceMaxRowBytes())} were not copied.`,
          );
        }
        if (copied > 0) {
          changed++;
          progress.database.rows += copied;
          this.logger.log(`Sync: "${name}" gained ${copied} row(s)`);
        }
        const entry = record(name, {
          sourceRows,
          destinationRows: destinationRows + copied,
          sourceCountMethod: 'direct',
        });
        entry.importedRows += copied;
      };

      for (const name of tables) {
        if (this.isJobCancelled(jobId)) return;
        examined++;

        if (onProgress) {
          await onProgress(
            `Comparing "${name}" (${examined}/${tables.length})`,
            5 + Math.round((examined / Math.max(tables.length, 1)) * 70),
            'Direct SQL',
          );
        }

        try {
          await level(name);
        } catch (err: any) {
          this.logger.warn(`Sync: "${name}" refused on the first pass: ${err.message}`);
          refused.push(name);
        }
      }

      // A table refused on the first pass usually named a row that had not
      // arrived yet: a cycle broken in tablesInDependencyOrder, or a parent
      // that was itself refused. With everything else in place, offer those
      // tables once more. The insert ignores rows already here, so this costs
      // nothing when the first pass was right after all.
      for (const name of refused) {
        if (this.isJobCancelled(jobId)) return;
        try {
          await level(name);
        } catch (err: any) {
          this.logger.warn(`Sync: "${name}" could not be compared: ${err.message}`);
          progress.warnings.push(`Table "${name}" could not be synced: ${err.message}`);
          record(name, { note: String(err.message ?? err) });
        }
      }

      progress.database.tables = changed;
      this.logger.log(
        `Sync compared ${examined} table(s); ${changed} needed rows, ${progress.database.rows} copied`,
      );
    } finally {
      await pool.end().catch(() => undefined);
      await sourcePool.end().catch(() => undefined);
    }
  }

  /**
   * Public tables, parents before children.
   *
   * The insert that brings a table level keeps whatever foreign keys the schema
   * copy carried across, so a child row cannot land before the row it points
   * at. Alphabetical order put activity_logs ahead of users and every new log
   * line was refused for naming a user that was not there yet. Each table is
   * placed after everything it references. Tables in a reference cycle cannot
   * be ordered and go last, alphabetically; a table pointing at itself is not
   * a dependency for this purpose.
   */
  private async tablesInDependencyOrder(pool: Pool): Promise<string[]> {
    const { rows: tables } = await pool.query<{ name: string }>(
      `select table_name as name from information_schema.tables
        where table_schema = 'public' and table_type = 'BASE TABLE'
        order by table_name`,
    );
    const { rows: edges } = await pool.query<{ child: string; parent: string }>(
      `select c.relname as child, p.relname as parent
         from pg_constraint k
         join pg_class c on c.oid = k.conrelid
         join pg_class p on p.oid = k.confrelid
         join pg_namespace n on n.oid = c.relnamespace
        where k.contype = 'f' and n.nspname = 'public'
          and c.relname <> p.relname`,
    );

    const names = tables.map((t) => t.name);
    const parentsOf = new Map<string, Set<string>>(names.map((n) => [n, new Set<string>()]));
    for (const { child, parent } of edges) {
      if (parentsOf.has(child) && parentsOf.has(parent)) {
        parentsOf.get(child)!.add(parent);
      }
    }

    const childrenOf = new Map<string, number>(names.map((n) => [n, 0]));
    for (const { child, parent } of edges) {
      if (parentsOf.has(child) && parentsOf.has(parent)) {
        childrenOf.set(parent, (childrenOf.get(parent) ?? 0) + 1);
      }
    }

    const ordered: string[] = [];
    const placed = new Set<string>();
    let remaining = names;
    while (remaining.length) {
      let ready = remaining.filter((n) =>
        [...parentsOf.get(n)!].every((p) => placed.has(p)),
      );
      if (ready.length === 0) {
        // Every remaining table waits on another remaining table: a cycle,
        // users -> vouchers -> users being the usual shape. Left alone, one
        // such cycle at the root stalls everything downstream of it. Break it
        // at the table that unblocks the most others; the few rows in it that
        // point into the cycle are caught by the caller's second pass.
        const [first] = [...remaining].sort(
          (a, b) =>
            (childrenOf.get(b) ?? 0) - (childrenOf.get(a) ?? 0) || a.localeCompare(b),
        );
        ready = [first];
      }
      for (const n of ready) {
        ordered.push(n);
        placed.add(n);
      }
      remaining = remaining.filter((n) => !placed.has(n));
    }
    return ordered;
  }

  /**
   * Bring one table level with the source.
   *
   * A row is missing when its primary key is not here, and nothing else decides it: not the row counts (the source
   * may have lost as many rows as it gained, or the app here added its own) and not a timestamp (a row skipped or
   * interrupted earlier is older than the newest one here). One fingerprint of the keys on each side settles a
   * table that is already level. Otherwise the source's keys are read page by page, the destination says which of
   * them it lacks, and only those rows are read.
   *
   * Every value travels as its text form, both ways: the driver would hand back a Date without microseconds, a
   * jsonb array it later writes as a Postgres array, or a number without its last digits.
   */
  private async syncTable(
    sourcePool: Pool,
    pool: Pool,
    table: string,
    working?: (copied: number) => Promise<void>,
  ): Promise<{ copied: number; sourceRows: number; destinationRows: number; skippedRows?: number }> {
    const quote = quoteName;
    const ident = `"public".${quote(table)}`;
    // An earlier import may have shortened the names here.
    const listTables = `select relname as name from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')`;
    const [{ rows: srcTables }, { rows: dstTables }] = await Promise.all([
      sourcePool.query<{ name: string }>(listTables),
      pool.query<{ name: string }>(listTables),
    ]);
    const sourceTable = sourceNameOf(table, srcTables.map((r) => r.name), dstTables.map((r) => r.name));
    if (sourceTable === undefined) throw new Error('the source has no table of this name');
    const srcIdent = `"public".${quote(sourceTable)}`;

    const { rows: keyCols } = await pool.query<{ name: string; type: string }>(
      `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type
         from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = $1::regclass and i.indisprimary
        order by array_position(i.indkey::int2[], a.attnum)`,
      [ident],
    );
    const keys = keyCols.map((k) => quote(k.name));

    const [{ rows: cols }, { rows: srcCols }] = await Promise.all([
      pool.query<{ name: string; generated: boolean }>(
        `select attname as name, attgenerated <> '' as generated from pg_attribute
          where attrelid = $1::regclass and attnum > 0 and not attisdropped order by attnum`,
        [ident],
      ),
      sourcePool.query<{ name: string }>(
        `select attname as name from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped`,
        [srcIdent],
      ),
    ]);
    const here = cols.map((c) => c.name);
    const there = srcCols.map((c) => c.name);
    const sourceOf = new Map(here.map((n) => [n, sourceNameOf(n, there, here)]));
    const lost = keyCols.filter((k) => sourceOf.get(k.name) === undefined);
    if (lost.length) throw new Error(`the source has no column ${lost.map((k) => quote(k.name)).join(', ')}, which is part of the key here`);
    const srcKeys = keyCols.map((k) => quote(sourceOf.get(k.name)!));

    const countRows = (from: string) => `select count(*) as n from ${from}`;
    const [{ rows: srcCount }, { rows: dstCount }] = await Promise.all([
      sourcePool.query<{ n: string }>(countRows(srcIdent)),
      pool.query<{ n: string }>(countRows(ident)),
    ]);
    const source = Number(srcCount[0]?.n ?? 0);
    const destination = Number(dstCount[0]?.n ?? 0);
    const level = { copied: 0, sourceRows: source, destinationRows: destination };
    if (source === 0) return level;
    if (keyCols.length === 0) {
      if (source <= destination) return level;
      throw new Error(
        `no primary key, so new rows cannot be told from existing ones (source has ${source - destination} more). ` +
          `Enable "Add missing primary keys" on the sync, or run the repair from the import log`,
      );
    }
    if (source === destination && (await this.sameKeys(sourcePool, pool, [srcIdent, srcKeys], [ident, keys]))) {
      await this.advanceSequences(pool, ident);
      return level;
    }

    // Generated columns are computed here; a column only one side has cannot be copied.
    const names = cols.filter((c) => !c.generated && sourceOf.get(c.name) !== undefined).map((c) => c.name);
    const columns = names.map(quote);
    const srcColumns = names.map((n) => quote(sourceOf.get(n)!));

    const keyList = keys.join(', ');
    const srcKeyList = srcKeys.join(', ');
    const keyAlias = keys.map((_, i) => `_sync_key_${i}`);
    const typed = keyCols.map((k, i) => `_wanted.v${i}::${k.type}`);
    const wanted = `unnest(${keys.map((_, i) => `$${i + 1}::text[]`).join(', ')})`;
    const wantedCols = keys.map((_, i) => `v${i}`).join(', ');
    const sameRow = keys.map((k, i) => `_here.${k} = ${typed[i]}`).join(' and ');
    const missingHere =
      `select _wanted.i::int as i from ${wanted} with ordinality as _wanted(${wantedCols}, i)
        where not exists (select 1 from ${ident} _here where ${sameRow})
        order by _wanted.i`;
    const keySelect = srcKeys.map((k, i) => `${k}::text as ${keyAlias[i]}`).join(', ');
    const keyParams = keyCols.map((k, i) => `$${i + 1}::${k.type}`).join(', ');
    const firstKeys = `select ${keySelect} from ${srcIdent} order by ${srcKeyList} limit ${SYNC_KEY_PAGE}`;
    const nextKeys = `select ${keySelect} from ${srcIdent} where (${srcKeyList}) > (${keyParams}) order by ${srcKeyList} limit ${SYNC_KEY_PAGE}`;

    // One statement binds at most 65,535 values.
    const rowsPerInsert = Math.max(1, Math.floor(65_535 / columns.length));
    let copied = 0;
    let skippedRows = 0;
    let after: string[] | null = null;

    while (true) {
      const found: { rows: Record<string, string>[] } = await sourcePool.query(after ? nextKeys : firstKeys, after ?? []);
      const page = found.rows;
      if (page.length === 0) break;
      const { rows: missing } = await pool.query<{ i: number }>(
        missingHere,
        keyAlias.map((a) => page.map((r) => r[a])),
      );

      for (let from = 0; from < missing.length; from += SYNC_ROW_PAGE) {
        const batch = missing.slice(from, from + SYNC_ROW_PAGE).map((m) => page[m.i - 1]);
        // Measured before it is read (SEC-65): a row above the cap stays at the source, a large page is read in batches.
        const read = await this.readMeasuredPage(sourcePool, {
          from: srcIdent,
          select: srcColumns.map((c, i) => `${c}::text as ${columns[i]}`).join(', '),
          width: rowWidthSql(srcColumns),
          where: `where (${srcKeyList}) in (select ${typed.join(', ')} from ${wanted} as _wanted(${wantedCols}))`,
          params: keyAlias.map((a) => batch.map((r) => r[a])),
          orderBy: srcKeyList,
          limit: batch.length,
          offset: 0,
        });
        skippedRows += read.skipped + read.missing;

        for (let at = 0; at < read.rows.length; at += rowsPerInsert) {
          const rows = read.rows.slice(at, at + rowsPerInsert);
          const values = rows
            .map((_, r) => `(${columns.map((__, c) => `$${r * columns.length + c + 1}`).join(', ')})`)
            .join(', ');
          // OVERRIDING SYSTEM VALUE keeps the source's ids in GENERATED ALWAYS AS IDENTITY columns.
          const result = await pool.query(
            `insert into ${ident} (${columns.join(', ')}) overriding system value values ${values}
             on conflict (${keyList}) do nothing`,
            rows.flatMap((row: any) => names.map((n) => row[n] ?? null)),
          );
          copied += result.rowCount ?? 0;
        }
        await working?.(copied);
      }

      await working?.(copied);
      if (page.length < SYNC_KEY_PAGE) break;
      const last = page[page.length - 1];
      after = keyAlias.map((a) => last[a]);
    }

    await this.advanceSequences(pool, ident);
    return { ...level, copied, ...(skippedRows ? { skippedRows } : {}) };
  }

  /** Whether both sides hold the same primary keys. False when it cannot be told: the keys are then compared one by one. */
  private async sameKeys(sourcePool: Pool, pool: Pool, source: [string, string[]], here: [string, string[]]): Promise<boolean> {
    const sql = ([ident, keys]: [string, string[]]) =>
      `select sum(hashtextextended(jsonb_build_array(${keys.map((k) => `${k}::text`).join(', ')})::text, 0)::numeric)::text as h from ${ident}`;
    try {
      const [{ rows: a }, { rows: b }] = await Promise.all([sourcePool.query(sql(source)), pool.query(sql(here))]);
      return a[0]?.h != null && a[0].h === b[0]?.h;
    } catch (err: any) {
      this.logger.warn(`Sync: keys of ${here[0]} not fingerprinted (${err?.message ?? err}); comparing them one by one`);
      return false;
    }
  }

  /**
   * Move the counters behind a table's id columns past its largest id, or the app's next insert would take an id a
   * copied row already has. Never back: the app here may have moved on. Best effort, the rows are in place.
   */
  private async advanceSequences(pool: Pool, ident: string): Promise<void> {
    try {
      const { rows } = await pool.query<{ seq: string; col: string }>(
        `select quote_ident(n.nspname) || '.' || quote_ident(c.relname) as seq, quote_ident(a.attname) as col
           from pg_depend d
           join pg_class c on c.oid = d.objid and c.relkind = 'S'
           join pg_sequence s on s.seqrelid = c.oid and s.seqincrement > 0
           join pg_namespace n on n.oid = c.relnamespace
           join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
          where d.classid = 'pg_class'::regclass and d.refclassid = 'pg_class'::regclass
            and d.refobjid = $1::regclass and d.deptype in ('a', 'i')`,
        [ident],
      );
      for (const { seq, col } of rows) {
        await pool.query(
          `select setval($1::regclass, m.top, true)
             from (select max(${col})::bigint as top from ${ident}) m, ${seq} s
            where m.top > s.last_value or (m.top = s.last_value and not s.is_called)`,
          [seq],
        );
      }
    } catch (err: any) {
      this.logger.warn(`Sync: id counters of ${ident} not advanced: ${err?.message ?? err}`);
    }
  }

  /**
   * One page of a source table, measured before it is read: every row's width as read (the text length of each
   * value) is asked for first; rows above MIGRATION_SOURCE_MAX_ROW_BYTES stay at the source, and a page whose rows
   * together pass it is read by row in batches under it. Measuring and reading share one read-only snapshot on one
   * connection. `measured` is the page's row count, `skipped` the rows above the cap, `missing` measured rows a
   * batched read did not return.
   */
  private async readMeasuredPage(
    sourcePool: Pool,
    q: { from: string; select: string; width: string; where?: string; params?: unknown[]; orderBy: string; limit: number; offset: number },
  ): Promise<{ rows: any[]; measured: number; skipped: number; missing: number }> {
    const where = q.where ?? '';
    const params = q.params ?? [];
    const window = `ORDER BY ${q.orderBy} LIMIT ${Math.floor(q.limit)} OFFSET ${Math.floor(q.offset)}`;
    const client = await sourcePool.connect();
    let open = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      open = true;
      const { rows: widths } = await client.query<{ t: string; w: string }>(
        `SELECT ${SOURCE_ROW_KEY} AS t, (${q.width}) AS w FROM ${q.from} ${where} ${window}`,
        params,
      );
      const plan = planPageReads(widths, sourceMaxRowBytes());
      let rows: any[] = [];
      let missing = 0;
      if (plan.whole) {
        rows = (await client.query(`SELECT ${q.select} FROM ${q.from} ${where} ${window}`, params)).rows;
      } else {
        for (const batch of plan.batches) {
          const res = await client.query(
            `SELECT ${q.select} FROM ${q.from} WHERE ${SOURCE_ROW_BATCH} ORDER BY ${q.orderBy}`,
            [batch],
          );
          missing += Math.max(0, batch.length - res.rows.length);
          rows.push(...res.rows);
        }
      }
      await client.query('COMMIT');
      open = false;
      return { rows, measured: Math.max(widths.length, rows.length), skipped: plan.skipped.length, missing };
    } finally {
      if (open) await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  /**
   * Copy only the objects the destination does not already hold.
   *
   * Re-uploading tens of gigabytes to discover that almost all of it was
   * already there is the slowest part of a repeat import, and the listings on
   * both sides answer the question directly.
   */
  async runStorageSync(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
    progress: ImportProgress,
    jobId = '',
    onProgress?: (detail: string, percent: number) => Promise<void>,
  ): Promise<void> {
    let buckets: SupabaseBucket[] = [];
    try {
      const { data } = await firstValueFrom(
        this.safeHttp.get(`${baseUrl}/storage/v1/bucket`, { headers, timeout: 60000 }),
      );
      buckets = data || [];
    } catch (err: any) {
      throw new Error(`Failed to fetch storage buckets: ${err.message}`);
    }

    const sourceCatalog = await this.loadSourceStorageCatalog(baseUrl, headers, project);
    const budget = await this.storageBudget(project);

    for (let b = 0; b < buckets.length; b++) {
      if (this.isJobCancelled(jobId)) return;

      const bucket = buckets[b];
      const logicalBucketName = (bucket.name || bucket.id || '').trim();
      if (!logicalBucketName) continue;

      try {
        await this.storage.createBucket(project.id, undefined, logicalBucketName, bucket.public);
        progress.storage.buckets++;
      } catch (err: any) {
        // Already there from the first import is the normal case here. A bucket of another name is not this one.
        if (err instanceof BucketNameInUseException || err instanceof BadRequestException) {
          progress.warnings.push(`Bucket "${logicalBucketName}" was not synced: ${err.message}`);
          continue;
        }
      }

      const supabaseBucketId = bucket.id || bucket.name;
      let objects: SupabaseStorageObject[];
      try {
        objects = await this.listSupabaseObjects(baseUrl, headers, supabaseBucketId);
      } catch (err: any) {
        // One unreadable bucket does not cost the others their files.
        this.logger.warn(`Sync: could not list "${logicalBucketName}" at the source: ${err.message}`);
        progress.warnings.push(`Bucket "${logicalBucketName}" could not be compared: ${err.message}`);
        continue;
      }

      const here = new Set<string>();
      try {
        const existing = await this.storage.listObjects(project.id, undefined, logicalBucketName, '', true);
        for (const obj of existing as Array<{ name: string }>) here.add(obj.name);
      } catch (err: any) {
        this.logger.warn(`Sync: could not list "${logicalBucketName}" locally: ${err.message}`);
      }

      const missing = objects.filter((o) => !here.has(o.name));
      progress.storage.expectedObjects = (progress.storage.expectedObjects ?? 0) + objects.length;

      let done = 0;
      let lastReport = 0;
      // Copying can take longer than the queue's no-progress window, so it reports as it goes.
      const report = async () => {
        if (!onProgress || Date.now() - lastReport < 5_000) return;
        lastReport = Date.now();
        const share = missing.length ? done / missing.length : 1;
        await onProgress(
          `"${logicalBucketName}": ${done} of ${missing.length} missing file(s) copied, ${objects.length} in all (bucket ${b + 1}/${buckets.length})`,
          78 + Math.round(((b + share) / Math.max(buckets.length, 1)) * 17),
        );
      };
      await report();

      const queue = [...missing];
      let storageFull: string | null = null;
      const copyNext = async () => {
        for (let obj = queue.shift(); obj; obj = queue.shift()) {
          if (this.isJobCancelled(jobId) || storageFull) return;
          try {
            await this.copySourceObject(
              baseUrl, headers, project, supabaseBucketId, logicalBucketName, obj, budget,
              ownerMetaFor(sourceCatalog?.objects.get(`${supabaseBucketId}/${obj.name}`)),
            );
            progress.storage.objects++;
          } catch (err: any) {
            this.logger.warn(`Sync: "${logicalBucketName}/${obj.name}" failed: ${err.message}`);
            // The plan's storage is full: every remaining file would fail the same way, so say it once.
            if (isStorageLimit(err)) storageFull ??= String(err.message);
            else progress.warnings.push(this.objectFailure(logicalBucketName, obj.name, err));
          }
          done++;
          await report();
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(SupabaseImportService.STORAGE_CONCURRENCY, missing.length) }, copyNext),
      );
      if (storageFull) {
        progress.warnings.push(`Bucket "${logicalBucketName}": not every missing file was copied: ${storageFull}`);
      }
    }

    if (!this.isJobCancelled(jobId)) {
      await this.applySourceStorageCatalog(project, sourceCatalog, progress);
    }
  }

  async runStorageImport(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
    progress: ImportProgress,
    jobId = "",
    onProgress?: (detail: string, percent: number) => Promise<void>,
  ) {
    const result = await this.importStorage(baseUrl, headers, project, progress, jobId, onProgress);

    // An import can land tens of gigabytes at once. Refresh the team's figure
    // now rather than leaving the dashboard — and the quota check — reading a
    // pre-import total until the next scheduled pass.
    const owner = await this.prisma.project.findUnique({
      where: { id: project.id },
      select: { teamId: true },
    });
    if (owner) await this.storage.recalculateStorageUsage(owner.teamId);

    return result;
  }

  // ── Private: Connection ─────────────────────────────────

  /** Reject anon key early — PostgREST will list OpenAPI but table rows return 403 on RLS-heavy projects. */
  private assertServiceRoleKey(serviceRoleKey: string) {
    const key = serviceRoleKey?.trim();
    if (!key) return;

    // Newer projects issue non-JWT keys. The publishable one carries the same
    // reach as anon, so name it rather than letting it through to import
    // nothing from every protected table.
    if (key.startsWith('sb_publishable_')) {
      throw new BadRequestException(
        coded('SOURCE_KEY_IS_PUBLIC', 'This is the publishable (public) API key. Use a secret key (sb_secret_…), or the legacy service_role key, from Supabase → Settings → API.'),
      );
    }
    if (key.startsWith('sb_secret_')) return;

    try {
      const parts = key.split('.');
      if (parts.length < 2) return;
      const json = Buffer.from(parts[1], 'base64').toString('utf8');
      const payload = JSON.parse(json) as { role?: string; ref?: string };
      if (payload.role === 'anon') {
        // Say what actually arrived. Both keys start with "eyJ" and are masked
        // in the form, so "wrong key" alone leaves no way to tell whether the
        // paste was wrong, the project was wrong, or a browser password
        // manager refilled the field.
        throw new BadRequestException(
          coded(
            'SOURCE_ANON_KEY',
            `The key received has role "anon"` +
              (payload.ref ? ` and belongs to Supabase project "${payload.ref}"` : '') +
              ` (ends "…${key.slice(-6)}"). The public key cannot read RLS-protected tables. ` +
              'Copy the service_role secret from Supabase → Settings → API, and re-check the field with the eye icon — ' +
              'both keys start with "eyJ", and a saved browser password can replace what you pasted.',
            { project: payload.ref || 'unknown', ending: key.slice(-6) },
          ),
        );
      }
      if (payload.role && payload.role !== 'service_role') {
        this.logger.warn(
          `API key JWT role is "${payload.role}"; use service_role for reliable table reads.`,
        );
      }
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
    }
  }

  private async validateConnection(
    baseUrl: string,
    headers: Record<string, string>,
  ) {
    const bearer = headers['Authorization']?.replace(/^Bearer\s+/i, '').trim();
    const apikey = headers['apikey']?.trim();
    this.assertServiceRoleKey(bearer || apikey || '');

    try {
      await firstValueFrom(
        this.safeHttp.get(`${baseUrl}/rest/v1/`, {
          headers: { ...headers, Accept: 'application/json' },
          timeout: 60000,
        }),
      );
    } catch (err: any) {
      const status = err.response?.status;
      if (status === 401 || status === 403) {
        throw new BadRequestException(
          coded('SOURCE_CREDENTIALS_INVALID', 'Invalid Supabase credentials. Make sure you are using the service_role key.'),
        );
      }
      throw new BadRequestException(
        status
          ? coded('SOURCE_STATUS', `Cannot connect to the Supabase project (${status})`, { httpStatus: status })
          : coded('SOURCE_NO_ANSWER', 'Cannot connect to the Supabase project (no answer)'),
      );
    }
  }

  // ── OpenAPI Spec ────────────────────────────────────────

  private async fetchOpenApiSpec(
    baseUrl: string,
    headers: Record<string, string>,
  ): Promise<any> {
    const { data } = await firstValueFrom(
      this.safeHttp.get(`${baseUrl}/rest/v1/`, {
        headers: { ...headers, Accept: 'application/openapi+json' },
        timeout: 30000,
      }),
    );
    return data;
  }

  private extractTablesFromOpenApi(openApi: any): SupabaseTable[] {
    const paths = openApi?.paths || {};
    const tables: SupabaseTable[] = [];
    const views: string[] = [];

    for (const path of Object.keys(paths)) {
      const tableName = path.replace(/^\//, '');
      if (!tableName || tableName.startsWith('rpc/')) continue;

      const methods = paths[path] || {};
      const hasPost = !!methods.post;

      if (hasPost) {
        tables.push({ table_name: tableName, table_schema: 'public' });
      } else {
        views.push(tableName);
      }
    }

    if (views.length > 0) {
      this.logger.log(
        `Skipping ${views.length} views/materialized views: ${views.slice(0, 10).join(', ')}${views.length > 10 ? '...' : ''}`,
      );
    }

    return tables;
  }

  private extractColumnsFromOpenApi(
    openApi: any,
    tableName: string,
  ): SupabaseColumn[] {
    const definitions = openApi?.definitions || {};
    const tableSchema = definitions[tableName];

    if (!tableSchema?.properties) {
      throw new Error(`No schema found for table "${tableName}"`);
    }

    const requiredCols: string[] = tableSchema.required || [];
    const columns: SupabaseColumn[] = [];

    for (const [colName, colSpec] of Object.entries<any>(
      tableSchema.properties,
    )) {
      columns.push({
        column_name: colName,
        data_type: this.openApiTypeToPg(colSpec),
        is_nullable: requiredCols.includes(colName) ? 'NO' : 'YES',
        column_default: colSpec.default ?? null,
        character_maximum_length: colSpec.maxLength ?? null,
        udt_name: colSpec.format || colSpec.type || 'text',
        is_primary_key: this.keys.isPrimaryKeyNote(colSpec.description),
      });
    }

    return columns;
  }

  // ── Database Import ───────────────────────────────────

  /** The ref a `https://<ref>.supabase.co` URL names (a well-formed ref only), or null for any other host. */
  static supabaseRefFromUrl(url: string): string | null {
    try {
      const host = new URL(url).hostname.toLowerCase();
      const m = host.match(/^([^.]+)\.supabase\.co$/);
      return m && isSupabaseProjectRef(m[1]) ? m[1] : null;
    } catch {
      return null;
    }
  }

  /**
   * The `ref` claim of a JWT-shaped key, or undefined when the key is not a
   * JWT or carries no claim. Read only to compare with the URL: the claim is
   * whatever the caller wrote, nothing has verified it.
   */
  static supabaseRefClaim(key: string): unknown {
    try {
      const parts = String(key).split('.');
      if (parts.length < 2) return undefined;
      const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
      return payload && typeof payload === 'object' ? payload.ref : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Project ref for db.<ref>.supabase.co, taken only from a `<ref>.supabase.co`
   * URL. The key's own claim used to fill in for other hosts, which let anyone
   * point the URL at a server of their own, name somebody else's project in a
   * forged key and have us try passwords against it. The URL is what
   * `validateConnection` proved the key against, so only the URL may name the
   * database; a key whose claim names another project yields no ref at all.
   */
  private resolveSupabaseProjectRef(
    baseUrl: string,
    serviceRoleKey: string,
  ): string | null {
    const ref = SupabaseImportService.supabaseRefFromUrl(baseUrl);
    if (!ref) return null;
    const claim = SupabaseImportService.supabaseRefClaim(serviceRoleKey);
    if (claim !== undefined && claim !== ref) return null;
    return ref;
  }

  /** Password-bearing validate calls allowed per window, per user and per team. */
  static readonly PASSWORD_CHECK_WINDOW_S = 600;
  static readonly PASSWORD_CHECK_USER_MAX = 5;
  static readonly PASSWORD_CHECK_TEAM_MAX = 10;
  /** All a validate call says about a database password that did not open a connection. */
  static readonly CREDENTIALS_DID_NOT_CONNECT = 'could not connect with these credentials';
  static readonly PASSWORD_CHECK_LIMITED =
    'Too many database password checks. Try again in 10 minutes (at most 5 per user and 10 per team every 10 minutes).';

  /**
   * Count one password-bearing validate call against the user and every team
   * they belong to, and refuse it past the limit. Each call tries the password
   * on the provider's database, and a run of failures there can get our
   * outbound address banned, which would break every customer's import.
   * Without Redis the check fails closed.
   */
  private async assertPasswordCheckBudget(userId: string | undefined): Promise<void> {
    if (!userId) {
      throw new ForbiddenException(coded('SOURCE_PASSWORD_CHECK_MEMBER_ONLY', 'A database password can only be checked by a signed-in user'));
    }
    const window = String(SupabaseImportService.PASSWORD_CHECK_WINDOW_S);
    const count = async (key: string): Promise<number> => {
      try {
        if (!this.redis) throw new Error('no redis');
        return Number(await this.redis.getClient().eval(COUNT_HIT, 1, key, window));
      } catch {
        throw new ServiceUnavailableException(
          coded('SOURCE_PASSWORD_CHECK_UNAVAILABLE', 'The database password cannot be checked right now. Try again shortly.'),
        );
      }
    };
    const limited = () =>
      new HttpException(coded('SOURCE_PASSWORD_CHECK_LIMITED', SupabaseImportService.PASSWORD_CHECK_LIMITED), HttpStatus.TOO_MANY_REQUESTS);

    if ((await count(`rl:supabase-pw-check:user:${userId}`)) > SupabaseImportService.PASSWORD_CHECK_USER_MAX) {
      throw limited();
    }
    const teams = await this.prisma.teamMember.findMany({
      where: { userId },
      select: { teamId: true },
    });
    for (const { teamId } of teams) {
      if ((await count(`rl:supabase-pw-check:team:${teamId}`)) > SupabaseImportService.PASSWORD_CHECK_TEAM_MAX) {
        throw limited();
      }
    }
  }

  /**
   * Regions the Supabase connection pooler is published in. Two hostname
   * generations are live (`aws-0-` and `aws-1-`), and a project answers on
   * exactly one of them.
   */
  private static readonly SUPABASE_POOLER_REGIONS = [
    'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2',
    'eu-central-1', 'eu-central-2', 'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-north-1',
    'ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2',
    'sa-east-1', 'ca-central-1',
  ] as const;

  /**
   * Open a read connection to the source Supabase database.
   *
   * `db.<ref>.supabase.co` resolves to IPv6 only. A host without IPv6 egress
   * gets ENETUNREACH, the import falls back to PostgREST, and every
   * RLS-protected table then copies as zero rows — a silent, total loss of the
   * rows that matter most. The pooler answers over IPv4, so it is tried next.
   *
   * The pooler hostname carries the region, which nothing in the project URL or
   * the JWT reveals, so the candidates are probed and the one that authenticates
   * wins. Probing is parallel and short-lived; a wrong region rejects the tenant
   * immediately.
   */
  private async openSupabaseSourcePool(ref: string, password: string): Promise<Pool | null> {
    return (await this.openSupabaseSourceRoute(ref, password)).pool;
  }

  /** How the source's certificate is checked: the system roots plus the provider's own root CA. */
  private static readonly SOURCE_TLS: SourceTls = { ca: [SUPABASE_ROOT_CA_2021] };

  private dialer?: SafeDialer;

  /** The only way the source database is reached (stage 0 of the migration-sources plan). */
  private get sourceDialer(): SafeDialer {
    return (this.dialer ??= new SafeDialer({ warn: (m) => this.logger.warn(m) }));
  }

  /**
   * Pool options for the source database. Every connection resolves the name, checks every address it answers
   * with, connects to the checked address and verifies the certificate against the name. MIGRATION_SAFE_DIAL=off
   * is the kill switch back to the earlier route (name dialled as given, certificate not checked).
   */
  private sourcePoolConfig(params: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
    max: number;
    connectionTimeoutMillis: number;
    statement_timeout: number;
  }): PoolConfig {
    // A client-side limit per query as well as the server's statement_timeout: the time a result takes to arrive
    // counts too (SEC-65).
    const bounded = { ...params, query_timeout: sourceQueryTimeoutMs() };
    if (!safeDialEnabled()) {
      return { ...bounded, ssl: { rejectUnauthorized: false } };
    }
    return this.sourceDialer.pgPoolConfig(bounded, SupabaseImportService.SOURCE_TLS);
  }

  /**
   * Like `openSupabaseSourcePool`, but when no route opens it also says why,
   * in words the person at the panel can act on. A wrong password and a host
   * without a route to Supabase used to produce the same silent fallback; the
   * first is theirs to fix, the second is ours.
   */
  private async openSupabaseSourceRoute(ref: string, password: string): Promise<SourceRoute> {
    const direct = new Pool(
      this.sourcePoolConfig({
        host: `db.${ref}.supabase.co`,
        port: 5432,
        user: 'postgres',
        password,
        database: 'postgres',
        max: 3,
        connectionTimeoutMillis: 20_000,
        statement_timeout: 120_000,
      }),
    );

    let directReason = '';
    try {
      // A rejected password is not retried: the answer will not change, and
      // repeated failures can get our address banned by the provider.
      await this.connectPoolWithRetry(direct, `supabase-direct-${ref}`, 2, isPasswordRejected);
      this.sourceConnByRef.set(ref, { host: `db.${ref}.supabase.co`, user: 'postgres' });
      this.logger.log(
        `Direct Postgres copy enabled (db.${ref}.supabase.co) — bypasses PostgREST row-level grants`,
      );
      return { pool: direct, failure: null };
    } catch (err: any) {
      await direct.end().catch(() => undefined);
      directReason = SupabaseImportService.describeConnectionError(err, password);
      if (isPasswordRejected(err)) {
        const failure = SupabaseImportService.summariseRouteFailure(directReason, new Map(), 0);
        this.logger.warn(
          `Direct Postgres connection to "${ref}" rejected the password; the pooler is not tried`,
        );
        return { pool: null, failure };
      }
      this.logger.warn(
        `Direct Postgres connection failed (${directReason}); trying the IPv4 connection pooler`,
      );
    }

    const candidates: string[] = [];
    for (const region of SupabaseImportService.SUPABASE_POOLER_REGIONS) {
      candidates.push(`aws-1-${region}.pooler.supabase.com`);
      candidates.push(`aws-0-${region}.pooler.supabase.com`);
    }

    // Each candidate either opens or reports why not. The reasons are kept per
    // class rather than per host: a wrong password is rejected by the one
    // region that knows the tenant, while the other thirty-three say the
    // tenant does not exist, and only the former is worth telling anyone.
    const probe = async (host: string): Promise<{ pool: Pool | null; reason: string }> => {
      const pool = new Pool(
        this.sourcePoolConfig({
          host,
          port: 5432, // session mode; transaction mode (6543) drops prepared statements
          user: `postgres.${ref}`,
          password,
          database: 'postgres',
          max: 3,
          connectionTimeoutMillis: 8_000,
          statement_timeout: 120_000,
        }),
      );
      try {
        const client = await pool.connect();
        client.release();
        return { pool, reason: '' };
      } catch (err: any) {
        await pool.end().catch(() => undefined);
        return { pool: null, reason: SupabaseImportService.describeConnectionError(err, password) };
      }
    };

    // The round ends at the first definitive answer: a region that opens, or
    // one that rejects the password. Nothing is tried after that; probes still
    // in flight are closed as they come back.
    const won: { pool: Pool | null; host: string } = { pool: null, host: '' };
    const poolerReasons = new Map<string, number>();
    await new Promise<void>((resolve) => {
      let pending = candidates.length;
      let settled = pending === 0;
      if (settled) resolve();
      const settle = async ({ pool, reason }: { pool: Pool | null; reason: string }, host: string) => {
        pending--;
        if (settled) {
          if (pool) await pool.end().catch(() => undefined);
          return;
        }
        if (pool) {
          won.pool = pool;
          won.host = host;
        } else {
          poolerReasons.set(reason, (poolerReasons.get(reason) ?? 0) + 1);
        }
        if (pool || reason.startsWith('28P01') || pending === 0) {
          settled = true;
          resolve();
        }
      };
      for (const host of candidates) {
        void probe(host)
          .catch((err) => ({ pool: null, reason: SupabaseImportService.describeConnectionError(err, password) }))
          .then((result) => settle(result, host));
      }
    });
    const winner = won.pool;
    const winnerHost = won.host;

    if (winner) {
      this.sourceConnByRef.set(ref, { host: winnerHost, user: `postgres.${ref}` });
      this.logger.log(
        `Direct Postgres copy enabled via pooler (${winnerHost}, user postgres.${ref}) — bypasses PostgREST row-level grants`,
      );
      return { pool: winner, failure: null };
    }

    const failure = SupabaseImportService.summariseRouteFailure(
      directReason,
      poolerReasons,
      candidates.length,
    );
    this.logger.warn(
      `No reachable Postgres route to Supabase project "${ref}" (${failure.summary}); falling back to PostgREST for data`,
    );
    return { pool: null, failure };
  }

  /**
   * The panel line for a schema that had to be reconstructed. The reason is
   * trimmed so the whole line stays under 500 characters: the panel shows it
   * in one row, and a pg_dump log is not something to read there anyway.
   */
  static schemaNotCopiedWarning(reason: string): string {
    const head = 'The source schema could not be copied (';
    const tail =
      '), so tables were rebuilt from column types alone — without indexes, keys, defaults, triggers or row-level security.';
    const room = 500 - head.length - tail.length;
    const why = reason.replace(/\s+/g, ' ').trim();
    return `${head}${why.length > room ? `${why.slice(0, room - 1)}…` : why}${tail}`;
  }

  /** The panel line for an import that had to fall back to PostgREST. */
  static unreachableSourceWarning(failure: SourceRouteFailure | null): string {
    const why = failure ? ` (${failure.summary})` : '';
    const line = `Could not reach the source database directly${why}. Tables protected by RLS may have imported empty; passwords were not carried.`;
    return failure?.passwordRejected
      ? `${line} The database password was rejected — check Supabase → Settings → Database.`
      : line;
  }

  /**
   * One line for a failed connection attempt: the driver's code when it has
   * one, else the message, never the password. Postgres and the OS phrase the
   * same failure a dozen ways; the code is what people search for.
   */
  static describeConnectionError(err: any, password: string): string {
    const scrub = (text: string) =>
      (password ? text.split(password).join('***') : text).replace(/\s+/g, ' ').trim();
    const message = scrub(String(err?.message ?? err ?? 'unknown error'));
    const code = typeof err?.code === 'string' ? err.code : '';
    if (code === '28P01') return '28P01 password authentication failed';
    if (/tenant or user not found/i.test(message)) return 'tenant or user not found';
    // Supavisor and the OS both put the useful part first; the rest is noise.
    const short = message.length > 120 ? `${message.slice(0, 119)}…` : message;
    if (code && code !== 'XX000') return `${code} ${short}`;
    return short;
  }

  /**
   * Condense the direct attempt and the pooler probes into one explanation.
   * A password rejection anywhere outranks the crowd: every wrong-region
   * probe says "tenant not found" whether or not the password was right, so
   * the majority verdict would hide the one finding that matters.
   */
  static summariseRouteFailure(
    directReason: string,
    poolerReasons: Map<string, number>,
    candidates: number,
  ): SourceRouteFailure {
    const rejected = [...poolerReasons.keys()].find((r) => r.startsWith('28P01'));
    let top: string | undefined = rejected;
    let topCount = rejected ? (poolerReasons.get(rejected) ?? 0) : 0;
    if (!top) {
      for (const [reason, count] of poolerReasons) {
        if (count > topCount) {
          top = reason;
          topCount = count;
        }
      }
    }
    const passwordRejected =
      Boolean(rejected) || directReason.startsWith('28P01');
    const pooler = top
      ? `${top}, ${topCount} of ${candidates} candidates`
      : candidates === 0
        ? 'not tried'
        : `no answer, ${candidates} candidates`;
    const summary = `direct: ${directReason || 'not attempted'}; pooler: ${pooler}`;
    return { summary, passwordRejected };
  }

  /**
   * Copy the source's real schema, not an approximation of it.
   *
   * Tables used to be rebuilt from the PostgREST schema description, which
   * knows column names and types and nothing else. Everything that makes a
   * database usable was therefore dropped on the floor: primary keys, indexes,
   * foreign keys, defaults and sequences, checks, triggers, functions, row
   * level security, and views — which arrived as static tables holding a
   * snapshot of their own output. The rows were all there and the project was
   * still unusable: upserts have no conflict target, inserts into a serial
   * column have no sequence, and a query that was instant against an index
   * becomes a sequential scan over millions of rows.
   *
   * `pg_dump` already knows how to describe a database exactly. It runs here
   * as a child process when the installed client is at least the source's
   * version; otherwise (or when that fails) inside a throwaway container
   * matching the source's major version, which needs a Docker host.
   *
   * Returns the SQL, or the reason none could be produced — the import then
   * falls back to the reconstructed tables rather than failing outright, and
   * the reason reaches the panel, since the API host's log is the only other
   * place it would ever appear.
   */
  private async dumpSourceSchema(
    ref: string,
    password: string,
    majorVersion: number,
    excludeTables: readonly string[] = [],
  ): Promise<{ sql: string | null; reason?: string }> {
    // In this process first (MIGRATION_PGDUMP_CHILD): the cluster has no Docker socket, so the container route
    // below can only fail there. The container route stays for hosts that have Docker and for a source newer
    // than the pg_dump installed here.
    let childReason: string | undefined;
    const conn = this.sourceConnByRef.get(ref);
    if (conn && pgDumpChildEnabled()) {
      const child = await this.dumpSourceSchemaInProcess(conn, password, majorVersion, excludeTables);
      if (child.sql) return { sql: sanitizeSchemaDump(child.sql) };
      childReason = child.reason ?? 'pg_dump produced nothing';
      this.logger.warn(`Schema dump in this process did not run (${childReason}); trying the Docker route`);
    }
    const docker = await this.dumpSourceSchemaInContainer(ref, password, majorVersion, excludeTables);
    if (docker.sql || !childReason) return docker;
    return { sql: null, reason: `${childReason}; then ${docker.reason ?? 'the Docker route produced nothing'}` };
  }

  /**
   * The source's `public` tables outside a pick, as "public.name", for the dump to leave out. Only names the
   * strict table pattern accepts are listed; any other table still arrives in the dump and is dropped statement
   * by statement in applySourceSchema. On a failed read nothing is excluded, for the same reason.
   */
  private async unselectedSourceTables(sourcePool: Pool, selection: Set<string>): Promise<string[]> {
    try {
      const { rows } = await sourcePool.query<{ table_name: string }>(
        `select table_name from information_schema.tables
          where table_schema = $1 and table_type = 'BASE TABLE'`,
        [SUPPORTED_SOURCE_SCHEMA],
      );
      return rows
        .map((r) => `${SUPPORTED_SOURCE_SCHEMA}.${r.table_name}`)
        .filter((ref) => TABLE_REF_PATTERN.test(ref) && !selection.has(ref.slice(SUPPORTED_SOURCE_SCHEMA.length + 1)));
    } catch (err: any) {
      this.logger.warn(`Could not list the source tables to narrow the schema dump: ${err.message}`);
      return [];
    }
  }

  /** `pg_dump` as a child process, pinned to the checked address, TLS verified (see pg-dump-child.ts). */
  private async dumpSourceSchemaInProcess(
    conn: { host: string; user: string },
    password: string,
    majorVersion: number,
    excludeTables: readonly string[] = [],
  ): Promise<{ sql: string | null; reason?: string }> {
    let target;
    try {
      target = await this.sourceDialer.check(conn.host, 5432);
    } catch (err: any) {
      return { sql: null, reason: `the source address was refused: ${err.message}` };
    }
    // A source newer than the default pg_dump is read with the installed client of its version (the image has 16
    // and 17); any other source runs the default exactly as before.
    const newer = await newerPgDumpFor(majorVersion);
    return dumpSchemaWithChild(
      { ...target, user: conn.user, database: 'postgres' },
      {
        password,
        sourceMajor: majorVersion,
        excludeTables,
        // With the kill switch on, the dump follows the earlier route's TLS: encrypted, not verified.
        tls: safeDialEnabled() ? SupabaseImportService.SOURCE_TLS : { trustCertificate: true },
        ...(newer ? { bin: newer.bin, clientMajor: async () => newer.major } : {}),
      },
    );
  }

  /**
   * `pg_dump` refuses to run against a newer server than itself, so this route
   * runs it inside a throwaway container matching the source's major version,
   * writing to the volume this process can read. Needs the Docker Engine API.
   */
  private async dumpSourceSchemaInContainer(
    ref: string,
    password: string,
    majorVersion: number,
    excludeTables: readonly string[] = [],
  ): Promise<{ sql: string | null; reason?: string }> {
    const runId = randomUUID().slice(0, 8);
    const fileName = `schema-${runId}.sql`;
    const hostPath = join(SupabaseImportService.SCHEMA_SCRATCH_ROOT, fileName);
    const caPath = join(SupabaseImportService.SCHEMA_SCRATCH_ROOT, `roots-${runId}.pem`);
    let caWritten = false;
    const image = `postgres:${majorVersion}-alpine`;
    const docker = new Docker(dockerodeOptions(dockerConnectionFromEnv()));
    let container: Docker.Container | null = null;
    // Which step was underway when something threw, so the reason names it.
    let step = `pulling ${image}`;
    const scrub = (text: string) =>
      (password ? text.split(password).join('***') : text).replace(/\s+/g, ' ').trim();

    try {
      await new Promise<void>((resolve, reject) => {
        docker.pull(image, (err: any, stream: any) => {
          if (err) return reject(err);
          docker.modem.followProgress(stream, (e: any) => (e ? reject(e) : resolve()));
        });
      });

      // Reuse whichever route actually connected — the direct endpoint when the
      // host has IPv6, the pooler otherwise. They take different usernames.
      const conn = this.sourceConnByRef.get(ref);
      if (!conn) return { sql: null, reason: 'no direct route to the source was recorded' };

      let url: string;
      if (safeDialEnabled()) {
        // Pinned like every other connection to the source: the address is checked again here, the container
        // connects to it (hostaddr) and verifies the certificate against the name, with the roots written next
        // to the dump on the shared volume.
        step = 'checking the source address';
        const target = await this.sourceDialer.check(conn.host, 5432);
        step = 'writing the trusted roots to the scratch volume';
        await writeFile(caPath, [...rootCertificates, ...(SupabaseImportService.SOURCE_TLS.ca ?? [])].join('\n'), {
          mode: 0o644,
        });
        caWritten = true;
        url = pgDumpConnInfo(
          { ...target, user: conn.user, database: 'postgres' },
          { sslmode: 'verify-full', sslrootcert: caPath },
        );
      } else {
        url = `postgresql://${encodeURIComponent(conn.user)}@${conn.host}:5432/postgres?sslmode=require`;
      }

      step = 'starting the pg_dump container';
      container = await docker.createContainer({
        Image: image,
        // The password travels in the environment rather than the URL so it
        // stays out of the container's command line.
        Env: [`PGPASSWORD=${password}`],
        Cmd: [
          'sh',
          '-c',
          // The table exclusions arrive as positional parameters ("$@"), never spliced into the script.
          `pg_dump "$0" --schema-only --schema=public --no-owner --no-privileges --no-comments -f ${hostPath} "$@"`,
          url,
          ...excludeTableArgs(excludeTables),
        ],
        HostConfig: {
          Binds: [
            `${SupabaseImportService.SCHEMA_SCRATCH_VOLUME}:${SupabaseImportService.SCHEMA_SCRATCH_ROOT}`,
          ],
        },
      } as Docker.ContainerCreateOptions);

      await container.start();
      step = 'waiting for pg_dump';
      const { StatusCode } = await container.wait();

      if (StatusCode !== 0) {
        const why = await container
          .logs({ stdout: true, stderr: true, tail: 20 })
          .then((b) => b.toString().replace(/[^\x20-\x7e\n]/g, '').trim())
          .catch(() => '');
        this.logger.warn(`Schema dump exited ${StatusCode}: ${scrub(why)}`);
        const tail = scrub(why).slice(0, 300);
        return {
          sql: null,
          reason: `pg_dump exited ${StatusCode}${tail ? `: ${tail}` : ''}`,
        };
      }

      step = `reading ${fileName} from the scratch volume`;
      // The dump is taken by a client matching the source, which can be newer than
      // this cluster: strip the psql meta-commands and settings it does not know.
      const sql = sanitizeSchemaDump(await readFile(hostPath, 'utf8'));
      await unlink(hostPath).catch(() => undefined);
      return { sql };
    } catch (err: any) {
      this.logger.warn(`Schema dump failed while ${step}: ${scrub(String(err?.message ?? err))}`);
      return { sql: null, reason: `${step} failed: ${scrub(String(err?.message ?? err))}` };
    } finally {
      if (container) await container.remove({ force: true }).catch(() => undefined);
      if (caWritten) await unlink(caPath).catch(() => undefined);
    }
  }

  /**
   * Give the dumped schema the ground it expects to land on.
   *
   * A managed provider's `public` schema is not self-contained: its policies
   * call `auth.uid()`, its foreign keys point at `auth.users`, its defaults call
   * functions in an `extensions` schema, and its columns use types from
   * extensions installed there. Applying the dump without any of that produced
   * five hundred failures from one missing schema alone, each one taking a
   * policy, a key or a whole table with it.
   *
   * The stubs are deliberately minimal — enough for the schema to be valid and
   * for the objects to attach. basefyio authenticates through its own identity
   * provider, so `auth.uid()` reports whoever the current request is, which is
   * nobody unless the application sets it.
   */
  private async prepareDestinationForSchema(client: any): Promise<void> {
    const attempt = async (sql: string) => client.query(sql).catch(() => undefined);

    // Roles the policies name.
    for (const role of ['anon', 'authenticated', 'service_role', 'authenticator', 'supabase_admin']) {
      await attempt(
        `do $$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role "${role}" nologin; end if; end $$;`,
      );
    }

    for (const schema of ['extensions', 'auth', 'vault', 'graphql_public']) {
      await attempt(`create schema if not exists "${schema}"`);
    }

    // Types used by columns must exist before the tables that use them. Anything
    // this cluster does not ship is skipped; the objects that need it are then
    // reported as rejected rather than silently missed.
    await attempt('create extension if not exists vector with schema public');
    await attempt('create extension if not exists postgis with schema public');
    for (const ext of ['pgcrypto', 'uuid-ossp', 'moddatetime', 'pg_stat_statements', 'pg_trgm', 'btree_gin', 'btree_gist', 'citext', 'unaccent']) {
      await attempt(`create extension if not exists "${ext}" with schema extensions`);
    }
    await attempt(LOCK_STATEMENT_STATS_SQL);

    // Foreign keys reference this table, so it has to exist before them. It is
    // filled from the source further on, keeping those keys truthful.
    // Views and functions in the copied schema read these columns by name, so
    // the stub carries the provider's shape rather than just its key.
    await attempt(`
      create table if not exists auth.users (
        id uuid primary key,
        email text,
        phone text,
        role text,
        aud text,
        created_at timestamptz default now(),
        updated_at timestamptz,
        last_sign_in_at timestamptz,
        email_confirmed_at timestamptz,
        phone_confirmed_at timestamptz,
        confirmed_at timestamptz,
        banned_until timestamptz,
        deleted_at timestamptz,
        is_sso_user boolean default false,
        is_anonymous boolean default false,
        raw_user_meta_data jsonb default '{}'::jsonb,
        raw_app_meta_data jsonb default '{}'::jsonb
      )
    `);

    await attempt(`
      create or replace function auth.uid() returns uuid language sql stable as
      $fn$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$
    `);
    await attempt(`
      create or replace function auth.role() returns text language sql stable as
      $fn$ select nullif(current_setting('request.jwt.claim.role', true), '') $fn$
    `);
    await attempt(`
      create or replace function auth.email() returns text language sql stable as
      $fn$ select nullif(current_setting('request.jwt.claim.email', true), '') $fn$
    `);
    await attempt(`
      create or replace function auth.jwt() returns jsonb language sql stable as
      $fn$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $fn$
    `);
  }

  /**
   * Apply a dumped schema to the destination, one statement at a time.
   *
   * Statement by statement rather than as one script because a dump from a
   * managed provider always carries a few things this cluster cannot accept —
   * an extension it does not have, a role that exists only there. Failing the
   * whole schema over one of those would lose the other several thousand
   * objects, so each failure is counted and reported and the rest goes in.
   */
  private async applySourceSchema(
    pool: Pool,
    sql: string,
    progress: ImportProgress,
    selection: Set<string> | null = null,
    schemaObjects: SchemaObjectOptions = { includeIndexes: true, includeForeignKeys: true },
  ): Promise<{ applied: number; failed: number; skipped: number; deferred: string[]; failures: string[] }> {
    return applySchemaDump(pool, sql, progress, {
      logger: this.logger,
      prepare: (client) => this.prepareDestinationForSchema(client),
      // A key into auth.users can never hold for a user created after the import:
      // the project's users live in its identity service, not in a table. Left out.
      leaveOut: {
        test: referencesAuthUsers,
        warning: (n) =>
          `${n} foreign key(s) to auth.users were left out: this project's users live in its identity service, not in a table, so such a key would refuse every user created after the import.`,
      },
      // With a pick, only the picked tables' statements (and those of no single table) run; then the
      // indexes and foreign keys the person chose not to carry are left out. Foreign keys are held back
      // until after the data from what survives here, so a key left out never comes back later.
      filter: (statements) => {
        const picked = filterSchemaStatements(statements, selection);
        const dropped = picked.droppedForeignKeys;
        if (dropped.length > 0 && schemaObjects.includeForeignKeys) {
          const pairs = dropped.slice(0, 10).map((k) => `${k.from} → ${k.to}`);
          progress.warnings.push(
            `${dropped.length} foreign key(s) were left out because the table they reference was not selected: ${pairs.join(', ')}${dropped.length > 10 ? ', …' : ''}`,
          );
        }
        const chosen = filterSchemaObjects(picked.kept, schemaObjects);
        // A key cut by the pick would have been left out by the choice anyway: counted with it.
        const foreignKeys = chosen.skippedForeignKeys + (schemaObjects.includeForeignKeys ? 0 : dropped.length);
        if (chosen.skippedIndexes > 0) {
          recordNotMigrated(progress, { kind: 'index', count: chosen.skippedIndexes, reason: NOT_COPIED_BY_CHOICE });
        }
        if (foreignKeys > 0) {
          recordNotMigrated(progress, { kind: 'foreign key', count: foreignKeys, reason: NOT_COPIED_BY_CHOICE });
        }
        return chosen.kept;
      },
    });
  }

  /**
   * Put back what the load could not run with: the foreign keys and triggers.
   *
   * A key that the copied rows genuinely violate will refuse to attach. That is
   * worth reporting rather than forcing, since it means the two databases
   * disagree about the data.
   */
  private async applyDeferredSchema(
    pool: Pool,
    statements: string[],
    progress: ImportProgress,
  ): Promise<void> {
    return applyDeferredTargetSchema(pool, statements, progress, this.logger);
  }

  /**
   * Leave the database ready to be written to.
   *
   * A sequence restored from a dump carries the source's starting point, not
   * its current position, so the first insert would collide with an existing
   * row. Materialized views arrive defined but empty. Neither is data loss, but
   * both look like one the first time the application runs.
   */
  private async finalizeSchema(pool: Pool, progress: ImportProgress): Promise<void> {
    return finalizeTargetSchema(pool, progress, this.logger);
  }

  /**
   * Split a dump into statements.
   *
   * A plain split on ";" would cut through function bodies, which are the one
   * place a dump legitimately contains semicolons inside a literal, so
   * dollar-quoted blocks are tracked and passed over whole.
   */
  private splitSqlStatements(sql: string): string[] {
    return splitDumpStatements(sql);
  }

  private async connectPoolWithRetry(
    pool: Pool,
    label: string,
    maxRetries = 5,
    isFinal: (err: unknown) => boolean = () => false,
  ): Promise<void> {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        this.logger.log(`DB pool "${label}" connect attempt ${attempt}/${maxRetries}...`);
        const connectPromise = pool.connect();
        let timer: NodeJS.Timeout | undefined;
        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Connection to "${label}" timed out after 20s`)), 20_000);
        });
        const client = await Promise.race([connectPromise, timeoutPromise]).finally(() => clearTimeout(timer));
        client.release();
        this.logger.log(`DB pool "${label}" connected (attempt ${attempt})`);
        return;
      } catch (err: any) {
        this.logger.warn(
          `DB pool "${label}" connect attempt ${attempt}/${maxRetries} failed: ${err.message}`,
        );
        if (attempt === maxRetries || isFinal(err)) throw err;
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
  }

  private async importDatabase(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
    progress: ImportProgress,
    onProgress?: (detail: string, percent: number, strategy?: string) => Promise<void>,
    selection: Set<string> | null = null,
    schemaObjects: SchemaObjectOptions = { includeIndexes: true, includeForeignKeys: true },
  ) {
    this.logger.log(`Fetching OpenAPI spec from ${baseUrl}...`);
    if (onProgress) {
      await onProgress('Fetching database schema from Supabase...', 5);
    }
    const openApi = await this.fetchOpenApiSpec(baseUrl, headers);
    let tables = this.extractTablesFromOpenApi(openApi);

    this.logger.log(`Found ${tables.length} tables to import`);

    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      // The copy holds two destination connections at most (a batch and its row-by-row
      // retry). The cluster is shared and close to its connection limit, so an import
      // must not take the default ten.
      max: 4,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 15_000,
      statement_timeout: 120_000,
      idle_in_transaction_session_timeout: 120_000,
    });

    if (onProgress) {
      await onProgress('Connecting to project database...', 6);
    }
    await this.connectPoolWithRetry(pool, project.dbName);
    this.logger.log(`Local project DB pool connected (${project.dbHost}:${project.dbPort}/${project.dbName})`);

    let sourcePool: Pool | null = null;
    const pwd: string | undefined = project.supabaseDatabasePassword;
    const jwt = headers['Authorization']?.replace(/^Bearer\s+/i, '') || headers['apikey'];
    if (pwd) {
      const ref = this.resolveSupabaseProjectRef(baseUrl, jwt || '');
      if (ref) {
        if (onProgress) {
          await onProgress('Connecting to the Supabase database...', 7);
        }
        const route = await this.openSupabaseSourceRoute(ref, pwd);
        sourcePool = route.pool;
        if (!sourcePool) {
          progress.warnings.push(SupabaseImportService.unreachableSourceWarning(route.failure));
        }
      } else {
        this.logger.warn(
          'databasePassword was set but project ref could not be resolved; using PostgREST only',
        );
      }
    }

    // With a real connection to the source, take its schema verbatim instead of
    // rebuilding an approximation. Only then do the tables arrive with their
    // keys, indexes, defaults and everything else that makes them work.
    let schemaApplied = false;
    let deferredSchema: string[] = [];
    // A project that already has tables is serving someone. Its functions, policies,
    // views and keys are not replaced by the source's, which may differ from them on
    // purpose (the owner has since rewritten them for this platform). A re-import
    // then brings the data over and leaves the schema as it is.
    const existingTables = await this.countLocalPublicTables(pool);
    const keepExistingSchema = existingTables > 0;
    if (keepExistingSchema) {
      this.logger.log(`Destination already has ${existingTables} table(s): keeping its schema, copying data only`);
      progress.warnings.push(
        `This project already has ${existingTables} table(s), so its schema was kept as it is and only data was copied. Functions, policies, views and keys were not replaced.`,
      );
    }
    if (sourcePool && !keepExistingSchema) {
      const ref = this.resolveSupabaseProjectRef(baseUrl, jwt || '');
      let schemaReason = 'no reason recorded';
      try {
        const { major, raw } = await readSourceMajorVersion(sourcePool);
        if (major === null) {
          schemaReason = `the source reported an unreadable server version "${raw}"`;
        } else if (ref && pwd) {
          if (onProgress) await onProgress('Copying the source schema...', 8);
          const excluded = selection ? await this.unselectedSourceTables(sourcePool, selection) : [];
          const dump = await this.dumpSourceSchema(ref, pwd, major, excluded);
          const sql = dump.sql;
          if (!sql) {
            schemaReason = dump.reason ?? 'pg_dump produced nothing';
          } else {
            const { applied, failed, skipped, deferred, failures } = await this.applySourceSchema(
              pool,
              sql,
              progress,
              selection,
              schemaObjects,
            );
            // Objects that were already in place count: only a schema that applied
            // nothing and found nothing falls back to rebuilding tables from column types.
            schemaApplied = applied + skipped > 0;
            deferredSchema = deferred;
            if (!schemaApplied) {
              schemaReason = `none of the ${failed} dumped statement(s) could be applied`;
              if (failures.length) schemaReason += `: ${failures.slice(0, 3).join(' | ')}`;
            }

            // The source's users are not copied into an auth.users table here: the
            // project's users live in its identity service, and a table of them is a
            // copy that goes stale the moment the next person signs up.
            if (onProgress) {
              await onProgress(
                `Source schema applied (${applied} objects${failed ? `, ${failed} skipped` : ''})`,
                9,
              );
            }
          }
        }
      } catch (err: any) {
        this.logger.warn(`Could not copy the source schema: ${err.message}`);
        schemaReason = String(err?.message ?? err);
      }
      if (!schemaApplied) {
        progress.warnings.push(SupabaseImportService.schemaNotCopiedWarning(schemaReason));
      }
    }

    // With the real schema in place, the source's own catalogue is the correct
    // list of what to fill. The API's schema description omits anything it does
    // not publish, which would leave those tables created and empty.
    if ((schemaApplied || keepExistingSchema) && sourcePool) {
      try {
        const { rows } = await sourcePool.query<{ table_name: string }>(
          `select table_name from information_schema.tables
            where table_schema = 'public' and table_type = 'BASE TABLE'
            order by table_name`,
        );
        if (rows.length > 0) {
          tables = rows.map((r) => ({ table_name: r.table_name }) as SupabaseTable);
          this.logger.log(`Loading data for ${tables.length} tables listed by the source catalogue`);
        }
      } catch (err: any) {
        this.logger.warn(`Could not list source tables directly: ${err.message}`);
      }
    }

    const sourceNames = tables.map((t) => t.table_name);

    if (selection) {
      const available = new Set(tables.map((t) => t.table_name));
      const missing = [...selection].filter((name) => !available.has(name));
      if (missing.length > 0) {
        progress.warnings.push(
          `${missing.length} selected table(s) were not found in the source and were skipped: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', …' : ''}`,
        );
      }
      tables = tables.filter((t) => selection.has(t.table_name));
      this.logger.log(`Copying the ${tables.length} selected table(s)`);
    }

    // Counting the source over the API needs a client; the copy loop makes its
    // own per table, this one lives for the whole import.
    const restCounter = sourcePool ? null : this.restClient(baseUrl, headers);
    const entries = (progress.tables ??= []);
    const restKeys = this.keys.keysFromOpenApi(openApi);

    try {
      for (let i = 0; i < tables.length; i++) {
        const table = tables[i];
        const pct = 5 + Math.round((i / tables.length) * 45);
        // The table's name here: an earlier import may have shortened it.
        let target = table.table_name;

        try {
          if (onProgress) {
            await onProgress(`Creating table "${table.table_name}" (${i + 1}/${tables.length})`, pct);
          }

          // When the schema came from the source, the table already exists as
          // it should. Recreating it here would throw all of that away — this
          // path drops the table first.
          // A table that is already here is never recreated: that drops it, with its
          // policies, views, keys and every row written since the last import.
          const existing = await this.localTableName(pool, table.table_name, sourceNames);
          target = existing ?? table.table_name;
          let columns =
            schemaApplied || existing !== null
              ? await this.readLocalTableColumns(pool, target)
              : this.extractColumnsFromOpenApi(openApi, table.table_name);
          if (existing !== null) {
            columns = sourcePool
              ? await this.sourceColumnsOf(sourcePool, table.table_name, columns)
              : this.pairColumns(columns, Object.keys(openApi?.definitions?.[table.table_name]?.properties ?? {}));
          }
          const restOptions = { target, keys: restKeys.get(table.table_name) };

          if (!schemaApplied && existing === null) {
            const created = await this.createLocalTable(pool, table.table_name, columns);
            if (created.error) {
              progress.warnings.push(
                `Table "${table.table_name}": created without its primary key (${created.error}).`,
              );
            }
          }
          progress.database.tables++;

          const method = sourcePool ? 'Direct SQL' : undefined;
          if (onProgress) {
            await onProgress(
              `Importing data for "${table.table_name}" (${i + 1}/${tables.length})`,
              pct,
              method,
            );
          }

          let rowCount: number;
          let strategyUsed: string;
          if (sourcePool) {
            rowCount = await this.copyTableDataFromDirectPostgres(
              sourcePool, pool, table.table_name, columns, (m) => progress.warnings.push(m), target,
            );
            strategyUsed = 'Direct SQL';
            // Fallback to PostgREST if Direct SQL returned 0 rows —
            // the table may exist in a non-public schema, have column
            // mismatches, or the direct connection may lack privileges.
            if (rowCount === 0) {
              this.logger.log(
                `"${table.table_name}": Direct SQL returned 0 rows — retrying via PostgREST`,
              );
              if (onProgress) {
                await onProgress(
                  `Retrying "${table.table_name}" via PostgREST (${i + 1}/${tables.length})`,
                  pct,
                  'PostgREST',
                );
              }
              const result = await this.copyTableDataFromRest(
                baseUrl, headers, pool, table.table_name, columns, (m) => progress.warnings.push(m), restOptions,
              );
              if (result.rowCount > 0) {
                rowCount = result.rowCount;
                strategyUsed = result.strategyLabel;
              }
            }
          } else {
            const result = await this.copyTableDataFromRest(
              baseUrl, headers, pool, table.table_name, columns, (m) => progress.warnings.push(m), restOptions,
            );
            rowCount = result.rowCount;
            strategyUsed = result.strategyLabel;
          }

          if (onProgress) {
            await onProgress(
              `Imported "${table.table_name}" — ${rowCount} rows (${i + 1}/${tables.length})`,
              pct,
              strategyUsed,
            );
          }

          progress.database.rows += rowCount;

          // One count per table, once it is done: the only way to know whether
          // what arrived is what the source holds.
          const sourceCount = await this.countSourceRows(sourcePool, restCounter, table.table_name);
          entries.push({
            table: target,
            sourceRows: sourceCount.rows,
            importedRows: rowCount,
            destinationRows: null,
            rowCountMismatch: false,
            sourceCountMethod: sourceCount.method,
            primaryKey: 'unknown',
            strategy: strategyUsed,
          });

          // An empty table is only worth a warning when the source is not
          // empty too — or when nobody could tell.
          if (rowCount === 0 && sourceCount.rows !== 0) {
            const hint =
              sourceCount.rows != null
                ? `the source has ${sourceCount.rows} row(s) that could not be read` +
                  (sourcePool ? '' : ' — RLS may be blocking reads; provide the database password for a direct copy')
                : sourcePool
                  ? 'table may be empty or SELECT failed'
                  : 'RLS may be blocking reads — provide Database Password for direct Postgres copy';
            progress.warnings.push(
              `Table "${table.table_name}": 0 rows imported (${hint})`,
            );
          }

          this.logger.log(
            `Table "${table.table_name}": schema OK, ${rowCount} rows imported`,
          );
        } catch (err: any) {
          this.logger.error(
            `Failed to import table "${table.table_name}": ${err.message}`,
            err.stack,
          );
          progress.database.failedTables.push(table.table_name);
          progress.warnings.push(
            `Table "${table.table_name}": ${err.message}`,
          );
          entries.push({
            table: target,
            sourceRows: null,
            importedRows: 0,
            destinationRows: null,
            rowCountMismatch: false,
            sourceCountMethod: 'unavailable',
            primaryKey: 'unknown',
            note: String(err.message ?? err),
          });
        }
      }

      if (schemaApplied) {
        if (onProgress) await onProgress('Restoring keys and triggers...', 48);
        await this.applyDeferredSchema(pool, deferredSchema, progress);
        if (onProgress) await onProgress('Preparing the database for writes...', 49);
        await this.finalizeSchema(pool, progress);
      } else {
        // Tables rebuilt here carry the sequences their serial columns name;
        // those have to be advanced past the imported rows, and fresh
        // statistics cost nothing.
        if (onProgress) await onProgress('Preparing the database for writes...', 49);
        try {
          await this.finalizeSchema(pool, progress);
        } catch (err: any) {
          this.logger.warn(`Could not finalise the rebuilt schema: ${err.message}`);
        }
      }
    } finally {
      await pool.end();
      if (sourcePool) await sourcePool.end().catch(() => {});
    }
  }

  // ── Non-public Schema Import (e.g. supabase_migrations) ─────────────────

  /**
   * Supabase keeps migration history in the `supabase_migrations` schema,
   * which PostgREST does NOT expose via the standard OpenAPI spec.
   * We try to access it with the `Accept-Profile` header and import any
   * rows we can read into corresponding tables in the local project DB.
   */
  private async importNonPublicSchemaTables(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
    progress: ImportProgress,
    onProgress?: (detail: string, percent: number, strategy?: string) => Promise<void>,
  ) {
    // Well-known non-public tables that Supabase may expose via Accept-Profile
    const extraTables: Array<{ schema: string; table: string }> = [
      { schema: 'supabase_migrations', table: 'schema_migrations' },
    ];

    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      connectionTimeoutMillis: 15_000,
      statement_timeout: 120_000,
    });

    await this.connectPoolWithRetry(pool, `${project.dbName}-migrations`);

    try {
      for (const { schema, table } of extraTables) {
        try {
          if (onProgress) {
            await onProgress(`Trying to import "${schema}.${table}"…`, 48);
          }

          // Use Accept-Profile to request a non-public schema from PostgREST
          const response = await firstValueFrom(
            this.safeHttp.get(`${baseUrl}/rest/v1/${encodeURIComponent(table)}`, {
              headers: {
                ...headers,
                'Accept-Profile': schema,
                Accept: 'application/json',
              },
              params: { select: '*', limit: 1000, offset: 0 },
              timeout: 30000,
              ...exactRows,
            }),
          );

          const rows: any[] = Array.isArray(response.data) ? response.data : [];
          if (rows.length === 0) {
            this.logger.log(
              `Non-public table "${schema}.${table}": accessible but empty — skipping`,
            );
            continue;
          }

          // Infer column definitions from the first row
          const firstRow = rows[0];
          const columns: SupabaseColumn[] = Object.keys(firstRow).map((col) => {
            const val = firstRow[col];
            let pgType = 'text';
            if (typeof val === 'number')
              pgType = Number.isInteger(val) ? 'bigint' : 'double precision';
            else if (RawJson.isRawJSON(val))
              pgType = /^-?\d{1,18}$/.test(val.rawJSON) ? 'bigint' : 'numeric';
            else if (typeof val === 'boolean') pgType = 'boolean';
            else if (Array.isArray(val)) pgType = 'text[]';
            return {
              column_name: col,
              data_type: pgType,
              is_nullable: 'YES',
              column_default: null,
              character_maximum_length: null,
              udt_name: pgType,
            };
          });

          // Build typeMap so insertSingleRow handles arrays/json properly
          const typeMap: Record<string, string> = {};
          for (const col of columns) {
            typeMap[col.column_name] = col.data_type;
          }

          // Never recreated over a table that is already here: that drops it and its rows.
          if ((await this.localTableName(pool, table, [table])) === null) {
            await this.createLocalTable(pool, table, columns);
          }

          // Paginate and import all rows
          let totalRows = rows.length;
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            for (const row of rows) {
              const keys = Object.keys(row);
              if (keys.length) {
                await this.insertSingleRow(client, table, keys, row, typeMap, undefined, true);
              }
            }
            await client.query('COMMIT');
          } catch (err: any) {
            await client.query('ROLLBACK').catch(() => {});
            this.logger.warn(
              `Batch insert failed for "${schema}.${table}": ${err.message}`,
            );
            progress.warnings.push(
              `Non-public "${schema}.${table}" batch insert failed: ${err.message}`,
            );
          } finally {
            client.release();
          }

          // Fetch additional pages if more than 1000 rows
          let offset = 1000;
          while (rows.length === 1000) {
            try {
              const nextResp = await firstValueFrom(
                this.safeHttp.get(
                  `${baseUrl}/rest/v1/${encodeURIComponent(table)}`,
                  {
                    headers: {
                      ...headers,
                      'Accept-Profile': schema,
                      Accept: 'application/json',
                    },
                    params: { select: '*', limit: 1000, offset },
                    timeout: 30000,
                    ...exactRows,
                  },
                ),
              );
              const nextRows: any[] = Array.isArray(nextResp.data)
                ? nextResp.data
                : [];
              if (nextRows.length === 0) break;

              const nextClient = await pool.connect();
              try {
                await nextClient.query('BEGIN');
                for (const row of nextRows) {
                  const keys = Object.keys(row);
                  if (keys.length)
                    await this.insertSingleRow(nextClient, table, keys, row, typeMap, undefined, true);
                }
                await nextClient.query('COMMIT');
                totalRows += nextRows.length;
              } catch (pageErr: any) {
                await nextClient.query('ROLLBACK').catch(() => {});
                progress.warnings.push(
                  `Non-public "${schema}.${table}" page at offset ${offset} failed: ${pageErr?.message || 'unknown error'}`,
                );
              } finally {
                nextClient.release();
              }

              if (nextRows.length < 1000) break;
              offset += 1000;
            } catch (pageHttpErr: any) {
              progress.warnings.push(
                `Non-public "${schema}.${table}" could not fetch page at offset ${offset}: ${pageHttpErr?.message || 'unknown error'}`,
              );
              break;
            }
          }

          progress.database.tables++;
          progress.database.rows += totalRows;
          this.logger.log(
            `Imported "${schema}.${table}": ${totalRows} rows`,
          );
        } catch (err: any) {
          // Non-public schemas are often blocked — log and continue gracefully
          const status = err.response?.status;
          if (status === 404 || status === 400 || status === 403) {
            this.logger.log(
              `Non-public table "${schema}.${table}" not accessible via PostgREST (${status}) — skipping`,
            );
            progress.warnings.push(
              `Non-public "${schema}.${table}" not imported (API returned ${status}).`,
            );
          } else {
            this.logger.warn(
              `Could not import "${schema}.${table}": ${err.message}`,
            );
            progress.warnings.push(
              `Non-public "${schema}.${table}": ${err.message}`,
            );
          }
        }
      }
    } finally {
      await pool.end();
    }
  }

  private openApiTypeToPg(spec: any): string {
    const format = (spec.format || '').toLowerCase();
    const type = (spec.type || '').toLowerCase();
    const description = (spec.description || '').toLowerCase();

    if (format === 'uuid') return 'uuid';
    if (format === 'timestamp with time zone' || format === 'timestamptz')
      return 'timestamptz';
    if (format === 'timestamp without time zone' || format === 'timestamp')
      return 'timestamp';
    if (format === 'date') return 'date';
    if (format === 'time with time zone' || format === 'timetz') return 'timetz';
    if (format === 'time without time zone' || format === 'time') return 'time';
    if (format === 'interval') return 'interval';
    if (format === 'bigint' || format === 'int8') return 'bigint';
    if (format === 'integer' || format === 'int4') return 'integer';
    if (format === 'smallint' || format === 'int2') return 'smallint';
    if (format === 'real' || format === 'float4') return 'real';
    if (format === 'double precision' || format === 'float8')
      return 'double precision';
    if (format === 'numeric' || format === 'decimal') return 'numeric';
    if (format === 'money') return 'numeric';
    if (format === 'boolean' || format === 'bool') return 'boolean';
    if (format === 'jsonb') return 'jsonb';
    if (format === 'json') return 'json';
    if (format === 'bytea') return 'bytea';
    if (format === 'inet') return 'inet';
    if (format === 'cidr') return 'cidr';
    if (format === 'macaddr') return 'macaddr';
    if (format === 'tsvector') return 'tsvector';
    if (format === 'tsquery') return 'tsquery';
    if (format === 'point') return 'point';
    if (format === 'line') return 'line';
    if (format === 'lseg') return 'lseg';
    if (format === 'box') return 'box';
    if (format === 'path') return 'path';
    if (format === 'polygon') return 'polygon';
    if (format === 'circle') return 'circle';

    if (format.endsWith('[]')) {
      const base = format.slice(0, -2);
      // Schema-qualified (e.g. "public.segment_type[]") or unknown custom enum
      // arrays cannot be recreated in the target DB — map them to text[]
      if (base.includes('.') || !KNOWN_PG_BASE_TYPES.has(base)) return 'text[]';
      return format;
    }
    if (format.startsWith('_')) {
      const base = format.slice(1);
      // Internal pg array names (e.g. "_int4" → "int4[]").
      // Custom enum internal names (e.g. "_segment_type") → text[]
      if (base.includes('.') || !KNOWN_PG_BASE_TYPES.has(base)) return 'text[]';
      return base + '[]';
    }

    if (type === 'array') {
      if (spec.items) {
        const itemFormat = (spec.items.format || '').toLowerCase();
        const itemType = (spec.items.type || '').toLowerCase();
        if (itemFormat === 'uuid') return 'uuid[]';
        if (itemFormat === 'integer' || itemFormat === 'int4') return 'integer[]';
        if (itemFormat === 'bigint' || itemFormat === 'int8') return 'bigint[]';
        if (itemFormat === 'smallint' || itemFormat === 'int2') return 'smallint[]';
        if (itemFormat === 'boolean' || itemFormat === 'bool') return 'boolean[]';
        if (itemFormat === 'numeric' || itemFormat === 'decimal') return 'numeric[]';
        if (itemFormat === 'real' || itemFormat === 'float4') return 'real[]';
        if (itemFormat === 'double precision' || itemFormat === 'float8') return 'double precision[]';
        if (itemFormat === 'jsonb') return 'jsonb[]';
        if (itemFormat === 'json') return 'json[]';
        if (itemType === 'integer') return 'integer[]';
        if (itemType === 'number') return 'numeric[]';
        if (itemType === 'boolean') return 'boolean[]';
        if (itemType === 'string') return 'text[]';
        // Custom enum arrays (e.g. items.$ref to a custom type) → text[]
        if (itemFormat && itemFormat !== 'text') return 'text[]';
      }
      return 'text[]';
    }

    if (type === 'integer') return 'integer';
    if (type === 'number') return 'numeric';
    if (type === 'boolean') return 'boolean';
    if (type === 'object') return 'jsonb';

    // A primary key defaults to bigint only when the spec says nothing about
    // its type. Supabase describes a text key — "pro", "enterprise", a slug —
    // as type "string" with no numeric format, and typing that column bigint
    // makes every insert into the table fail on syntax, one warning per row,
    // leaving the table empty while the import reports success.
    if (type !== 'string' && description.includes('primary key')) return 'bigint';

    if (spec.maxLength) return `varchar(${spec.maxLength})`;

    return 'text';
  }

  /**
   * Describe a table that already exists here, so the copy targets the columns
   * the restored schema actually created rather than the ones the API happened
   * to describe.
   */
  private async readLocalTableColumns(
    pool: Pool,
    tableName: string,
  ): Promise<SupabaseColumn[]> {
    const { rows } = await pool.query<SupabaseColumn>(
      `select column_name, data_type, is_nullable, column_default,
              character_maximum_length, udt_name
         from information_schema.columns
        where table_schema = 'public' and table_name = $1
        order by ordinal_position`,
      [tableName],
    );
    return rows;
  }

  /**
   * Build a table from the API's description of it.
   *
   * The description knows more than column types: it marks the key columns and
   * names the sequence behind a serial default. Both go into the table — the
   * key so a later sync can match rows, the sequence so the first insert after
   * the import does not collide with an imported row. A key the database
   * refuses is dropped rather than losing the table over it, and reported so
   * the repair path can add it later.
   */
  /** The name a source table has here (its own, or the one an earlier import shortened it to), or null when it is not here. */
  private async localTableName(pool: Pool, tableName: string, sourceNames: readonly string[]): Promise<string | null> {
    const { rows } = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name = any($1::text[])`,
      [possibleLocalNames(tableName)],
    );
    return localNameOf(tableName, sourceNames, rows.map((r) => r.table_name));
  }

  /** The columns here that the source table has too, each with its name there. */
  private pairColumns(columns: SupabaseColumn[], sourceNames: readonly string[]): SupabaseColumn[] {
    if (!sourceNames.length) return columns;
    const here = columns.map((c) => c.column_name);
    return columns.flatMap((c) => {
      const source = sourceNameOf(c.column_name, sourceNames, here);
      if (source === undefined) return [];
      return [source === c.column_name ? c : { ...c, source_name: source }];
    });
  }

  private async sourceColumnsOf(sourcePool: Pool, tableName: string, columns: SupabaseColumn[]): Promise<SupabaseColumn[]> {
    const { rows } = await sourcePool.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1`,
      [tableName],
    );
    return this.pairColumns(columns, rows.map((r) => r.column_name));
  }

  /** How many tables `public` holds in the project's own database. */
  private async countLocalPublicTables(pool: Pool): Promise<number> {
    try {
      const { rows } = await pool.query(
        `select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
      );
      return Number(rows[0]?.n ?? 0);
    } catch {
      // Unknown is treated as "there may be tables": nothing gets replaced on a guess.
      return 1;
    }
  }

  private async createLocalTable(
    pool: Pool,
    tableName: string,
    columns: SupabaseColumn[],
  ): Promise<{ withPrimaryKey: boolean; primaryKeyColumns: string[]; error?: string }> {
    const ident = quoteName(tableName);
    const primaryKeyColumns: string[] = [];
    const sequences: Array<{ name: string; column: string }> = [];

    const colDefs = columns.map((col) => {
      const colName = col.column_name;
      if (col.is_primary_key) primaryKeyColumns.push(colName);
      let def = `${quoteName(colName)} ${col.data_type}`;
      if (col.column_default !== null && col.column_default !== undefined) {
        const safe = String(col.column_default);
        const sequence = safe.match(SEQUENCE_DEFAULT_RE);
        if (sequence) {
          sequences.push({ name: sequence[1], column: colName });
          def += ` DEFAULT nextval('"public"."${sequence[1]}"'::regclass)`;
        } else if (
          /^(gen_random_uuid\(\)|uuid_generate_v4\(\)|now\(\)|true|false|CURRENT_TIMESTAMP|'[^']*'::|-?\d+(\.\d+)?$)/.test(
            safe,
          )
        ) {
          def += ` DEFAULT ${safe}`;
        }
      }
      return def;
    });

    const body = colDefs.join(',\n  ');
    const keyClause = primaryKeyColumns.length
      ? `,\n  PRIMARY KEY (${primaryKeyColumns.map(quoteName).join(', ')})`
      : '';

    const client = await pool.connect();
    try {
      await client.query(`DROP TABLE IF EXISTS ${ident} CASCADE`);
      for (const sequence of sequences) {
        await client
          .query(`CREATE SEQUENCE IF NOT EXISTS "public"."${sequence.name}"`)
          .catch((err: any) =>
            this.logger.warn(`Could not create sequence "${sequence.name}": ${err.message}`),
          );
      }

      let withPrimaryKey = primaryKeyColumns.length > 0;
      let error: string | undefined;
      try {
        await client.query(`CREATE TABLE ${ident} (\n  ${body}${keyClause}\n)`);
      } catch (err: any) {
        if (!keyClause) throw err;
        this.logger.warn(
          `Could not create "${tableName}" with its primary key (${err.message}); creating it without`,
        );
        error = String(err.message ?? err);
        withPrimaryKey = false;
        await client.query(`CREATE TABLE ${ident} (\n  ${body}\n)`);
      }

      for (const sequence of sequences) {
        await client
          .query(
            `ALTER SEQUENCE "public"."${sequence.name}" OWNED BY ${ident}.${quoteName(sequence.column)}`,
          )
          .catch(() => undefined);
      }

      this.logger.log(
        `Created table "${tableName}" (${columns.length} columns` +
          `${withPrimaryKey ? `, primary key ${primaryKeyColumns.join(', ')}` : ''})`,
      );
      return { withPrimaryKey, primaryKeyColumns, error };
    } finally {
      client.release();
    }
  }

  /**
   * A PostgREST client for the source, built from the headers the import uses. Its requests go
   * through the same guard as safeHttp (SEC-1218-37): public address only, connected to the
   * address that was checked, no redirects.
   */
  private restClient(baseUrl: string, headers: Record<string, string>): SupabaseClient {
    const serviceKey =
      headers['Authorization']?.replace(/^Bearer\s+/i, '').trim() ||
      headers['apikey']?.trim() ||
      '';
    const bounded = createPinnedFetch(undefined, {
      maxResponseBytes: sourceMaxResponseBytes(),
      timeoutMs: DEFAULT_SOURCE_IDLE_MS,
      wallMs: sourceRequestMaxMs(),
    });
    // An answer above the cap is final; marked as an abort, the client does not download it again on its own
    // (the caller reads a smaller page instead).
    const answer: { text?: string } = {};
    const fetchOnce: typeof fetch = async (input, init) => {
      answer.text = undefined;
      try {
        const res = await bounded(input as any, init);
        if (!res.ok || !res.body) return res;
        const text = await res.text();
        if (MAY_HOLD_INEXACT_NUMBER.test(text)) answer.text = text;
        return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
      } catch (err: any) {
        if (isResponseTooLarge(err) && err && typeof err === 'object') err.code = 'ABORT_ERR';
        throw err;
      }
    };
    const client = createClient(baseUrl.replace(/\/+$/, ''), serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      db: { schema: 'public' },
      global: { fetch: fetchOnce },
    });
    lastAnswer.set(client, answer);
    return client;
  }

  /** The rows the client just returned, with every digit of their numbers. One request at a time per client. */
  private exactClientRows(sb: SupabaseClient, data: unknown): any[] {
    const answer = lastAnswer.get(sb);
    const text = answer?.text;
    if (answer) answer.text = undefined;
    const rows = text ? parseJsonExact(text) : data;
    return Array.isArray(rows) ? rows : [];
  }

  /**
   * How many rows the source holds for one table.
   *
   * Over a direct connection this is a plain count. Over the API it is a HEAD
   * request asking for the exact count; when that times out on a very large
   * table, the planner's estimate is taken and labelled as such. Never throws
   * and never waits longer than the ceiling — a count is a report, not a step
   * the import may stall on.
   */
  private async countSourceRows(
    sourcePool: Pool | null,
    rest: SupabaseClient | null,
    tableName: string,
  ): Promise<{ rows: number | null; method: SourceCountMethod }> {
    const withinCeiling = <T>(work: PromiseLike<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('count timed out')), SOURCE_COUNT_CEILING_MS);
      });
      return Promise.race([work, limit]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    };

    if (sourcePool) {
      try {
        const { rows } = await withinCeiling(
          sourcePool.query<{ n: string }>(`select count(*) as n from "public".${quoteName(tableName)}`),
        );
        return { rows: Number(rows[0]?.n ?? 0), method: 'direct' };
      } catch (err: any) {
        this.logger.warn(`Could not count "${tableName}" at the source: ${err.message}`);
      }
    }

    if (rest) {
      try {
        const { count, error } = await withinCeiling(
          rest.from(tableName).select('*', { count: 'exact', head: true }),
        );
        if (error) throw new Error(error.message);
        if (typeof count === 'number') return { rows: count, method: 'rest' };
      } catch (err: any) {
        this.logger.warn(
          `Exact count of "${tableName}" over the API failed (${err.message}); trying the planner's estimate`,
        );
        try {
          const { count, error } = await withinCeiling(
            rest.from(tableName).select('*', { count: 'planned', head: true }),
          );
          if (!error && typeof count === 'number') return { rows: count, method: 'rest-planned' };
        } catch {
          // Reported below as unavailable.
        }
      }
    }

    return { rows: null, method: 'unavailable' };
  }

  // ── Multi-strategy paginated row fetch ──────────────────────────

  private isAccessDeniedError(msg: string, code?: string): boolean {
    const low = (msg || '').toLowerCase();
    return (
      code === '42501' ||
      low.includes('permission denied') ||
      low.includes('jwt expired') ||
      low.includes('invalid jwt') ||
      low.includes('not authorized') ||
      low.includes('insufficient_privilege')
    );
  }

  private isRangeError(msg: string, code?: string, httpStatus?: number): boolean {
    const low = (msg || '').toLowerCase();
    return httpStatus === 416 || low.includes('range not satisfiable') || low.includes('416');
  }

  private startAt(query: any, { order = [], after }: RestPageStart): any {
    let q = after ? query.gt(after.column, after.value) : query;
    for (const column of order) q = q.order(restName(column), { ascending: true });
    return q;
  }

  private startParams({ order = [], after }: RestPageStart): Record<string, string> {
    return {
      ...(order.length ? { order: order.map((c) => `${restName(c)}.asc`).join(',') } : {}),
      ...(after ? { [after.column]: `gt.${after.value}` } : {}),
    };
  }

  /** Strategy 1: supabase-js select('*').range() */
  private async fetchPageStrategy_SbRange(
    sb: SupabaseClient,
    tableName: string,
    offset: number,
    pageSize: number,
    start: RestPageStart = {},
  ): Promise<any[] | null | undefined> {
    const { data, error } = await this.startAt(sb.from(tableName).select('*'), start).range(offset, offset + pageSize - 1);

    if (error) {
      const code = (error as any).code || '';
      if (this.isRangeError(error.message, code)) return null;
      if (this.isAccessDeniedError(error.message, code)) {
        throw new Error(`[sb-range] Access denied: ${error.message} (code=${code})`);
      }
      throw new Error(`[sb-range] ${error.message} (code=${code})`);
    }
    return this.exactClientRows(sb, data);
  }

  /** Strategy 2: supabase-js select('col1,col2,...').range() — avoids generated/computed column issues */
  private async fetchPageStrategy_SbExplicitCols(
    sb: SupabaseClient,
    tableName: string,
    columnNames: string[],
    offset: number,
    pageSize: number,
    start: RestPageStart = {},
  ): Promise<any[] | null | undefined> {
    const selectList = columnNames.map(restName).join(',');
    const { data, error } = await this.startAt(sb.from(tableName).select(selectList), start).range(offset, offset + pageSize - 1);

    if (error) {
      const code = (error as any).code || '';
      if (this.isRangeError(error.message, code)) return null;
      if (this.isAccessDeniedError(error.message, code)) {
        throw new Error(`[sb-explicit] Access denied: ${error.message} (code=${code})`);
      }
      throw new Error(`[sb-explicit] ${error.message} (code=${code})`);
    }
    return this.exactClientRows(sb, data);
  }

  /** Strategy 3: HTTP GET with limit/offset query params (no Range header) */
  private async fetchPageStrategy_HttpLimitOffset(
    baseUrl: string,
    headers: Record<string, string>,
    tableName: string,
    offset: number,
    pageSize: number,
    start: RestPageStart = {},
  ): Promise<any[] | null | undefined> {
    const resp = await firstValueFrom(
      this.safeHttp.get(
        `${baseUrl}/rest/v1/${encodeURIComponent(tableName)}`,
        {
          headers: { ...headers, Accept: 'application/json', Prefer: 'count=exact' },
          params: { select: '*', limit: String(pageSize), offset: String(offset), ...this.startParams(start) },
          timeout: 60000,
          ...exactRows,
          validateStatus: (s: number) => s < 500,
        },
      ),
    );
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(`[http-limit-offset] Access denied: ${resp.status}`);
    }
    if (resp.status >= 400) {
      const msg = typeof resp.data === 'object' ? JSON.stringify(resp.data) : String(resp.data);
      throw new Error(`[http-limit-offset] HTTP ${resp.status}: ${msg.slice(0, 200)}`);
    }
    const rows = Array.isArray(resp.data) ? resp.data : [];
    if (rows.length === 0 && offset === 0) {
      const contentRange = resp.headers?.['content-range'];
      if (contentRange) {
        const match = contentRange.match(/\/(\d+)/);
        if (match && parseInt(match[1], 10) > 0) {
          this.logger.warn(
            `"${tableName}": PostgREST reports ${match[1]} total rows but returned 0 — RLS is likely blocking reads`,
          );
        }
      }
    }
    return rows;
  }

  /** Strategy 4: HTTP GET with Range header */
  private async fetchPageStrategy_HttpRange(
    baseUrl: string,
    headers: Record<string, string>,
    tableName: string,
    offset: number,
    pageSize: number,
    start: RestPageStart = {},
  ): Promise<any[] | null | undefined> {
    const resp = await firstValueFrom(
      this.safeHttp.get(
        `${baseUrl}/rest/v1/${encodeURIComponent(tableName)}`,
        {
          headers: {
            ...headers,
            Accept: 'application/json',
            'Range-Unit': 'items',
            Range: `${offset}-${offset + pageSize - 1}`,
          },
          params: this.startParams(start),
          timeout: 60000,
          ...exactRows,
          validateStatus: (s: number) => s < 500,
        },
      ),
    );
    if (resp.status === 416) return null;
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(`[http-range] Access denied: ${resp.status}`);
    }
    if (resp.status >= 400) {
      const msg = typeof resp.data === 'object' ? JSON.stringify(resp.data) : String(resp.data);
      throw new Error(`[http-range] HTTP ${resp.status}: ${msg.slice(0, 200)}`);
    }
    return Array.isArray(resp.data) ? resp.data : [];
  }

  /** Strategy 5: HTTP GET text/csv → parse rows (handles exotic column types PostgREST can't serialize to JSON) */
  private async fetchPageStrategy_HttpCsv(
    baseUrl: string,
    headers: Record<string, string>,
    tableName: string,
    offset: number,
    pageSize: number,
    start: RestPageStart = {},
  ): Promise<any[] | null | undefined> {
    const resp = await firstValueFrom(
      this.safeHttp.get(
        `${baseUrl}/rest/v1/${encodeURIComponent(tableName)}`,
        {
          headers: { ...headers, Accept: 'text/csv' },
          params: { select: '*', limit: String(pageSize), offset: String(offset), ...this.startParams(start) },
          timeout: 60000,
          responseType: 'text',
          validateStatus: (s: number) => s < 500,
        },
      ),
    );
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(`[http-csv] Access denied: ${resp.status}`);
    }
    if (resp.status >= 400) {
      throw new Error(`[http-csv] HTTP ${resp.status}: ${String(resp.data).slice(0, 200)}`);
    }
    const csvData = resp.data;
    if (typeof csvData !== 'string' || !csvData.trim()) return [];
    return this.parseCsvRows(csvData);
  }

  /** A quoted cell may hold commas, quotes and line breaks. An empty cell is NULL. */
  private parseCsvRows(csv: string): Record<string, string | null>[] {
    const [header, ...lines] = Papa.parse<string[]>(csv, { delimiter: ',', skipEmptyLines: true }).data;
    if (!header) return [];
    return lines.map((values) => Object.fromEntries(header.map((name, i) => [name, values[i] || null])));
  }

  /**
   * Paginated row fetch with automatic strategy fallback.
   * Tries 5 strategies in order; sticks with the first one that works.
   *
   * Returns: rows array | null (end of data) | undefined (all strategies failed)
   */
  private async fetchPageWithFallback(
    sb: SupabaseClient,
    baseUrl: string,
    headers: Record<string, string>,
    tableName: string,
    columnNames: string[],
    offset: number,
    pageSize: number,
    preferredStrategy: number,
    retries = 2,
    start: RestPageStart = {},
  ): Promise<{ rows: any[] | null | undefined; strategy: number; tooLarge?: boolean }> {
    type StrategyFn = () => Promise<any[] | null | undefined>;

    const strategies: Array<{ name: string; fn: StrategyFn }> = [
      { name: 'sb-range',        fn: () => this.fetchPageStrategy_SbRange(sb, tableName, offset, pageSize, start) },
      { name: 'sb-explicit-cols', fn: () => this.fetchPageStrategy_SbExplicitCols(sb, tableName, columnNames, offset, pageSize, start) },
      { name: 'http-limit-offset', fn: () => this.fetchPageStrategy_HttpLimitOffset(baseUrl, headers, tableName, offset, pageSize, start) },
      { name: 'http-range',      fn: () => this.fetchPageStrategy_HttpRange(baseUrl, headers, tableName, offset, pageSize, start) },
      { name: 'http-csv',        fn: () => this.fetchPageStrategy_HttpCsv(baseUrl, headers, tableName, offset, pageSize, start) },
    ];

    if (strategies[CSV_STRATEGY]?.name !== 'http-csv') throw new Error('CSV_STRATEGY does not point at the CSV read');

    const order = [
      ...strategies.slice(preferredStrategy),
      ...strategies.slice(0, preferredStrategy),
    ];

    for (let si = 0; si < order.length; si++) {
      const s = order[si];
      const actualIdx = strategies.indexOf(s);

      for (let attempt = 1; attempt <= retries; attempt++) {
        try {
          const rows = await s.fn();
          if (rows === null) return { rows: null, strategy: actualIdx };
          if (Array.isArray(rows)) {
            if (offset === 0 && attempt === 1) {
              this.logger.log(
                `"${tableName}" offset=0: got ${rows.length} rows via strategy "${s.name}"`,
              );
            }
            return { rows, strategy: actualIdx };
          }
        } catch (err: any) {
          const msg = err.message || '';
          const httpStatus = err.response?.status;

          // The page is above the answer cap: every strategy reads the same rows, so the caller asks for fewer.
          if (isResponseTooLarge(err)) {
            return { rows: undefined, strategy: actualIdx, tooLarge: true };
          }

          if (httpStatus === 403 || httpStatus === 401 || this.isAccessDeniedError(msg)) {
            this.logger.warn(
              `"${tableName}" access denied via "${s.name}" offset=${offset}: ${msg.slice(0, 200)}`,
            );
            break;
          }

          if (this.isRangeError(msg, undefined, httpStatus)) {
            return { rows: null, strategy: actualIdx };
          }

          this.logger.warn(
            `"${tableName}" strategy "${s.name}" attempt ${attempt}/${retries} failed: ${msg.slice(0, 200)}`,
          );
          if (attempt < retries) {
            await new Promise((r) => setTimeout(r, attempt * 1500));
          }
        }
      }
    }

    this.logger.error(
      `"${tableName}": ALL 5 strategies failed — provide Database Password for direct Postgres copy`,
    );
    return { rows: undefined, strategy: -1 };
  }

  /**
   * Read rows via direct connection to Supabase Postgres (postgres role).
   * Use when PostgREST returns 403 because service_role lacks SELECT on a table.
   */
  private async copyTableDataFromDirectPostgres(
    sourcePool: Pool,
    destPool: Pool,
    tableName: string,
    columns: SupabaseColumn[],
    warn?: (message: string) => void,
    target = tableName,
  ): Promise<number> {
    const columnNames = columns.map((c) => c.column_name);
    // Timestamps, dates and bytea are read as text: the driver would otherwise
    // hand back a Date (milliseconds only) or a Buffer, and the copy loses them.
    const colList = sourceSelectList(columns);
    const typeMap: Record<string, string> = {};
    for (const col of columns) {
      typeMap[col.column_name] = col.data_type;
    }
    const knownCols = new Set(columnNames);
    let totalRows = 0;
    let offset = 0;
    const pageSize = 2000;
    let firstPageLogged = false;
    // Rows are measured on the server before a page is read (SEC-65): one above the cap stays there, and a page
    // whose rows together pass it is read in batches by row, so a read never holds more than the cap.
    const rowCap = sourceMaxRowBytes();
    const widthSql = pageWidthSql(tableName, columns);
    let skippedRows = 0;
    let missingRows = 0;
    const refused = new RefusedRows();

    while (true) {
      let rows: any[];
      let pageRows = 0;
      let skippedHere = 0;
      let missingHere = 0;
      try {
        // A page that cannot be read is retried while the failure is the kind
        // that passes (no free connection slot, a dropped connection), and
        // otherwise raised. It used to be swallowed: a first page that failed
        // counted as an empty table and the copy fell back to a read that RLS
        // filters to nothing; a later page that failed quietly cut the table short.
        rows = await withTransientRetry(
          async () => {
            const src = await sourcePool.connect();
            // Measured and read in one snapshot on one connection, so a row cannot grow between the two.
            let open = false;
            try {
              await src.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
              open = true;
              const { rows: widths } = await src.query<{ t: string; w: string }>(widthSql, [pageSize, offset]);
              const plan = planPageReads(widths, rowCap);
              pageRows = widths.length;
              skippedHere = plan.skipped.length;
              missingHere = 0;
              let out: any[];
              if (plan.whole) {
                const res = await src.query(
                  `SELECT ${colList} FROM public.${quoteName(tableName)} ORDER BY ${SOURCE_ROW_ORDER} LIMIT $1 OFFSET $2`,
                  [pageSize, offset],
                );
                pageRows = Math.max(pageRows, res.rows.length);
                out = res.rows;
              } else {
                out = [];
                for (const batch of plan.batches) {
                  const res = await src.query(
                    `SELECT ${colList} FROM public.${quoteName(tableName)} WHERE ${SOURCE_ROW_BATCH} ORDER BY ${SOURCE_ROW_ORDER}`,
                    [batch],
                  );
                  missingHere += Math.max(0, batch.length - res.rows.length);
                  out.push(...res.rows);
                }
              }
              await src.query('COMMIT');
              open = false;
              return out;
            } finally {
              if (open) await src.query('ROLLBACK').catch(() => undefined);
              src.release();
            }
          },
          {
            onRetry: (attempt, delayMs, err: any) =>
              this.logger.warn(
                `Direct PG SELECT for "${tableName}" offset=${offset} hit "${err?.message}"; retry ${attempt} in ${delayMs}ms`,
              ),
          },
        );
      } catch (err: any) {
        this.logger.warn(
          `Direct PG SELECT failed for "${tableName}" offset=${offset}: ${err.message}`,
        );
        throw new Error(
          `reading "${tableName}" from the source failed after ${totalRows} row(s) were copied (${err.message}); ` +
            'the table is incomplete and needs to be copied again',
        );
      }

      skippedRows += skippedHere;
      missingRows += missingHere;
      if (!pageRows) break;
      if (!rows.length) {
        // Every row of this page was above the cap.
        if (pageRows < pageSize) break;
        offset += pageSize;
        continue;
      }

      if (!firstPageLogged) {
        const sampleRow = rows[0];
        const rowKeys = Object.keys(sampleRow);
        const matched = rowKeys.filter((k) => knownCols.has(k));
        this.logger.log(
          `"${tableName}" direct PG first page: ${rows.length} rows, matched cols=${matched.length}/${columnNames.length}`,
        );
        firstPageLogged = true;
      }

      const client = await destPool.connect();
      try {
        await client.query('BEGIN');
        for (const row of rows) {
          const rowKeys = Object.keys(row);
          if (!rowKeys.length) continue;
          await this.insertSingleRow(client, target, rowKeys, row, typeMap, knownCols);
        }
        await client.query('COMMIT');
        totalRows += rows.length;
      } catch (err: any) {
        await client.query('ROLLBACK').catch(() => {});
        this.logger.warn(
          `Batch insert failed for "${tableName}" (direct PG path) at offset ${offset}: ${err.message}`,
        );
        const retryClient = await destPool.connect();
        try {
          let savedRows = 0;
          for (const row of rows) {
            try {
              const rowKeys = Object.keys(row);
              if (!rowKeys.length) continue;
              await this.insertSingleRow(retryClient, target, rowKeys, row, typeMap, knownCols);
              savedRows++;
            } catch (rowErr: any) {
              refused.add(rowErr);
            }
          }
          totalRows += savedRows;
        } finally {
          retryClient.release();
        }
        if (pageRows < pageSize) break;
        offset += pageSize;
        continue;
      } finally {
        client.release();
      }

      if (pageRows < pageSize) break;
      offset += pageSize;
    }

    if (skippedRows > 0) {
      const message = `Table "${tableName}": ${skippedRows} row(s) larger than ${formatLimit(rowCap)} were not copied.`;
      this.logger.warn(message);
      warn?.(message);
    }
    if (missingRows > 0) {
      const message = `Table "${tableName}": ${missingRows} row(s) measured on the source were not returned when read, and were not copied.`;
      this.logger.warn(message);
      warn?.(message);
    }
    const refusal = refused.message(tableName);
    if (refusal) {
      this.logger.warn(refusal);
      warn?.(refusal);
    }
    if (totalRows === 0) {
      this.logger.warn(`Table "${tableName}": 0 rows via direct PG — check table exists in public schema`);
    } else {
      this.logger.log(`Imported ${totalRows} rows into "${tableName}" (direct PG)`);
    }
    return totalRows;
  }

  private readonly STRATEGY_LABELS = ['PostgREST', 'PostgREST (columns)', 'HTTP REST', 'HTTP Range', 'CSV'] as const;

  private async copyTableDataFromRest(
    baseUrl: string,
    headers: Record<string, string>,
    pool: Pool,
    tableName: string,
    columns: SupabaseColumn[],
    warn?: (message: string) => void,
    options: { target?: string; keys?: string[] } = {},
  ): Promise<{ rowCount: number; strategyLabel: string }> {
    const sb = this.restClient(baseUrl, headers);

    const target = options.target ?? tableName;
    const typeMap: Record<string, string> = {};
    // Rows arrive under the source's names; the column here may have a shorter one.
    const localColumn = new Map<string, string>();
    for (const col of columns) {
      typeMap[col.column_name] = col.data_type;
      localColumn.set(col.source_name ?? col.column_name, col.column_name);
    }
    const columnNames = [...localColumn.keys()];
    const knownCols = new Set(columns.map((c) => c.column_name));
    const renamed = columns.some((c) => c.source_name !== undefined);
    const toLocal = (row: any) =>
      renamed ? Object.fromEntries(Object.entries(row).flatMap(([k, v]) => (localColumn.has(k) ? [[localColumn.get(k)!, v]] : []))) : row;

    // Without an order the source may answer each page in another one, repeating rows and leaving others out. With a
    // key of one column the next page starts after the last key read, which stays quick however far down it is.
    let order = options.keys ?? [];
    const cursor = () => (order.length === 1 && FILTERABLE_COLUMN_RE.test(order[0]) ? order[0] : undefined);
    let after: { column: string; value: string } | undefined;
    const refused = new RefusedRows();
    let totalRows = 0;
    let offset = 0;
    // Smaller once a page passes the answer cap (wide rows); full size again past the stretch that needed it.
    const FULL_PAGE = 1000;
    let pageSize = FULL_PAGE;
    let smallRows = 0;
    let firstPageLogged = false;
    let preferredStrategy = 0;
    let oversizedRows = 0;

    while (true) {
      const { rows, strategy, tooLarge } = await this.fetchPageWithFallback(
        sb, baseUrl, headers, tableName, columnNames,
        offset, pageSize, preferredStrategy, 2, { order, after },
      );

      if (strategy >= 0) preferredStrategy = strategy;
      if (tooLarge) {
        if (pageSize > 1) {
          // The rows of the page that first passed the cap are read smaller; after them the full size is tried again.
          if (smallRows <= 0) smallRows = pageSize;
          pageSize = Math.max(1, Math.floor(pageSize / 4));
          this.logger.warn(`"${tableName}" page at offset ${offset} is above the answer cap; reading ${pageSize} row(s) at a time`);
          continue;
        }
        // One row alone is above the cap: it cannot be read over the REST API.
        oversizedRows++;
        this.logger.warn(`"${tableName}" row at offset ${offset} is larger than ${formatLimit(sourceMaxResponseBytes())} and was skipped`);
        offset += 1;
        // Past the row that needed it, pages are full size again.
        pageSize = FULL_PAGE;
        smallRows = 0;
        continue;
      }
      // Every strategy but the CSV one (the last) returns parsed JSON.
      const jsonIsParsed = strategy !== CSV_STRATEGY;

      if (rows === null) break;
      if (rows === undefined && order.length && !after && offset === 0) {
        // The key may be what the source refuses.
        order = [];
        preferredStrategy = 0;
        continue;
      }
      if (rows === undefined) {
        warn?.(`Table "${tableName}": the source stopped answering after ${totalRows} row(s); the rest was not copied.`);
        this.logger.warn(`Skipping remaining pages of "${tableName}" after all strategies failed`);
        break;
      }
      if (!Array.isArray(rows) || rows.length === 0) break;

      const column = cursor();
      const last = column === undefined ? undefined : keyText(rows[rows.length - 1][column]);
      // Always the same page: the source does not take the start it is given.
      if (last !== undefined && last === after?.value) break;

      if (!firstPageLogged) {
        const sampleRow = rows[0];
        const rowKeys = Object.keys(sampleRow);
        const matched = rowKeys.filter((k) => localColumn.has(k));
        const extra = rowKeys.filter((k) => !localColumn.has(k));
        this.logger.log(
          `"${tableName}" first page: ${rows.length} rows, ` +
          `schema cols=${columnNames.length}, ` +
          `row keys=${rowKeys.length}, ` +
          `matched=${matched.length}` +
          (extra.length > 0 ? `, extra keys=[${extra.join(',')}]` : ''),
        );
        firstPageLogged = true;
      }

      const localRows = rows.map(toLocal);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const row of localRows) {
          const rowKeys = Object.keys(row);
          if (!rowKeys.length) continue;
          await this.insertSingleRow(client, target, rowKeys, row, typeMap, knownCols, jsonIsParsed);
        }
        await client.query('COMMIT');
        totalRows += rows.length;
      } catch (err: any) {
        await client.query('ROLLBACK').catch(() => {});
        this.logger.warn(
          `Batch insert failed for "${tableName}" at offset ${offset}: ${err.message}`,
        );

        const retryClient = await pool.connect();
        let savedRows = 0;
        let failCount = 0;
        try {
          for (const row of localRows) {
            try {
              const rowKeys = Object.keys(row);
              if (!rowKeys.length) continue;
              await this.insertSingleRow(retryClient, target, rowKeys, row, typeMap, knownCols, jsonIsParsed);
              savedRows++;
            } catch (rowErr: any) {
              failCount++;
              refused.add(rowErr);
              if (failCount <= 3) {
                this.logger.warn(
                  `Row insert failed in "${tableName}": ${rowErr.message} | row keys: ${Object.keys(row).join(',')}`,
                );
              }
            }
          }
          if (failCount > 3) {
            this.logger.warn(`"${tableName}": ${failCount} rows failed in batch at offset ${offset} (showing first 3)`);
          }
          totalRows += savedRows;
        } finally {
          retryClient.release();
        }

      } finally {
        client.release();
      }

      // Only an empty page ends the table: a source may give fewer rows at a time than asked for.
      if (last !== undefined) {
        after = { column: column!, value: last };
        offset = 0;
      } else {
        offset += rows.length;
      }
      smallRows -= rows.length;
      if (smallRows <= 0) pageSize = FULL_PAGE;
    }

    const strategyLabel = preferredStrategy >= 0 && preferredStrategy < this.STRATEGY_LABELS.length
      ? this.STRATEGY_LABELS[preferredStrategy]
      : 'PostgREST';

    if (oversizedRows > 0) {
      const message = `Table "${tableName}": ${oversizedRows} row(s) larger than ${formatLimit(sourceMaxResponseBytes())} were not copied.`;
      this.logger.warn(message);
      warn?.(message);
    }
    const refusal = refused.message(tableName);
    if (refusal) {
      this.logger.warn(refusal);
      warn?.(refusal);
    }
    if (totalRows === 0) {
      this.logger.warn(
        `Table "${tableName}": 0 rows imported via ${strategyLabel} — ` +
        `the table is either empty at the source or its rows are not readable over PostgREST`,
      );
    } else {
      this.logger.log(`Imported ${totalRows} rows into "${tableName}" via ${strategyLabel}`);
    }
    return { rowCount: totalRows, strategyLabel };
  }

  private generatedColumnCache?: Map<string, { at: number; cols: Set<string> }>;

  /** Columns of a destination table that Postgres computes itself (cached for a minute). */
  private async destGeneratedColumns(client: any, tableName: string): Promise<Set<string>> {
    const key = `${client?.host ?? ''}:${client?.port ?? ''}/${client?.database ?? ''}/${tableName}`;
    const cache = (this.generatedColumnCache ??= new Map());
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.cols;
    let cols = new Set<string>();
    try {
      const res = await client.query(
        `SELECT a.attname AS name
           FROM pg_attribute a
          WHERE a.attrelid = to_regclass(quote_ident($1))
            AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated <> ''`,
        [tableName],
      );
      cols = new Set<string>((res.rows ?? []).map((r: any) => String(r.name)));
    } catch {
      // Inside an aborted transaction or on an old server: fall back to no filtering.
    }
    cache.set(key, { at: Date.now(), cols });
    return cols;
  }

  private async insertSingleRow(
    client: any,
    tableName: string,
    keys: string[],
    row: Record<string, any>,
    typeMap: Record<string, string>,
    knownColumns?: Set<string>,
    /**
     * The row came from a JSON answer, so a json column's value is already parsed: a
     * JavaScript string there is a JSON string and is written as one. Off for rows
     * whose json columns hold JSON text (the direct copy, CSV).
     */
    jsonIsParsed = false,
  ) {
    // Generated columns (GENERATED ALWAYS AS ...) refuse a supplied value; the
    // destination computes them itself, so they are left out of the insert.
    const generated = await this.destGeneratedColumns(client, tableName);
    const filteredKeys = (knownColumns
      ? keys.filter((k) => knownColumns.has(k))
      : keys
    ).filter((k) => !generated.has(k));
    if (!filteredKeys.length) return;

    const cols = filteredKeys.map(quoteName).join(', ');
    const placeholders = filteredKeys.map((_, i) => `$${i + 1}`).join(', ');
    const values = filteredKeys.map((k) => {
      const v = row[k];
      if (v === null || v === undefined) return null;

      const pgType = (typeMap[k] || '').toLowerCase();

      if (pgType.endsWith('[]') || pgType.startsWith('_')) {
        // json[] / jsonb[] elements are JSON values, not text (#418).
        const jsonElements = /^_?jsonb?(\[\])?$/.test(pgType);
        if (Array.isArray(v)) {
          return this.jsonArrayToPgArray(v, jsonElements);
        }
        if (typeof v === 'string') {
          if (v.startsWith('{') && v.endsWith('}')) return v;
          try {
            const parsed = JSON.parse(v);
            if (Array.isArray(parsed)) return this.jsonArrayToPgArray(parsed, jsonElements);
          } catch {}
          return v;
        }
      }

      if (pgType === 'json' || pgType === 'jsonb') {
        // From a JSON answer "true" and true, or "123" and 123, are different values (#418).
        if (jsonIsParsed) return JSON.stringify(v);
        if (typeof v === 'string') {
          try {
            JSON.parse(v);
            return v;
          } catch {
            return JSON.stringify(v);
          }
        }
        return JSON.stringify(v);
      }

      if (typeof v === 'object' && !Array.isArray(v)) {
        return JSON.stringify(v);
      }

      if (Array.isArray(v)) {
        return JSON.stringify(v);
      }

      return v;
    });

    await client.query(
      // OVERRIDING SYSTEM VALUE keeps the source's ids in GENERATED ALWAYS AS IDENTITY
      // columns; it is accepted (and a no-op) for tables without one.
      `INSERT INTO ${quoteName(tableName)} (${cols}) OVERRIDING SYSTEM VALUE VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
      values,
    );
  }

  /**
   * A JSON array (what the REST API returns for an array column) as a Postgres
   * array literal. Nested arrays are further dimensions, except in json[] /
   * jsonb[], where every element, an array or an object included, is one JSON
   * value and is written as JSON text. `String(object)` used to send
   * "[object Object]", which Postgres refused as invalid json (#418).
   */
  private jsonArrayToPgArray(arr: any[], jsonElements = false): string {
    const quote = (str: string) => `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const elements = arr.map((item): string => {
      if (item === null || item === undefined) return 'NULL';
      if (jsonElements) return quote(JSON.stringify(item));
      if (Array.isArray(item)) return this.jsonArrayToPgArray(item);
      if (typeof item === 'object') return quote(JSON.stringify(item));
      return quote(String(item));
    });
    return `{${elements.join(',')}}`;
  }

  // ── Auth Import ───────────────────────────────────────

  private async importAuth(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
    progress: ImportProgress,
    projectName: string,
    onProgress?: (detail: string, percent: number) => Promise<void>,
  ) {
    let allUsers: SupabaseUser[] = [];
    let page = 1;
    // GoTrue answers `per_page` above 100 with a 500 ("Database error finding
    // users") on hosted projects, so pages stay at its documented ceiling.
    const perPage = SupabaseImportService.AUTH_USERS_PER_PAGE;

    while (true) {
      try {
        const { data } = await firstValueFrom(
          this.safeHttp.get(`${baseUrl}/auth/v1/admin/users`, {
            headers,
            params: { page, per_page: perPage },
            timeout: 30000,
          }),
        );
        const users: SupabaseUser[] = data?.users || data || [];
        if (!Array.isArray(users) || users.length === 0) break;
        allUsers.push(...users);
        if (users.length < perPage) break;
        page++;
      } catch (err: any) {
        if (page === 1) {
          throw new Error(
            `Failed to fetch Supabase auth users: ${err.message}`,
          );
        }
        // Earlier pages are already in hand; losing the rest silently would
        // look like a smaller project, so say which page stopped the listing.
        this.logger.warn(`Auth users page ${page} failed: ${err.message}`);
        progress.warnings.push(
          `Auth users page ${page} failed (${err.message}), so only the ${allUsers.length} user(s) listed before it were imported. Run a sync to fetch the rest.`,
        );
        break;
      }
    }

    this.logger.log(`Found ${allUsers.length} auth users to import`);
    if (allUsers.length === 0) {
      // "0 users" with no message looks like a project that has none. The usual cause is
      // a key that cannot list them (the anon key, or a project whose auth service is down).
      progress.warnings.push(
        'Auth: the source returned no users, so none were imported. If the project has users, check that the service role key was used and that its auth service is running, then run the import again.',
      );
    }

    // The admin API never returns password hashes. They come from the source
    // database, so only when its password was given.
    const hashes = await this.readSourcePasswordHashes(baseUrl, headers, project);

    let skippedNoEmail = 0;
    let skippedDeleted = 0;
    let skippedDuplicate = 0;
    let idClashes = 0;
    let banned = 0;
    let unsupportedHashes = 0;
    const toStash: PasswordHashEntry[] = [];

    const reps: ImportedRealmUser[] = [];
    for (const user of allUsers) {
      const email = user.email?.trim();
      if (!email) {
        progress.auth.skipped++;
        skippedNoEmail++;
        continue;
      }
      if (user.deleted_at) {
        progress.auth.skipped++;
        skippedDeleted++;
        continue;
      }

      const meta = user.user_metadata || {};
      const fullName = typeof meta.full_name === 'string' ? meta.full_name.trim() : '';
      // Keycloak 24's user profile requires both names; an empty one makes the
      // password grant fail with "Account is not fully set up".
      const local = email.split('@')[0] || 'user';
      const firstName = String(meta.first_name || fullName.split(' ')[0] || '').trim() || local;
      const lastName =
        String(meta.last_name || fullName.split(' ').slice(1).join(' ') || '').trim() || local;

      const bannedTo = banEnd(user.banned_until);
      const isBanned = bannedTo !== null;
      if (isBanned) banned++;

      reps.push({
        // The source's id, kept: rows, foreign keys and policies all name it,
        // and auth.uid() reports it once the user signs in here.
        id: user.id,
        username: email.toLowerCase(),
        email,
        firstName,
        lastName,
        enabled: !isBanned,
        // Only what the source confirmed. The token's email_verified claim is
        // read as proof the address belongs to the person holding it.
        emailVerified: !!user.email_confirmed_at,
        createdTimestamp: Date.parse(user.created_at) || undefined,
        // Both metadata documents, as the user had them: the realm's claim mappers copy
        // them into every token, which is what policies written against
        // `auth.jwt() -> 'app_metadata'` read.
        attributes: {
          app_metadata: [JSON.stringify(user.app_metadata ?? { provider: 'email', providers: ['email'] })],
          user_metadata: [JSON.stringify(user.user_metadata ?? {})],
          ...(bannedTo !== null && Number.isFinite(bannedTo) ? { banned_until: [new Date(bannedTo).toISOString()] } : {}),
        },
      });
    }

    // One user at a time took longer than the queue's no-progress window on a
    // large project, and a step that reports nothing for its whole duration is
    // indistinguishable from a wedged one. Batches, reported as they go.
    let lastReport = 0;
    for (let i = 0; i < reps.length; i += 100) {
      const batch = reps.slice(i, i + 100);
      const results = await this.importUserBatch(project.keycloakRealm, batch, progress);

      for (const rep of batch) {
        const result = results.get(rep.username);
        if (!result) continue; // counted and reported by importUserBatch
        if (result.action === 'ADDED') {
          progress.auth.users++;
          // A ban with an end date ends here too.
          const until = rep.attributes?.banned_until?.[0];
          if (until) {
            await this.bans
              ?.schedule(project.keycloakRealm, result.id ?? rep.id, Date.parse(until))
              .catch((err: any) => this.logger.warn(`End of the ban of ${rep.id} not recorded: ${err?.message ?? err}`));
          }
        } else {
          progress.auth.skipped++;
          skippedDuplicate++;
          if (result.id !== rep.id) idClashes++;
          // A sync: the user exists with their own id, so bring their metadata up to
          // date (the partial import leaves an existing user untouched). Best-effort.
          if (result.id === rep.id && rep.attributes) {
            try {
              await this.keycloak.setRealmUserMetadata(project.keycloakRealm, rep.id, {
                app_metadata: JSON.parse(rep.attributes.app_metadata?.[0] ?? '{}'),
                user_metadata: JSON.parse(rep.attributes.user_metadata?.[0] ?? '{}'),
              });
            } catch (err: any) {
              this.logger.warn(`Could not update metadata of "${rep.email}": ${err?.message ?? err}`);
            }
          }
        }

        // Only for the account that carries the source's id: a clash means the
        // address belongs to a different account here, and its password with it.
        const hash = hashes?.get(rep.id);
        if (!hash || result.id !== rep.id) continue;
        if (ImportedPasswordService.isSupportedHash(hash)) {
          toStash.push({ userId: rep.id, email: rep.email, hash });
        } else {
          unsupportedHashes++;
        }
      }

      const done = Math.min(i + batch.length, reps.length);
      if (onProgress && (Date.now() - lastReport > 5_000 || done === reps.length)) {
        lastReport = Date.now();
        await onProgress(
          `Importing auth users... (${done} of ${reps.length})`,
          55 + Math.round((done / reps.length) * 25),
        );
      }
    }

    if (toStash.length) {
      try {
        progress.auth.passwords = await this.importedPasswords.stash(project.id, toStash);
      } catch (err: any) {
        this.logger.warn(`Could not keep imported password hashes: ${err.message}`);
        progress.warnings.push(
          `Auth: passwords could not be carried over (${err.message}). Users can still sign in after a password reset.`,
        );
      }
    }

    if (hashes === null && reps.length > 0) {
      const why = project.supabaseDatabasePassword
        ? 'the source database could not be read'
        : 'reading them needs the source database password';
      progress.warnings.push(
        `Auth: passwords were not carried over, because ${why}. ` +
          'Users keep their accounts and ids and can sign in after a password reset; a sync with the database password brings the passwords over.',
      );
    }
    if (unsupportedHashes > 0) {
      progress.warnings.push(
        `Auth: ${unsupportedHashes} user(s) have a password in a format that cannot be verified here; they need a password reset.`,
      );
    }
    if (idClashes > 0) {
      progress.warnings.push(
        `Auth: ${idClashes} user(s) already existed in this project under a different id, so rows that reference them through auth.uid() will not match until they are relinked.`,
      );
    }
    if (banned > 0) {
      progress.warnings.push(
        `Auth: ${banned} user(s) banned at the source were imported disabled.`,
      );
    }
    if (skippedNoEmail > 0) {
      progress.warnings.push(
        `Auth: ${skippedNoEmail} user(s) skipped (no email address).`,
      );
    }
    if (skippedDeleted > 0) {
      progress.warnings.push(
        `Auth: ${skippedDeleted} user(s) skipped (deleted at the source).`,
      );
    }
    if (skippedDuplicate > 0) {
      progress.warnings.push(
        `Auth: ${skippedDuplicate} user(s) skipped (already exists in Keycloak).`,
      );
    }
  }

  /**
   * Create a batch of users, keyed in the result by username. A single bad
   * user fails the whole batch, so a failed batch is retried one user at a
   * time rather than losing the other ninety-nine.
   */
  /** How long to wait between attempts while Keycloak is unavailable (replaced in tests). */
  protected keycloakWait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /**
   * Run a Keycloak call, waiting out an unavailable Keycloak (a timeout or an open circuit, for
   * as long as its Retry-After says, at most a minute at a time) instead of giving up at once.
   * After `attempts` tries the last {@link KeycloakUnavailableError} is thrown.
   */
  private async waitingForKeycloak<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (!isKeycloakUnavailable(err) || attempt >= attempts) throw err;
        const waitMs = Math.min(60_000, Math.max(1, (err as KeycloakUnavailableError).retryAfterSeconds) * 1000);
        this.logger.warn(
          `Keycloak unavailable during the user import (${(err as KeycloakUnavailableError).reason}); waiting ${waitMs / 1000} s (attempt ${attempt}/${attempts})`,
        );
        await this.keycloakWait(waitMs);
      }
    }
  }

  private async importUserBatch(
    realm: string,
    batch: ImportedRealmUser[],
    progress: ImportProgress,
  ): Promise<Map<string, ImportedRealmUserResult>> {
    const out = new Map<string, ImportedRealmUserResult>();
    const record = (results: ImportedRealmUserResult[]) => {
      for (const r of results) out.set(r.username.toLowerCase(), r);
    };

    try {
      record(await this.waitingForKeycloak(() => this.keycloak.importRealmUsers(realm, batch)));
      return out;
    } catch (err: any) {
      // Keycloak still not answering after the waits: the import fails here, loudly, rather
      // than reporting a hundred users as skipped.
      if (isKeycloakUnavailable(err)) throw err;
      if (batch.length > 1) {
        this.logger.warn(`A batch of ${batch.length} users failed (${describeKeycloakError(err)}); retrying one by one`);
      }
    }

    for (const rep of batch) {
      try {
        // A busy or restarting identity service is retried; anything else is a
        // real answer about this user and is reported with its status and body.
        record(
          await this.waitingForKeycloak(() =>
            withTransientRetry(() => this.keycloak.importRealmUsers(realm, [rep]), {
              retries: 3,
              baseMs: 800,
              isRetryable: (e: any) => !isKeycloakUnavailable(e) && isTransientUserError(e),
            }),
          ),
        );
      } catch (err: any) {
        if (isKeycloakUnavailable(err)) throw err;
        const why = describeKeycloakError(err);
        this.logger.warn(`Failed to import user "${rep.email}": ${why}`);
        progress.auth.skipped++;
        progress.warnings.push(`Auth user "${rep.email}" was not imported: ${why}`);
      }
    }
    return out;
  }

  /**
   * Password hashes from the source's auth.users, by user id. Null when they
   * cannot be read: no database password, or the database is unreachable.
   */
  private async readSourcePasswordHashes(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
  ): Promise<Map<string, string> | null> {
    const pwd: string | undefined = project.supabaseDatabasePassword;
    if (!pwd) return null;
    const jwt = headers['Authorization']?.replace(/^Bearer\s+/i, '') || headers['apikey'];
    const ref = this.resolveSupabaseProjectRef(baseUrl, jwt || '');
    if (!ref) return null;

    const pool = await this.openSupabaseSourcePool(ref, pwd);
    if (!pool) return null;
    try {
      const { rows } = await pool.query<{ id: string; encrypted_password: string }>(
        `select id::text as id, encrypted_password
           from auth.users
          where encrypted_password is not null and encrypted_password <> ''`,
      );
      return new Map(rows.map((r) => [r.id, r.encrypted_password]));
    } catch (err: any) {
      this.logger.warn(`Could not read password hashes from the source: ${err.message}`);
      return null;
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  // ── Storage Import ────────────────────────────────────

  private async importStorage(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
    progress: ImportProgress,
    jobId = "",
    onProgress?: (detail: string, percent: number) => Promise<void>,
  ) {
    let buckets: SupabaseBucket[] = [];

    try {
      const { data } = await firstValueFrom(
        this.safeHttp.get(`${baseUrl}/storage/v1/bucket`, {
          headers,
          timeout: 60000,
        }),
      );
      buckets = data || [];
    } catch (err: any) {
      throw new Error(`Failed to fetch storage buckets: ${err.message}`);
    }

    // Owners, ids, timestamps and the row-level security policies live in the
    // source database, not behind the storage API; with the password they
    // come across too, so the facade can apply the app's own policies here.
    const sourceCatalog = await this.loadSourceStorageCatalog(baseUrl, headers, project);
    // The plan's storage left to this import, taken as bytes arrive by every object it copies (SEC-64).
    const budget = await this.storageBudget(project);

    for (const bucket of buckets) {
      const logicalBucketName = (bucket.name || bucket.id || '').trim();
      if (!logicalBucketName) {
        this.logger.warn('Skipping storage bucket with empty name and id');
        continue;
      }

      // Step 1: create the bucket (it's OK if it already exists from a previous
      // import attempt — we still want to import/overwrite the objects inside).
      try {
        await this.storage.createBucket(
          project.id,
          undefined,
          logicalBucketName,
          bucket.public,
        );
        progress.storage.buckets++;
      } catch (err: any) {
        // A bucket of another name under the same storage name is not this one: its files must not be mixed in.
        const isConflict =
          !(err instanceof BucketNameInUseException) &&
          (err?.status === 409 ||
            err?.response?.statusCode === 409 ||
            (err?.message || '').toLowerCase().includes('already exists'));

        if (isConflict) {
          // Bucket already exists — that's fine, proceed to import objects
          this.logger.log(
            `Bucket "${logicalBucketName}" already exists — proceeding to sync objects`,
          );
          progress.storage.buckets++;
        } else {
          // Any other error: skip this bucket entirely
          this.logger.warn(
            `Failed to create bucket "${logicalBucketName}": ${err.message}`,
          );
          progress.warnings.push(
            `Bucket "${logicalBucketName}" import failed: ${err.message}`,
          );
          continue;
        }
      }

      const supabaseBucketId = (bucket.id || bucket.name || logicalBucketName).trim();

      // Step 2: list and upload all objects (putObject overwrites existing keys)
      try {
        const objects = await this.listSupabaseObjects(
          baseUrl,
          headers,
          supabaseBucketId,
        );

        progress.storage.expectedObjects =
          (progress.storage.expectedObjects ?? 0) + objects.length;
        let copiedHere = 0;

        // Tens of gigabytes take hours. Without a heartbeat the step looks
        // identical to a hung one, both to the operator watching and to the
        // queue's no-progress guard, which would force-fail a healthy import
        // half an hour into the copy.
        const bucketIndex = buckets.indexOf(bucket) + 1;
        let lastReport = 0;
        const report = async (force = false) => {
          if (!onProgress) return;
          if (!force && Date.now() - lastReport < 5_000) return;
          lastReport = Date.now();
          const share = objects.length ? copiedHere / objects.length : 1;
          const overall = (bucketIndex - 1 + share) / Math.max(buckets.length, 1);
          await onProgress(
            `Copying "${logicalBucketName}" (${copiedHere}/${objects.length} files, bucket ${bucketIndex}/${buckets.length})`,
            85 + Math.round(overall * 10),
          );
        };
        await report(true);

        // Copy several objects at once: one at a time turns tens of gigabytes
        // into many hours of mostly-idle waiting on network round trips. The
        // bodies stream through, so concurrency costs bandwidth, not heap.
        const copyOne = async (obj: SupabaseStorageObject) => {
          try {
            await this.copySourceObject(
              baseUrl,
              headers,
              project,
              supabaseBucketId,
              logicalBucketName,
              obj,
              budget,
              ownerMetaFor(sourceCatalog?.objects.get(`${supabaseBucketId}/${obj.name}`)),
            );
            progress.storage.objects++;
            copiedHere++;
            await report();
          } catch (err: any) {
            // A quota rejection is not a per-object problem — every remaining
            // file will fail identically. Skipping them one by one would end in
            // a "successful" import that is quietly missing data, so stop here
            // and let the operator raise the plan and re-run.
            if (isStorageLimit(err)) throw err;

            this.logger.warn(
              `Failed to import object "${obj.name}" from bucket "${logicalBucketName}": ${err.message}`,
            );
            progress.warnings.push(this.objectFailure(logicalBucketName, obj.name, err));
          }
        };

        const queue = [...objects];
        const workers = Array.from(
          { length: Math.min(SupabaseImportService.STORAGE_CONCURRENCY, queue.length) },
          async () => {
            for (let next = queue.shift(); next; next = queue.shift()) {
              if (this.isJobCancelled(jobId)) return;
              await copyOne(next);
            }
          },
        );
        await Promise.all(workers);

        if (copiedHere < objects.length && !this.isJobCancelled(jobId)) {
          progress.warnings.push(
            `Bucket "${logicalBucketName}": ${copiedHere} of ${objects.length} objects copied — ` +
              `${objects.length - copiedHere} missing. Re-run the import to retry them.`,
          );
        }
      } catch (err: any) {
        this.logger.warn(
          `Failed to list/upload objects for bucket "${logicalBucketName}": ${err.message}`,
        );
        progress.warnings.push(
          `Bucket "${logicalBucketName}" object sync failed: ${err.message}`,
        );
      }
    }

    if (!this.isJobCancelled(jobId)) {
      await this.applySourceStorageCatalog(project, sourceCatalog, progress);
    }
  }

  /**
   * The source's `storage` catalog: bucket rows, object rows (keyed
   * `<bucket id>/<name>`) and the policies on both tables. Needs the database
   * password; without it the import still copies every file, just without
   * owners and policies, and the project stays on the preset access rules.
   */
  private async loadSourceStorageCatalog(
    baseUrl: string,
    headers: Record<string, string>,
    project: any,
  ): Promise<SourceStorageCatalog | null> {
    const pwd: string | undefined = project?.supabaseDatabasePassword;
    if (!pwd) return null;
    const jwt = headers['Authorization']?.replace(/^Bearer\s+/i, '') || headers['apikey'];
    const ref = this.resolveSupabaseProjectRef(baseUrl, jwt || '');
    if (!ref) return null;
    const pool = await this.openSupabaseSourcePool(ref, pwd);
    if (!pool) return null;
    try {
      const { rows: buckets } = await pool.query<SourceStorageBucket>(SOURCE_STORAGE_BUCKETS_SQL);
      let objectRows: SourceStorageObject[];
      try {
        ({ rows: objectRows } = await pool.query<SourceStorageObject>(SOURCE_STORAGE_OBJECTS_SQL));
      } catch {
        ({ rows: objectRows } = await pool.query<SourceStorageObject>(SOURCE_STORAGE_OBJECTS_LEGACY_SQL));
      }
      const objects = new Map<string, SourceStorageObject>();
      for (const row of objectRows) objects.set(`${row.bucket_id}/${row.name}`, row);
      let policies: SourceStoragePolicy[] = [];
      try {
        ({ rows: policies } = await pool.query<SourceStoragePolicy>(SOURCE_STORAGE_POLICIES_SQL));
      } catch (err: any) {
        this.logger.warn(`Could not read storage policies from the source: ${err.message}`);
      }
      this.logger.log(
        `Source storage catalog: ${buckets.length} bucket(s), ${objects.size} object row(s), ${policies.length} policy(ies)`,
      );
      return { buckets, objects, policies };
    } catch (err: any) {
      this.logger.warn(`Could not read the source storage catalog: ${err.message}`);
      return null;
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  /**
   * Writes the source's storage rows and policies into the project database
   * and, when policies came across, switches the project's storage
   * authorisation to them (`storageAuthz = 'rls'`).
   *
   * The catalog tables come from the RLS bootstrap, re-run here because a
   * project provisioned before they existed will not have them. Failures are
   * reported as warnings: the files are already in place by this point.
   */
  private async applySourceStorageCatalog(
    project: any,
    source: SourceStorageCatalog | null,
    progress: ImportProgress,
  ): Promise<void> {
    if (!source) return;
    try {
      await this.projectsService.ensureRlsBootstrap(project.id);
    } catch (err: any) {
      this.logger.warn(`Storage catalog: RLS bootstrap not applied for ${project.id}: ${err.message}`);
    }

    const pool = new Pool({
      host: project.dbHost || 'postgres',
      ssl: platformPgSsl(project.dbHost || 'postgres'),
      port: project.dbPort || 5432,
      database: project.dbName,
      user: project.dbUser,
      password: project.dbPassword,
      max: 2,
      statement_timeout: 120_000,
      connectionTimeoutMillis: 15_000,
    });
    let policiesApplied = 0;
    try {
      const { rows: probe } = await pool.query<{ ok: boolean }>(`select to_regclass('storage.objects') is not null as ok`);
      if (!probe[0]?.ok) {
        progress.warnings.push(
          'Storage policies and owners were not copied: the project database has no storage catalog yet. ' +
            'Run POST /projects/:id/ensure-rls-bootstrap, then the storage catalog backfill.',
        );
        return;
      }

      const bucketIdToName = new Map<string, string>();
      for (const bucket of source.buckets) {
        const name = logicalBucketName(bucket);
        if (!name) continue;
        bucketIdToName.set(bucket.id, name);
        await pool.query(DEST_UPSERT_BUCKET_SQL, destBucketParams(bucket));
      }
      let objectRows = 0;
      for (const object of source.objects.values()) {
        try {
          await pool.query(DEST_UPSERT_OBJECT_SQL, destObjectParams(object, bucketIdToName));
          objectRows++;
        } catch (err: any) {
          this.logger.debug(`Storage catalog row "${object.bucket_id}/${object.name}" not copied: ${err.message}`);
        }
      }

      const { rows: uid } = await pool.query<{ returns: string }>(DESTINATION_UID_RETURN_SQL);
      const castAuthUid = (uid[0]?.returns || '').toLowerCase() === 'text';
      for (const role of extraRolesIn(source.policies)) {
        await pool.query(createRoleIfAbsentSql(role)).catch(() => undefined);
      }
      const failures: string[] = [];
      for (const statement of buildStoragePolicyStatements(source.policies, { castAuthUid })) {
        try {
          // One query string = one implicit transaction: a CREATE that fails rolls the DROP
          // back, so a policy is replaced or left as it was, never removed (two pool.query
          // calls could even run on different connections).
          await pool.query(`${statement.drop};
${statement.create}`);
          policiesApplied++;
        } catch (err: any) {
          failures.push(`${statement.name}: ${err.message}`);
        }
      }
      if (failures.length) {
        progress.warnings.push(
          `${failures.length} storage policy(ies) could not be replayed: ${failures.slice(0, 3).join(' | ')}`,
        );
      }
      this.logger.log(
        `Storage catalog copied for ${project.id}: ${bucketIdToName.size} bucket(s), ${objectRows} object row(s), ${policiesApplied} policy(ies)`,
      );
    } catch (err: any) {
      this.logger.warn(`Storage catalog not copied for ${project.id}: ${err.message}`);
      progress.warnings.push(`Storage policies and owners were not copied: ${err.message}`);
      return;
    } finally {
      await pool.end().catch(() => undefined);
    }

    if (policiesApplied > 0) {
      try {
        await this.prisma.project.update({ where: { id: project.id }, data: { storageAuthz: 'rls' } });
        this.logger.log(`Project ${project.id} storage authorisation set to "rls" (${policiesApplied} policies copied)`);
      } catch (err: any) {
        progress.warnings.push(`Storage policies were copied but the project could not be switched to them: ${err.message}`);
      }
    }
  }

  private async listSupabaseObjects(
    baseUrl: string,
    headers: Record<string, string>,
    bucketId: string,
    prefix = '',
    seenPaths?: Set<string>,
  ): Promise<SupabaseStorageObject[]> {
    const allObjects: SupabaseStorageObject[] = [];
    // seenPaths is shared across all recursive calls for the same bucket
    const seen = seenPaths ?? new Set<string>();

    try {
      // Paginate through all items at this prefix level
      const limit = 1000;
      let offset = 0;
      const allItems: any[] = [];

      while (true) {
        // A dropped page is invisible damage: the copy loop would faithfully
        // transfer a truncated list and report success. Retry hard, and if a
        // page still cannot be read, fail the bucket rather than return part
        // of it.
        let data: any;
        let lastErr: any;
        for (let attempt = 1; attempt <= 4; attempt++) {
          try {
            ({ data } = await firstValueFrom(
              this.safeHttp.post(
                `${baseUrl}/storage/v1/object/list/${encodeURIComponent(bucketId)}`,
                { prefix, limit, offset },
                { headers, timeout: 60000 },
              ),
            ));
            lastErr = undefined;
            break;
          } catch (err: any) {
            lastErr = err;
            if (attempt < 4) {
              await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
            }
          }
        }
        if (lastErr) {
          throw new Error(
            `Could not list objects at offset ${offset} of bucket "${bucketId}"` +
              (prefix ? ` prefix "${prefix}"` : '') +
              `: ${lastErr.message}`,
          );
        }

        if (!Array.isArray(data) || data.length === 0) break;
        allItems.push(...data);
        if (data.length < limit) break;
        offset += limit;
      }

      for (const item of allItems) {
        // A real file has a non-null, non-empty id
        const isFile =
          item.id !== null && item.id !== undefined && item.id !== '';

        if (isFile) {
          const fullPath = prefix ? `${prefix}${item.name}` : item.name;
          // Deduplicate: some Supabase versions return a file both at root
          // level (with its full path) and again inside its folder prefix.
          if (!seen.has(fullPath)) {
            seen.add(fullPath);
            allObjects.push({ ...item, name: fullPath });
          }
        } else if (item.name) {
          // Virtual folder placeholder — recurse into it
          const folderPrefix = prefix
            ? `${prefix}${item.name}/`
            : `${item.name}/`;
          const nested = await this.listSupabaseObjects(
            baseUrl,
            headers,
            bucketId,
            folderPrefix,
            seen,
          );
          allObjects.push(...nested);
        }
      }
    } catch (err: any) {
      // Deliberately not swallowed. Returning what was gathered so far would
      // hand the copy loop a short list and call the result complete.
      throw new Error(
        `Failed to list objects in bucket "${bucketId}"` +
          (prefix ? ` prefix "${prefix}"` : '') +
          `: ${err.message}`,
      );
    }

    return allObjects;
  }

  /**
   * Copy one object from the source into the project, bounded by the bytes that actually arrive (SEC-64): at most
   * the size the download states (Content-Length, else the listing's size when it is above zero, else a small limit
   * for an unsized object), never above the bucket's file size limit or MIGRATION_SOURCE_MAX_OBJECT_BYTES; the bytes
   * are taken from the plan's remaining storage as they arrive (shared by the objects copied at once); and the copy
   * stops after 5 minutes without data or when it runs slower than the accepted rate. A stopped object is not kept
   * and the copy throws ObjectCopyStopped; a storage-limit stop names the limit, so the caller stops as it did.
   */
  private async copySourceObject(
    baseUrl: string,
    headers: Record<string, string>,
    project: { id: string },
    sourceBucketId: string,
    bucketName: string,
    obj: SupabaseStorageObject,
    budget: StorageBudget,
    meta: Record<string, string>,
  ): Promise<void> {
    if (budget.unknown) {
      // Without the plan's figure nothing is stored; the wording must not read as a limit hit, which stops the bucket.
      throw new ObjectCopyStopped('quota_unknown', "the plan's remaining storage could not be read");
    }
    const abort = new AbortController();
    const opened = await this.openSupabaseObjectStream(baseUrl, headers, sourceBucketId, obj.name, abort.signal);
    const stated = statedSize(opened.size) ?? statedSize(obj.metadata?.size);
    const bucketLimit = await this.storage.bucketFileSizeLimit(project.id, bucketName).catch(() => null);
    const ceiling = Math.min(sourceMaxObjectBytes(), bucketLimit && bucketLimit > 0 ? bucketLimit : Infinity);
    const limit = Math.min(ceiling, stated ?? sourceUndeclaredObjectBytes());
    if (stated !== undefined && stated > ceiling) {
      abort.abort();
      opened.stream.destroy();
      throw new ObjectCopyStopped('too_large', `it is larger than the ${formatLimit(ceiling)} allowed for one object here`);
    }
    const limited = limitObjectStream(opened.stream, {
      limit,
      limitLabel: formatLimit(limit),
      budget,
      wallMs: objectWallMs(limit),
      onStop: () => abort.abort(),
    });
    try {
      await this.storage.uploadObjectStream(
        project.id,
        undefined,
        bucketName,
        obj.name,
        limited.stream,
        stated ?? 0,
        obj.metadata?.mimetype || opened.contentType || 'application/octet-stream',
        meta,
      );
    } catch (err) {
      budget.give(limited.taken());
      abort.abort();
      limited.stream.destroy();
      // A multipart upload the stop cut short leaves parts behind; nothing of the object is kept.
      await this.storage.discardIncompleteUpload(project.id, bucketName, obj.name).catch(() => undefined);
      // The upload may report the aborted download rather than why it was stopped; the stop reason wins.
      throw limited.stopped() ?? err;
    }
  }

  /** A failed object in the import warnings: a stopped one as skipped with its reason. */
  private objectFailure(bucketName: string, name: string, err: any): string {
    return err instanceof ObjectCopyStopped && err.reason !== 'quota'
      ? `Storage object "${bucketName}/${name}" was skipped: ${err.message}.`
      : `Storage object "${bucketName}/${name}" failed: ${err?.message}`;
  }

  /**
   * The plan's remaining storage for the project's team, looked up by the project id (the import job carries no
   * team). No limit only when the plan has none; when the team or the figure cannot be read, the budget fails
   * closed and every object is skipped with a warning.
   */
  private async storageBudget(project: { id: string }): Promise<StorageBudget> {
    try {
      const owner = await this.prisma.project.findUnique({ where: { id: project.id }, select: { teamId: true } });
      if (!owner?.teamId) throw new Error('project has no team');
      return new StorageBudget(await this.storage.storageHeadroom(owner.teamId));
    } catch (err: any) {
      this.logger.warn(`Storage import for project ${project.id}: remaining storage unreadable (${err?.message}); objects are skipped`);
      return StorageBudget.unreadable();
    }
  }

  /**
   * Open the source object as a stream rather than reading it into a Buffer.
   *
   * Buckets allow objects up to 500 MB, and objects are copied concurrently, so
   * buffering would put gigabytes on a 2 GiB heap. Streaming keeps memory flat
   * regardless of object size or concurrency. The reported size comes back with
   * the stream because storage needs it before the body is consumed.
   */
  private async openSupabaseObjectStream(
    baseUrl: string,
    headers: Record<string, string>,
    bucketId: string,
    objectPath: string,
    signal?: AbortSignal,
  ): Promise<{ stream: Readable; size: number; contentType?: string }> {
    const encodedPath = objectPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');

    const response = await firstValueFrom(
      this.safeHttp.get(
        `${baseUrl}/storage/v1/object/${encodeURIComponent(bucketId)}/${encodedPath}`,
        {
          // The bytes as stored: the length the server states is then the length that arrives.
          headers: { ...headers, 'Accept-Encoding': 'identity' },
          responseType: 'stream',
          timeout: 300000,
          // The body is bounded by limitObjectStream (bytes, storage left, time), not here.
          maxContentLength: Infinity,
          maxBodyLength: Infinity,
          ...(signal ? { signal } : {}),
        },
      ),
    );

    const declared = Number(response.headers?.['content-length'] ?? 0);
    return {
      stream: response.data as Readable,
      size: Number.isFinite(declared) ? declared : 0,
      contentType:
        typeof response.headers?.['content-type'] === 'string'
          ? (response.headers['content-type'] as string)
          : undefined,
    };
  }
}
