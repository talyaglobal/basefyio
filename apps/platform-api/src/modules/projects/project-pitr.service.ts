import { WalLifecycleService } from '../realtime-data/wal/wal-lifecycle.service';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { mkdir, mkdtemp, readdir, rm, stat, statfs, unlink, utimes, writeFile } from 'fs/promises';
import { createReadStream, createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { createGzip } from 'zlib';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import * as Docker from 'dockerode';
import { dockerConnectionFromEnv, dockerodeOptions } from '../../common/docker/docker-connection';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from './project-activity.service';
import { BackupOffsiteService } from './backups/backup-offsite.service';
import { adminLoginFromEnv, dumpFailureReason, resolveDumpLogin } from './backups/dump-login';
import { backupTakenAt } from './backups/backup-taken-at';
import { PlatformAlertsService } from '../platform-alerts/platform-alerts.service';
import { PitrRestoreError } from './pitr-restore-error';
import { atomicMaxObjects, intFromEnv, recoveryWaitMs, restoreTimeoutMs } from './pitr-limits';
import { onKubernetes, pitrDriver, PitrDriver } from './pitr-cluster/pitr-cluster.config';
import { PitrClusterService } from './pitr-cluster/pitr-cluster.service';
import { platformPgChildEnv } from '../../common/pg/pg-ssl';
import { coded } from '../../common/errors/coded';

const execFileAsync = promisify(execFile);

/** Base backups + shipped WAL/oplog that together make recovery-to-a-timestamp possible. */
const PITR_BUCKET = 'bf-platform-pitr';

/**
 * How far back a restore can target. Base backups are taken daily, so keeping
 * `RECOVERY_WINDOW_DAYS` of bases plus every WAL segment written since the
 * oldest base means any timestamp inside the window is reachable.
 */
const RECOVERY_WINDOW_DAYS = 7;

/**
 * Physical cluster base backups. WAL can only be replayed onto a physical copy
 * of the data directory — a `pg_dump` is logical and cannot anchor recovery — so
 * these are what make true point-in-time restore possible.
 */
const CLUSTER_BASE_PREFIX = '_cluster/base/';

/** Archived WAL, shipped per cluster rather than per project. */
const CLUSTER_WAL_PREFIX = '_cluster/wal/';

/**
 * How many physical bases to keep. Each is a full copy of the cluster, so this
 * is bounded by disk rather than by the recovery window, and it sets how far
 * back a real replay can reach.
 */
const CLUSTER_BASE_RETAIN = 3;

/**
 * Shared workspace for restores. platform-api unpacks a base here and the
 * throwaway postgres mounts the same volume, so the path must be identical on
 * both sides — hence a fixed mount point rather than a temp dir.
 */
const SCRATCH_ROOT = '/pitr-scratch';

/**
 * Every restore holds a lease file in its working directory and refreshes it
 * while it runs. A restore that dies with its process never reaches its own
 * cleanup, so the sweep (and the host storage autopilot) treat a directory
 * whose lease has gone quiet as dead. A full cluster copy left behind that way
 * is tens of GB, enough on its own to fill the data volume.
 */
const SCRATCH_LEASE_REFRESH_MS = 60_000;
const SCRATCH_LEASE_STALE_MS = 30 * 60_000;
/** Directories from before leases existed: idle this long and they are dead. */
const SCRATCH_UNLEASED_STALE_MS = 2 * 60 * 60_000;

/** Free space a restore must leave behind, as a share of the volume, and at least {@link SCRATCH_RESERVE_MIN_BYTES}. */
const SCRATCH_RESERVE_SHARE = 0.1;
const SCRATCH_RESERVE_MIN_BYTES = 20 * 1024 ** 3;

/** Volume backing {@link SCRATCH_ROOT}, handed to the throwaway container. */
const SCRATCH_VOLUME = process.env.PITR_SCRATCH_VOLUME || 'kolaybase_pitr_scratch';

/**
 * Must match the running cluster: the same major version, and the same
 * extensions — a data directory that loads `vector` cannot start on an image
 * that lacks the library.
 */
const PITR_POSTGRES_IMAGE =
  process.env.PITR_POSTGRES_IMAGE || 'pgvector/pgvector:pg16';

/** Debian postgres images run as this uid; the unpacked data dir must match. */
const POSTGRES_UID = 999;

/** Where the Postgres `archive_command` drops finished WAL segments. */
const WAL_SPOOL_DIR =
  process.env.POSTGRES_WAL_ARCHIVE_DIR || '/var/lib/postgresql/wal_archive';

export interface RecoveryWindow {
  /** Oldest timestamp a restore can target, or null when no base backup exists yet. */
  earliest: string | null;
  /** Newest reachable timestamp — how current the shipped WAL is. */
  latest: string | null;
  /**
   * Oldest instant a true replay can reconstruct exactly. Before this point only
   * whole snapshots exist, so a restore lands on the nearest one instead of the
   * requested moment. Null until the first physical base backup is taken.
   */
  continuousFrom: string | null;
  baseBackupCount: number;
  walSegmentCount: number;
  retentionDays: number;
  /**
   * Which driver answers: `docker` (compose host), `cluster` (Kubernetes,
   * CloudNativePG archive) or `unavailable` (Kubernetes with the switch off).
   */
  mode: PitrDriver;
  /** True when a restore replays to the exact instant (no nearest-snapshot fallback). */
  exactRecovery: boolean;
  /** Cluster driver: whether WAL archiving is current (null when not known). */
  archivingHealthy: boolean | null;
}

/** Legacy objects in the PITR bucket that the Kubernetes driver owns and prunes itself. */
const CLUSTER_DRIVER_KEY = /^[^/]+\/(pre-restore|recovered)\//;

/**
 * Point-in-time recovery for project databases.
 *
 * Postgres: a daily `pg_basebackup` plus continuous WAL archiving. Restoring
 * replays WAL up to `recovery_target_time`, so any instant in the window can be
 * reconstructed — not just the moment a nightly dump happened to run.
 *
 * MongoDB: a daily `mongodump` plus periodic oplog captures. Restoring replays
 * oplog entries up to the target timestamp with `mongorestore --oplogLimit`.
 */
@Injectable()
export class ProjectPitrService {
  private readonly logger = new Logger(ProjectPitrService.name);
  /** Restore working directories this process owns, each with the timer that keeps its lease fresh. */
  private readonly scratchLeases = new Map<string, NodeJS.Timeout>();
  /** Off-site uploads can make one WAL run outlast its interval; two must never overlap. */
  private shippingWal = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly activity: ProjectActivityService,
    private readonly offsite: BackupOffsiteService,
    private readonly alerts: PlatformAlertsService,
    @Optional() private readonly cluster?: PitrClusterService,
    @Optional() private readonly walLifecycle?: WalLifecycleService,
  ) {}

  /** The Kubernetes driver; only reached when `pitrDriver()` is `cluster`. */
  private clusterDriver(): PitrClusterService {
    if (!this.cluster) throw new ServiceUnavailableException(coded('PITR_NOT_AVAILABLE_NOW', 'Point-in-time recovery is not available right now.'));
    return this.cluster;
  }

  private legacyLoopsLogged = false;

  /**
   * The compose-era loops (WAL spool shipping, physical base backup, per-project
   * nightly dump, Docker scratch sweep) cannot work in a Kubernetes pod and only
   * load the database there: CNPG archives WAL and base backups itself.
   */
  private legacyLoopsOff(loop: string): boolean {
    if (!onKubernetes()) return false;
    if (!this.legacyLoopsLogged) {
      this.legacyLoopsLogged = true;
      this.logger.log(
        `Running on Kubernetes: compose-era PITR loops are off (${loop} and the others); CloudNativePG archives WAL and base backups. Restore driver: ${pitrDriver()}.`,
      );
    }
    return true;
  }

  // ── Access control ─────────────────────────────────────────────────────────

  private async assertMember(projectId: string, userId: string): Promise<PitrProject> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: {
        id: true,
        teamId: true,
        name: true,
        dbName: true,
        dbUser: true,
        dbPassword: true,
        dbHost: true,
        dbPort: true,
        databaseType: true,
      },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!member) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    return project;
  }

  // ── Recovery window ────────────────────────────────────────────────────────

  /** What range of timestamps this project can currently be restored to. */
  /**
   * The cluster's WAL and base-backup listing is the same for every project and
   * holds thousands of objects; listing it on every page load took seconds
   * (#34). Its summary is kept for a minute, shared by all projects.
   */
  private clusterSummary: { at: number; value: Promise<{ walCount: number; newestWal: number | null; oldestBase: number | null }> } | null = null;
  private static readonly CLUSTER_SUMMARY_TTL_MS = 60_000;

  private clusterPitrSummary() {
    const now = Date.now();
    if (this.clusterSummary && now - this.clusterSummary.at < ProjectPitrService.CLUSTER_SUMMARY_TTL_MS) {
      return this.clusterSummary.value;
    }
    const value = Promise.all([
      // WAL is archived per cluster, not per project — the old per-project
      // prefix never matched anything, so this always reported zero segments.
      this.storage.listPlatformObjects(PITR_BUCKET, CLUSTER_WAL_PREFIX).catch(() => []),
      this.storage.listPlatformObjects(PITR_BUCKET, CLUSTER_BASE_PREFIX).catch(() => []),
    ]).then(([wal, clusterBases]) => {
      let newestWal: number | null = null;
      for (const w of wal) {
        const t = w.lastModified.getTime();
        if (newestWal === null || t > newestWal) newestWal = t;
      }
      let oldestBase: number | null = null;
      for (const b of clusterBases) {
        const t = b.lastModified.getTime();
        if (oldestBase === null || t < oldestBase) oldestBase = t;
      }
      return { walCount: wal.length, newestWal, oldestBase };
    });
    this.clusterSummary = { at: now, value };
    // A failed listing is not kept.
    value.catch(() => {
      if (this.clusterSummary?.value === value) this.clusterSummary = null;
    });
    return value;
  }

  async getRecoveryWindow(projectId: string, userId: string): Promise<RecoveryWindow> {
    await this.assertMember(projectId, userId);

    const driver = pitrDriver();
    if (driver === 'cluster') {
      const w = await this.clusterDriver().getWindow();
      return {
        earliest: w.earliest,
        latest: w.latest,
        continuousFrom: w.continuousFrom,
        baseBackupCount: w.baseBackupCount,
        walSegmentCount: w.walSegmentCount,
        retentionDays: w.retentionDays,
        mode: 'cluster',
        exactRecovery: true,
        archivingHealthy: w.archivingHealthy,
      };
    }
    if (driver === 'unavailable') {
      return {
        earliest: null,
        latest: null,
        continuousFrom: null,
        baseBackupCount: 0,
        walSegmentCount: 0,
        retentionDays: RECOVERY_WINDOW_DAYS,
        mode: 'unavailable',
        exactRecovery: false,
        archivingHealthy: null,
      };
    }

    const [bases, cluster] = await Promise.all([
      this.storage
        .listPlatformObjects(PITR_BUCKET, `${projectId}/base/`)
        .catch(() => []),
      this.clusterPitrSummary(),
    ]);

    // Exact replay can only reach back to the oldest physical base.
    const continuousFrom = cluster.oldestBase !== null ? new Date(cluster.oldestBase).toISOString() : null;

    if (bases.length === 0) {
      return {
        earliest: null,
        latest: null,
        continuousFrom,
        baseBackupCount: 0,
        walSegmentCount: cluster.walCount,
        retentionDays: RECOVERY_WINDOW_DAYS,
        mode: 'docker',
        exactRecovery: continuousFrom !== null,
        archivingHealthy: null,
      };
    }

    const baseTimes = bases.map((b) => b.lastModified.getTime()).sort((a, b) => a - b);
    // Recovery can start at the oldest base backup; it can run forward to the
    // most recent shipped WAL (or the newest base when nothing shipped yet).
    const newestWal = cluster.newestWal ?? baseTimes[baseTimes.length - 1];

    return {
      earliest: new Date(baseTimes[0]).toISOString(),
      latest: new Date(newestWal).toISOString(),
      continuousFrom,
      baseBackupCount: bases.length,
      walSegmentCount: cluster.walCount,
      retentionDays: RECOVERY_WINDOW_DAYS,
      mode: 'docker',
      exactRecovery: continuousFrom !== null,
      archivingHealthy: null,
    };
  }

  // ── Base backups ───────────────────────────────────────────────────────────

  /** Daily physical base backup for every active relational project. */
  /**
   * Take a physical copy of the whole cluster. WAL replay needs this: archived
   * segments are block-level changes that only apply to a physical data
   * directory, never to a logical dump. One base covers every project, because
   * projects are databases inside a single cluster.
   */
  private async captureClusterBaseBackup() {
    const workDir = await mkdtemp(join(tmpdir(), 'pitr-cluster-'));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try {
      await execFileAsync(
        'pg_basebackup',
        [
          '--host', process.env.POSTGRES_HOST || 'postgres',
          '--port', process.env.POSTGRES_PORT || '5432',
          '--username', process.env.POSTGRES_USER || 'postgres',
          '--pgdata', workDir,
          '--format=tar',
          '--gzip',
          // Collect the WAL the base itself needs, so recovery can start from it
          // even if the archive is briefly behind.
          '--wal-method=fetch',
          // Force an immediate checkpoint rather than waiting for a spread one.
          '--checkpoint=fast',
          '--no-password',
        ],
        {
          env: {
            ...process.env,
            PGPASSWORD: process.env.POSTGRES_PASSWORD || '',
            PGCONNECT_TIMEOUT: '10',
            ...platformPgChildEnv(process.env.POSTGRES_HOST || 'postgres'),
          },
          maxBuffer: 1024 * 1024 * 16,
        },
      );

      for (const file of await readdir(workDir)) {
        const key = `${CLUSTER_BASE_PREFIX}${stamp}/${file}`;
        await this.storage.uploadPlatformFileFromPath(PITR_BUCKET, key, join(workDir, file));
        // Best-effort off-site copy while the file is still on disk; the
        // nightly reconcile picks up anything this misses.
        await this.offsite.copyFile({
          kind: 'PITR_CLUSTER_BASE',
          localBucket: PITR_BUCKET,
          localKey: key,
          localPath: join(workDir, file),
        });
      }
      this.logger.log(`PITR cluster base backup stored (${stamp})`);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Physical bases are retained by count, not by age: each one is a full copy of
   * the cluster, so keeping a week of them would cost far more disk than the
   * recovery window is worth.
   */
  private async pruneClusterBases() {
    // The empty fallback would otherwise infer as never[], which loses `name`.
    const objects: { name: string; lastModified: Date }[] = await this.storage
      .listPlatformObjects(PITR_BUCKET, CLUSTER_BASE_PREFIX)
      .catch(() => []);

    const stamps = [
      ...new Set(
        objects.map((o) => o.name.slice(CLUSTER_BASE_PREFIX.length).split('/')[0]),
      ),
    ].sort();

    for (const stamp of stamps.slice(0, Math.max(0, stamps.length - CLUSTER_BASE_RETAIN))) {
      for (const obj of objects.filter((o) =>
        o.name.startsWith(`${CLUSTER_BASE_PREFIX}${stamp}/`),
      )) {
        await this.storage.removePlatformObject(PITR_BUCKET, obj.name).catch(() => undefined);
      }
    }
  }

  /**
   * Take a physical base immediately instead of waiting for the nightly run —
   * used after changing backup configuration, or to shorten the window before a
   * risky migration. Cluster-wide, so ROOT only. Returns as soon as it starts,
   * because a full base takes minutes.
   */
  async runClusterBaseBackupNow(userId: string) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    if (actor?.role !== 'ROOT') {
      throw new ForbiddenException('Only ROOT can trigger a cluster base backup');
    }
    if (onKubernetes()) {
      throw new BadRequestException(
        'On Kubernetes, CloudNativePG takes the base backups (ScheduledBackup pg-daily); take one with `kubectl cnpg backup` instead.',
      );
    }

    void this.captureClusterBaseBackup()
      .then(() => this.pruneClusterBases())
      .catch((err: any) =>
        this.logger.error(`Manual cluster base backup failed: ${err.message}`),
      );

    return { message: 'Cluster base backup started; it completes in the background.' };
  }

  @Cron('0 2 * * *')
  async runDailyBaseBackups() {
    if (this.legacyLoopsOff('nightly pg_basebackup and per-project dumps')) {
      // Old per-project dumps still age out under the same retention policy.
      await this.pruneExpired();
      return;
    }
    const projects = await this.prisma.project.findMany({
      where: { status: 'ACTIVE' },
      select: {
        id: true,
        name: true,
        dbName: true,
        dbUser: true,
        dbPassword: true,
        dbHost: true,
        dbPort: true,
        databaseType: true,
      },
    });

    // The physical cluster base comes first — it is what WAL replays onto, and
    // it covers every project at once.
    try {
      await this.captureClusterBaseBackup();
    } catch (err: any) {
      this.logger.error(`PITR cluster base backup failed: ${err.message}`);
    }

    for (const project of projects) {
      try {
        await this.captureBaseBackup(project);
      } catch (err: any) {
        this.logger.error(
          `PITR base backup failed for "${project.name}": ${err.message}`,
        );
      }
    }

    await this.pruneExpired();
    await this.pruneClusterBases();
  }

  private async captureBaseBackup(project: {
    id: string;
    dbName: string;
    dbUser: string;
    dbPassword: string | null;
    dbHost: string | null;
    dbPort: number | null;
    databaseType: string;
  }) {
    const workDir = await mkdtemp(join(tmpdir(), `pitr-${project.id}-`));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try {
      const dumpPath = join(workDir, 'base.dump');
      // A custom-format dump is the portable base; combined with archived WAL it
      // gives a consistent starting point that recovery replays forward from.
      // As the platform admin login: a FORCE ROW LEVEL SECURITY table refuses
      // pg_dump as its owner (see backups/dump-login.ts). Never
      // `--enable-row-security`, which would drop rows instead of failing.
      const login = resolveDumpLogin(project, adminLoginFromEnv());
      try {
        await execFileAsync(
          'pg_dump',
          [
            '--host', login.host,
            '--port', String(login.port),
            '--username', login.user,
            '--dbname', project.dbName,
            '--format=custom',
            '--no-owner',
            '--no-acl',
            '--no-subscriptions',
            '--no-publications',
            '-f', dumpPath,
          ],
          {
            env: {
              ...process.env,
              PGPASSWORD: login.password,
              PGCONNECT_TIMEOUT: '10',
              ...platformPgChildEnv(login.host),
            },
            maxBuffer: 1024 * 1024 * 64,
          },
        );
      } catch (err: any) {
        throw new Error(`pg_dump failed: ${dumpFailureReason(err, [login.password, project.dbPassword])}`);
      }

      const key = `${project.id}/base/${stamp}.dump`;
      await this.storage.uploadPlatformFileFromPath(PITR_BUCKET, key, dumpPath);
      await this.offsite.copyFile({
        kind: 'PITR_PROJECT_BASE',
        projectId: project.id,
        localBucket: PITR_BUCKET,
        localKey: key,
        localPath: dumpPath,
      });
      this.logger.log(`PITR base backup stored for project ${project.id}`);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // ── WAL shipping ───────────────────────────────────────────────────────────

  /**
   * Move finished WAL segments from the local spool into object storage. Runs
   * often, because the gap between shipments is the data a recovery could lose
   * if the host itself were lost.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async shipWalSegments() {
    if (this.legacyLoopsOff('WAL spool shipping')) return;
    if (this.shippingWal) {
      this.logger.warn('WAL shipping from the previous interval is still running; skipping this one');
      return;
    }
    this.shippingWal = true;
    try {
      await this.shipWalSegmentsOnce();
    } finally {
      this.shippingWal = false;
    }
  }

  private async shipWalSegmentsOnce() {
    let entries: string[];
    try {
      entries = await readdir(WAL_SPOOL_DIR);
    } catch (err: any) {
      // ENOENT just means no spool is mounted (dev). Any other failure is real:
      // nothing would ever be shipped or deleted and the spool would grow until
      // the disk filled, so it must not pass silently.
      if (err?.code !== 'ENOENT') {
        this.logger.error(
          `WAL spool ${WAL_SPOOL_DIR} is unreadable — segments cannot be shipped: ${err.message}`,
        );
      }
      return;
    }

    // A segment that archive_command is still copying in would ship truncated;
    // anything this recent is left for the next run.
    const settledBefore = Date.now() - 60_000;

    for (const name of entries) {
      const path = join(WAL_SPOOL_DIR, name);
      let staged: string | null = null;
      try {
        const info = await stat(path);
        if (!info.isFile() || info.mtimeMs > settledBefore) continue;

        // WAL compresses by about an order of magnitude: archive_timeout closes
        // segments on a quiet database, so most of a 16 MB segment is empty.
        const preCompressed = name.endsWith('.gz');
        if (!preCompressed) {
          staged = join(tmpdir(), `${name}.gz`);
          await pipeline(createReadStream(path), createGzip(), createWriteStream(staged));
        }

        const key = `${CLUSTER_WAL_PREFIX}${preCompressed ? name : `${name}.gz`}`;
        await this.storage.uploadPlatformFileFromPath(PITR_BUCKET, key, staged ?? path);
        // Off-site copy before the local file goes; a failure is recorded, not fatal.
        await this.offsite.copyFile({
          kind: 'PITR_WAL',
          localBucket: PITR_BUCKET,
          localKey: key,
          localPath: staged ?? path,
        });
        // Only drop the local copy once object storage has the segment.
        await unlink(path).catch(() => undefined);
      } catch (err: any) {
        this.logger.warn(`WAL segment ${name} could not be shipped: ${err.message}`);
      } finally {
        if (staged) await unlink(staged).catch(() => undefined);
      }
    }
  }

  /** Drop base backups and WAL that have aged out of the recovery window. */
  private async pruneExpired() {
    const cutoff = Date.now() - RECOVERY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    // Annotated because the empty fallback would otherwise infer as never[].
    const objects: { name: string; lastModified: Date }[] = await this.storage
      .listPlatformObjects(PITR_BUCKET, '')
      .catch(() => []);

    // WAL is only worth keeping while a physical base exists to replay it onto,
    // and bases are retained by count rather than by age. Segments older than the
    // oldest base can never be replayed, so they go regardless of the window —
    // otherwise the archive keeps days of WAL that nothing can use. (That gap
    // alone was holding ~5 GB of dead segments on production.)
    const baseTimes = objects
      .filter((o) => o.name.startsWith(CLUSTER_BASE_PREFIX))
      .map((o) => o.lastModified.getTime());
    const walCutoff = baseTimes.length
      ? Math.max(cutoff, Math.min(...baseTimes) - 60 * 60 * 1000)
      : cutoff;

    for (const obj of objects) {
      // Physical bases are retained by count instead — pruneClusterBases owns
      // them, so ageing one out here would silently shorten the replay reach.
      if (obj.name.startsWith(CLUSTER_BASE_PREFIX)) continue;
      // Rollback copies and recovered dumps of the Kubernetes driver keep their own retention.
      if (CLUSTER_DRIVER_KEY.test(obj.name)) continue;
      const limit = obj.name.startsWith(CLUSTER_WAL_PREFIX) ? walCutoff : cutoff;
      // A project base's age is read from its key: a bucket copy resets
      // lastModified and would keep copied bases past the window (#289).
      // WAL segment names carry no time, so they keep lastModified.
      if (backupTakenAt(obj).getTime() >= limit) continue;
      await this.storage
        .removePlatformObject(PITR_BUCKET, obj.name)
        .catch(() => undefined);
    }
  }

  // ── Replay ─────────────────────────────────────────────────────────────────

  /**
   * Refuse a restore the scratch volume cannot hold. A replay unpacks a full
   * physical copy of the cluster, so it needs about as much room as the live
   * cluster, plus the largest compressed archive while it is extracted, plus
   * the WAL it replays. Filling the volume takes every project down with it,
   * so whatever is left afterwards must still cover the reserve.
   */
  private async assertScratchSpace(base: { takenAt: Date; files: object[] }, target: Date) {
    const sizeOf = (o: object) => Number((o as { size?: number }).size) || 0;
    let fsStats: { availableBytes: number; totalBytes: number };
    try {
      const st = await statfs(SCRATCH_ROOT);
      fsStats = {
        availableBytes: Number(st.bavail) * Number(st.bsize),
        totalBytes: Number(st.blocks) * Number(st.bsize),
      };
    } catch {
      // No scratch volume mounted (a local run): nothing to measure against.
      return;
    }

    const [cluster] = await this.prisma.$queryRaw<{ bytes: bigint }[]>`
      select coalesce(sum(pg_database_size(datname)), 0)::bigint as bytes from pg_database
    `;
    const from = base.takenAt.getTime() - 60 * 60 * 1000;
    const to = target.getTime() + 60 * 60 * 1000;
    const walObjects: { size: number; lastModified: Date }[] = await this.storage
      .listPlatformObjects(PITR_BUCKET, CLUSTER_WAL_PREFIX)
      .catch(() => []);
    const walBytes = walObjects
      .filter((o) => o.lastModified.getTime() >= from && o.lastModified.getTime() <= to)
      .reduce((sum, o) => sum + o.size, 0);
    const largestArchive = Math.max(0, ...base.files.map(sizeOf));

    const neededBytes = Math.ceil(Number(cluster?.bytes ?? 0) * 1.1) + largestArchive + walBytes;
    const reserveBytes = Math.max(fsStats.totalBytes * SCRATCH_RESERVE_SHARE, SCRATCH_RESERVE_MIN_BYTES);
    if (fsStats.availableBytes - neededBytes >= reserveBytes) return;

    const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;
    const detail =
      `A point-in-time restore needs about ${gb(neededBytes)} of scratch space and must leave ${gb(reserveBytes)} ` +
      `free, but only ${gb(fsStats.availableBytes)} is available on the data volume. The restore was refused ` +
      'before writing anything. The storage autopilot grows the volume when it runs low; check that it has.';
    this.logger.error(`Restore refused for lack of scratch space: ${detail}`);
    await this.alerts.raise({
      kind: 'restore_refused_space',
      severity: 'critical',
      title: 'A point-in-time restore was refused: not enough free disk',
      detail,
      metadata: { neededBytes, reserveBytes, availableBytes: fsStats.availableBytes },
    });
    throw new ServiceUnavailableException(
      coded('PITR_TEMPORARILY_UNAVAILABLE', 'Point-in-time recovery is temporarily unavailable. Our team has been notified; please try again in a few minutes.'),
    );
  }

  private async leaseScratch(runDir: string) {
    const leasePath = join(runDir, '.lease');
    await writeFile(leasePath, `${process.pid}\n`);
    const timer = setInterval(() => {
      const now = new Date();
      void utimes(leasePath, now, now).catch(() => undefined);
    }, SCRATCH_LEASE_REFRESH_MS);
    timer.unref();
    this.scratchLeases.set(runDir, timer);
  }

  private async releaseScratch(runDir: string) {
    const timer = this.scratchLeases.get(runDir);
    if (timer) clearInterval(timer);
    this.scratchLeases.delete(runDir);
    await rm(runDir, { recursive: true, force: true }).catch(() => undefined);
  }

  /**
   * Delete restore working directories nobody owns any more, and the throwaway
   * postgres an orphaned run left behind. Live runs refresh their lease every
   * minute, so a quiet lease means the run is dead, whichever replica started it.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async sweepDeadScratch() {
    if (this.legacyLoopsOff('Docker scratch sweep')) return;
    let entries: string[];
    try {
      entries = await readdir(SCRATCH_ROOT);
    } catch {
      return;
    }
    const docker = new Docker(dockerodeOptions(dockerConnectionFromEnv()));
    for (const entry of entries) {
      if (!entry.startsWith('restore-')) continue;
      const runDir = join(SCRATCH_ROOT, entry);
      if (this.scratchLeases.has(runDir)) continue;
      const leaseAt = await stat(join(runDir, '.lease'))
        .then((s) => s.mtimeMs)
        .catch(() => null);
      const seenAt = leaseAt ?? (await stat(runDir).then((s) => s.mtimeMs).catch(() => Date.now()));
      const idle = Date.now() - seenAt;
      if (idle < (leaseAt === null ? SCRATCH_UNLEASED_STALE_MS : SCRATCH_LEASE_STALE_MS)) continue;

      await docker
        .getContainer(`bf-pitr-${entry.slice('restore-'.length)}`)
        .remove({ force: true })
        .catch(() => undefined);
      await rm(runDir, { recursive: true, force: true }).catch(() => undefined);
      this.logger.warn(`Removed dead restore scratch ${entry} (idle ${Math.round(idle / 60_000)} min)`);
    }
  }

  /** Newest physical base taken at or before `target`, or null if none exists. */
  private async findClusterBaseBefore(target: Date) {
    const objects: { name: string; lastModified: Date }[] = await this.storage
      .listPlatformObjects(PITR_BUCKET, CLUSTER_BASE_PREFIX)
      .catch(() => []);

    const byStamp = new Map<string, { name: string; lastModified: Date }[]>();
    for (const obj of objects) {
      const stamp = obj.name.slice(CLUSTER_BASE_PREFIX.length).split('/')[0];
      byStamp.set(stamp, [...(byStamp.get(stamp) ?? []), obj]);
    }

    let best: { stamp: string; takenAt: Date; files: { name: string; lastModified: Date }[] } | null =
      null;
    for (const [stamp, files] of byStamp) {
      // The base is only consistent once its last file is written.
      const takenAt = new Date(Math.max(...files.map((f) => f.lastModified.getTime())));
      if (takenAt.getTime() > target.getTime()) continue;
      if (!best || takenAt.getTime() > best.takenAt.getTime()) {
        best = { stamp, takenAt, files };
      }
    }
    return best;
  }

  private async runInContainer(container: Docker.Container, cmd: string[]) {
    const exec = await container.exec({
      Cmd: cmd,
      AttachStdout: true,
      AttachStderr: true,
    });
    const stream = await exec.start({});
    let output = '';
    await new Promise<void>((resolve, reject) => {
      stream.on('data', (chunk: Buffer) => {
        // Docker multiplexes stdout/stderr with an 8-byte header per frame.
        if (output.length < 64 * 1024) {
          output += chunk.length > 8 ? chunk.subarray(8).toString() : chunk.toString();
        }
      });
      stream.on('end', () => resolve());
      stream.on('error', reject);
    });
    const { ExitCode } = await exec.inspect();
    return { exitCode: ExitCode ?? -1, output: output.trim() };
  }

  /**
  /**
   * Rebuild the cluster as it was at `target` in a throwaway postgres, then dump
   * just this project's database out of it.
   *
   * The throwaway is a separate container with no network, its own data
   * directory on the scratch volume and hard memory/CPU limits; the live
   * cluster is only read (settings, sizes). Nothing here stops, restarts or
   * reconfigures the shared Postgres server.
   *
   * Returns the path to that dump, or null when no physical base predates the
   * target — in which case there is nothing WAL could be replayed onto.
   */
  private async replayIntoDump(
    dbName: string,
    target: Date,
    ctx: PitrRestoreContext,
  ): Promise<string | null> {
    const base = await this.findClusterBaseBefore(target);
    if (!base) return null;
    await this.assertScratchSpace(base, target);
    throwIfAborted(ctx.signal);

    const runId = randomUUID().slice(0, 8);
    const runDir = join(SCRATCH_ROOT, `restore-${runId}`);
    const dataDir = join(runDir, 'data');
    const walDir = join(runDir, 'wal');
    const dumpPath = join(runDir, 'recovered.dump');
    const fetchScript = join(runDir, 'fetch-wal.sh');
    const containerName = `bf-pitr-${runId}`;
    const docker = new Docker(dockerodeOptions(dockerConnectionFromEnv()));
    let container: Docker.Container | null = null;
    await ctx.onRun?.(runId);

    // Aborting (timeout, shutdown) must stop the throwaway at once rather than
    // wait for the next probe; removing it also ends any exec still attached.
    const killContainer = () => {
      if (container) void container.remove({ force: true }).catch(() => undefined);
    };
    ctx.signal.addEventListener('abort', killContainer, { once: true });

    try {
      await mkdir(dataDir, { recursive: true });
      await mkdir(walDir, { recursive: true });
      await this.leaseScratch(runDir);

      // 1. Unpack the base. pg_basebackup -Ft writes one tar per tablespace,
      //    plus pg_wal.tar.gz for the segments the base itself needs.
      await ctx.phase('downloading', 'Downloading the base backup');
      for (const file of base.files) {
        throwIfAborted(ctx.signal);
        const leaf = file.name.split('/').pop() as string;
        // Only the tar members are archives — backup_manifest is JSON metadata
        // that pg_basebackup writes alongside them, and feeding it to tar fails.
        if (!leaf.endsWith('.tar.gz')) continue;
        const localTar = join(runDir, leaf);
        const { stream } = await this.storage.getPlatformObject(PITR_BUCKET, file.name);
        await pipeline(stream, createWriteStream(localTar), { signal: ctx.signal });

        const target_ = leaf.startsWith('pg_wal') ? join(dataDir, 'pg_wal') : dataDir;
        await mkdir(target_, { recursive: true });
        await execFileAsync('tar', ['-xzf', localTar, '-C', target_], { signal: ctx.signal });
        await unlink(localTar).catch(() => undefined);
      }

      // 2. Stage the WAL the replay may need: everything from shortly before the
      //    base through the target.
      await ctx.phase('downloading', 'Downloading the change log (WAL)');
      const walObjects: { name: string; lastModified: Date }[] = await this.storage
        .listPlatformObjects(PITR_BUCKET, CLUSTER_WAL_PREFIX)
        .catch(() => []);
      const from = base.takenAt.getTime() - 60 * 60 * 1000;
      const to = target.getTime() + 60 * 60 * 1000;
      for (const obj of walObjects) {
        const at = obj.lastModified.getTime();
        if (at < from || at > to) continue;
        throwIfAborted(ctx.signal);
        const leaf = obj.name.split('/').pop() as string;
        const { stream } = await this.storage.getPlatformObject(PITR_BUCKET, obj.name);
        await pipeline(stream, createWriteStream(join(walDir, leaf)), { signal: ctx.signal });
      }

      // 3. Recovery configuration. archive_mode is forced off so the throwaway
      //    can never write into the live WAL archive after it promotes.
      await writeFile(
        fetchScript,
        [
          '#!/bin/sh',
          'set -e',
          `if [ -f "${walDir}/$1.gz" ]; then exec gunzip -c "${walDir}/$1.gz" > "$2"; fi`,
          `if [ -f "${walDir}/$1" ]; then exec cp "${walDir}/$1" "$2"; fi`,
          'exit 1',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      const recoveryTarget = recoveryTargetLiteral(target);

      // Recovery refuses to start when these are lower than they were on the
      // primary, so mirror the live cluster's values onto the throwaway.
      const primarySettings = await this.prisma.$queryRaw<
        { name: string; setting: string }[]
      >`
        select name, setting from pg_settings
        where name in (
          'max_connections', 'max_worker_processes', 'max_wal_senders',
          'max_prepared_transactions', 'max_locks_per_transaction'
        )
      `;

      await writeFile(
        join(dataDir, 'postgresql.auto.conf'),
        [
          '',
          `restore_command = '${fetchScript} %f %p'`,
          `recovery_target_time = '${recoveryTarget}'`,
          "recovery_target_action = 'promote'",
          'archive_mode = off',
          "archive_command = ''",
          // Keep the throwaway small: it shares the host with the live cluster.
          'shared_buffers = 128MB',
          ...primarySettings.map((s) => `${s.name} = ${s.setting}`),
          '',
        ].join('\n'),
        { flag: 'a' },
      );
      await writeFile(join(dataDir, 'recovery.signal'), '');
      // The throwaway has no network, so trusting local connections is contained
      // and avoids depending on whatever pg_hba the base happened to carry.
      await writeFile(join(dataDir, 'pg_hba.conf'), 'local all all trust\n');
      await execFileAsync('chown', ['-R', `${POSTGRES_UID}:${POSTGRES_UID}`, runDir], {
        signal: ctx.signal,
      });
      await execFileAsync('chmod', ['700', dataDir], { signal: ctx.signal });
      throwIfAborted(ctx.signal);

      // 4. Start it and let recovery replay up to the target.
      await ctx.phase('replaying', 'Replaying the change log up to the requested time');
      const recovery = await docker.createContainer(
        recoveryContainerOptions(containerName, dataDir, runId),
      );
      container = recovery;
      await recovery.start();

      // Recovery is finished once the server has promoted out of it.
      const owner = process.env.POSTGRES_USER || 'postgres';
      const deadline = Date.now() + recoveryWaitMs();
      let promoted = false;
      while (!promoted && Date.now() < deadline) {
        await abortableSleep(5000, ctx.signal);

        // A misconfigured recovery makes postgres exit immediately. Waiting out
        // the full timeout would hide the reason, so surface its own words.
        const state = await recovery.inspect();
        if (!state.State.Running) {
          const tail = await recovery
            .logs({ stdout: true, stderr: true, tail: 20 })
            .then((b: Buffer) => b.toString().replace(/[^\x20-\x7e\n]/g, '').trim())
            .catch(() => '');
          throw new PitrRestoreError(
            'The recovery instance could not replay the change log to that time. Our team has been notified.',
            `the recovery instance stopped before finishing: ${tail.slice(-600)}`,
            true,
          );
        }

        const probe = await this.runInContainer(recovery, [
          'psql', '-U', owner, '-d', 'postgres', '-tAc', 'select pg_is_in_recovery()',
        ]).catch(() => ({ exitCode: -1, output: '' }));
        promoted = probe.exitCode === 0 && probe.output.trim() === 'f';
      }
      if (!promoted) {
        throw new PitrRestoreError(
          `Replaying the change log did not reach the requested time within ${Math.round(recoveryWaitMs() / 60_000)} minutes. Your database was not changed.`,
          'recovery did not promote before the wait ran out',
          true,
        );
      }

      // 5. Lift this project's database out of the recovered cluster.
      await ctx.phase('extracting', 'Extracting your database from the recovered copy');
      const dumped = await this.runInContainer(recovery, [
        'pg_dump', '-U', owner, '-d', dbName,
        '--format=custom', '--no-owner', '--no-acl', '--no-publications', '-f', dumpPath,
      ]);
      throwIfAborted(ctx.signal);
      if (dumped.exitCode !== 0) {
        throw new PitrRestoreError(
          'Your database could not be read out of the recovered copy. Your database was not changed.',
          `could not dump the recovered database: ${dumped.output}`,
          true,
        );
      }

      return dumpPath;
    } catch (err) {
      await this.releaseScratch(runDir);
      throw err;
    } finally {
      ctx.signal.removeEventListener('abort', killContainer);
      if (container) {
        await container.remove({ force: true }).catch(() => undefined);
      }
    }
  }

  /**
   * Load `dumpPath` into the project's live database.
   *
   * `--clean` drops each object before recreating it, so the result is exactly
   * the recovered state rather than a merge. Run inside one transaction, a
   * failure (or a kill on timeout) rolls the whole restore back and leaves the
   * database as it was. A dump with very many objects would take one lock per
   * object inside that transaction — and the lock table is shared by every
   * database on the server — so above `PITR_ATOMIC_MAX_OBJECTS` (4000) the
   * restore runs object by object instead, exactly as it always did.
   *
   * Only this project's database is touched, with the project's own login.
   */
  private async applyDump(
    project: PitrProject,
    dumpPath: string,
    ctx: PitrRestoreContext,
  ): Promise<{ atomic: boolean }> {
    const objects = await this.countDumpObjects(dumpPath, ctx.signal);
    const atomic = objects !== null && objects <= atomicMaxObjects();
    await ctx.phase(
      'restoring',
      atomic
        ? 'Writing the recovered data into your database (all or nothing)'
        : 'Writing the recovered data into your database',
    );
    throwIfAborted(ctx.signal);
    try {
      await execFileAsync(
        'pg_restore',
        [
          '--host', project.dbHost || 'postgres',
          '--port', String(project.dbPort || 5432),
          '--username', project.dbUser,
          '--dbname', project.dbName,
          '--clean',
          '--if-exists',
          '--no-owner',
          '--no-acl',
          ...(atomic ? ['--single-transaction', '--exit-on-error'] : []),
          dumpPath,
        ],
        {
          env: {
            ...process.env,
            PGPASSWORD: project.dbPassword || '',
            PGCONNECT_TIMEOUT: '10',
            ...platformPgChildEnv(project.dbHost || 'postgres'),
          },
          maxBuffer: 1024 * 1024 * 64,
          // Killing an all-or-nothing restore rolls it back, so the job deadline
          // may stop it. Killing an object-by-object one would leave the
          // database half rewritten, so that one is allowed to finish.
          ...(atomic ? { signal: ctx.signal } : { timeout: restoreTimeoutMs() }),
        },
      );
    } catch (err: any) {
      if (ctx.signal.aborted && atomic) throw err;
      const stderr = String(err?.stderr || err?.message || '').trim();
      throw new PitrRestoreError(
        atomic
          ? `The recovered data could not be written into your database, so the restore was rolled back and your database was not changed. ${firstLine(stderr)}`.trim()
          : `Some objects could not be restored and your database may be partially restored. ${firstLine(stderr)}`.trim(),
        `pg_restore failed: ${stderr.slice(-2000)}`,
        !atomic,
      );
    }
    return { atomic };
  }

  /** TOC entries in a custom-format dump, or null when it cannot be listed. */
  private async countDumpObjects(dumpPath: string, signal: AbortSignal): Promise<number | null> {
    try {
      const { stdout } = await execFileAsync('pg_restore', ['--list', dumpPath], {
        maxBuffer: 1024 * 1024 * 64,
        signal,
      });
      return String(stdout)
        .split('\n')
        .filter((l) => l.trim() && !l.startsWith(';')).length;
    } catch {
      throwIfAborted(signal);
      return null;
    }
  }

  // ── Restore ────────────────────────────────────────────────────────────────

  /** A project with what a restore needs, or 404/403 for a caller who may not see it. */
  async loadProjectForMember(projectId: string, userId: string): Promise<PitrProject> {
    return this.assertMember(projectId, userId);
  }

  /** The project a queued job targets, or null once it is gone. */
  async loadProject(projectId: string): Promise<PitrProject | null> {
    return this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: {
        id: true,
        teamId: true,
        name: true,
        dbName: true,
        dbUser: true,
        dbPassword: true,
        dbHost: true,
        dbPort: true,
        databaseType: true,
      },
    });
  }

  /**
   * Cheap checks made while the request is still open, so a restore that can
   * never succeed is refused with a 400 instead of a failed job.
   */
  async validateRestoreTarget(project: PitrProject, targetTime: string): Promise<Date> {
    if (project.databaseType !== 'RELATIONAL') {
      throw new BadRequestException(coded('PITR_POSTGRES_ONLY', 'Point-in-time recovery is available for PostgreSQL projects only.'));
    }
    const target = new Date(targetTime);
    if (!targetTime || isNaN(target.getTime())) {
      throw new BadRequestException(coded('PITR_TARGET_INVALID', 'targetTime must be a valid ISO timestamp'));
    }
    if (target.getTime() > Date.now()) {
      throw new BadRequestException(coded('PITR_TARGET_IN_FUTURE', 'targetTime cannot be in the future'));
    }
    const driver = pitrDriver();
    if (driver === 'cluster') {
      await this.clusterDriver().validateTarget(target);
      return target;
    }
    if (driver === 'unavailable') {
      throw new ServiceUnavailableException(
        coded('PITR_NOT_AVAILABLE_ON_PLATFORM', 'Point-in-time recovery is not available on this platform right now. Your database was not changed; nightly backups are listed above.'),
      );
    }
    if (await this.findClusterBaseBefore(target)) return target;

    const bases = await this.storage
      .listPlatformObjects(PITR_BUCKET, `${project.id}/base/`)
      .catch(() => []);
    if (bases.length === 0) {
      throw new BadRequestException(
        coded('PITR_NO_BASE_BACKUP', 'No base backup exists for this project yet, so there is nothing to recover from.'),
      );
    }
    const earliest = Math.min(...bases.map((b) => b.lastModified.getTime()));
    if (target.getTime() < earliest) {
      throw new BadRequestException(
        coded('PITR_TARGET_OUTSIDE_WINDOW', `targetTime is outside the ${RECOVERY_WINDOW_DAYS}-day recovery window (earliest ${new Date(earliest).toISOString()}).`, { days: RECOVERY_WINDOW_DAYS, earliest: new Date(earliest).toISOString() }),
      );
    }
    return target;
  }

  /**
   * Restore a project database to the state it had at `target`. Runs inside a
   * background job ({@link PitrRestoreJobsService}); never call it from a request.
   *
   * The newest physical base taken at or before the target is replayed forward
   * to the exact instant in a throwaway instance; without one, the nearest
   * nightly snapshot is restored and the result says so.
   */
  async executeRestore(
    project: PitrProject,
    target: Date,
    userId: string | null,
    ctx: PitrRestoreContext,
  ): Promise<PitrRestoreResult> {
    // A stream from the database log stops (and its slot goes) while the database is rewritten; it
    // starts again afterwards and announces the gap. No-op with REALTIME_WAL_MODE=off.
    if (!this.walLifecycle) return this.executeRestoreHeld(project, target, userId, ctx);
    return this.walLifecycle.withHold(project.id, () => this.executeRestoreHeld(project, target, userId, ctx));
  }

  private async executeRestoreHeld(
    project: PitrProject,
    target: Date,
    userId: string | null,
    ctx: PitrRestoreContext,
  ): Promise<PitrRestoreResult> {
    const driver = pitrDriver();
    if (driver === 'cluster') return this.clusterDriver().executeRestore(project, target, userId, ctx);
    if (driver === 'unavailable') {
      // Never the snapshot fallback on Kubernetes: it is not the instant the customer chose.
      throw new PitrRestoreError(
        'Point-in-time recovery is not available on this platform right now. Your database was not changed.',
        'restore reached executeRestore with the Kubernetes driver switched off',
        false,
      );
    }
    await ctx.phase('preparing', 'Checking backups and free space');

    // True point-in-time recovery: replay archived WAL onto a physical base so
    // the result is the database as of this instant, not as of a nightly dump.
    const recoveredDump = await this.replayIntoDump(project.dbName, target, ctx);
    if (recoveredDump) {
      let atomic = true;
      try {
        ({ atomic } = await this.applyDump(project, recoveredDump, ctx));
      } finally {
        await this.releaseScratch(join(recoveredDump, '..'));
      }

      await this.activity.append(project.id, {
        userId: userId ?? undefined,
        kind: ProjectActivityKind.PROJECT_PITR_RESTORED,
        title: 'Database recovered to a point in time',
        detail: `Replayed to ${target.toISOString()}`,
        metadata: { targetTime: target.toISOString(), method: 'wal-replay', atomic },
      });
      this.logger.log(`Project ${project.id} replayed to ${target.toISOString()}`);

      return {
        method: 'wal-replay',
        restoredTo: target.toISOString(),
        exact: true,
        message: 'Database recovered to the requested point in time',
      };
    }

    // No physical base covers that instant, so WAL has nothing to replay onto.
    // Fall back to the nearest daily snapshot and say so plainly rather than
    // implying the exact moment was reached.
    const bases = await this.storage.listPlatformObjects(PITR_BUCKET, `${project.id}/base/`);
    // Recovery only ever rolls forward, so a later base could not reach an earlier instant.
    const candidates = bases
      .filter((b) => b.lastModified.getTime() <= target.getTime())
      .sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime());
    if (candidates.length === 0) {
      throw new PitrRestoreError(
        'No base backup precedes that timestamp; choose a later point in time.',
        'no project base backup at or before the target',
        false,
      );
    }
    const base = candidates[0];

    const workDir = await mkdtemp(join(tmpdir(), `pitr-restore-${project.id}-`));
    try {
      await ctx.phase('downloading', 'Downloading the nearest snapshot');
      const localBase = join(workDir, 'base.dump');
      const { stream } = await this.storage.getPlatformObject(PITR_BUCKET, base.name);
      await pipeline(stream, createWriteStream(localBase), { signal: ctx.signal });

      const { atomic } = await this.applyDump(project, localBase, ctx);

      await this.activity.append(project.id, {
        userId: userId ?? undefined,
        kind: ProjectActivityKind.PROJECT_PITR_RESTORED,
        title: 'Database restored to a point in time',
        detail: `Recovered to ${target.toISOString()}`,
        metadata: { targetTime: target.toISOString(), baseBackup: base.name, atomic },
      });
      this.logger.log(`Project ${project.id} restored to ${target.toISOString()} from ${base.name}`);

      return {
        method: 'snapshot',
        restoredTo: base.lastModified.toISOString(),
        exact: false,
        baseBackupTaken: base.lastModified.toISOString(),
        message:
          `No continuous backup covers ${target.toISOString()} yet, so the database was ` +
          `restored to the nearest snapshot, taken ${base.lastModified.toISOString()}. ` +
          `Changes made after that snapshot are not included.`,
      };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Remove what a dead run left behind: its throwaway container and scratch directory. */
  async cleanupRun(runId: string): Promise<void> {
    if (!/^[0-9a-f]{8}$/.test(runId)) return;
    if (onKubernetes()) {
      if (pitrDriver() === 'cluster') await this.cluster?.cleanupRun(runId);
      return;
    }
    const runDir = join(SCRATCH_ROOT, `restore-${runId}`);
    if (this.scratchLeases.has(runDir)) return;
    const docker = new Docker(dockerodeOptions(dockerConnectionFromEnv()));
    await docker
      .getContainer(`bf-pitr-${runId}`)
      .remove({ force: true })
      .catch(() => undefined);
    await rm(runDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ── Restore helpers ──────────────────────────────────────────────────────────

export type PitrRestorePhase =
  | 'waiting'
  | 'preparing'
  | 'downloading'
  | 'replaying'
  | 'extracting'
  | 'restoring'
  | 'done';

/** What a running restore reports back to its job, and how it is stopped. */
export interface PitrRestoreContext {
  signal: AbortSignal;
  phase(phase: PitrRestorePhase, message: string): Promise<void>;
  /** Called once the scratch run id is known, so a dead run can be cleaned up. */
  onRun?(runId: string): Promise<void>;
}

export interface PitrRestoreResult {
  method: 'wal-replay' | 'snapshot';
  restoredTo: string;
  exact: boolean;
  baseBackupTaken?: string;
  message: string;
}

export type PitrProject = {
  id: string;
  teamId: string;
  name: string;
  dbName: string;
  dbUser: string;
  dbPassword: string | null;
  dbHost: string | null;
  dbPort: number | null;
  databaseType: string;
};

export { PitrRestoreError };

export { recoveryWaitMs, restoreTimeoutMs, atomicMaxObjects };

/** Postgres rejects the ISO 8601 "T"/"Z" form in recovery_target_time. */
export function recoveryTargetLiteral(target: Date): string {
  return target.toISOString().replace('T', ' ').replace('Z', '+00');
}

/**
 * The throwaway recovery instance. No network, the scratch volume only, and
 * hard limits so it can never starve the live cluster on the same host: a
 * memory cap, a CPU share, and an OOM score that makes it the kernel's first
 * victim instead of Postgres or Keycloak.
 */
export function recoveryContainerOptions(
  name: string,
  dataDir: string,
  runId: string,
): Docker.ContainerCreateOptions {
  const memoryBytes = intFromEnv('PITR_RECOVERY_MEMORY_MB', 1024) * 1024 * 1024;
  const cpus = Math.min(intFromEnv('PITR_RECOVERY_CPU_MILLIS', 1000), 8000);
  return {
    Image: PITR_POSTGRES_IMAGE,
    name,
    Env: [`PGDATA=${dataDir}`, 'POSTGRES_PASSWORD=unused'],
    User: `${POSTGRES_UID}:${POSTGRES_UID}`,
    Labels: { 'basefyio.pitr.run': runId },
    HostConfig: {
      Binds: [`${SCRATCH_VOLUME}:${SCRATCH_ROOT}`],
      NetworkMode: 'none',
      Memory: memoryBytes,
      MemorySwap: memoryBytes,
      NanoCpus: cpus * 1_000_000,
      OomScoreAdj: 800,
      PidsLimit: 512,
      AutoRemove: false,
    },
  } as Docker.ContainerCreateOptions;
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('restore aborted');
  }
}

function abortableSleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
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
}

function firstLine(text: string) {
  const line = text.split('\n').find((l) => /error/i.test(l)) ?? text.split('\n')[0] ?? '';
  return line.slice(0, 300);
}
