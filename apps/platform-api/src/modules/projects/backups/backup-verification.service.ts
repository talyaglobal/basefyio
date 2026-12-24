import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { createInterface } from 'readline';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';
import { Client, Pool } from 'pg';
import { platformPgChildEnv, platformPgSsl } from '../../../common/pg/pg-ssl';
import * as yauzl from 'yauzl';
import type { BackupVerificationStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { ProjectActivityKind, ProjectActivityService } from '../project-activity.service';
import { ENCRYPTED_SUFFIX, createDecryptStream, getBackupKey } from './backup-crypto';
import { envFlag, envInt, envList } from './backup-env';
import { backupTakenAt } from './backup-taken-at';
import {
  TABLE_COUNTS_ENTRY,
  TableCountsFile,
  collectTableCounts,
  compareTableCounts,
  quoteIdent,
} from './table-counts';

const execFileAsync = promisify(execFile);

const AUTO_BACKUP_BUCKET = 'bf-platform-auto-backups';
import { buildRestorePsqlArgs, minimalPgEnv, writeRestoreScript } from './archive-restore-sql';
import { coded } from '../../../common/errors/coded';
import { textCode, type TextCode } from '../../../common/text-codes/text-codes';

const DUMP_ENTRY = 'database/dump.sql';
/** Throwaway databases are named `bfverify_<unix seconds>_<hex>` so a leftover can be aged. */
const VERIFY_DB_PREFIX = 'bfverify_';
/** One ROOT alert per project and day for failed restore drills. */
const BACKUP_ALERT_KIND = 'backup.verification_failed';
const BACKUP_ALERT_DEDUP_MS = 24 * 60 * 60 * 1000;
const STALE_VERIFY_DB_MS = 6 * 60 * 60 * 1000;
/** A backup older than this is not "the nightly backup" any more; the project is skipped in rotation. */
const ROTATION_MAX_BACKUP_AGE_MS = 48 * 60 * 60 * 1000;
/**
 * A plain-SQL dump inflates several times over its zip, and the restored
 * database takes about as much again; keep that much headroom.
 */
const TEMP_SPACE_FACTOR = 12;
/**
 * Largest archive the drill restores by default. The drill runs on the
 * production cluster, so it sticks to archives that restore in minutes;
 * BACKUP_VERIFY_MAX_ARCHIVE_MB raises it where the host has room.
 */
const DEFAULT_MAX_ARCHIVE_MB = 256;
/**
 * The temp files and the throwaway database land on the same volume as every
 * project's data. The drill never lets that volume's projected usage cross this
 * percentage (BACKUP_VERIFY_MAX_DISK_PERCENT), so verifying a backup can never
 * be what fills the disk.
 */
const DEFAULT_MAX_DISK_PERCENT = 85;
/** Lock wait allowed to one statement of the replay. */
const REPLAY_LOCK_TIMEOUT_MS = 60_000;

/** Why the drill does not run at all when no restricted replay role is usable. */
export const REPLAY_ROLE_REQUIRED = 'restore drill needs a restricted replay role (BACKUP_VERIFY_REPLAY_USER)';

/** The login the dump is replayed with: never the platform admin. */
export interface ReplayLogin {
  user: string;
  password: string;
}

export type ReplayLoginCheck = { ok: true; login: ReplayLogin } | { ok: false; reason: string };

const REPLAY_ROLE_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Errors the restricted replay role cannot avoid and that say nothing about the data: it may not create an
 * event trigger (the platform's own table-security trigger is in every project dump). They are left out of
 * the count; the extensions a dump needs are created by the admin login beforehand (preCreateExtensions).
 */
export const EXPECTED_REPLAY_ERRORS: RegExp[] = [
  /permission denied to create event trigger/i,
  // COMMENT ON EXTENSION / ALTER EXTENSION on an extension the admin login pre-created (owner is the admin, not the replay role).
  /must be owner of extension/i,
];

export function isExpectedReplayError(line: string): boolean {
  return EXPECTED_REPLAY_ERRORS.some((re) => re.test(line));
}

/** Extension names a plain-SQL dump creates (`CREATE EXTENSION [IF NOT EXISTS] name ...`). */
export async function extensionsInDump(dumpPath: string): Promise<string[]> {
  const names = new Set<string>();
  const rl = createInterface({ input: createReadStream(dumpPath, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    const m = /^CREATE EXTENSION (?:IF NOT EXISTS )?"?([a-z][a-z0-9_]{0,62})"?/i.exec(line);
    if (m) names.add(m[1].toLowerCase());
  }
  return [...names];
}

/**
 * Read once per check: the role must exist, log in, and hold none of the
 * attributes or server-file roles that reach outside its own database.
 */
const REPLAY_ROLE_SQL = `select r.rolsuper, r.rolcanlogin, r.rolcreaterole, r.rolreplication, r.rolbypassrls,
  (pg_has_role(r.oid, 'pg_execute_server_program', 'MEMBER')
    or pg_has_role(r.oid, 'pg_write_server_files', 'MEMBER')
    or pg_has_role(r.oid, 'pg_read_server_files', 'MEMBER')) as server_files
from pg_catalog.pg_roles r where r.rolname = $1`;

export interface VerificationOptions {
  trigger: 'scheduled' | 'manual';
  requestedBy?: string | null;
  /** Reuse a RUNNING row created by the caller (manual trigger) instead of inserting one. */
  verificationId?: string;
}

export interface VerificationSummary {
  id: string;
  projectId: string;
  trigger: string;
  status: BackupVerificationStatus;
  backupObjectKey: string | null;
  backupTakenAt: string | null;
  archiveBytes: number | null;
  tablesExpected: number | null;
  tablesRestored: number | null;
  rowsMismatched: number | null;
  psqlErrorCount: number | null;
  countsCompared: boolean;
  details: unknown;
  error: string | null;
  /** What `error` says, for the dashboard's own text; null for the message of another program. */
  errorCode: TextCode | null;
  /** True when no replay role is set up on the server, so nothing was checked; the UI says "not configured", not "skipped". */
  notConfigured: boolean;
  requestedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
}

/** A SKIPPED run whose reason is the missing replay role. */
export function isVerificationNotConfigured(status: string, error: string | null | undefined): boolean {
  return status === 'SKIPPED' && typeof error === 'string' && error.startsWith(REPLAY_ROLE_REQUIRED);
}

/**
 * Proves a nightly backup can be restored.
 *
 * The newest auto-backup of a project is rebuilt into a throwaway database on
 * the same cluster with the same `psql` path the dashboard restore uses, its
 * tables are counted, and the counts are compared with the ones recorded at
 * dump time (database/tables.json). The database is dropped afterwards, always.
 *
 * Daily at 05:00 UTC, four projects per run (the disk guard still applies), rotating through those that
 * have a fresh backup — or on demand from the project's Backup page.
 *
 * The dump is replayed by psql as a restricted login role (BACKUP_VERIFY_REPLAY_USER),
 * never as the platform admin, into a throwaway database that role owns. Without a
 * usable restricted role the drill does not run at all (SKIPPED, REPLAY_ROLE_REQUIRED).
 */
@Injectable()
export class BackupVerificationService {
  private readonly logger = new Logger(BackupVerificationService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly storage: StorageService,
    private readonly activity: ProjectActivityService,
  ) {}

  get enabled(): boolean {
    return envFlag('BACKUP_VERIFY_ENABLED', true);
  }

  get isRunning(): boolean {
    return this.running;
  }

  // ── Scheduling ─────────────────────────────────────────────────────────────

  @Cron('0 5 * * *')
  async runScheduledVerification(): Promise<void> {
    if (!this.enabled) {
      this.logger.log('Backup restore verification is disabled (BACKUP_VERIFY_ENABLED=false)');
      return;
    }
    // Once per run: without a restricted role nothing is replayed, and the log says why once.
    const role = await this.checkReplayRoleWithOwnPool();
    if (!role.ok) {
      this.logger.warn(`Backup restore verification paused: ${role.reason}`);
      await this.raiseNotConfiguredAlert(role.reason);
      return;
    }
    const ids = await this.pickProjects(envInt('BACKUP_VERIFY_PROJECTS_PER_RUN', 4));
    if (ids.length === 0) {
      this.logger.warn('Backup restore verification: no project has a recent auto-backup within the size cap');
      return;
    }
    for (const id of ids) {
      try {
        await this.verifyLatestBackup(id, { trigger: 'scheduled' });
      } catch (err: any) {
        this.logger.error(`Scheduled restore verification failed for ${id}: ${err?.message}`);
      }
    }
  }

  /**
   * Which projects to drill on this run (the cron is daily; each run takes `limit` of them). BACKUP_VERIFY_PROJECT_IDS wins when set;
   * otherwise the eligible project that has gone longest without a verdict.
   */
  async pickProjects(limit: number): Promise<string[]> {
    const explicit = envList('BACKUP_VERIFY_PROJECT_IDS');
    if (explicit.length > 0) return explicit;

    const candidates = await this.prisma.project.findMany({
      where: { status: 'ACTIVE', databaseType: 'RELATIONAL' },
      select: { id: true },
    });
    if (candidates.length === 0) return [];

    const newest = await this.newestAutoBackups();
    const maxBytes = envInt('BACKUP_VERIFY_MAX_ARCHIVE_MB', DEFAULT_MAX_ARCHIVE_MB) * 1024 * 1024;
    const freshAfter = Date.now() - ROTATION_MAX_BACKUP_AGE_MS;
    const eligible = candidates.filter((c) => {
      const b = newest.get(c.id);
      return !!b && b.lastModified.getTime() >= freshAfter && b.size <= maxBytes;
    });
    if (eligible.length === 0) return [];

    const last = await this.prisma.backupVerification.groupBy({
      by: ['projectId'],
      where: { status: { in: ['PASSED', 'FAILED'] } },
      _max: { startedAt: true },
    });
    const lastAt = new Map(last.map((l) => [l.projectId, l._max.startedAt?.getTime() ?? 0]));
    // Longest without a verdict first; among equals, the smallest archive, so a
    // run finishes quickly and touches the least disk.
    eligible.sort(
      (a, b) =>
        (lastAt.get(a.id) ?? 0) - (lastAt.get(b.id) ?? 0) ||
        (newest.get(a.id)?.size ?? 0) - (newest.get(b.id)?.size ?? 0),
    );
    return eligible.slice(0, Math.max(1, limit)).map((c) => c.id);
  }

  // ── Dashboard entry points ─────────────────────────────────────────────────

  async startManual(
    projectId: string,
    userId: string,
  ): Promise<{ verificationId: string; status?: BackupVerificationStatus; message?: string; notConfigured?: boolean }> {
    await this.assertMember(projectId, userId);
    if (this.running) {
      throw new ConflictException('A restore verification is already running; try again in a few minutes.');
    }
    const role = await this.checkReplayRoleWithOwnPool();
    if (!role.ok) {
      const skipped = await this.prisma.backupVerification.create({
        data: {
          projectId,
          trigger: 'manual',
          requestedBy: userId,
          status: 'SKIPPED',
          error: role.reason,
          finishedAt: new Date(),
          durationMs: 0,
        },
      });
      this.logger.warn(`Manual restore verification for ${projectId} not run: ${role.reason}`);
      return {
        verificationId: skipped.id,
        status: 'SKIPPED',
        message: role.reason,
        notConfigured: isVerificationNotConfigured('SKIPPED', role.reason),
      };
    }
    const row = await this.prisma.backupVerification.create({
      data: { projectId, trigger: 'manual', requestedBy: userId, status: 'RUNNING' },
    });
    void this.verifyLatestBackup(projectId, {
      trigger: 'manual',
      requestedBy: userId,
      verificationId: row.id,
    }).catch(async (err: any) => {
      if (err instanceof ConflictException) {
        await this.prisma.backupVerification
          .update({
            where: { id: row.id },
            data: { status: 'SKIPPED', error: 'Another verification was running', finishedAt: new Date() },
          })
          .catch(() => undefined);
        return;
      }
      this.logger.error(`Manual restore verification failed for ${projectId}: ${err?.message}`);
    });
    return { verificationId: row.id };
  }

  async listForProject(projectId: string, userId: string, limit = 10): Promise<VerificationSummary[]> {
    await this.assertMember(projectId, userId);
    const rows = await this.prisma.backupVerification.findMany({
      where: { projectId },
      orderBy: { startedAt: 'desc' },
      take: Math.min(50, Math.max(1, limit)),
    });
    return rows.map((r) => this.toSummary(r));
  }

  // ── The drill ──────────────────────────────────────────────────────────────

  /** Restore the newest auto-backup of `projectId` into a throwaway database and record the verdict. */
  async verifyLatestBackup(projectId: string, opts: VerificationOptions): Promise<VerificationSummary> {
    if (this.running) {
      throw new ConflictException('A restore verification is already running');
    }
    this.running = true;
    try {
      return await this.execute(projectId, opts);
    } finally {
      this.running = false;
    }
  }

  private async execute(projectId: string, opts: VerificationOptions): Promise<VerificationSummary> {
    const startedAt = Date.now();
    const row = opts.verificationId
      ? await this.prisma.backupVerification.findUniqueOrThrow({ where: { id: opts.verificationId } })
      : await this.prisma.backupVerification.create({
          data: { projectId, trigger: opts.trigger, requestedBy: opts.requestedBy ?? null, status: 'RUNNING' },
        });
    const update = (data: Prisma.BackupVerificationUpdateInput) =>
      this.prisma.backupVerification.update({ where: { id: row.id }, data });

    const timeoutMs = envInt('BACKUP_VERIFY_TIMEOUT_MS', 30 * 60 * 1000);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);

    let pool: Pool | null = null;
    let verifyDb: string | null = null;
    let tmp: string | null = null;
    let outcome: { status: BackupVerificationStatus; data: Prisma.BackupVerificationUpdateInput; summary: string };

    try {
      pool = this.adminPool();
      await this.sweepStaleVerifyDatabases(pool);

      // Fail closed: the dump is the tenant's SQL and is only ever replayed as a restricted role.
      const role = await this.checkReplayRole(pool);
      const project = role.ok
        ? await this.prisma.project.findFirst({
            where: { id: projectId, status: { not: 'DELETED' } },
            select: { id: true, name: true, databaseType: true },
          })
        : null;
      if (!role.ok) {
        outcome = this.skipped(role.reason);
      } else if (!project) {
        outcome = this.skipped('project not found or deleted');
      } else if (project.databaseType !== 'RELATIONAL') {
        outcome = this.skipped('only PostgreSQL projects have a database dump to restore');
      } else {
        const backup = (await this.newestAutoBackups(projectId)).get(projectId) ?? null;
        if (!backup) {
          outcome = this.skipped('no auto-backup exists for this project yet');
        } else {
          await update({
            backupBucket: AUTO_BACKUP_BUCKET,
            backupObjectKey: backup.name,
            backupTakenAt: backup.lastModified,
            archiveBytes: BigInt(backup.size),
          });
          const maxMb = envInt('BACKUP_VERIFY_MAX_ARCHIVE_MB', DEFAULT_MAX_ARCHIVE_MB);
          if (backup.size > maxMb * 1024 * 1024) {
            outcome = this.skipped(
              `archive is ${Math.round(backup.size / 1024 / 1024)} MB, above BACKUP_VERIFY_MAX_ARCHIVE_MB=${maxMb}`,
            );
          } else {
            tmp = await mkdtemp(join(tmpdir(), 'bf-verify-'));
            const roomProblem = describeDiskShortage(
              await this.diskUsage(tmp),
              backup.size * TEMP_SPACE_FACTOR,
              envInt('BACKUP_VERIFY_MAX_DISK_PERCENT', DEFAULT_MAX_DISK_PERCENT),
            );
            if (roomProblem) {
              outcome = this.skipped(roomProblem);
            } else {
              outcome = await this.restoreAndCompare(pool, role.login, backup.name, tmp, abort.signal, (db) => {
                verifyDb = db;
                return update({ verifyDbName: db });
              });
            }
          }
        }
      }
    } catch (err: any) {
      const timedOut = abort.signal.aborted;
      const message = timedOut
        ? `timed out after ${timeoutMs} ms`
        : String(err?.message || err).slice(0, 1000);
      outcome = {
        status: 'FAILED',
        data: { error: message },
        summary: message,
      };
    } finally {
      clearTimeout(timer);
      if (verifyDb && pool) {
        await pool
          .query(`DROP DATABASE IF EXISTS ${quoteIdent(verifyDb)} WITH (FORCE)`)
          .catch((err: any) =>
            this.logger.error(`Verification database ${verifyDb} could not be dropped: ${err?.message}`),
          );
      }
      if (tmp) await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      if (pool) await pool.end().catch(() => undefined);
    }

    const finished = await update({
      ...outcome.data,
      status: outcome.status,
      finishedAt: new Date(),
      durationMs: Date.now() - startedAt,
    });

    await this.report(projectId, outcome.status, outcome.summary, opts, finished.id);
    return this.toSummary(finished);
  }

  /**
   * Nothing is verified while the replay role is missing, so the dashboard's daily drill is
   * not what it looks like. Tell ops once a week (an open alert of the same kind is enough).
   */
  private async raiseNotConfiguredAlert(reason: string): Promise<void> {
    try {
      const kind = 'backup.verification_not_configured';
      const open = await this.prisma.rootAlert.findFirst({
        where: { kind, isResolved: false, createdAt: { gte: new Date(Date.now() - 7 * 24 * 3600 * 1000) } },
        select: { id: true },
      });
      if (open) return;
      await this.prisma.rootAlert.create({
        data: {
          kind,
          severity: 'MEDIUM',
          title: 'Backup restore verification is not configured',
          message: `No backup is being proven restorable: ${reason}. Set up the restricted replay role and BACKUP_VERIFY_REPLAY_USER on the platform API.`,
        },
      });
    } catch (err: any) {
      this.logger.warn(`Could not raise the not-configured alert: ${err?.message}`);
    }
  }

  private skipped(reason: string) {
    return { status: 'SKIPPED' as BackupVerificationStatus, data: { error: reason }, summary: reason };
  }

  /** Download, extract, create the throwaway database, replay, count, compare. */
  private async restoreAndCompare(
    pool: Pool,
    replay: ReplayLogin,
    objectKey: string,
    tmp: string,
    signal: AbortSignal,
    onDatabaseCreated: (name: string) => Promise<unknown>,
  ): Promise<{ status: BackupVerificationStatus; data: Prisma.BackupVerificationUpdateInput; summary: string }> {
    const zipPath = join(tmp, 'archive.zip');
    await this.download(objectKey, zipPath);

    const entries = await extractZipEntries(zipPath, new Set([DUMP_ENTRY, TABLE_COUNTS_ENTRY]), tmp);
    const dumpPath = entries.get(DUMP_ENTRY);
    if (!dumpPath) {
      return { status: 'FAILED', data: { error: `archive has no ${DUMP_ENTRY}` }, summary: `archive has no ${DUMP_ENTRY}` };
    }

    let expected: TableCountsFile | null = null;
    const countsPath = entries.get(TABLE_COUNTS_ENTRY);
    if (countsPath) {
      try {
        const parsed = JSON.parse(await readFile(countsPath, 'utf8')) as TableCountsFile;
        if (parsed && Array.isArray(parsed.tables)) expected = parsed;
      } catch {
        expected = null;
      }
    }

    const verifyDb = `${VERIFY_DB_PREFIX}${Math.floor(Date.now() / 1000)}_${randomBytes(3).toString('hex')}`;
    // Owned by the restricted replay role, which replays into it; the admin login only
    // creates, counts and drops it.
    await pool.query(
      `CREATE DATABASE ${quoteIdent(verifyDb)} OWNER ${quoteIdent(replay.user)} TEMPLATE template0 ENCODING 'UTF8'`,
    );
    await onDatabaseCreated(verifyDb);
    // The restored copy holds a project's data: no other role on the cluster may connect to it.
    await pool.query(`REVOKE CONNECT ON DATABASE ${quoteIdent(verifyDb)} FROM PUBLIC`);

    // The drill checks data. Grants in the dump (#318) name the source project's roles,
    // which a dedicated host's dump may not share with this cluster: leave them out.
    const drillPath = join(tmp, 'drill.sql');
    await writeRestoreScript(dumpPath, drillPath, { targetOwner: '', stripAll: true });
    await this.preCreateExtensions(verifyDb, dumpPath);
    const psql = await this.runPsql(verifyDb, replay, drillPath, signal);
    const actual = await this.countRestored(verifyDb);
    const comparison = expected ? compareTableCounts(expected.tables, actual.tables) : null;

    const tablesRestored = actual.tables.length;
    const tablesExpected = expected ? expected.tables.length : null;
    const rowsMismatched = comparison ? comparison.mismatches.length : null;
    const missing = comparison ? comparison.missingTables.length : 0;

    const passed =
      psql.errorCount === 0 &&
      (comparison ? missing === 0 && comparison.mismatches.length === 0 : tablesRestored > 0);

    // Plain JSON by construction; the cast is only because Prisma's JSON type
    // does not accept interface-typed arrays.
    const details = {
      missingTables: comparison?.missingTables ?? [],
      mismatches: (comparison?.mismatches ?? []).slice(0, 50),
      compared: comparison?.compared ?? 0,
      psqlErrors: psql.errors.slice(0, 20),
      expectedTruncated: expected?.truncated ?? false,
      snapshot: expected?.snapshot ?? null,
    } as unknown as Prisma.InputJsonValue;

    const parts: string[] = [`${tablesRestored} table(s) restored`];
    if (comparison) {
      parts.push(`${comparison.compared} count(s) compared`);
      if (missing) parts.push(`${missing} missing`);
      if (comparison.mismatches.length) parts.push(`${comparison.mismatches.length} row-count mismatch(es)`);
    } else {
      parts.push('no dump-time counts in this archive');
    }
    if (psql.errorCount) parts.push(`${psql.errorCount} psql error(s)`);

    return {
      status: passed ? 'PASSED' : 'FAILED',
      data: {
        tablesExpected,
        tablesRestored,
        rowsMismatched,
        psqlErrorCount: psql.errorCount,
        countsCompared: !!comparison,
        details,
        error: passed ? null : parts.join(', '),
      },
      summary: parts.join(', '),
    };
  }

  /**
   * A restricted role cannot create extensions that are not "trusted" (vector, pg_stat_statements, ...).
   * The admin login creates the ones the dump names inside the throwaway database, so the dump's own
   * CREATE EXTENSION finds them there. One the cluster does not have is left to the replay to report.
   */
  private async preCreateExtensions(verifyDb: string, dumpPath: string): Promise<void> {
    const names = await extensionsInDump(dumpPath).catch(() => [] as string[]);
    if (!names.length) return;
    const admin = this.adminConnection();
    const client = new Client({ ...admin, ssl: platformPgSsl(admin.host), database: verifyDb });
    await client.connect();
    try {
      for (const name of names) {
        await client.query(`CREATE EXTENSION IF NOT EXISTS ${quoteIdent(name)}`).catch((err: any) => {
          this.logger.warn(`Restore verification: extension ${name} could not be pre-created (${String(err?.message ?? err).slice(0, 120)})`);
        });
      }
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  private async download(objectKey: string, zipPath: string): Promise<void> {
    const { stream } = await this.storage.getPlatformObject(AUTO_BACKUP_BUCKET, objectKey);
    if (objectKey.endsWith(ENCRYPTED_SUFFIX)) {
      const key = getBackupKey();
      if (!key) throw new Error('this backup is encrypted but BACKUP_ENC_KEY is not set');
      await pipeline(stream, createDecryptStream(key), createWriteStream(zipPath));
      return;
    }
    await pipeline(stream, createWriteStream(zipPath));
  }

  private async runPsql(
    verifyDb: string,
    replay: ReplayLogin,
    dumpPath: string,
    signal: AbortSignal,
  ): Promise<{ errorCount: number; errors: string[] }> {
    const server = this.adminConnection();
    const statementTimeoutMs = envInt('BACKUP_VERIFY_TIMEOUT_MS', 30 * 60 * 1000);
    let stderr = '';
    try {
      const res = await execFileAsync(
        'psql',
        [
          '--quiet',
          ...buildRestorePsqlArgs(
            { host: server.host, port: Number(server.port), user: replay.user, dbName: verifyDb },
            dumpPath,
          ),
        ],
        {
          // No inherited environment: psql gets libpq's settings and the replay role's password, nothing else.
          env: minimalPgEnv(replay.password, {
            PGOPTIONS: `-c client_min_messages=warning -c statement_timeout=${statementTimeoutMs} -c lock_timeout=${REPLAY_LOCK_TIMEOUT_MS}`,
            ...platformPgChildEnv(server.host),
          }),
          maxBuffer: 16 * 1024 * 1024,
          signal,
        },
      );
      stderr = res.stderr ?? '';
    } catch (err: any) {
      if (signal.aborted) throw err;
      // psql exits non-zero only when it could not run at all (bad connection, missing file).
      throw new Error(`psql failed: ${lastLines(String(err?.stderr ?? '')) || err?.message}`);
    }
    const errors = stderr
      .split('\n')
      .filter((l) => /^psql:.*\bERROR:/.test(l) && !isExpectedReplayError(l))
      .map((l) => l.trim());
    return { errorCount: errors.length, errors };
  }

  private async countRestored(verifyDb: string): Promise<TableCountsFile> {
    const admin = this.adminConnection();
    // The database belongs to the replay role, which may have set its defaults (ALTER
    // DATABASE ... SET): the admin session pins its own search path over them.
    const client = new Client({ ...admin, ssl: platformPgSsl(admin.host), database: verifyDb, options: '-c search_path=pg_catalog' });
    await client.connect();
    try {
      await client.query('BEGIN READ ONLY');
      const counts = await collectTableCounts(client, { maxTables: 1000, perTableTimeoutMs: 60_000 });
      await client.query('ROLLBACK').catch(() => undefined);
      return counts;
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /** Drop verification databases a previous process left behind (it died mid-run). */
  async sweepStaleVerifyDatabases(pool: Pool): Promise<string[]> {
    const res = await pool.query<{ datname: string }>(
      `select datname from pg_database where datname like $1`,
      [`${VERIFY_DB_PREFIX}%`],
    );
    const dropped: string[] = [];
    for (const { datname } of res.rows) {
      const stamp = Number.parseInt(datname.slice(VERIFY_DB_PREFIX.length).split('_')[0] ?? '', 10);
      const ageMs = Number.isFinite(stamp) ? Date.now() - stamp * 1000 : Number.POSITIVE_INFINITY;
      if (ageMs < STALE_VERIFY_DB_MS) continue;
      await pool
        .query(`DROP DATABASE IF EXISTS ${quoteIdent(datname)} WITH (FORCE)`)
        .then(() => dropped.push(datname))
        .catch((err: any) => this.logger.warn(`Stale verification database ${datname} not dropped: ${err?.message}`));
    }
    if (dropped.length) this.logger.warn(`Dropped stale verification database(s): ${dropped.join(', ')}`);
    return dropped;
  }

  // ── Replay role ────────────────────────────────────────────────────────────

  /**
   * The restricted login the dump is replayed with (BACKUP_VERIFY_REPLAY_USER /
   * BACKUP_VERIFY_REPLAY_PASSWORD), or why the drill must not run. Refused: unset,
   * the admin login itself, a role that is missing, cannot log in, is a superuser,
   * has CREATEROLE, REPLICATION or BYPASSRLS, or holds a server-file role.
   */
  async checkReplayRole(pool: Pick<Pool, 'query'>): Promise<ReplayLoginCheck> {
    const user = (process.env.BACKUP_VERIFY_REPLAY_USER ?? '').trim();
    const password = process.env.BACKUP_VERIFY_REPLAY_PASSWORD ?? '';
    if (!user) return { ok: false, reason: REPLAY_ROLE_REQUIRED };
    const refuse = (why: string) => ({ ok: false as const, reason: `${REPLAY_ROLE_REQUIRED}: ${why}` });
    if (!REPLAY_ROLE_RE.test(user)) return refuse('the role name is not a plain lowercase identifier');
    if (user === this.adminConnection().user) return refuse('the replay role cannot be the platform admin login');
    if (!password) return refuse('BACKUP_VERIFY_REPLAY_PASSWORD is not set');
    let row: Record<string, unknown> | undefined;
    try {
      row = (await pool.query(REPLAY_ROLE_SQL, [user])).rows[0];
    } catch (err: any) {
      return refuse(`the role could not be checked (${String(err?.message ?? err).slice(0, 200)})`);
    }
    if (!row) return refuse('the role does not exist');
    if (row.rolsuper !== false) return refuse('the role is a superuser');
    if (row.rolcanlogin !== true) return refuse('the role cannot log in');
    if (row.rolcreaterole !== false || row.rolreplication !== false || row.rolbypassrls !== false) {
      return refuse('the role has CREATEROLE, REPLICATION or BYPASSRLS');
    }
    if (row.server_files !== false) return refuse('the role is a member of a server file or program role');
    return { ok: true, login: { user, password } };
  }

  private async checkReplayRoleWithOwnPool(): Promise<ReplayLoginCheck> {
    if (!(process.env.BACKUP_VERIFY_REPLAY_USER ?? '').trim()) return { ok: false, reason: REPLAY_ROLE_REQUIRED };
    const pool = this.adminPool();
    try {
      return await this.checkReplayRole(pool);
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /** Newest auto-backup object per project (or for one project). */
  private async newestAutoBackups(
    projectId?: string,
  ): Promise<Map<string, { name: string; size: number; lastModified: Date }>> {
    await this.storage.ensurePlatformBucket(AUTO_BACKUP_BUCKET).catch(() => undefined);
    const objects: { name: string; size: number; lastModified: Date }[] = await this.storage
      .listPlatformObjects(AUTO_BACKUP_BUCKET, projectId ? `${projectId}/` : '')
      .catch(() => []);
    const newest = new Map<string, { name: string; size: number; lastModified: Date }>();
    for (const o of objects) {
      const pid = o.name.split('/')[0];
      if (!pid) continue;
      // Taken-at from the key, not lastModified: a bucket copy resets the
      // latter and would make an old archive look like last night's (#289).
      const entry = { ...o, lastModified: backupTakenAt(o) };
      const cur = newest.get(pid);
      if (!cur || entry.lastModified.getTime() > cur.lastModified.getTime()) newest.set(pid, entry);
    }
    return newest;
  }

  private adminConnection() {
    return {
      host: this.config.get<string>('database.host') || 'postgres',
      port: Number(this.config.get<number>('database.port') || 5432),
      user: this.config.get<string>('database.user') || 'postgres',
      password: this.config.get<string>('database.password') || '',
    };
  }

  private adminPool(): Pool {
    return new Pool({ ...this.adminConnection(), ssl: platformPgSsl(this.adminConnection().host), database: 'postgres', max: 1 });
  }

  /** Size and free space of the volume holding `path`, or null where it cannot be read. */
  private async diskUsage(path: string): Promise<DiskUsage | null> {
    try {
      const fsp: any = await import('fs/promises');
      if (typeof fsp.statfs !== 'function') return null;
      const s = await fsp.statfs(path);
      const bsize = Number(s.bsize);
      return { totalBytes: Number(s.blocks) * bsize, freeBytes: Number(s.bavail) * bsize };
    } catch {
      return null;
    }
  }

  private async assertMember(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { id: true, teamId: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!member) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    return project;
  }

  private async report(
    projectId: string,
    status: BackupVerificationStatus,
    summary: string,
    opts: VerificationOptions,
    verificationId: string,
  ) {
    const failed = status === 'FAILED';
    await this.activity.append(projectId, {
      userId: opts.requestedBy ?? null,
      kind: failed ? ProjectActivityKind.PROJECT_BACKUP_VERIFICATION_FAILED : ProjectActivityKind.PROJECT_BACKUP_VERIFIED,
      title: failed
        ? 'Backup restore verification failed'
        : status === 'PASSED'
          ? 'Backup restore verified'
          : 'Backup restore verification skipped',
      detail: summary,
      metadata: { verificationId, status, trigger: opts.trigger },
    });
    if (failed) await this.raiseFailureAlert(projectId, summary, verificationId);
    this.logger.log(`Restore verification ${status} for project ${projectId}: ${summary}`);
  }

  /**
   * One ROOT alert per project per 24 hours. The drill runs daily, so a project whose backup stays broken
   * used to add a new row (and a new bell entry) every day. Root alerts carry no project column, so the
   * project is matched by its id inside the message; a repeat inside the window refreshes that row's text
   * (latest summary and verification id) and leaves its read state alone instead of raising it again.
   */
  private async raiseFailureAlert(projectId: string, summary: string, verificationId: string): Promise<void> {
    try {
      const project = await this.prisma.project
        .findFirst({ where: { id: projectId }, select: { name: true } })
        .catch(() => null);
      const name = project?.name ? ` "${String(project.name).replace(/\s+/g, ' ').trim().slice(0, 80)}"` : '';
      // "(id …)" rather than a bare "(uuid)": the console hides ids written that way (humanizeMessage).
      const message = `Project${name} (id ${projectId}): ${summary} (verification ${verificationId})`;
      const since = new Date(Date.now() - BACKUP_ALERT_DEDUP_MS);
      const existing = await this.prisma.rootAlert
        .findFirst({
          where: { kind: BACKUP_ALERT_KIND, createdAt: { gte: since }, message: { contains: projectId } },
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        })
        .catch(() => null);
      if (existing) {
        await this.prisma.rootAlert.update({ where: { id: existing.id }, data: { message } });
        return;
      }
      await this.prisma.rootAlert.create({
        data: {
          kind: BACKUP_ALERT_KIND,
          severity: 'HIGH',
          title: 'A backup could not be restored cleanly',
          message,
        },
      });
    } catch {
      // An alert that cannot be written must not fail the drill's own report.
    }
  }

  private toSummary(r: {
    id: string;
    projectId: string;
    trigger: string;
    status: BackupVerificationStatus;
    backupObjectKey: string | null;
    backupTakenAt: Date | null;
    archiveBytes: bigint | null;
    tablesExpected: number | null;
    tablesRestored: number | null;
    rowsMismatched: number | null;
    psqlErrorCount: number | null;
    countsCompared: boolean;
    details: unknown;
    error: string | null;
    requestedBy: string | null;
    startedAt: Date;
    finishedAt: Date | null;
    durationMs: number | null;
  }): VerificationSummary {
    return {
      id: r.id,
      projectId: r.projectId,
      trigger: r.trigger,
      status: r.status,
      backupObjectKey: r.backupObjectKey,
      backupTakenAt: r.backupTakenAt ? r.backupTakenAt.toISOString() : null,
      archiveBytes: r.archiveBytes == null ? null : Number(r.archiveBytes),
      tablesExpected: r.tablesExpected,
      tablesRestored: r.tablesRestored,
      rowsMismatched: r.rowsMismatched,
      psqlErrorCount: r.psqlErrorCount,
      countsCompared: r.countsCompared,
      details: r.details ?? null,
      error: r.error,
      errorCode: verificationErrorCode(r.error),
      notConfigured: isVerificationNotConfigured(r.status, r.error),
      requestedBy: r.requestedBy,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      durationMs: r.durationMs,
    };
  }
}

const DRILL_RESULT =
  /^(\d+) table\(s\) restored, (?:(\d+) count\(s\) compared|no dump-time counts in this archive)(?:, (\d+) missing)?(?:, (\d+) row-count mismatch\(es\))?(?:, (\d+) psql error\(s\))?$/;

/** What the stored reason of a check says: the counts of a restore that did not match, or one of the known lines. */
export function verificationErrorCode(error: string | null): TextCode | null {
  const counts = DRILL_RESULT.exec(error ?? '');
  if (!counts) return textCode(error);
  const [, restored, compared, missing, mismatched, errors] = counts;
  return {
    code: 'DRILL_RESULT',
    params: {
      restored: Number(restored),
      counts: compared === undefined ? 'no' : 'yes',
      compared: Number(compared ?? 0),
      missing: Number(missing ?? 0),
      mismatched: Number(mismatched ?? 0),
      errors: Number(errors ?? 0),
    },
  };
}

export interface DiskUsage {
  totalBytes: number;
  freeBytes: number;
}

/**
 * Why the volume cannot take a drill that needs `neededBytes`, or null when it
 * can. Two limits: the space must exist, and the volume's projected usage must
 * stay at or below `maxPercent` — a drill that fits but leaves the disk nearly
 * full is refused too. Unknown usage (statfs unavailable) is not a reason to skip.
 */
export function describeDiskShortage(
  usage: DiskUsage | null,
  neededBytes: number,
  maxPercent: number,
): string | null {
  if (!usage || !(usage.totalBytes > 0)) return null;
  const mb = (n: number) => Math.round(n / 1024 / 1024);
  if (usage.freeBytes < neededBytes) {
    return `insufficient temp space: ${mb(usage.freeBytes)} MB free, need ${mb(neededBytes)} MB`;
  }
  const usedNow = usage.totalBytes - usage.freeBytes;
  const nowPercent = (usedNow / usage.totalBytes) * 100;
  const projectedPercent = ((usedNow + neededBytes) / usage.totalBytes) * 100;
  if (projectedPercent > maxPercent) {
    return `disk would reach ${projectedPercent.toFixed(1)}% during the drill (now ${nowPercent.toFixed(1)}%, limit ${maxPercent}% — BACKUP_VERIFY_MAX_DISK_PERCENT)`;
  }
  return null;
}

function lastLines(text: string, n = 5): string {
  return text.trim().split('\n').slice(-n).join('\n').slice(0, 800);
}

/**
 * Stream the wanted entries of a zip to `outDir` without loading the archive
 * into memory (a backup can be larger than the API's heap). Each entry is
 * written under its basename; only names from `wanted` are ever opened.
 */
export function extractZipEntries(zipPath: string, wanted: Set<string>, outDir: string): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('could not open archive'));
      const found = new Map<string, string>();
      let failed = false;
      const fail = (e: Error) => {
        if (failed) return;
        failed = true;
        try {
          zip.close();
        } catch {
          // already closed
        }
        reject(e);
      };
      zip.on('error', fail);
      zip.on('end', () => {
        if (!failed) resolve(found);
      });
      zip.on('entry', (entry: yauzl.Entry) => {
        if (!wanted.has(entry.fileName)) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (e, rs) => {
          if (e || !rs) return fail(e ?? new Error(`could not read ${entry.fileName}`));
          const out = join(outDir, basename(entry.fileName));
          pipeline(rs, createWriteStream(out))
            .then(() => {
              found.set(entry.fileName, out);
              zip.readEntry();
            })
            .catch(fail);
        });
      });
      zip.readEntry();
    });
  });
}
