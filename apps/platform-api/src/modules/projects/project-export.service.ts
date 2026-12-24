import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Readable } from 'stream';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { ProjectsService } from './projects.service';
import { ProjectArchiveImportService } from './project-archive-import.service';
import { EXPORT_QUEUE } from '../queue/queue.module';
import { grantedByRole, requireProjectAdmin } from '../teams/role-permissions';
import { backupTakenAt } from './backups/backup-taken-at';
import type {
  ExportJobData,
  ExportJobResult,
} from '../queue/export.processor';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from './project-activity.service';
import {
  ENCRYPTED_SUFFIX,
  createDecryptStream,
  getBackupKey,
} from './backups/backup-crypto';
import { RedisService } from '../redis/redis.service';
import { acquireRestoreLease, restoreLeaseKey } from './restore-lease';
import { coded } from '../../common/errors/coded';
import { withJobTextCodes } from '../../common/text-codes/text-codes';

const EXPORT_BUCKET = 'bf-platform-exports';
const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;

/** Object-store errors that mean "this object is not there (any more)". */
function isMissingObject(err: unknown): boolean {
  const e = err as { code?: string; statusCode?: number } | null;
  return (
    e?.code === 'NotFound' ||
    e?.code === 'NoSuchKey' ||
    e?.code === 'NoSuchBucket' ||
    e?.statusCode === 404
  );
}

/** Daily auto-backups live in their own bucket with a longer retention. */
const AUTO_BACKUP_BUCKET = 'bf-platform-auto-backups';
export const AUTO_BACKUP_RETENTION_DAYS = 14;

@Injectable()
export class ProjectExportService {
  private readonly logger = new Logger(ProjectExportService.name);
  /**
   * Restores running in this instance (#412), by {@link restoreLeaseKey}. The Redis lease taken
   * next to it covers the other replicas (#529).
   */
  private readonly restoresRunning = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly projectsService: ProjectsService,
    private readonly projectArchiveImport: ProjectArchiveImportService,
    @InjectQueue(EXPORT_QUEUE) private readonly exportQueue: Queue,
    private readonly activity: ProjectActivityService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  async startExport(
    projectId: string,
    userId: string,
    options?: {
      includeDatabase?: boolean;
      includeAuth?: boolean;
      includeStorage?: boolean;
      includeConfig?: boolean;
    },
  ) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, slug: true, status: true },
    });
    if (!project || project.status === 'DELETED') {
      throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    }

    const loaded = await this.projectsService.findOne(projectId, userId);
    // A whole-project export carries the database, the users and the files: a project-administrator
    // action like deleting a backup (#635), as far as PROJECT_ADMIN_ACTIONS_ENFORCED reaches (off by default).
    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: loaded.teamId, userId } },
    });
    if (!membership) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    await requireProjectAdmin(this.prisma, this.logger, {
      teamId: loaded.teamId,
      userId,
      role: membership.role,
      createdBy: (loaded as { createdBy?: string | null }).createdBy ?? null,
      action: 'Exporting a whole project',
      actionId: 'export',
    });

    // Some production Redis/BullMQ setups can keep a queue paused after restarts.
    // Ensure export queue is resumed before enqueueing a new job.
    try {
      const paused = await this.exportQueue.isPaused();
      if (paused) {
        await this.exportQueue.resume();
      }
    } catch {
      // Ignore queue state probe issues here; add() call below will still surface real errors.
    }

    const data: ExportJobData = {
      projectId,
      userId,
      includeDatabase: options?.includeDatabase !== false,
      includeAuth: options?.includeAuth !== false,
      includeStorage: options?.includeStorage !== false,
      includeConfig: options?.includeConfig !== false,
    };

    const job = await this.exportQueue.add('project-export', data, {
      removeOnComplete: { age: 24 * 60 * 60, count: 100 },
      removeOnFail: { age: 48 * 60 * 60, count: 100 },
      attempts: 1,
    });

    // Leave a trail for the Project logs page — the export.processor will
    // append a completion entry when the job finishes, but without this the
    // user sees nothing in between starting the export and (often minutes
    // later) the completion arriving.
    const parts: string[] = [];
    if (data.includeDatabase) parts.push('database');
    if (data.includeAuth) parts.push('auth');
    if (data.includeStorage) parts.push('storage');
    if (data.includeConfig) parts.push('config');
    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.PROJECT_EXPORT_STARTED,
      title: 'Project export started',
      detail: `Including: ${parts.length ? parts.join(', ') : 'nothing'}`,
      metadata: { jobId: String(job.id), ...data },
    });

    return { jobId: String(job.id) };
  }

  async getJobStatus(projectId: string, jobId: string, userId: string) {
    await this.projectsService.findOne(projectId, userId);
    const job = await this.exportQueue.getJob(jobId);
    if (!job) return null;

    const data = job.data as ExportJobData;
    if (data.projectId !== projectId) {
      throw new ForbiddenException(coded('EXPORT_OTHER_PROJECT', 'Export job does not belong to this project'));
    }

    const state = await job.getState();
    const result = state === 'completed' ? (job.returnvalue as ExportJobResult | undefined) : undefined;
    // Manual exports are deleted 24 hours after they were made (hourly sweep), while the
    // job record can outlive the file for a while: say whether the file can still be downloaded.
    const fileAvailable = result?.bucket && result?.objectKey ? await this.exportFileExists(result) : false;
    return withJobTextCodes({
      id: job.id,
      state,
      progress: job.progress,
      result,
      fileAvailable,
      failedReason: state === 'failed' ? job.failedReason : undefined,
    });
  }

  private async exportFileExists(result: ExportJobResult): Promise<boolean> {
    try {
      const objects = await this.storage.listPlatformObjects(result.bucket, result.objectKey);
      return objects.some((o) => o.name === result.objectKey);
    } catch {
      return false;
    }
  }

  async getExportFile(projectId: string, jobId: string, userId: string) {
    await this.projectsService.findOne(projectId, userId);
    const job = await this.exportQueue.getJob(jobId);
    if (!job) {
      throw new NotFoundException(
        coded('EXPORT_NOT_FOUND', 'Export job not found. Manual exports are kept for 24 hours and then removed; start a new export.'),
      );
    }

    const data = job.data as ExportJobData;
    if (data.projectId !== projectId) {
      throw new ForbiddenException(coded('EXPORT_OTHER_PROJECT', 'Export job does not belong to this project'));
    }

    const state = await job.getState();
    if (state !== 'completed') {
      throw new ForbiddenException(coded('EXPORT_NOT_COMPLETED', 'Export is not completed yet'));
    }

    const result = job.returnvalue as ExportJobResult | undefined;
    if (!result?.bucket || !result?.objectKey) {
      throw new NotFoundException(coded('EXPORT_FILE_NOT_FOUND', 'Export file not found'));
    }

    let file: Awaited<ReturnType<StorageService['getPlatformObject']>>;
    try {
      file = await this.storage.getPlatformObject(result.bucket, result.objectKey);
    } catch (err) {
      if (isMissingObject(err)) {
        // The job record outlives the file: the hourly sweep removes manual exports after 24 hours.
        throw new GoneException(
          coded('EXPORT_EXPIRED', 'This export file has expired. Manual exports are kept for 24 hours and then removed; start a new export.'),
        );
      }
      this.logger.error(`Export download failed for job ${jobId}: ${(err as Error)?.message}`);
      throw new ServiceUnavailableException(coded('ACCOUNT_EXPORT_UNREADABLE', 'The export file cannot be read right now. Please try again shortly.'));
    }
    return {
      ...file,
      filename: result.filename,
      bucket: result.bucket,
      objectKey: result.objectKey,
    };
  }

  async cleanupExport(projectId: string, jobId: string, userId: string) {
    await this.projectsService.findOne(projectId, userId);
    const job = await this.exportQueue.getJob(jobId);
    if (!job) return;

    const data = job.data as ExportJobData;
    if (data.projectId !== projectId) return;

    const result = job.returnvalue as ExportJobResult | undefined;
    if (result?.bucket && result?.objectKey) {
      await this.storage.removePlatformObject(result.bucket, result.objectKey);
    }
  }

  async listCloudBackups(projectId: string, userId: string) {
    await this.projectsService.findOne(projectId, userId);
    await this.storage.ensurePlatformBucket(EXPORT_BUCKET);
    await this.storage.ensurePlatformBucket(AUTO_BACKUP_BUCKET);

    const [manual, auto] = await Promise.all([
      this.storage.listPlatformObjects(EXPORT_BUCKET, `${projectId}/`),
      this.storage.listPlatformObjects(AUTO_BACKUP_BUCKET, `${projectId}/`),
    ]);

    const toEntry = (o: { name: string; size: number; lastModified: Date }, kind: 'manual' | 'auto') => ({
      objectKey: o.name,
      filename: o.name.split('/').pop() || o.name,
      size: o.size,
      /** When the storage server received the file; a bucket copy resets it. */
      lastModified: o.lastModified.toISOString(),
      /** When the backup itself was made (from the key's stamp; #289). */
      takenAt: backupTakenAt(o).toISOString(),
      kind,
      /** Stored encrypted at rest (BACKUP_ENCRYPT_LOCAL); restore decrypts transparently. */
      encrypted: o.name.endsWith(ENCRYPTED_SUFFIX),
    });

    return [
      ...manual.map((o) => toEntry(o, 'manual' as const)),
      ...auto.map((o) => toEntry(o, 'auto' as const)),
    ].sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1));
  }

  /**
   * One cloud backup as a download (#34), decrypted when it is stored encrypted,
   * so the file is a usable archive. Manual exports and nightly backups alike.
   */
  async getCloudBackupFile(projectId: string, userId: string, objectKey: string, kind: 'manual' | 'auto' = 'manual') {
    await this.projectsService.findOne(projectId, userId);
    const key = objectKey?.trim();
    if (!key?.startsWith(`${projectId}/`) || key.includes('..')) {
      throw new ForbiddenException(coded('BACKUP_OTHER_PROJECT', 'Backup does not belong to this project'));
    }
    const bucket = kind === 'auto' ? AUTO_BACKUP_BUCKET : EXPORT_BUCKET;
    const file = await this.storage.getPlatformObject(bucket, key).catch(() => {
      throw new NotFoundException(coded('BACKUP_NOT_FOUND', 'Backup not found'));
    });
    let stream: Readable = file.stream;
    let size: number | undefined = file.stat?.size;
    if (key.endsWith(ENCRYPTED_SUFFIX)) {
      const secret = getBackupKey();
      if (!secret) throw new BadRequestException(coded('BACKUP_ENCRYPTED', 'This backup is encrypted and cannot be decrypted right now. Please contact support.'));
      const decrypt = createDecryptStream(secret);
      file.stream.on('error', (err) => decrypt.destroy(err));
      decrypt.once('close', () => file.stream.destroy());
      stream = file.stream.pipe(decrypt);
      size = undefined; // the plaintext length is not known up front
    }
    const filename = (key.split('/').pop() || 'backup.zip').replace(ENCRYPTED_SUFFIX, '');
    return { stream, size, filename };
  }

  /**
   * Delete a manual export from cloud storage (#34). Nightly backups follow the
   * retention policy and cannot be deleted here. Needs the right to delete
   * projects (owner, or a role granted canDeleteProjects): it cannot be undone.
   */
  async deleteCloudBackup(projectId: string, userId: string, objectKey: string) {
    const project = await this.projectsService.findOne(projectId, userId);
    const key = objectKey?.trim();
    if (!key?.startsWith(`${projectId}/`) || key.includes('..')) {
      throw new ForbiddenException(coded('BACKUP_OTHER_PROJECT', 'Backup does not belong to this project'));
    }
    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (
      !membership ||
      (membership.role !== 'OWNER' &&
        !(await grantedByRole(this.prisma, project.teamId, membership.role, 'canDeleteProjects')))
    ) {
      throw new ForbiddenException(coded('BACKUP_DELETE_ROLE', 'Only members who may delete projects can delete backups'));
    }
    const exists = (await this.storage.listPlatformObjects(EXPORT_BUCKET, key)).some((o) => o.name === key);
    if (!exists) throw new NotFoundException(coded('BACKUP_NOT_FOUND', 'Backup not found'));
    await this.storage.removePlatformObject(EXPORT_BUCKET, key);
    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.PROJECT_BACKUP_DELETED,
      title: `Backup deleted: ${key.split('/').pop()}`,
    });
    return { deleted: true };
  }

  async restoreCloudBackup(
    projectId: string,
    userId: string,
    body: {
      objectKey: string;
      teamId: string;
      nameMode?: 'existing' | 'new';
      newProjectName?: string;
      existingProjectId?: string;
      /** Which backup store the objectKey lives in. Default: manual exports. */
      kind?: 'manual' | 'auto';
    },
  ) {
    await this.projectsService.findOne(projectId, userId);
    const objectKey = body.objectKey?.trim();
    if (!objectKey?.startsWith(`${projectId}/`) || objectKey.includes('..')) {
      throw new ForbiddenException(coded('BACKUP_OTHER_PROJECT', 'Backup does not belong to this project'));
    }
    const bucket = body.kind === 'auto' ? AUTO_BACKUP_BUCKET : EXPORT_BUCKET;
    // The target project is authorised (the same check the import runs) before its restore lock is
    // computed or taken, so the lock of a project the caller cannot reach is never touched.
    const existingProjectId = body.existingProjectId?.trim();
    if (existingProjectId) {
      await this.projectsService.getProjectForSupabaseImport(existingProjectId, userId);
    }
    // A restore as a new project takes a plan slot in the target team: refuse a full team (402) or a
    // team the caller may not create in (403) before the archive is read, not after minutes of work.
    if (!existingProjectId) {
      const teamId = body.teamId?.trim();
      if (!teamId) throw new BadRequestException('teamId is required');
      await this.projectsService.assertCanCreateProjectInTeam(teamId, userId);
    }
    const runKey = restoreLeaseKey(bucket, objectKey, body.existingProjectId);
    const busy = () =>
      new ConflictException(
        body.existingProjectId?.trim()
          ? coded('RESTORE_INTO_PROJECT_RUNNING', 'A restore into this project is already running. Wait for it to finish before starting another one.')
          : coded('BACKUP_RESTORE_RUNNING', 'This backup is already being restored. Wait for it to finish: a restore as a new project appears under Projects when it is done.'),
      );
    if (this.restoresRunning.has(runKey)) throw busy();
    this.restoresRunning.add(runKey);
    try {
      const lease = await acquireRestoreLease(this.redis?.getDurableClient() as any, runKey, (err: any) =>
        this.logger.warn(`Restore lease not available (${err?.message ?? err}); running on the local guard only`),
      );
      if (!lease) throw busy();
      try {
        return await this.restoreCloudObject(userId, bucket, objectKey, body);
      } finally {
        await lease.release();
      }
    } finally {
      this.restoresRunning.delete(runKey);
    }
  }

  private async restoreCloudObject(
    userId: string,
    bucket: string,
    objectKey: string,
    body: { teamId: string; nameMode?: 'existing' | 'new'; newProjectName?: string; existingProjectId?: string },
  ) {
    const { stream } = await this.storage.getPlatformObject(bucket, objectKey);
    // Archives stored with BACKUP_ENCRYPT_LOCAL carry the .enc suffix; decrypt on the way in.
    let source: Readable = stream;
    if (objectKey.endsWith(ENCRYPTED_SUFFIX)) {
      const key = getBackupKey();
      if (!key) {
        throw new BadRequestException(
          coded('BACKUP_ENCRYPTED', 'This backup is encrypted and cannot be decrypted right now. Please contact support.'),
        );
      }
      const decrypt = createDecryptStream(key);
      stream.on('error', (err) => decrypt.destroy(err));
      decrypt.once('close', () => stream.destroy());
      source = stream.pipe(decrypt);
    }
    return this.projectArchiveImport.importArchiveStream(source, userId, {
      teamId: body.teamId,
      nameMode: body.nameMode || 'existing',
      newProjectName: body.newProjectName,
      existingProjectId: body.existingProjectId,
    });
  }

  getExportBucketName(): string {
    return EXPORT_BUCKET;
  }

  @Cron(CronExpression.EVERY_HOUR)
  async cleanupExpiredExports() {
    await this.storage.ensurePlatformBucket(EXPORT_BUCKET);
    const objects = await this.storage.listPlatformObjects(EXPORT_BUCKET);
    const now = Date.now();

    for (const object of objects) {
      if (now - object.lastModified.getTime() > EXPORT_TTL_MS) {
        // One file that cannot be removed must not keep the ones after it.
        await this.storage.removePlatformObject(EXPORT_BUCKET, object.name).catch((err: any) =>
          this.logger.warn(`Export cleanup failed for ${object.name}: ${err?.message ?? err}`),
        );
      }
    }
  }

  // ── Daily auto-backups ───────────────────────────────────

  /**
   * Enqueue one backup job per ACTIVE project every night at 03:00 UTC.
   * Storage objects are intentionally excluded: they already live in MinIO,
   * and re-zipping them daily would multiply disk usage — the loss vector
   * a backup protects against is the database (plus auth/config).
   */
  @Cron('0 3 * * *')
  async runDailyAutoBackups() {
    const projects = await this.prisma.project.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, slug: true },
    });
    if (projects.length === 0) return;

    try {
      const paused = await this.exportQueue.isPaused();
      if (paused) await this.exportQueue.resume();
    } catch {
      // add() below surfaces real queue errors.
    }

    let enqueued = 0;
    for (const project of projects) {
      try {
        const data: ExportJobData = {
          projectId: project.id,
          includeDatabase: true,
          includeAuth: true,
          includeStorage: false,
          includeConfig: true,
          autoBackup: true,
        };
        await this.exportQueue.add('project-export', data, {
          removeOnComplete: { age: 24 * 60 * 60, count: 500 },
          removeOnFail: { age: 48 * 60 * 60, count: 500 },
          // A database that does not answer for a moment must not cost the project a night's backup:
          // again after 10 and after another 20 minutes, well before the 05:00 verification.
          attempts: 3,
          backoff: { type: 'exponential', delay: 10 * 60_000 },
        });
        enqueued++;
      } catch (err: any) {
        this.logger.warn(
          `Auto-backup enqueue failed for project ${project.slug}: ${err?.message}`,
        );
      }
    }
    this.logger.log(`Daily auto-backup: enqueued ${enqueued}/${projects.length} project(s)`);
  }

  /**
   * Drop auto-backups older than the retention window (runs after the nightly
   * sweep). Age is measured from when the backup was taken, read from its key:
   * a bucket copy resets lastModified, and measuring from it kept every copied
   * backup a week past its window (#289).
   *
   * The newest backup of a project that still has its database is never dropped, however old: when
   * the nightly job keeps failing (or stopped with a paused project) it is the only copy there is.
   */
  @Cron('30 4 * * *')
  async cleanupOldAutoBackups() {
    await this.storage.ensurePlatformBucket(AUTO_BACKUP_BUCKET);
    const objects = await this.storage.listPlatformObjects(AUTO_BACKUP_BUCKET);
    const cutoff = Date.now() - AUTO_BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;

    const newest = new Map<string, { name: string; at: number }>();
    for (const object of objects) {
      const projectId = object.name.split('/')[0];
      const at = backupTakenAt(object).getTime();
      const seen = newest.get(projectId);
      if (!seen || at > seen.at) newest.set(projectId, { name: object.name, at });
    }
    const onlyOldOnes = [...newest].filter(([, n]) => n.at < cutoff).map(([projectId]) => projectId);
    const keep = new Set<string>();
    if (onlyOldOnes.length > 0) {
      const living = await this.prisma.project.findMany({
        where: { id: { in: onlyOldOnes }, status: { in: ['ACTIVE', 'PAUSED', 'DEACTIVATED'] } },
        select: { id: true },
      });
      for (const p of living) keep.add(newest.get(p.id)!.name);
    }

    let removed = 0;
    for (const object of objects) {
      if (backupTakenAt(object).getTime() < cutoff && !keep.has(object.name)) {
        try {
          await this.storage.removePlatformObject(AUTO_BACKUP_BUCKET, object.name);
          removed++;
        } catch (err: any) {
          this.logger.warn(`Auto-backup cleanup failed for ${object.name}: ${err?.message}`);
        }
      }
    }
    if (removed > 0) {
      this.logger.log(`Auto-backup retention: removed ${removed} object(s) older than ${AUTO_BACKUP_RETENTION_DAYS} days`);
    }
  }
}
