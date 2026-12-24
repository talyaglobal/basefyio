import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { execFile } from 'child_process';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { Client } from 'pg';
import { PrismaService } from '../../../prisma/prisma.service';
import { ProjectsService } from '../projects.service';
import { DATA_ACCESS_SCHEMA, RLS_ON_NEW_TABLES_TRIGGER, newProjectDataAccess } from '../project-data-access';
import { ProjectActivityKind, ProjectActivityService } from '../project-activity.service';
import { EntitlementService } from '../../entitlement/entitlement.service';
import { EntitlementKey } from '../../entitlement/entitlement-key';
import { RealtimeEventsService } from '../../../common/realtime/realtime-events.service';
import { envInt } from '../backups/backup-env';
import { adminLoginFromEnv, dumpFailureReason, resolveDumpLogin } from '../backups/dump-login';
import { ProjectDatabaseService } from '../project-database.service';
import { installAllowedExtensions } from '../project-extension-install';
import { SchemaDiff, diffSchemas, readSchemaSnapshot } from './branch-schema-diff';
import { BRANCH_NAME_PATTERN, CreatePreviewBranchDto } from './dto/create-preview-branch.dto';
import { BranchDataMode, BranchSyncStatus, previewBranchOf } from './preview-branch';
import { platformPgChildEnv, platformPgSsl } from '../../../common/pg/pg-ssl';
import {
  BRANCH_SETUP_DEADLINE_MS,
  PublicProvisioning,
  provisioningErrorMessage,
  publicProvisioning,
} from '../project-provisioning-state';
import { coded } from '../../../common/errors/coded';
import { branchSyncCode, codeBeside } from '../../../common/text-codes/screen-text-codes';
import type { TextCode } from '../../../common/text-codes/text-codes';

const execFileAsync = promisify(execFile);

export { previewBranchOf } from './preview-branch';
export type { PreviewBranch, BranchDataMode, BranchSyncStatus } from './preview-branch';

export const INTERRUPTED_COPY = 'The copy was interrupted by a platform update. Reset the branch to copy it again.';

/** A branch left "pending" this long was interrupted by a restart; it will never finish. */
const STALE_SYNC_MS = 2 * 60 * 60 * 1000;

export interface PreviewBranchListItem {
  id: string;
  name: string;
  slug: string;
  status: string;
  branchName: string;
  dataMode: BranchDataMode | null;
  syncStatus: BranchSyncStatus | null;
  syncError: string | null;
  syncErrorCode?: TextCode;
  createdAt: string;
  createdBy: string | null;
  /** The setup of the branch's database and realm (#297): steps while PROVISIONING, the reason when FAILED. */
  setup: PublicProvisioning;
}

interface DbTarget {
  dbHost: string;
  dbPort: number;
  dbUser: string;
  dbPassword: string;
  dbName: string;
}

/**
 * Preview branches: a child project with its own database, realm and keys,
 * populated from the parent's schema (and optionally its data). A branch is
 * disposable — it is meant for trying a migration or a feature against real
 * structure without touching the project people depend on.
 */
/**
 * A project with a dedicated compute size runs on its own instance; a branch is copied on the
 * shared server, which would leave that instance. Refused until branching can place a copy on a
 * dedicated instance too.
 */
export const DEDICATED_BRANCH_REFUSAL =
  'Branching is not available yet for projects with a dedicated compute size (a database reserved for this project). ' +
  'Your project was not changed. Branch a project on Shared compute, or contact support if you need branches here.';

@Injectable()
export class ProjectBranchService implements OnModuleDestroy {
  private readonly logger = new Logger(ProjectBranchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly projectsService: ProjectsService,
    private readonly entitlement: EntitlementService,
    private readonly activity: ProjectActivityService,
    private readonly realtime: RealtimeEventsService,
    private readonly projectDb?: ProjectDatabaseService,
  ) {}

  /** Branches this process is copying right now. */
  private readonly copying = new Set<string>();

  /**
   * The copy ends with this process. Say so at once: left "pending", the branch would look busy (and
   * could be neither compared nor reset) until the hourly sweep gives up on it two hours later.
   */
  async onModuleDestroy(): Promise<void> {
    const ids = [...this.copying];
    if (!ids.length) return;
    await this.prisma.project
      .updateMany({
        where: { id: { in: ids }, branchSyncStatus: 'pending' },
        data: { branchSyncStatus: 'failed', branchSyncError: INTERRUPTED_COPY },
      })
      .catch((err: any) => this.logger.error(`Interrupted branch copies not marked: ${err?.message}`));
  }

  get limitPerProject(): number {
    return envInt('BRANCH_LIMIT_PER_PROJECT', 3);
  }

  get maxDbBytesForFullCopy(): number {
    return envInt('BRANCH_MAX_DB_MB', 2048) * 1024 * 1024;
  }

  /** Time allowed for each of pg_dump and pg_restore; past it the copy is failed with that reason. */
  get copyTimeoutMs(): number {
    return envInt('BRANCH_COPY_TIMEOUT_MS', 30 * 60_000);
  }

  // ── Create ─────────────────────────────────────────────────────────────────

  async createPreviewBranch(
    parentId: string,
    userId: string,
    dto: CreatePreviewBranchDto,
    internal: { failureNote?: string } = {},
  ) {
    const branchName = (dto.name ?? '').trim();
    if (!BRANCH_NAME_PATTERN.test(branchName)) {
      throw new BadRequestException(
        coded('BRANCH_NAME_INVALID', 'Branch name must be 2-40 characters of lowercase letters, digits and hyphens, starting and ending with a letter or digit'),
      );
    }
    const dataMode: BranchDataMode = dto.dataMode === 'full' ? 'full' : 'schema';

    // Membership check; then the raw row, because findOne swaps the DB host
    // for the external pooler address and pg_dump needs the real one.
    await this.projectsService.findOne(parentId, userId);
    const parent = await this.prisma.project.findUnique({ where: { id: parentId } });
    if (!parent || parent.status === 'DELETED') throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    if (parent.status !== 'ACTIVE') {
      throw new BadRequestException(coded('BRANCH_PARENT_NOT_ACTIVE', 'Only an active project can be branched'));
    }
    if (parent.databaseType !== 'RELATIONAL') {
      throw new BadRequestException(coded('BRANCH_POSTGRES_ONLY', 'Preview branches are available for PostgreSQL projects only'));
    }
    if (parent.parentProjectId) {
      throw new BadRequestException(
        coded('BRANCH_OF_BRANCH', 'A preview branch cannot be branched again; create the branch from the parent project instead'),
      );
    }
    const dedicated = await this.prisma.projectInfrastructure.findUnique({ where: { projectId: parentId } });
    if (dedicated) {
      throw new BadRequestException(coded('BRANCH_DEDICATED_COMPUTE', DEDICATED_BRANCH_REFUSAL));
    }

    await this.entitlement.assertCan(parentId, EntitlementKey.PROJECT_BRANCHES);

    const live = await this.prisma.project.count({
      where: { parentProjectId: parentId, status: { notIn: ['DELETED', 'DEACTIVATED'] } },
    });
    if (live >= this.limitPerProject) {
      throw new ConflictException(
        coded('BRANCH_LIMIT', `This project already has ${live} preview branch(es); the limit is ${this.limitPerProject}. Delete one to create another.`, { count: live, max: this.limitPerProject }),
      );
    }

    // The unique constraint covers trashed branches too, and a collision there
    // would surface only after the database and realm were provisioned.
    const taken = await this.prisma.project.findFirst({
      where: { parentProjectId: parentId, branchName },
      select: { id: true, status: true },
    });
    if (taken) {
      throw new ConflictException(
        taken.status === 'DELETED'
          ? coded('BRANCH_NAME_IN_TRASH', `A branch named "${branchName}" is still in the trash; purge it or pick another name`, { name: branchName })
          : coded('BRANCH_NAME_TAKEN', `A branch named "${branchName}" already exists for this project`, { name: branchName }),
      );
    }

    if (dataMode === 'full') {
      const bytes = await this.databaseSize(parent);
      if (bytes > this.maxDbBytesForFullCopy) {
        throw new BadRequestException(
          coded('BRANCH_DATABASE_TOO_LARGE', `The database is ${Math.round(bytes / 1024 / 1024)} MB; full-data branches are limited to ` +
            `${Math.round(this.maxDbBytesForFullCopy / 1024 / 1024)} MB. Create a schema-only branch instead.`, { size: Math.round(bytes / 1024 / 1024), max: Math.round(this.maxDbBytesForFullCopy / 1024 / 1024) }),
        );
      }
    }

    const name = `${parent.name} [${branchName}]`.slice(0, 64);
    const createDto = {
      name,
      description: `Preview branch "${branchName}" of ${parent.name}`,
      teamId: parent.teamId,
      // A parent with row-level security on new tables gets a branch with the same trigger.
      // Only ever tightens: without it the branch keeps the defaults for new projects.
      ...(parent.rlsOnNewTables
        ? { dataAccess: { ...newProjectDataAccess(), rlsOnNewTables: true } }
        : {}),
    };
    const branchOpt = { parentProjectId: parentId, branchName, dataMode };
    // #178/#297: the request answers once the row exists (status PROVISIONING); the database and
    // realm are set up in the background with a deadline, then the copy starts. The old path held
    // the request for the whole setup, so a hung step looked like a dialog that silently gave up.
    const async = this.projectsService.isAsyncCreateEnabled?.() === true;
    const branch = async
      ? await this.projectsService.createBranchAsync(createDto, userId, branchOpt, {
          deadlineMs: BRANCH_SETUP_DEADLINE_MS,
          onActive: (id) => this.populateBranchById(parentId, id, dataMode, userId),
          ...(internal.failureNote ? { failureNote: internal.failureNote } : {}),
        })
      : await this.projectsService.create(createDto, userId, 'BRANCH', { branch: branchOpt });

    await this.activity.append(parentId, {
      userId,
      kind: ProjectActivityKind.PROJECT_BRANCH_CREATED,
      title: `Preview branch "${branchName}" created`,
      detail:
        dataMode === 'full'
          ? 'Schema and data are being copied from this project'
          : 'Schema is being copied from this project',
      metadata: { branchId: branch.id, branchName, dataMode },
    });

    if (!async) {
      void this.populateBranch(parent, branch, dataMode, userId).catch((err: any) =>
        this.logger.error(`Preview branch ${branch.id} population crashed: ${err?.message}`),
      );
    }

    return {
      project: {
        id: branch.id,
        name: branch.name,
        slug: branch.slug,
        status: branch.status,
        teamId: branch.teamId,
        createdAt: branch.createdAt,
      },
      previewBranch: previewBranchOf({
        ...branch,
        parent: { id: parent.id, name: parent.name, slug: parent.slug },
      }),
    };
  }

  /**
   * The copy for a branch whose async setup just finished: both rows are read again, because
   * the parent may have changed (or gone) while the branch was being set up.
   */
  async populateBranchById(parentId: string, branchId: string, dataMode: BranchDataMode, userId: string): Promise<void> {
    const [parent, branch] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: parentId } }),
      this.prisma.project.findUnique({ where: { id: branchId } }),
    ]);
    if (!branch || branch.status !== 'ACTIVE') return;
    if (!parent || parent.status === 'DELETED') {
      // A branch never outlives its parent (#178): it follows it to the trash.
      await this.prisma.project
        .update({
          where: { id: branchId },
          data: { branchSyncStatus: 'failed', branchSyncError: 'The parent project was deleted before the copy could start.' },
        })
        .catch(() => undefined);
      await this.projectsService
        .remove(branchId, userId, { reasonCode: 'parent_deleted', reasonLabel: 'Parent project deleted' })
        .catch((err: any) => this.logger.error(`Branch ${branchId} of deleted parent ${parentId} not trashed: ${err?.message ?? err}`));
      return;
    }
    await this.populateBranch(parent, branch, dataMode, userId);
  }

  /**
   * `pg_dump | pg_restore` from parent to branch, in the background. The
   * branch row carries the outcome in branchSyncStatus / branchSyncError.
   */
  async populateBranch(
    parent: DbTarget & { id: string; teamId: string },
    branch: DbTarget & { id: string },
    dataMode: BranchDataMode,
    userId: string,
  ): Promise<void> {
    this.copying.add(branch.id);
    try {
      await this.copyIntoBranch(parent, branch, dataMode, userId);
    } finally {
      this.copying.delete(branch.id);
    }
  }

  private async copyIntoBranch(
    parent: DbTarget & { id: string; teamId: string },
    branch: DbTarget & { id: string },
    dataMode: BranchDataMode,
    userId: string,
  ): Promise<void> {
    const tmp = await mkdtemp(join(tmpdir(), `bf-branch-${branch.id.slice(0, 8)}-`));
    const dumpPath = join(tmp, 'branch.dump');
    const warnings: string[] = [];
    let status: BranchSyncStatus = 'ready';
    let partial = false;
    let error: string | null = null;

    try {
      // The platform admin login when the parent lives on the shared cluster:
      // a table with FORCE ROW LEVEL SECURITY refuses pg_dump as its owner
      // (see backups/dump-login.ts). pg_restore below keeps the branch's own
      // role so the restored objects belong to it.
      const dumpLogin = resolveDumpLogin(parent, adminLoginFromEnv());
      await execFileAsync(
        'pg_dump',
        [
          '--host', dumpLogin.host,
          '--port', String(dumpLogin.port),
          '--username', dumpLogin.user,
          '--dbname', parent.dbName,
          '--format=custom',
          '--no-owner',
          '--no-acl',
          '--no-publications',
          // The platform installs its own schema in every project database; the branch has it already,
          // and the branch role may neither drop nor create it (#392).
          `--exclude-schema=${DATA_ACCESS_SCHEMA}`,
          ...(dataMode === 'schema' ? ['--schema-only'] : []),
          '-f', dumpPath,
        ],
        {
          env: { ...process.env, PGPASSWORD: dumpLogin.password, PGCONNECT_TIMEOUT: '10', ...platformPgChildEnv(dumpLogin.host) },
          maxBuffer: 16 * 1024 * 1024,
          timeout: this.copyTimeoutMs,
        },
      ).catch((err: any) => {
        if (timedOut(err)) throw new Error(`pg_dump did not finish within ${minutes(this.copyTimeoutMs)}`);
        throw new Error(`pg_dump failed: ${dumpFailureReason(err, [dumpLogin.password, parent.dbPassword])}`);
      });

      // The dump names the parent's extensions, but the branch role cannot create them (that needs
      // superuser), so every table or column that uses one would be skipped. Install them first.
      const extensionProblems = await this.copyParentExtensions(parent, branch, dumpLogin);
      if (extensionProblems.length) {
        partial = true;
        warnings.push(
          `Partial copy: ${extensionProblems.join('; ')}. Objects that depend on those extensions were not copied. Auth users, storage, flows and realtime settings are never copied.`,
        );
      }

      try {
        await execFileAsync(
          'pg_restore',
          [
            '--host', branch.dbHost,
            '--port', String(branch.dbPort),
            '--username', branch.dbUser,
            '--dbname', branch.dbName,
            '--no-owner',
            '--no-acl',
            // The bootstrap already installed auth.* helpers; let the parent's copy replace them instead of colliding.
            '--clean',
            '--if-exists',
            dumpPath,
          ],
          {
            env: { ...process.env, PGPASSWORD: branch.dbPassword, PGCONNECT_TIMEOUT: '10', ...platformPgChildEnv(branch.dbHost) },
            maxBuffer: 16 * 1024 * 1024,
            timeout: this.copyTimeoutMs,
          },
        );
      } catch (err: any) {
        if (timedOut(err)) throw new Error(`pg_restore did not finish within ${minutes(this.copyTimeoutMs)}`);
        // Exit code 1 means pg_restore finished but ignored some errors — the
        // usual case is an object the RLS bootstrap had already created.
        const stderr = String(err?.stderr ?? '');
        const ignored = stderr.match(/errors ignored on restore: (\d+)/);
        if (err?.code === 1 && ignored) {
          const described = describeIgnoredRestoreErrors(stderr, ignored[1]);
          if (described.startsWith('Partial copy')) partial = true;
          if (described) warnings.push(described);
        } else {
          throw new Error(`pg_restore failed: ${lastLines(stderr) || err?.message}`);
        }
      }

      // --no-acl carried no grants; the bootstrap puts the anon/authenticated/service_role privileges back.
      await this.projectsService
        .ensureRlsBootstrap(branch.id)
        .catch((err: any) => warnings.push(`RLS bootstrap re-apply failed: ${err?.message}`));
    } catch (err: any) {
      status = 'failed';
      error = String(err?.message || err).slice(0, 1000);
      this.logger.error(`Preview branch ${branch.id} could not be populated: ${error}`);
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }

    if (status === 'ready' && partial) status = 'partial';

    await this.prisma.project
      .update({
        where: { id: branch.id },
        data: {
          branchSyncStatus: status,
          branchSyncError: error ?? (warnings.length ? warnings.join('; ') : null),
        },
      })
      .catch((err: any) => this.logger.error(`Preview branch ${branch.id} status not written: ${err?.message}`));

    await this.activity.append(branch.id, {
      userId,
      kind: ProjectActivityKind.PROJECT_UPDATED,
      title:
        status === 'ready'
          ? 'Preview branch populated from its parent'
          : status === 'partial'
            ? 'Preview branch populated partially'
            : 'Preview branch population failed',
      detail: error ?? (warnings.length ? warnings.join('; ') : `${dataMode === 'full' ? 'Schema and data' : 'Schema'} copied`),
      metadata: { parentProjectId: parent.id, dataMode, status },
    });

    const members = await this.prisma.teamMember.findMany({
      where: { teamId: parent.teamId },
      select: { userId: true },
    });
    await this.realtime
      .publish({
        entityType: 'project',
        action: 'updated',
        entityId: branch.id,
        actorUserId: userId,
        teamId: parent.teamId,
        userIds: members.map((m) => m.userId),
        payload: { branchSyncStatus: status, parentProjectId: parent.id },
      })
      .catch(() => undefined);
  }

  // ── List / delete ──────────────────────────────────────────────────────────

  async listPreviewBranches(parentId: string, userId: string): Promise<PreviewBranchListItem[]> {
    await this.projectsService.findOne(parentId, userId);
    const rows = await this.prisma.project.findMany({
      where: { parentProjectId: parentId, status: { not: 'DELETED' } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        branchName: true,
        branchDataMode: true,
        branchSyncStatus: true,
        branchSyncError: true,
        createdAt: true,
        createdBy: true,
        provisioningState: true,
        provisioningError: true,
      },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      status: r.status,
      branchName: r.branchName ?? '',
      dataMode: (r.branchDataMode as BranchDataMode | null) ?? null,
      syncStatus: (r.branchSyncStatus as BranchSyncStatus | null) ?? null,
      syncError: r.branchSyncError,
      ...codeBeside('syncErrorCode', branchSyncCode, r.branchSyncError),
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdBy,
      setup: publicProvisioning(r),
    }));
  }

  /** Soft-delete a branch through the ordinary project trash (24 h window, hourly purge). */
  async deletePreviewBranch(parentId: string, branchId: string, userId: string) {
    await this.projectsService.findOne(parentId, userId);
    const child = await this.prisma.project.findFirst({
      where: { id: branchId, parentProjectId: parentId, status: { not: 'DELETED' } },
      select: { id: true, name: true, branchName: true },
    });
    if (!child) throw new NotFoundException(coded('BRANCH_NOT_FOUND', 'Preview branch not found'));

    await this.projectsService.remove(branchId, userId, {
      reasonCode: 'preview_branch_deleted',
      reasonLabel: 'Preview branch deleted',
    });

    // Free the name for a new branch; the trashed row keeps a traceable label.
    await this.prisma.project
      .update({
        where: { id: branchId },
        data: { branchName: `${child.branchName ?? 'branch'}_del${Date.now()}`.slice(0, 63) },
      })
      .catch(() => undefined);

    await this.activity.append(parentId, {
      userId,
      kind: ProjectActivityKind.PROJECT_BRANCH_DELETED,
      title: `Preview branch "${child.branchName}" moved to trash`,
      metadata: { branchId },
    });

    return { message: 'Preview branch moved to trash' };
  }

  // ── Diff / reset (#178) ───────────────────────────────────────────────────

  /**
   * What the branch's schema adds, lacks or changes compared with its parent. Both sides are
   * read in a READ ONLY transaction through each project's own login; nothing is written.
   */
  async schemaDiff(parentId: string, branchId: string, userId: string): Promise<SchemaDiff & { comparedAt: string }> {
    if (!this.projectDb) throw new Error('ProjectDatabaseService is not wired');
    await this.projectsService.findOne(parentId, userId);
    const child = await this.prisma.project.findFirst({
      where: { id: branchId, parentProjectId: parentId, status: { not: 'DELETED' } },
      select: { id: true, status: true, branchSyncStatus: true },
    });
    if (!child) throw new NotFoundException(coded('BRANCH_NOT_FOUND', 'Preview branch not found'));
    if (child.status !== 'ACTIVE') {
      throw new BadRequestException(coded('BRANCH_NOT_ACTIVE', 'The branch is not active; resume it to compare its schema'));
    }
    if (child.branchSyncStatus === 'pending') {
      throw new ConflictException(coded('BRANCH_COPYING', 'The branch is still being copied from its parent; compare it once the copy has finished'));
    }
    const readOnly = (id: string) =>
      this.projectDb!.withProjectDb(id, userId, async (c) => {
        await c.query('BEGIN READ ONLY');
        try {
          return await readSchemaSnapshot(c);
        } finally {
          await c.query('ROLLBACK').catch(() => undefined);
        }
      });
    const [parentSnap, branchSnap] = await Promise.all([readOnly(parentId), readOnly(branchId)]);
    return { ...diffSchemas(parentSnap, branchSnap), comparedAt: new Date().toISOString() };
  }

  /**
   * Reset a branch to its parent's current schema (and rows, for a full-data branch). Built only
   * from the existing steps: the branch goes to the trash (restorable for the trash window) and a
   * new branch with the same name and data mode is created from the parent. The parent is only
   * read. The new branch has its own id, URL and keys. `confirm` must repeat the branch name.
   */
  async resetPreviewBranch(parentId: string, branchId: string, userId: string, confirm: string) {
    await this.projectsService.findOne(parentId, userId);
    const child = await this.prisma.project.findFirst({
      where: { id: branchId, parentProjectId: parentId, status: { not: 'DELETED' } },
      select: { id: true, branchName: true, branchDataMode: true, branchSyncStatus: true, status: true },
    });
    if (!child || !child.branchName) throw new NotFoundException(coded('BRANCH_NOT_FOUND', 'Preview branch not found'));
    if ((confirm ?? '').trim() !== child.branchName) {
      throw new BadRequestException(coded('BRANCH_CONFIRM_NAME', `Type the branch name "${child.branchName}" to confirm the reset`, { name: child.branchName }));
    }
    if (child.status === 'PROVISIONING' || child.branchSyncStatus === 'pending') {
      throw new ConflictException(coded('BRANCH_CREATING', 'The branch is still being created; reset it once the copy has finished'));
    }

    const dataMode: BranchDataMode = child.branchDataMode === 'full' ? 'full' : 'schema';
    // Everything createPreviewBranch would refuse is checked before the old branch is touched,
    // so a reset never leaves the parent without the branch for a reason known up front.
    await this.assertBranchCanBeRecreated(parentId, dataMode);

    await this.deletePreviewBranch(parentId, branchId, userId);
    const trashNote = `The previous "${child.branchName}" is in the trash and can be restored for 24 hours.`;
    let created: Awaited<ReturnType<ProjectBranchService['createPreviewBranch']>>;
    try {
      // With async create the new branch may still fail later: its failure reason carries the note too.
      created = await this.createPreviewBranch(parentId, userId, { name: child.branchName, dataMode }, { failureNote: trashNote });
    } catch (err: any) {
      // Never a silent half reset: say where the old branch is. The cause is scrubbed like a setup error.
      const status = typeof err?.getStatus === 'function' ? err.getStatus() : 500;
      const cause = provisioningErrorMessage(err).replace(/^Project setup failed: /, '');
      const message = `The new branch could not be started (${cause}). ${trashNote}`;
      const refusal = coded('BRANCH_RESET_FAILED', message, { branch: child.branchName, reason: cause });
      throw status < 500 ? new ConflictException(refusal) : new ServiceUnavailableException(refusal);
    }
    await this.activity.append(parentId, {
      userId,
      kind: ProjectActivityKind.PROJECT_BRANCH_CREATED,
      title: `Preview branch "${child.branchName}" reset from this project`,
      detail: 'The previous branch is in the trash; the new one is being copied',
      metadata: { previousBranchId: branchId, branchId: created.project.id, dataMode },
    });
    return { ...created, previousBranchId: branchId };
  }

  /**
   * What createPreviewBranch would refuse about the parent (state, engine, placement, plan, size)
   * and a down auth server, checked before a reset or retry removes the old branch.
   */
  private async assertBranchCanBeRecreated(parentId: string, dataMode: BranchDataMode): Promise<void> {
    const parent = await this.prisma.project.findUnique({ where: { id: parentId } });
    if (!parent || parent.status === 'DELETED') throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    if (parent.status !== 'ACTIVE') throw new BadRequestException(coded('BRANCH_PARENT_NOT_ACTIVE', 'Only an active project can be branched'));
    if (parent.databaseType !== 'RELATIONAL') {
      throw new BadRequestException(coded('BRANCH_POSTGRES_ONLY', 'Preview branches are available for PostgreSQL projects only'));
    }
    if (await this.prisma.projectInfrastructure.findUnique({ where: { projectId: parentId } })) {
      throw new BadRequestException(coded('BRANCH_DEDICATED_COMPUTE', DEDICATED_BRANCH_REFUSAL));
    }
    await this.entitlement.assertCan(parentId, EntitlementKey.PROJECT_BRANCHES);
    if (dataMode === 'full') {
      const bytes = await this.databaseSize(parent);
      if (bytes > this.maxDbBytesForFullCopy) {
        throw new BadRequestException(
          coded('BRANCH_RESET_DATABASE_TOO_LARGE', `The database is ${Math.round(bytes / 1024 / 1024)} MB; full-data branches are limited to ` +
            `${Math.round(this.maxDbBytesForFullCopy / 1024 / 1024)} MB. Delete this branch and create a schema-only one instead.`, { size: Math.round(bytes / 1024 / 1024), max: Math.round(this.maxDbBytesForFullCopy / 1024 / 1024) }),
        );
      }
    }
    await this.projectsService.assertAuthHealthy?.();
  }

  /**
   * Set a branch whose setup failed up again (#178, #297). The failed row holds nothing (its
   * setup removed what it created), so it is deleted and the branch is created afresh under the
   * same name and data mode, with new resource names: a setup that hung past its deadline and
   * finishes late can then only ever remove its own leftovers. A branch whose copy failed after
   * its setup worked may hold changes and is recreated with Reset, which asks for confirmation.
   */
  async retryPreviewBranch(parentId: string, branchId: string, userId: string) {
    await this.projectsService.findOne(parentId, userId);
    const child = await this.prisma.project.findFirst({
      where: { id: branchId, parentProjectId: parentId, status: { not: 'DELETED' } },
      select: { id: true, status: true, branchName: true, branchDataMode: true },
    });
    if (!child || !child.branchName) throw new NotFoundException(coded('BRANCH_NOT_FOUND', 'Preview branch not found'));
    if (child.status === 'PROVISIONING') {
      throw new ConflictException(coded('BRANCH_SETTING_UP', 'The branch is still being set up; retry it once it has finished or failed'));
    }
    if (child.status !== 'FAILED') {
      throw new ConflictException(coded('BRANCH_NOT_FAILED', 'Only a branch whose setup failed can be retried; use Reset to recreate a working branch'));
    }
    // A deadline-failed attempt may still be running: never stack another on it (409 with the wait).
    await this.projectsService.assertSetupSettled(branchId);
    const dataMode: BranchDataMode = child.branchDataMode === 'full' ? 'full' : 'schema';
    await this.assertBranchCanBeRecreated(parentId, dataMode);
    // Removes the FAILED row outright once its resources are gone (claimed once, so a concurrent
    // retry gets 409); the same permission as a delete.
    await this.projectsService.remove(branchId, userId, {
      reasonCode: 'preview_branch_retry',
      reasonLabel: 'Preview branch setup retried',
    });
    const created = await this.createPreviewBranch(parentId, userId, { name: child.branchName, dataMode });
    return { ...created, previousBranchId: branchId };
  }

  /** A branch stuck in "pending" was interrupted by a restart; say so instead of spinning forever. */
  @Cron(CronExpression.EVERY_HOUR)
  async failStaleBranchSyncs(): Promise<number> {
    const res = await this.prisma.project.updateMany({
      where: {
        branchSyncStatus: 'pending',
        createdAt: { lt: new Date(Date.now() - STALE_SYNC_MS) },
      },
      data: {
        branchSyncStatus: 'failed',
        branchSyncError: INTERRUPTED_COPY,
      },
    });
    if (res.count > 0) this.logger.warn(`Marked ${res.count} stale preview branch sync(s) as failed`);
    return res.count;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /**
   * Creates in the branch every extension the parent has (allowlisted ones only), through the platform
   * admin login like the Extensions page does. Returns one sentence per extension that could not be
   * installed, naming it; an empty list means everything is in place.
   */
  async copyParentExtensions(
    parent: DbTarget,
    branch: DbTarget,
    parentLogin: { host: string; port: number; user: string; password: string },
  ): Promise<string[]> {
    const names = await this.parentExtensionNames(parent, parentLogin).catch((err: any) => {
      this.logger.warn(`Could not list the parent's extensions: ${err?.message}`);
      return null;
    });
    if (names === null) return ['the parent\'s extensions could not be listed'];
    const { unsupported, problems } = await installAllowedExtensions(branch, names);
    return [...unsupported.map((n) => `extension "${n}" is not installable in a branch`), ...problems];
  }

  private async parentExtensionNames(
    parent: DbTarget,
    login: { host: string; port: number; user: string; password: string },
  ): Promise<string[]> {
    const client = new Client({
      host: login.host,
      ssl: platformPgSsl(login.host),
      port: login.port,
      user: login.user,
      password: login.password,
      database: parent.dbName,
      connectionTimeoutMillis: 10_000,
    });
    await client.connect();
    try {
      const res = await client.query<{ extname: string }>(`select extname from pg_extension where extname <> 'plpgsql' order by 1`);
      return res.rows.map((r) => r.extname);
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  private async databaseSize(target: DbTarget): Promise<number> {
    const client = new Client({
      host: target.dbHost,
      ssl: platformPgSsl(target.dbHost),
      port: target.dbPort,
      user: target.dbUser,
      password: target.dbPassword,
      database: target.dbName,
      connectionTimeoutMillis: 10_000,
    });
    await client.connect();
    try {
      const res = await client.query<{ bytes: string }>('select pg_database_size(current_database())::bigint as bytes');
      return Number(res.rows[0]?.bytes ?? 0);
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}

/**
 * "already exists" errors are the bootstrap colliding with the parent's copy and are harmless. So are
 * "must be owner of extension X": the branch role cannot COMMENT ON an extension the platform admin
 * installed before the restore (copyParentExtensions); a really missing extension fails differently
 * ("permission denied to create extension"). The platform's own event trigger is database-wide, so
 * the dump still names it although its schema is left out; the branch gets it from provisioning.
 * Returns '' when every error is harmless, so the branch row carries no note.
 * Anything else (a missing extension, a type that depends on one) means objects were NOT copied,
 * so name them instead of calling the branch clean.
 */
const restoreLogger = new Logger('BranchRestore');

const HARMLESS_RESTORE_ERROR = new RegExp(
  'already exists|must be owner of extension' +
    `|must be owner of event trigger ${RLS_ON_NEW_TABLES_TRIGGER}\\b` +
    `|permission denied to create event trigger "${RLS_ON_NEW_TABLES_TRIGGER}"`,
  'i',
);

export function describeIgnoredRestoreErrors(stderr: string, count: string | number): string {
  const messages = [...stderr.matchAll(/^pg_restore: error: .*?\bERROR:\s+(.+)$/gm)].map((m) => m[1].trim());
  const real = [...new Set(messages.filter((m) => !HARMLESS_RESTORE_ERROR.test(m)))];
  if (real.length === 0) {
    // Expected, not worth a note: the customer sees a clean branch, not a tool's error count.
    restoreLogger.debug(`pg_restore ignored ${count} harmless error(s)`);
    return '';
  }
  const shown = real.slice(0, 5).map((m) => m.slice(0, 160)).join('; ');
  return `Partial copy: some objects were not copied (${shown}${real.length > 5 ? `; and ${real.length - 5} more` : ''}). Objects that depend on an extension missing in the branch are skipped. Auth users, storage, flows and realtime settings are never copied.`;
}

/** execFile killed the tool for its `timeout` (SIGTERM), not for overflowing `maxBuffer`. */
function timedOut(err: any): boolean {
  return !!err?.killed && err?.signal === 'SIGTERM' && err?.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
}

function minutes(ms: number): string {
  const m = Math.round(ms / 60_000);
  return m === 1 ? '1 minute' : `${m} minutes`;
}

function lastLines(text: string, n = 5): string {
  return text.trim().split('\n').slice(-n).join('\n').slice(0, 800);
}
