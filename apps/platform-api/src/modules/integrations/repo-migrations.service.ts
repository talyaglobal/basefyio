import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SqlService } from '../sql/sql.service';
import { ProjectActivityKind, ProjectActivityService } from '../projects/project-activity.service';
import { GitHubService, isRepoName } from './github.service';
import { coded } from '../../common/errors/coded';

export const DEFAULT_MIGRATIONS_PATH = 'supabase/migrations';
/** One file at most; the largest real migration reported (#330) was ~400 KB. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** One dry run or apply at most. */
export const MAX_BATCH_FILES = 100;
export const MAX_BATCH_BYTES = 8 * 1024 * 1024;

/** The apply lock lapses this long after its holder stops renewing it (a stopped pod). */
const APPLY_LOCK_TTL_SECONDS = 90;
const APPLY_LOCK_RENEW_MS = 30_000;

const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/**
 * A repository folder path a user typed, as clean segments: letters, digits, dot,
 * dash and underscore only, no empty, `.` or `..` segment, at most 200 characters.
 * Anything else is refused, so the path can only ever name a folder of the
 * connected repository on api.github.com.
 */
export function normalizeRepoPath(raw: string | undefined): string {
  const path = (raw ?? '').trim().replace(/^\/+|\/+$/g, '') || DEFAULT_MIGRATIONS_PATH;
  if (path.length > 200) throw new BadRequestException(coded('REPO_FOLDER_TOO_LONG', 'The folder path is too long'));
  const segments = path.split('/');
  for (const s of segments) {
    if (!s || s === '.' || s === '..' || !SEGMENT_RE.test(s)) {
      throw new BadRequestException(
        coded('REPO_FOLDER_INVALID', 'The folder path may use letters, digits, ".", "-", "_" and "/" only, e.g. supabase/migrations'),
      );
    }
  }
  return segments.join('/');
}

export interface RepoMigrationFile {
  name: string;
  path: string;
  size: number;
  sha: string;
  applied: { appliedAt: string; appliedBy: string; changedSince: boolean } | null;
}

/**
 * Migrations from the project's connected GitHub repository (#330): list the `.sql`
 * files of one folder in name order (the timestamp prefix Supabase and most tools
 * use), dry-run a selection, and apply it through the ordinary SQL path. Nothing is
 * applied automatically. Every apply runs the dry run of the whole selection first
 * and stops if it fails; each file that then runs is recorded.
 */
@Injectable()
export class RepoMigrationsService {
  private readonly logger = new Logger(RepoMigrationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly github: GitHubService,
    private readonly sql: SqlService,
    private readonly activity: ProjectActivityService,
    private readonly redis: RedisService,
  ) {}

  private async connectedProject(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({ where: { id: projectId, status: { not: 'DELETED' } } });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!member) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    if (!project.githubToken || !project.githubOwner || !project.githubRepo) {
      throw new BadRequestException(coded('REPO_NOT_CONNECTED', 'Connect a GitHub repository to this project first (Integrations → GitHub).'));
    }
    if (!isRepoName(project.githubOwner, project.githubRepo)) {
      throw new BadRequestException(coded('REPO_NAME_INVALID', 'The connected repository name is not valid; reconnect GitHub.'));
    }
    return {
      project,
      token: project.githubToken,
      owner: project.githubOwner,
      repo: project.githubRepo,
      ref: project.githubBranch || 'main',
    };
  }

  async list(projectId: string, userId: string, rawPath?: string) {
    const path = normalizeRepoPath(rawPath);
    const { token, owner, repo, ref } = await this.connectedProject(projectId, userId);
    const entries = await this.github.listDirectory(token, owner, repo, path, ref);
    if (entries === null) {
      throw new NotFoundException(coded('REPO_FOLDER_NOT_FOUND', `No folder "${path}" on branch ${ref} of ${owner}/${repo}`, { folder: path, branch: ref, owner, repo }));
    }
    const sqlFiles = entries
      .filter((e) => e.type === 'file' && e.name.toLowerCase().endsWith('.sql'))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const applied = await this.prisma.projectRepoMigration.findMany({
      where: { projectId, path: { in: sqlFiles.map((f) => f.path) } },
    });
    const byPath = new Map(applied.map((a) => [a.path, a]));
    const files: RepoMigrationFile[] = sqlFiles.map((f) => {
      const a = byPath.get(f.path);
      return {
        name: f.name,
        path: f.path,
        size: f.size,
        sha: f.sha,
        applied: a ? { appliedAt: a.appliedAt.toISOString(), appliedBy: a.appliedBy, changedSince: a.gitSha !== f.sha } : null,
      };
    });
    return {
      repo: `${owner}/${repo}`,
      ref,
      path,
      files,
      pending: files.filter((f) => !f.applied).length,
    };
  }

  /** The selected files, re-read from the listing (never a client path), in name order, with their text. */
  private async loadSelection(projectId: string, userId: string, rawPath: string | undefined, names: string[]) {
    if (!Array.isArray(names) || names.length === 0) throw new BadRequestException(coded('MIGRATION_FILES_REQUIRED', 'Select at least one migration file'));
    if (names.length > MAX_BATCH_FILES) {
      throw new BadRequestException(coded('MIGRATION_FILES_LIMIT', `Select at most ${MAX_BATCH_FILES} files at a time`, { max: MAX_BATCH_FILES }));
    }
    const listing = await this.list(projectId, userId, rawPath);
    const wanted = new Set(names);
    const selected = listing.files.filter((f) => wanted.has(f.name));
    const unknown = names.filter((n) => !listing.files.some((f) => f.name === n));
    if (unknown.length) {
      throw new BadRequestException(coded('MIGRATION_FILES_NOT_IN_FOLDER', `Not in ${listing.path}: ${unknown.slice(0, 5).join(', ')}`, { folder: listing.path, files: unknown.slice(0, 5).join(', ') }));
    }
    const already = selected.filter((f) => f.applied);
    if (already.length) {
      throw new ConflictException(
        coded('MIGRATION_FILES_ALREADY_APPLIED', `Already applied: ${already.slice(0, 5).map((f) => f.name).join(', ')}. Clear them from the selection.`, { files: already.slice(0, 5).map((f) => f.name).join(', ') }),
      );
    }
    const tooBig = selected.find((f) => f.size > MAX_FILE_BYTES);
    if (tooBig) throw new BadRequestException(coded('MIGRATION_FILE_TOO_LARGE', `${tooBig.name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`, { file: tooBig.name, max: MAX_FILE_BYTES / 1024 / 1024 }));
    const total = selected.reduce((n, f) => n + f.size, 0);
    if (total > MAX_BATCH_BYTES) {
      throw new BadRequestException(coded('MIGRATION_SELECTION_TOO_LARGE', `The selection is larger than ${MAX_BATCH_BYTES / 1024 / 1024} MB; apply it in parts`, { max: MAX_BATCH_BYTES / 1024 / 1024 }));
    }
    const { token, owner, repo, ref } = await this.connectedProject(projectId, userId);
    const files: (RepoMigrationFile & { sql: string })[] = [];
    for (const f of selected) {
      const sql = await this.github.getFileText(token, owner, repo, f.path, ref, MAX_FILE_BYTES);
      files.push({ ...f, sql });
    }
    return { listing, files };
  }

  async dryRun(projectId: string, userId: string, rawPath: string | undefined, names: string[]) {
    const { listing, files } = await this.loadSelection(projectId, userId, rawPath, names);
    const res = await this.sql.dryRunScripts(projectId, files.map((f) => ({ name: f.name, sql: f.sql })), userId);
    return { repo: listing.repo, ref: listing.ref, path: listing.path, ...res };
  }

  /**
   * Applies the selection in name order. The dry run of the whole selection runs first, in a
   * transaction that is rolled back; if any file fails there, nothing is applied. Then each file
   * runs through SqlService.execute (one transaction per file, the editor's guard, audit log and
   * activity) and is recorded at once. The first failure stops the run; files before it stay
   * applied and recorded. One apply per project at a time.
   */
  async apply(projectId: string, userId: string, rawPath: string | undefined, names: string[]) {
    await this.connectedProject(projectId, userId);
    return this.withApplyLock(projectId, () => this.applySelection(projectId, userId, rawPath, names));
  }

  /**
   * A file is recorded only after its SQL ran, so two applies at once (a double click, two members)
   * both found it pending and ran it twice. The check and the run happen under this lock; a second
   * request meanwhile gets 409. Redis unreachable: refused, because running a migration twice
   * cannot be taken back and trying again a moment later can.
   */
  private async withApplyLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const key = `repo-migrations:apply:${projectId}`;
    const token = randomUUID();
    let taken: string | null;
    try {
      taken = await this.redis.getClient().set(key, token, 'EX', APPLY_LOCK_TTL_SECONDS, 'NX');
    } catch (err: any) {
      this.logger.warn(`Migration lock unavailable for project ${projectId}: ${err?.message ?? err}`);
      throw new ServiceUnavailableException(coded('MIGRATION_APPLY_UNAVAILABLE', 'Migrations cannot be applied at the moment. Nothing was run; try again shortly.'));
    }
    if (taken !== 'OK') {
      throw new ConflictException(coded('MIGRATION_APPLY_RUNNING', 'Migrations are already being applied to this project. Wait for that run to finish.'));
    }
    // Only while the lock is still ours: it may have lapsed and been taken by another request.
    const ifOurs = (command: string, ...args: string[]) =>
      this.redis
        .getClient()
        .eval(`if redis.call('get', KEYS[1]) == ARGV[1] then return ${command} else return 0 end`, 1, key, token, ...args)
        .catch(() => undefined);
    const renew = setInterval(
      () => void ifOurs("redis.call('expire', KEYS[1], ARGV[2])", String(APPLY_LOCK_TTL_SECONDS)),
      APPLY_LOCK_RENEW_MS,
    );
    try {
      return await fn();
    } finally {
      clearInterval(renew);
      await ifOurs("redis.call('del', KEYS[1])");
    }
  }

  private async applySelection(projectId: string, userId: string, rawPath: string | undefined, names: string[]) {
    const { listing, files } = await this.loadSelection(projectId, userId, rawPath, names);
    const dry = await this.sql.dryRunScripts(projectId, files.map((f) => ({ name: f.name, sql: f.sql })), userId);
    if (!dry.ok) {
      return { repo: listing.repo, ref: listing.ref, path: listing.path, applied: [], dryRun: dry, ok: false };
    }

    const applied: { name: string; ok: boolean; error?: string; duration?: number; skipped?: boolean }[] = [];
    let failed = false;
    for (const f of files) {
      if (failed) {
        applied.push({ name: f.name, ok: false, skipped: true });
        continue;
      }
      const t0 = Date.now();
      let ran = false;
      try {
        await this.sql.execute(projectId, f.sql, userId);
        ran = true;
        const durationMs = Date.now() - t0;
        await this.prisma.projectRepoMigration.create({
          data: {
            projectId,
            path: f.path,
            name: f.name,
            repo: listing.repo,
            ref: listing.ref,
            gitSha: f.sha,
            checksum: createHash('sha256').update(f.sql).digest('hex'),
            appliedBy: userId,
            durationMs,
          },
        });
        applied.push({ name: f.name, ok: true, duration: durationMs });
      } catch (err: any) {
        failed = true;
        const message = ran
          ? 'The file ran, but it could not be recorded as applied. Do not apply it again.'
          : (err?.response?.message ?? err?.message ?? String(err));
        applied.push({ name: f.name, ok: false, error: String(message), duration: Date.now() - t0 });
        this.logger.warn(`Repo migration ${f.path} failed on project ${projectId}: ${message}${ran ? ` (${err?.message ?? err})` : ''}`);
      }
    }

    const done = applied.filter((a) => a.ok).length;
    await this.activity
      .append(projectId, {
        userId,
        kind: ProjectActivityKind.SQL_CHANGED,
        title: `Applied ${done} of ${files.length} migration file(s) from ${listing.repo}`,
        detail: `${listing.path} on ${listing.ref}`,
        metadata: { files: applied.map((a) => ({ name: a.name, ok: a.ok })) },
      })
      .catch(() => undefined);

    return { repo: listing.repo, ref: listing.ref, path: listing.path, applied, dryRun: dry, ok: !failed };
  }
}
