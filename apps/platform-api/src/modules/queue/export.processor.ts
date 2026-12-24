import { DEDICATED_ADMIN_SELECT, DedicatedAdminRecord } from '../projects/admin-login';
import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { BootTaskService } from '../cluster/boot-task.service';
import { ConfigService } from '@nestjs/config';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { createReadStream, createWriteStream } from 'fs';
import { Client } from 'pg';
import { dirname, join, relative } from 'path';
import { tmpdir } from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { pipeline } from 'stream/promises';
import archiver = require('archiver');
import { FILE_DETAILS, fileDetails, type StoredFileDetails } from '../projects/backups/archive-storage';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from '../projects/project-activity.service';
import { EXPORT_QUEUE } from './queue.module';
import { BackupOffsiteService } from '../projects/backups/backup-offsite.service';
import { TABLE_COUNTS_ENTRY, collectTableCounts } from '../projects/backups/table-counts';
import { ENCRYPTED_SUFFIX, createEncryptStream, getBackupKey } from '../projects/backups/backup-crypto';
import { envFlag, envInt } from '../projects/backups/backup-env';
import { redactSecrets } from './export-redact';
import { buildExportDumpArgs } from '../projects/backups/archive-restore-sql';
import {
  AdminLogin,
  adminLoginFromEnv,
  dumpFailureReason,
  resolveDumpLogin,
} from '../projects/backups/dump-login';
import { platformPgChildEnv, platformPgSsl } from '../../common/pg/pg-ssl';

const execFileAsync = promisify(execFile);

export interface ExportJobData {
  projectId: string;
  userId?: string;
  includeDatabase: boolean;
  includeAuth: boolean;
  includeStorage: boolean;
  includeConfig: boolean;
  /** Scheduled daily backup: artifact goes to the auto-backup bucket (14-day retention)
   *  instead of the manual-export bucket (24h TTL). */
  autoBackup?: boolean;
}

export interface ExportJobProgress {
  step:
    | 'database'
    | 'auth'
    | 'storage'
    | 'metadata'
    | 'packaging'
    | 'completed'
    | 'failed';
  detail: string;
  percent: number;
  error?: string;
}

export interface ExportJobResult {
  bucket: string;
  objectKey: string;
  filename: string;
  size: number;
  /** What the Storage part of the archive actually holds (absent when Storage was not exported). */
  storage?: { buckets: number; objects: number; bytes: number; skipped?: string; missing?: number };
  /** Parts that were asked for and are not in the archive, in the reader's words. */
  notIncluded?: string[];
}

/** An active job older than this with no progress is an orphan of a dead process. */
const STALE_AFTER_MS = Number.parseInt(process.env.IMPORT_STALE_AFTER_MS ?? '', 10) || 30 * 60_000;

function isStale(job: { processedOn?: number; timestamp?: number }): boolean {
  const startedAt = job.processedOn ?? job.timestamp ?? 0;
  return Date.now() - startedAt >= STALE_AFTER_MS;
}

/** Files in a row that cannot be read before the store itself is taken to be down. */
const MAX_UNREADABLE_IN_A_ROW = 20;

@Injectable()
@Processor(EXPORT_QUEUE, {
  concurrency: 1,
  lockDuration: 60_000,
  stalledInterval: 15_000,
  maxStalledCount: 2,
})
export class ExportProcessor extends WorkerHost {
  private readonly logger = new Logger(ExportProcessor.name);
  private readonly exportBucket = 'bf-platform-exports';
  private readonly autoBackupBucket = 'bf-platform-auto-backups';

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly storage: StorageService,
    private readonly keycloak: KeycloakAdminService,
    private readonly activity: ProjectActivityService,
    @InjectQueue(EXPORT_QUEUE) private readonly exportQueue: Queue,
    private readonly offsite: BackupOffsiteService,
    // Optional so a hand-built instance in a test needs no cluster module.
    @Optional() private readonly bootTasks?: BootTaskService,
  ) {
    super();
  }

  /**
   * Jobs a dead process left "active" are failed so their owners hear about
   * it — but only jobs that have been active long enough to be orphans. A
   * job a sibling replica started a minute ago is not stale, and failing
   * every active job on boot would kill a running export on every deploy
   * once there is more than one process. The first replica to boot does the
   * sweep; the others skip it.
   */
  @OnWorkerEvent('ready')
  async onReady() {
    this.logger.log('Export worker is ready');
    if (!((await this.bootTasks?.claim('export-stale-jobs')) ?? true)) return;
    try {
      const active = await this.exportQueue.getActive();
      let cleaned = 0;
      for (const job of active) {
        if (!isStale(job)) continue;
        try {
          await job.moveToFailed(
            new Error('Stale export job recovered after server restart'),
            job.token || '0',
            true,
          );
          cleaned++;
          this.logger.warn(`Cleaned stale active export job ${job.id}`);
        } catch {}
      }
      if (cleaned > 0) {
        this.logger.warn(`Recovered ${cleaned} stale active export job(s)`);
      }
    } catch (err: any) {
      this.logger.warn(`Export stale job cleanup failed: ${err.message}`);
    }
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.error(`Export worker error: ${error.message}`, error.stack);
  }

  async process(job: Job<ExportJobData>): Promise<ExportJobResult> {
    const project = await this.prisma.project.findFirst({
      where: { id: job.data.projectId, status: 'ACTIVE' },
      // A dedicated instance is dumped with its own admin login (null on the shared cluster).
      include: { infrastructure: DEDICATED_ADMIN_SELECT },
    });
    if (!project) {
      // Deleted or paused since it was queued: trying again cannot help.
      throw new UnrecoverableError('Project not found');
    }

    const tempRoot = await mkdtemp(join(tmpdir(), 'basefyio-export-'));
    const dbDir = join(tempRoot, 'database');
    const authDir = join(tempRoot, 'auth');
    const storageDir = join(tempRoot, 'storage');
    const metadataDir = join(tempRoot, 'metadata');
    const zipPath = join(tempRoot, 'project-export.zip');

    await mkdir(dbDir, { recursive: true });
    await mkdir(authDir, { recursive: true });
    await mkdir(storageDir, { recursive: true });
    await mkdir(metadataDir, { recursive: true });

    // The archive is still worth keeping without one of these, but nobody should learn it from a restore.
    const notIncluded: string[] = [];

    try {
      await this.activity.append(project.id, {
        userId: job.data.userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: 'Project export started',
      });

      if (job.data.includeDatabase) {
        await job.updateProgress({
          step: 'database',
          detail: 'Exporting PostgreSQL database',
          percent: 10,
        } satisfies ExportJobProgress);
        await this.exportDatabase(project, join(dbDir, 'dump.sql'), join(dbDir, 'tables.json'));
      }

      if (job.data.includeAuth) {
        await job.updateProgress({
          step: 'auth',
          detail: 'Exporting auth realm and users',
          percent: 35,
        } satisfies ExportJobProgress);
        // Best-effort: a legacy project may reference a Keycloak realm that no
        // longer exists (getRealmInfo throws "Network response was not OK").
        // Don't let that abort the whole backup — the database dump matters most.
        try {
          await this.exportAuth(project.id, project.keycloakRealm, authDir);
        } catch (err: any) {
          notIncluded.push('users and sign-in settings');
          this.logger.warn(
            `Auth export skipped for "${project.slug}" (realm "${project.keycloakRealm}"): ${err?.message}`,
          );
          await writeFile(
            join(authDir, 'auth-export-skipped.txt'),
            `Auth export skipped: realm "${project.keycloakRealm}" was unavailable.\nReason: ${err?.message ?? 'unknown'}\n`,
            'utf8',
          );
        }
      }

      let storageSummary: ExportJobResult['storage'];
      if (job.data.includeStorage) {
        await job.updateProgress({
          step: 'storage',
          detail: 'Exporting storage buckets and objects',
          percent: 55,
        } satisfies ExportJobProgress);
        try {
          storageSummary = await this.exportStorage(project.id, storageDir);
          if (storageSummary.missing) notIncluded.push(`${storageSummary.missing} stored file(s)`);
        } catch (err: any) {
          notIncluded.push('stored files');
          storageSummary = { buckets: 0, objects: 0, bytes: 0, skipped: err?.message ?? 'unknown' };
          this.logger.warn(
            `Storage export skipped for "${project.slug}": ${err?.message}`,
          );
          await writeFile(
            join(storageDir, 'storage-export-skipped.txt'),
            `Storage export skipped.\nReason: ${err?.message ?? 'unknown'}\n`,
            'utf8',
          );
        }
      }

      if (job.data.includeConfig) {
        await job.updateProgress({
          step: 'metadata',
          detail: 'Exporting project metadata',
          percent: 80,
        } satisfies ExportJobProgress);
        // Best-effort: never let optional metadata abort the whole backup.
        try {
          await this.exportMetadata(project.id, metadataDir);
        } catch (err: any) {
          notIncluded.push('project settings');
          this.logger.warn(`Metadata export skipped for "${project.slug}": ${err?.message}`);
          await writeFile(
            join(metadataDir, 'metadata-export-skipped.txt'),
            `Metadata export skipped.\nReason: ${err?.message ?? 'unknown'}\n`,
            'utf8',
          );
        }
      }

      await job.updateProgress({
        step: 'packaging',
        detail: 'Packaging export archive',
        percent: 92,
      } satisfies ExportJobProgress);

      const isAuto = job.data.autoBackup === true;
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = isAuto
        ? `auto-backup-${project.slug}-${timestamp}.zip`
        : `project-export-${project.slug}-${timestamp}.zip`;
      const targetBucket = isAuto ? this.autoBackupBucket : this.exportBucket;
      const objectKey = `${project.id}/${job.id}-${filename}`;

      await this.createZipArchive(tempRoot, zipPath, job.data.includeDatabase);
      await this.storage.ensurePlatformBucket(targetBucket);

      // Optional encryption at rest for the nightly archive (BACKUP_ENCRYPT_LOCAL=true
      // together with BACKUP_ENC_KEY). Manual exports are downloaded by people
      // and stay plain zips.
      const localKey = isAuto && envFlag('BACKUP_ENCRYPT_LOCAL', false) ? getBackupKey() : null;
      let uploadPath = zipPath;
      let storedKey = objectKey;
      let storedName = filename;
      if (localKey) {
        uploadPath = `${zipPath}${ENCRYPTED_SUFFIX}`;
        await pipeline(createReadStream(zipPath), createEncryptStream(localKey), createWriteStream(uploadPath));
        storedKey = `${objectKey}${ENCRYPTED_SUFFIX}`;
        storedName = `${filename}${ENCRYPTED_SUFFIX}`;
      }

      const uploaded = await this.storage.uploadPlatformFileFromPath(
        targetBucket,
        storedKey,
        uploadPath,
        localKey ? 'application/octet-stream' : 'application/zip',
      );

      if (isAuto) {
        // Off-site copy while the file is still on disk. Best-effort: a slow or
        // missing remote never fails the backup, and the nightly reconcile
        // copies whatever this misses.
        const copy = await this.offsite.copyFile({
          kind: 'AUTO_BACKUP',
          projectId: project.id,
          localBucket: targetBucket,
          localKey: storedKey,
          localPath: uploadPath,
          size: uploaded.size,
        });
        if (copy === 'uploaded') {
          await this.activity.append(project.id, {
            userId: job.data.userId,
            kind: ProjectActivityKind.PROJECT_BACKUP_OFFSITE_COPIED,
            title: 'Daily auto-backup copied off-site',
            detail: storedName,
          });
        }
      }

      await job.updateProgress({
        step: 'completed',
        detail: 'Export completed',
        percent: 100,
      } satisfies ExportJobProgress);

      await this.activity.append(project.id, {
        userId: job.data.userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: isAuto ? 'Daily auto-backup completed' : 'Project export completed',
        detail: notIncluded.length ? `${storedName} (not included: ${notIncluded.join(', ')})` : storedName,
      });

      return {
        bucket: targetBucket,
        objectKey: storedKey,
        filename: storedName,
        size: uploaded.size,
        ...(storageSummary ? { storage: storageSummary } : {}),
        ...(notIncluded.length ? { notIncluded } : {}),
      };
    } catch (err: any) {
      const reason = err?.message ?? 'Unknown error';
      if (job.attemptsMade + 1 < (job.opts?.attempts ?? 1)) {
        // The morning health check counts the "failed" records as nights, so only the last try writes one.
        this.logger.warn(`Backup of "${project.slug}" failed and will be tried again: ${reason}`);
        throw err;
      }
      await this.activity.append(project.id, {
        userId: job.data.userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: job.data.autoBackup ? 'Daily auto-backup failed' : 'Project export failed',
        detail: reason,
      });
      throw err;
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  }

  /**
   * pg_dump to `outputPath`. When a count session can be opened, the dump runs
   * under a snapshot exported by that session and every table is counted inside
   * the same snapshot into `countsPath` — exactly the rows the archive holds,
   * which is what a restore drill later checks against. Any trouble with the
   * count session falls back to the plain dump; counting never fails a backup.
   */
  private async exportDatabase(
    project: {
      dbHost: string;
      dbPort: number;
      dbUser: string;
      dbPassword: string;
      dbName: string;
      infrastructure?: DedicatedAdminRecord | null;
    },
    outputPath: string,
    countsPath: string | null = null,
  ) {
    // The platform admin login, not the project role: a table with FORCE ROW
    // LEVEL SECURITY refuses pg_dump as its owner (see dump-login.ts). Never
    // `--enable-row-security` — that drops rows instead of failing.
    const login = resolveDumpLogin(project, this.adminLogin());
    // Privileges are kept (#318): a restore replays them, mapped onto the
    // restoring project's roles (archive-restore-sql.ts).
    const args = buildExportDumpArgs(login, project.dbName, outputPath);
    // Credentials only through the environment, never on the command line.
    const env = {
      ...process.env,
      PGPASSWORD: login.password,
      PGCONNECT_TIMEOUT: '10',
      ...platformPgChildEnv(login.host),
    };
    const secrets = [login.password, project.dbPassword];
    const runDump = async (dumpArgs: string[]) => {
      try {
        await execFileAsync('pg_dump', dumpArgs, { env, maxBuffer: 1024 * 1024 * 16 });
      } catch (err: any) {
        throw new Error(`pg_dump failed: ${dumpFailureReason(err, secrets)}`);
      }
    };

    if (!countsPath || !envFlag('BACKUP_TABLE_COUNTS', true)) {
      await runDump(args);
      return;
    }

    let client: Client | null = null;
    let snapshot: string | null = null;
    try {
      client = new Client({
        // Same login as the dump, so the counts see every row the dump holds
        // (as the project role, a forced policy would silently shrink them).
        host: login.host,
        ssl: platformPgSsl(login.host),
        port: login.port,
        user: login.user,
        password: login.password,
        database: project.dbName,
        connectionTimeoutMillis: 10_000,
      });
      await client.connect();
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const res = await client.query<{ snap: string }>('SELECT pg_export_snapshot() AS snap');
      snapshot = res.rows[0]?.snap ?? null;
    } catch (err: any) {
      this.logger.warn(`Table counts skipped for ${project.dbName} (no snapshot session): ${err?.message}`);
      if (client) await client.end().catch(() => undefined);
      client = null;
    }

    if (!client || !snapshot) {
      await runDump(args);
      return;
    }

    try {
      try {
        await runDump([...args, `--snapshot=${snapshot}`]);
      } catch (err: any) {
        // The dump is what matters. Give up the snapshot and take a plain one.
        this.logger.warn(`pg_dump under snapshot failed for ${project.dbName} (${err?.message}); retrying without`);
        await client.query('COMMIT').catch(() => undefined);
        await client.end().catch(() => undefined);
        client = null;
        await runDump(args);
        return;
      }

      try {
        const counts = await collectTableCounts(client, {
          maxTables: envInt('BACKUP_COUNT_MAX_TABLES', 300),
          perTableTimeoutMs: envInt('BACKUP_COUNT_TIMEOUT_MS', 20_000),
          snapshot,
        });
        await writeFile(countsPath, JSON.stringify(counts, null, 2), 'utf8');
      } catch (err: any) {
        this.logger.warn(`Table counts not written for ${project.dbName}: ${err?.message}`);
      }
    } finally {
      if (client) {
        await client.query('COMMIT').catch(() => undefined);
        await client.end().catch(() => undefined);
      }
    }
  }

  /** The platform admin login (`database.*`), the same one backup verification uses. */
  private adminLogin(): AdminLogin {
    if (!this.config) return adminLoginFromEnv();
    return {
      host: this.config.get<string>('database.host') || 'localhost',
      port: Number(this.config.get<number>('database.port') || 5432),
      user: this.config.get<string>('database.user') || '',
      password: this.config.get<string>('database.password') || '',
    };
  }

  private async exportAuth(
    projectId: string,
    realmName: string,
    authDir: string,
  ) {
    // getRealmInfo throws a descriptive error when the realm is missing — run
    // it first so a broken realm reference doesn't surface as the admin
    // client's opaque "Network response was not OK".
    const realmInfo = await this.keycloak.getRealmInfo(realmName);
    // Every user, not the first page: a realm with more than 100 users used to export 100.
    const users = await this.keycloak.listAllUsers(realmName, { withMetadata: true });
    const authConfig = await this.prisma.projectAuthConfig.findUnique({
      where: { projectId },
    });

    await writeFile(
      join(authDir, 'users.json'),
      JSON.stringify(users, null, 2),
      'utf8',
    );
    await writeFile(
      join(authDir, 'realm-config.json'),
      JSON.stringify(realmInfo, null, 2),
      'utf8',
    );
    await writeFile(
      join(authDir, 'auth-config.json'),
      // Same rule as project.json: an export is downloadable by any member who can start it, so provider
      // keys, SMTP password and OAuth client secrets are never written (SEC-1218-29).
      JSON.stringify(redactSecrets(authConfig).value, null, 2),
      'utf8',
    );
  }

  private async exportStorage(
    projectId: string,
    storageDir: string,
  ): Promise<NonNullable<ExportJobResult['storage']>> {
    let objectCount = 0;
    let byteCount = 0;
    // A file that cannot be written into the archive is listed in it; it does not cost the project its other files.
    const missing: Array<{ bucket: string; name: string; reason: string }> = [];
    // What a file on disk cannot carry: its type, cache time and own metadata. A restore reads it back.
    const details: StoredFileDetails[] = [];
    let failedInARow = 0;
    const buckets = await this.storage.listBuckets(projectId, undefined);
    await writeFile(
      join(storageDir, 'buckets.json'),
      JSON.stringify(buckets, null, 2),
      'utf8',
    );

    for (const bucket of buckets) {
      const bucketDir = join(storageDir, bucket.name);
      await mkdir(bucketDir, { recursive: true });

      const objects = await this.storage.listObjects(
        projectId,
        undefined,
        bucket.name,
        '',
        true,
      );

      for (const object of objects) {
        if (!object.name) continue;
        const outPath = join(bucketDir, object.name);
        try {
          if (relative(bucketDir, outPath).startsWith('..')) throw new Error('the name points outside its bucket');
          await mkdir(dirname(outPath), { recursive: true });
          const { stream, stat } = await this.storage.getObject(projectId, undefined, bucket.name, object.name);
          // 'wx': two names that are one path on disk ("a//b" and "a/b") never overwrite each other.
          const file = createWriteStream(outPath, { flags: 'wx' });
          let opened = false;
          file.once('open', () => (opened = true));
          try {
            await pipeline(stream, file);
          } catch (err) {
            if (opened) await rm(outPath, { force: true });
            throw err;
          }
          details.push(fileDetails(bucket.name, object.name, stat?.metaData));
          objectCount += 1;
          byteCount += object.size || 0;
          failedInARow = 0;
        } catch (err: any) {
          if (err?.code === 'ENOSPC' || ++failedInARow >= MAX_UNREADABLE_IN_A_ROW) throw err;
          missing.push({ bucket: bucket.name, name: object.name, reason: String(err?.message ?? err).replaceAll(storageDir, '') });
        }
      }
    }
    await writeFile(join(storageDir, FILE_DETAILS), JSON.stringify(details), 'utf8');
    if (missing.length) {
      this.logger.warn(`Storage export of project ${projectId}: ${missing.length} file(s) not included`);
      await writeFile(join(storageDir, 'not-exported.json'), JSON.stringify(missing, null, 2), 'utf8');
    }
    return { buckets: buckets.length, objects: objectCount, bytes: byteCount, ...(missing.length ? { missing: missing.length } : {}) };
  }

  private async exportMetadata(projectId: string, metadataDir: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: {
        folder: true,
        tags: { include: { tag: true } },
        authConfig: true,
        // Which tables and collections broadcast realtime events (#318); a restore re-enables them.
        realtimeBindings: { select: { kind: true, entity: true } },
      },
    });
    if (!project) return;

    const {
      dbPassword,
      dbReadonlyPassword,
      githubToken,
      vercelToken,
      buildfyioToken,
      serviceKey,
      ...safeProject
    } = project as typeof project & { dbReadonlyPassword?: string | null };

    // Secrets of related rows (SMTP password, mail provider and embedding keys, OAuth client secrets) never leave.
    const { value: exportable, redacted: redactedPaths } = redactSecrets(safeProject);
    await writeFile(
      join(metadataDir, 'project.json'),
      JSON.stringify(exportable, null, 2),
      'utf8',
    );

    await writeFile(
      join(metadataDir, 'manifest.json'),
      JSON.stringify(
        {
          formatVersion: 1,
          exportedAt: new Date().toISOString(),
          projectId: project.id,
          projectSlug: project.slug,
          // The dump keeps table privileges (#318); older archives were dumped with --no-acl.
          databaseAcl: true,
          redacted: ['dbPassword', 'dbReadonlyPassword', 'githubToken', 'vercelToken', 'buildfyioToken', 'serviceKey', ...redactedPaths],
        },
        null,
        2,
      ),
      'utf8',
    );
  }

  private async createZipArchive(rootDir: string, outputPath: string, includeDatabase = false) {
    await this.storage.ensurePlatformBucket(this.exportBucket);
    const output = createWriteStream(outputPath);
    const archive = archiver('zip', { zlib: { level: 9 } });

    const done = new Promise<void>((resolve, reject) => {
      output.on('close', () => resolve());
      output.on('error', reject);
      archive.on('error', reject);
    });

    archive.pipe(output);

    const databasePath = join(rootDir, 'database', 'dump.sql');
    const authPath = join(rootDir, 'auth');
    const storagePath = join(rootDir, 'storage');
    const metadataPath = join(rootDir, 'metadata');

    // Stream the dump from disk. Reading it whole (readFile) fails above 2 GiB, and the failure used to be
    // swallowed, so a large database produced a backup without any database in it (found 2026-12-14).
    if (includeDatabase) {
      let dumpExists = true;
      try {
        await access(databasePath);
      } catch {
        dumpExists = false;
      }
      if (!dumpExists) throw new Error('The database dump is missing from the export; refusing to write a backup without it');
      archive.file(databasePath, { name: 'database/dump.sql' });
    } else {
      try {
        archive.append(await readFile(databasePath), { name: 'database/dump.sql' });
      } catch {}
    }

    // Row counts taken under the dump's snapshot; the restore drill compares against them.
    try {
      const countsContents = await readFile(join(rootDir, 'database', 'tables.json'));
      archive.append(countsContents, { name: TABLE_COUNTS_ENTRY });
    } catch {}

    archive.directory(authPath, 'auth');
    archive.directory(storagePath, 'storage');
    archive.directory(metadataPath, '');

    await archive.finalize();
    await done;
  }
}
