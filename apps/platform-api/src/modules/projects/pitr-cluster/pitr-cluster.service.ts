import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomBytes } from 'crypto';
import { Readable } from 'stream';
import { PrismaService } from '../../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { ProjectActivityKind, ProjectActivityService } from '../project-activity.service';
import { adminLoginFromEnv, resolveDumpLogin } from '../backups/dump-login';
import { backupTakenAt } from '../backups/backup-taken-at';
import { PitrRestoreError } from '../pitr-restore-error';
import { atomicMaxObjects, restoreTimeoutMs } from '../pitr-limits';
import type { PitrProject, PitrRestoreContext, PitrRestoreResult } from '../project-pitr.service';
import { pitrClusterSettings, pitrDriver, recoveryHost, PitrClusterSettings } from './pitr-cluster.config';
import { KubeClient } from './kube-client';
import { buildRestoreJob, MIRRORED_SETTINGS, PITR_APP_LABEL, PITR_APP_VALUE, restoreJobName, sanitizePrimarySettings } from './pitr-job.manifest';
import {
  ArchiverStatus,
  BaseBackupInfo,
  backupIdsFromKeys,
  chooseBaseBackup,
  ClusterWindow,
  computeClusterWindow,
  parseBackupInfo,
  targetOutsideWindow,
} from './pitr-cluster.window';
import { selectExpiredRollbackCopies, selectOrphanJobs, summarizeJob } from './pitr-cluster.sweep';
import { assertProjectDatabaseName, describeRecoveryFailure, jobState, mapKubeError } from './pitr-cluster.errors';
import { PgLogin, PgToolError, PitrPgTools } from './pg-stream';

/** Where the recovered dump and the rollback copies are kept (the platform's PITR bucket). */
export const PITR_WORK_BUCKET = 'bf-platform-pitr';

const POLL_MS = 10_000;
const GiB = 1024 ** 3;

/**
 * Per-project point-in-time recovery on Kubernetes (switch `PITR_CLUSTER_MODE=on`).
 *
 * CloudNativePG archives the WAL and daily base backups of the whole server
 * to the barman object store. To recover ONE project database to time T:
 *
 *  1. pick the newest base backup that ended before T (from its backup.info),
 *  2. create ONE Job on the reused scratch volume (pitr-job.manifest.ts) that
 *     restores that base with a read-only archive login and replays WAL up to
 *     T; the fixed Service in front of it turns ready once it has promoted,
 *  3. pg_dump only this project's database out of it into object storage,
 *     and delete the Job (always, in `finally`; the sweeper catches the rest),
 *  4. save a copy of the project's current database (the rollback point),
 *  5. load the recovered dump into the project's database, all or nothing
 *     where the lock table allows, exactly as the compose driver does.
 *
 * The live server is only read: its size, a few settings and the archiver
 * status. Nothing here stops, restarts or reconfigures it.
 */
@Injectable()
export class PitrClusterService {
  private readonly logger = new Logger(PitrClusterService.name);
  /** backup.info of a finished base never changes; keep what was read. */
  private readonly baseInfoCache = new Map<string, BaseBackupInfo>();
  private windowCache: { at: number; value: Promise<ClusterWindow> } | null = null;
  private static readonly WINDOW_TTL_MS = 60_000;

  /** Replaced in tests. */
  tools = new PitrPgTools();
  kubeFactory: () => KubeClient | null = () => KubeClient.inCluster();
  now: () => Date = () => new Date();
  sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason ?? new Error('restore aborted'));
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error('restore aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly activity: ProjectActivityService,
  ) {}

  // ── Recovery window ────────────────────────────────────────────────────────

  /** What the archive can recover to right now; shared by every project, kept a minute. */
  getWindow(): Promise<ClusterWindow> {
    const t = Date.now();
    if (this.windowCache && t - this.windowCache.at < PitrClusterService.WINDOW_TTL_MS) {
      return this.windowCache.value;
    }
    const value = this.readWindow();
    this.windowCache = { at: t, value };
    value.catch(() => {
      if (this.windowCache?.value === value) this.windowCache = null;
    });
    return value;
  }

  private async readWindow(): Promise<ClusterWindow> {
    const s = pitrClusterSettings();
    const [bases, archiver] = await Promise.all([this.readBases(s), this.readArchiver()]);
    return computeClusterWindow({ bases, archiver, now: this.now(), retentionDays: s.retentionDays });
  }

  private async readBases(s: PitrClusterSettings): Promise<BaseBackupInfo[]> {
    const objects: { name: string }[] = await this.storage
      .listPlatformObjects(s.archiveBucket, `${s.archiveServer}/base/`)
      .catch((err: any) => {
        this.logger.warn(`Barman archive listing failed: ${err?.message}`);
        return [];
      });
    const ids = backupIdsFromKeys(
      objects.map((o) => o.name),
      s.archiveServer,
    );
    const out: BaseBackupInfo[] = [];
    for (const id of ids) {
      const cached = this.baseInfoCache.get(id);
      if (cached) {
        out.push(cached);
        continue;
      }
      try {
        const { stream } = await this.storage.getPlatformObject(s.archiveBucket, `${s.archiveServer}/base/${id}/backup.info`);
        const info = parseBackupInfo(id, await readText(stream));
        // Only a finished base is final; a running one is read again next time.
        if (info.status === 'DONE' || info.status === 'FAILED') this.baseInfoCache.set(id, info);
        out.push(info);
      } catch {
        out.push({ backupId: id, status: 'UNKNOWN', beginTime: null, endTime: null });
      }
    }
    // Forget bases that retention removed.
    for (const id of [...this.baseInfoCache.keys()]) if (!ids.includes(id)) this.baseInfoCache.delete(id);
    return out;
  }

  private async readArchiver(): Promise<ArchiverStatus | null> {
    try {
      const [row] = await this.prisma.$queryRaw<
        { last_archived_time: Date | null; last_failed_time: Date | null; failed_count: bigint; archived_count: bigint }[]
      >`select last_archived_time, last_failed_time, failed_count, archived_count from pg_stat_archiver`;
      if (!row) return null;
      return {
        lastArchivedAt: row.last_archived_time ? new Date(row.last_archived_time) : null,
        lastFailedAt: row.last_failed_time ? new Date(row.last_failed_time) : null,
        failedCount: Number(row.failed_count ?? 0),
        archivedCount: Number(row.archived_count ?? 0),
      };
    } catch (err: any) {
      this.logger.warn(`pg_stat_archiver could not be read: ${err?.message}`);
      return null;
    }
  }

  /** 400 for a target the archive cannot reach. */
  async validateTarget(target: Date): Promise<void> {
    const reason = targetOutsideWindow(await this.getWindow(), target);
    if (reason) throw new BadRequestException(reason);
  }

  // ── Restore ────────────────────────────────────────────────────────────────

  async executeRestore(
    project: PitrProject,
    target: Date,
    userId: string | null,
    ctx: PitrRestoreContext,
  ): Promise<PitrRestoreResult> {
    const s = pitrClusterSettings();
    const runId = randomBytes(4).toString('hex');
    const startedAt = this.now();
    await ctx.phase('preparing', 'Checking the backup archive and the recovery workspace');
    const dbName = assertProjectDatabaseName(project.dbName);
    const recoveredKey = `${project.id}/recovered/${runId}.dump`;

    try {
      const backupId = await this.recoverToStorage(s, project.id, dbName, target, runId, recoveredKey, ctx);

      // The rollback point: the database as it is now, before anything is written.
      await ctx.phase('extracting', 'Saving a copy of your current database first');
      const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
      const rollbackKey = `${project.id}/pre-restore/${stamp}.dump`;
      const live = resolveDumpLogin(project, adminLoginFromEnv());
      try {
        await this.tools.dumpToStorage(live, project.dbName, this.storage, PITR_WORK_BUCKET, rollbackKey, ctx.signal);
      } catch (err: any) {
        if (ctx.signal.aborted) throw err;
        throw new PitrRestoreError(
          'A copy of your current database could not be saved before the restore, so nothing was written. Your database was not changed. Our team has been notified.',
          `rollback dump failed: ${pgReason(err, [live.password, project.dbPassword])}`,
          true,
        );
      }

      const atomic = await this.load(project, recoveredKey, ctx);

      await this.activity.append(project.id, {
        userId: userId ?? undefined,
        kind: ProjectActivityKind.PROJECT_PITR_RESTORED,
        title: 'Database recovered to a point in time',
        detail: `Replayed to ${target.toISOString()}`,
        metadata: {
          targetTime: target.toISOString(),
          method: 'wal-replay',
          driver: 'kubernetes-job',
          baseBackup: backupId,
          atomic,
          rollbackCopy: rollbackKey,
          undoTarget: new Date(startedAt.getTime() - 1000).toISOString(),
        },
      });
      this.logger.log(`Project ${project.id} replayed to ${target.toISOString()} (run ${runId}, base ${backupId})`);
      return {
        method: 'wal-replay',
        restoredTo: target.toISOString(),
        exact: true,
        message:
          `Database recovered to ${target.toISOString()}. To undo it, recover to ` +
          `${new Date(startedAt.getTime() - 1000).toISOString()} (just before this restore started). ` +
          `A copy of the previous database is also kept for ${s.rollbackRetentionDays} days.`,
      };
    } finally {
      await this.storage.removePlatformObject(PITR_WORK_BUCKET, recoveredKey).catch(() => undefined);
    }
  }

  /** Steps 1–3: run the restore Job, dump the project database out of it, delete the Job. Returns the base used. */
  private async recoverToStorage(
    s: PitrClusterSettings,
    projectId: string,
    dbName: string,
    target: Date,
    runId: string,
    recoveredKey: string,
    ctx: PitrRestoreContext,
  ): Promise<string> {
    if (pitrDriver() !== 'cluster') {
      throw new PitrRestoreError('Point-in-time recovery is not available here.', 'cluster driver is switched off', false);
    }
    if (!s.jobImage) {
      throw new PitrRestoreError(
        'Point-in-time recovery is not fully set up on the platform yet. Your database was not changed. Our team has been notified.',
        'PITR_JOB_IMAGE is not set',
        true,
      );
    }
    const kube = this.kubeFactory();
    if (!kube) {
      throw new PitrRestoreError(
        'Point-in-time recovery is not fully set up on the platform yet. Your database was not changed. Our team has been notified.',
        'no Kubernetes service account token in this pod',
        true,
      );
    }

    const bases = await this.readBases(s);
    const base = chooseBaseBackup(bases, target);
    if (!base) {
      throw new PitrRestoreError(
        'No backup of the platform precedes that time; choose a later point in time. Your database was not changed.',
        'no completed barman base backup ended before the target',
        false,
      );
    }
    await this.assertFits(s);
    const primarySettings = await this.readPrimarySettings();

    // The scratch volume holds one restore at a time; a leftover Job is the sweeper's.
    let existing: any[];
    try {
      existing = await kube.listJobs(s.namespace, `${PITR_APP_LABEL}=${PITR_APP_VALUE}`);
    } catch (err) {
      throw mapKubeError(err, 'listing restore jobs');
    }
    if (existing.length) {
      throw new PitrRestoreError(
        'Another restore is still using the recovery workspace. Your database was not changed. Please try again in a few minutes.',
        `restore jobs still present: ${existing.map((j) => j?.metadata?.name).join(', ')}`,
        false,
      );
    }

    await ctx.onRun?.(runId);
    const name = restoreJobName(runId);
    const job = buildRestoreJob(s, {
      runId,
      projectId,
      backupId: base.backupId,
      target,
      primarySettings,
      createdAt: this.now(),
    });

    const killJob = () => void kube.deleteJob(s.namespace, name).catch(() => undefined);
    ctx.signal.addEventListener('abort', killJob, { once: true });
    try {
      try {
        await kube.createJob(s.namespace, job);
      } catch (err) {
        throw mapKubeError(err, 'creating the restore job');
      }

      await ctx.phase('replaying', 'Restoring the platform backup and replaying changes up to your time');
      const login: PgLogin = { host: recoveryHost(s), port: 5432, user: s.dbUser, password: s.dbPassword, sslmode: 'disable' };
      await this.waitForPromotion(kube, s, name, login, ctx);

      const exists = await this.tools
        .query(login, 'postgres', 'select 1 as ok from pg_database where datname = $1', [dbName])
        .catch((err: any) => {
          throw new PitrRestoreError(
            'The recovered copy could not be read. Your database was not changed. Our team has been notified.',
            `recovered server query failed: ${err?.message}`,
            true,
          );
        });
      if (!exists.length) {
        throw new PitrRestoreError(
          'This database did not exist yet at that time; choose a later point in time. Your database was not changed.',
          `database ${dbName} absent in the recovered server`,
          false,
        );
      }

      await ctx.phase('extracting', 'Extracting your database from the recovered copy');
      try {
        await this.tools.dumpToStorage(login, dbName, this.storage, PITR_WORK_BUCKET, recoveredKey, ctx.signal);
      } catch (err: any) {
        if (ctx.signal.aborted) throw err;
        throw new PitrRestoreError(
          'Your database could not be read out of the recovered copy. Your database was not changed.',
          `could not dump the recovered database: ${pgReason(err, [s.dbPassword])}`,
          true,
        );
      }
      return base.backupId;
    } finally {
      ctx.signal.removeEventListener('abort', killJob);
      await kube
        .deleteJob(s.namespace, name)
        .catch((err: any) => this.logger.warn(`Restore job ${name} could not be deleted (the sweeper retries): ${err?.message}`));
    }
  }

  private async waitForPromotion(
    kube: KubeClient,
    s: PitrClusterSettings,
    name: string,
    login: PgLogin,
    ctx: PitrRestoreContext,
  ): Promise<void> {
    const deadline = Date.now() + s.recoveryWaitMs;
    while (Date.now() < deadline) {
      await this.sleep(POLL_MS, ctx.signal);
      let job: any;
      try {
        job = await kube.getJob(s.namespace, name);
      } catch (err) {
        throw mapKubeError(err, 'reading the restore job');
      }
      const st = jobState(job);
      if (st.state === 'failed') {
        throw describeRecoveryFailure(st.reason, await kube.jobLogTail(s.namespace, name));
      }
      if (st.state === 'finished') {
        throw describeRecoveryFailure('the recovery server stopped before it could be read', await kube.jobLogTail(s.namespace, name));
      }
      // The Service only routes to the pod once its readiness probe saw the
      // promotion, so a connection that answers "not in recovery" is the signal.
      const rows = await this.tools
        .query<{ r: boolean }>(login, 'postgres', 'select pg_is_in_recovery() as r')
        .catch(() => null);
      if (rows && rows[0] && rows[0].r === false) return;
    }
    throw new PitrRestoreError(
      `Replaying the change log did not reach the requested time within ${Math.round(s.recoveryWaitMs / 60_000)} minutes. Your database was not changed. Our team has been notified.`,
      'recovery did not promote before the wait ran out',
      true,
    );
  }

  /** Step 5: write the recovered dump into the project's database, with the project's own login. */
  private async load(project: PitrProject, key: string, ctx: PitrRestoreContext): Promise<boolean> {
    const objects = await this.tools.countObjects(this.storage, PITR_WORK_BUCKET, key, ctx.signal);
    const atomic = objects !== null && objects <= atomicMaxObjects();
    await ctx.phase(
      'restoring',
      atomic
        ? 'Writing the recovered data into your database (all or nothing)'
        : 'Writing the recovered data into your database',
    );
    const login: PgLogin = {
      host: project.dbHost || 'postgres',
      port: Number(project.dbPort || 5432),
      user: project.dbUser,
      password: project.dbPassword || '',
    };
    try {
      await this.tools.restoreFromStorage(login, project.dbName, this.storage, PITR_WORK_BUCKET, key, {
        atomic,
        signal: ctx.signal,
        timeoutMs: restoreTimeoutMs(),
      });
    } catch (err: any) {
      if (ctx.signal.aborted && atomic) throw err;
      const stderr = err instanceof PgToolError ? err.stderr : String(err?.message ?? err);
      throw new PitrRestoreError(
        atomic
          ? `The recovered data could not be written into your database, so the restore was rolled back and your database was not changed. ${firstErrorLine(stderr)}`.trim()
          : `Some objects could not be restored and your database may be partially restored. A copy of the previous database was saved; contact support to bring it back. ${firstErrorLine(stderr)}`.trim(),
        `pg_restore failed: ${redact(stderr, [login.password]).slice(-2000)}`,
        !atomic,
      );
    }
    return atomic;
  }

  /** The restore volume must hold a physical copy of the whole server. */
  private async assertFits(s: PitrClusterSettings): Promise<void> {
    const [row] = await this.prisma.$queryRaw<{ bytes: bigint }[]>`
      select coalesce(sum(pg_database_size(datname)), 0)::bigint as bytes from pg_database
    `;
    const bytes = Number(row?.bytes ?? 0);
    const neededGi = Math.ceil((bytes * 1.15) / GiB) + 5;
    if (neededGi <= s.scratchGi) return;
    throw new PitrRestoreError(
      'Point-in-time recovery is temporarily unavailable. Your database was not changed. Our team has been notified; please try again later.',
      `the server needs about ${neededGi} GiB to restore but the scratch volume ${s.scratchClaim} is ${s.scratchGi} GiB; grow it (and PITR_CLUSTER_SCRATCH_GI)`,
      true,
    );
  }

  private async readPrimarySettings(): Promise<Record<string, string>> {
    const names = [...MIRRORED_SETTINGS, 'shared_preload_libraries'];
    const rows = await this.prisma.$queryRaw<{ name: string; setting: string }[]>`
      select name, setting from pg_settings where name = any(${names})
    `.catch(() => [] as { name: string; setting: string }[]);
    return sanitizePrimarySettings(rows);
  }

  // ── Clean-up ───────────────────────────────────────────────────────────────

  /** Delete a run's Job (the reaper calls this for a run whose process died). */
  async cleanupRun(runId: string): Promise<void> {
    if (!/^[0-9a-f]{8}$/.test(runId)) return;
    const kube = this.kubeFactory();
    if (!kube) return;
    await kube.deleteJob(pitrClusterSettings().namespace, restoreJobName(runId)).catch(() => undefined);
  }

  /**
   * Delete restore Jobs nobody owns and rollback copies past their retention.
   * Runs on the cron leader. A Job left behind would hold the scratch volume,
   * and a full copy of every database on it, until removed.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async sweep(): Promise<{ jobs: string[]; copies: string[] }> {
    if (pitrDriver() !== 'cluster') return { jobs: [], copies: [] };
    const s = pitrClusterSettings();
    const kube = this.kubeFactory();
    const deletedJobs: string[] = [];
    if (kube) {
      try {
        const jobs = (await kube.listJobs(s.namespace, `${PITR_APP_LABEL}=${PITR_APP_VALUE}`)).map(summarizeJob);
        const running = await this.prisma.pitrRestoreJob.findMany({
          where: { status: 'running', runId: { not: null } },
          select: { runId: true },
        });
        const active = new Set(running.map((r) => r.runId as string));
        for (const name of selectOrphanJobs(jobs, active, this.now(), s.maxAgeMs)) {
          await kube.deleteJob(s.namespace, name);
          deletedJobs.push(name);
          this.logger.warn(`Deleted orphaned restore job ${name}`);
        }
      } catch (err: any) {
        this.logger.warn(`Restore job sweep failed: ${err?.message}`);
      }
    }

    const deletedCopies: string[] = [];
    try {
      const objects: { name: string; lastModified: Date }[] = await this.storage.listPlatformObjects(PITR_WORK_BUCKET, '');
      const candidates = objects.map((o) => ({ name: o.name, takenAt: backupTakenAt(o) }));
      for (const key of selectExpiredRollbackCopies(candidates, this.now(), s.rollbackRetentionDays)) {
        await this.storage.removePlatformObject(PITR_WORK_BUCKET, key).catch(() => undefined);
        deletedCopies.push(key);
      }
      // A recovered dump is deleted at the end of its run; one older than a day was left by a dead process.
      const dayAgo = this.now().getTime() - 86_400_000;
      for (const o of objects) {
        if (/^[^/]+\/recovered\/[0-9a-f]{8}\.dump$/.test(o.name) && o.lastModified.getTime() < dayAgo) {
          await this.storage.removePlatformObject(PITR_WORK_BUCKET, o.name).catch(() => undefined);
          deletedCopies.push(o.name);
        }
      }
    } catch (err: any) {
      this.logger.warn(`Rollback copy sweep failed: ${err?.message}`);
    }
    return { jobs: deletedJobs, copies: deletedCopies };
  }
}

async function readText(stream: Readable, max = 256 * 1024): Promise<string> {
  let out = '';
  for await (const chunk of stream) {
    out += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    if (out.length > max) break;
  }
  return out;
}

function redact(text: string, secrets: (string | null | undefined)[]): string {
  let out = text;
  for (const sec of secrets) if (sec && sec.length >= 4) out = out.split(sec).join('***');
  return out;
}

function pgReason(err: any, secrets: (string | null | undefined)[]): string {
  const raw = err instanceof PgToolError ? err.stderr : String(err?.message ?? err);
  return redact(raw.trim().split('\n').slice(-5).join(' '), secrets).slice(0, 1500);
}

function firstErrorLine(text: string) {
  const line = text.split('\n').find((l) => /error/i.test(l)) ?? text.split('\n')[0] ?? '';
  return line.slice(0, 300);
}
