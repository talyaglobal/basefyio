import { restrictSqlExecFunctionsSql } from './restrict-sql-exec';
import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  InternalServerErrorException,
  BadRequestException,
  BadGatewayException,
  ConflictException,
  ServiceUnavailableException,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { NEW_PROJECT_AUTH_CONFIG } from './project-auth-config.service';
import { roleTimeoutStatements } from './role-timeouts';
import {
  conflictingFields,
  conflictMessage,
  isStaleVersion,
  staleVersionError,
  type ProjectUpdateBase,
  type UpdatePrecondition,
} from './project-update-conflict';
import { isProjectHeld } from '../../common/project-hold';
import { ProjectWakeService } from '../../common/project-wake/project-wake.service';
import { csvFormulaGuardEnabled, REST_CSV_FORMULA_GUARD_KEY } from '../../common/csv/formula-guard';
import { postgrestTypesEnabled, REST_POSTGREST_TYPES_KEY } from './postgrest/value-format';
import { ApiKeyCacheService } from '../../common/guards/api-key-cache.service';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Client, Pool } from 'pg';
import { randomBytes, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { hostname } from 'os';
import type { ProjectStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { PgBouncerService } from '../pgbouncer/pgbouncer.service';
import { DbCertificatesService } from '../db-certificates/db-certificates.service';
import { EdgeFunctionsCleanupService } from '../edge-functions/edge-functions-cleanup.service';
import { FunctionsPlansService } from '../edge-functions/functions-plans.service';
import { WalLifecycleService } from '../realtime-data/wal/wal-lifecycle.service';
import { QuotaService, QuotaExceededException } from '../billing/quota.service';
import { UsageService } from '../billing/usage.service';
import { isGrandfatheredPlan } from '../billing/billing-plan-rules';
import { buildProjectResources, type ProjectResources } from './project-resources';
import { DEDICATED_ADMIN_SELECT, ProjectHostRef, projectAdminLogin } from './admin-login';
import { computeClusterOf, takeFinalDump } from './compute-lifecycle';
import { PlatformAlertsService } from '../platform-alerts/platform-alerts.service';
import { ComputeAtCapacityError } from '../infrastructure/compute/kubernetes-job-driver';

/** Advisory lock class of compute purges and restores (second key: hashtext(project id)). */
const COMPUTE_LOCK_CLASS = 257_257_102;
/** Activity kind of a failed purge attempt of a project on a reserved instance. */
const COMPUTE_PURGE_FAILED_KIND = 'compute.purge_failed';
/** Failed attempts of one trash before `compute_purge_failing` is raised. */
const COMPUTE_PURGE_ALERT_AFTER = 3;

/** The connection holding a compute lock dropped; the step stopped before changing anything. Retryable. */
class ComputeLockLostError extends Error {
  constructor(projectId: string) {
    super(`compute lock of project ${projectId} lost; stopped before changing anything, retried later`);
    this.name = 'ComputeLockLostError';
  }
}
import { isComputeClusterHost } from '../infrastructure/compute/cnpg-cluster';
import { InfrastructureService } from '../infrastructure/infrastructure.service';
import { DataEngineService } from '../data-engine/data-engine.service';
import { CreateProjectDto, UpdateDataAccessDto } from './dto/create-project.dto';
import {
  computeOptionsFor,
  computeTierRefusal,
  dedicatedSizeFor,
  DEDICATED_AT_CAPACITY_MESSAGE,
  DEDICATED_PROVISION_FAILED_CODE,
  DEDICATED_PROVISION_FAILED_MESSAGE,
  DEFAULT_REGION,
  type ComputeOptions,
  type ComputeTierId,
} from './project-compute';
import { ExposedSchemasError, restSchemasView, validateExposedSchemas } from './postgrest/exposed-schemas';
import {
  dataAccessOf,
  newProjectDataAccess,
  renderDataAccessSql,
  renderRlsBootstrap,
  renderTightenGrantsSql,
  safeDataAccessDefaultsEnabled,
  withDataAccessDefaults,
  type DataAccessFlags,
} from './project-data-access';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from './project-activity.service';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { AdminTarget, ProjectProvisioningService } from './project-provisioning.service';
import { ProjectReadonlyRoleService, readonlyRoleNameFor } from './project-readonly-role.service';
import {
  ProjectExtraRoleService,
  isBuiltInMember,
  memberOfColumn,
  memberOfFromColumn,
  parseMemberOf,
  parseRoleSettings,
  type ExtraRoleSettings,
} from './project-extra-role.service';
import { assertRolePrefix, foreignPrefixRoles, prefixedRoleName, usesPrefix } from './project-role-prefix';
import { previewBranchOf } from './branches/preview-branch';
import { stripProjectSecrets } from './project-secrets';
import { prefixIsAmbiguous } from '../storage/bucket-names';
import { StorageService } from '../storage/storage.service';
import { S3KeysService } from '../storage/s3-keys.service';
import { BootTaskService } from '../cluster/boot-task.service';
import {
  grantedByRole,
  isProjectAdmin,
  projectAdminMode,
  requireProjectAdmin,
  requireRolePermission,
  roleAllows,
  type PermissionKey,
} from '../teams/role-permissions';
import { TRASH_RETENTION_MS } from './project-trash-notice.service';
import {
  NO_REASON_LABEL,
  lastTrashReason,
  listDeletionEntries,
  normalizeDeletionReason,
  recordProjectDeletion,
} from './project-deletion-records';
import { isStarterKey, starterSql, starterTables, type StarterKey } from './sql/starter-templates';
import { timeSteps, type StepTimer } from './project-create-timing';
import {
  completedState,
  failedState,
  initialProvisioningState,
  isProvisioningStuck,
  isSetupStatus,
  parseProvisioningState,
  provisioningErrorMessage,
  publicProvisioning,
  withStep,
  PROVISIONING_DEDUPE_WINDOW_MS,
  PROVISIONING_STUCK_MESSAGE,
  BRANCH_STUCK_AFTER_MS,
  BRANCH_STUCK_MESSAGE,
  BRANCH_LATE_CLEANUP_HOLD_MS,
  lateCleanupWaitSeconds,
  type ProvisioningStateDoc,
  type ProvisioningStepKey,
  type ProvisioningStepState,
} from './project-provisioning-state';
import { LOCK_STATEMENT_STATS_SQL } from './statement-stats-access';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { isMigrationWorkerProcess } from '../source-migration/worker/migration-worker-mode';
import { DbSizeCache } from './db-size-cache';
import { coded } from '../../common/errors/coded';

type ProjectImportSource = 'MANUAL' | 'SUPABASE' | 'ZIP' | 'BRANCH' | 'FIRESTORE' | 'POSTGRES' | 'MONGODB' | 'MYSQL' | 'MSSQL' | 'COUCHBASE' | 'POCKETBASE' | 'APPWRITE';

/** Longest single statement (or lock wait) of a project's database setup before the server cancels it. */
const SETUP_STATEMENT_TIMEOUT_MS = 120_000;

/**
 * Set when the new project is a preview branch of another. Branches are free (capped per
 * parent instead of counted against the plan) and always live on the shared cluster next
 * to their parent.
 */
type ProjectBranchOption = { parentProjectId: string; branchName: string; dataMode: 'schema' | 'full' };

/** Everything decided before a create provisions anything. */
interface ProjectCreatePlan {
  projectId: string;
  teamId: string;
  userId: string;
  importSource: ProjectImportSource;
  branch?: ProjectBranchOption;
  normalizedName: string;
  description?: string;
  starter?: string;
  databaseType: 'RELATIONAL' | 'NOSQL';
  region: string;
  dataAccess: DataAccessFlags;
  computeTier: ComputeTierId;
  needsDedicatedDb: boolean;
  slug: string;
  storagePrefix: string | null;
  dbName: string;
  dbUser: string;
  dbPassword: string;
  realmName: string;
  dbHost: string;
  dbPort: number;
  /** Start with the Functions switch on (platform flag functions_default_on_for_new_projects, Stage 19). */
  functionsOn?: boolean;
}

/**
 * Extra rules for one background setup. A preview branch (#178, #297) sets both: the setup is
 * failed after `deadlineMs` whatever step hangs, and `onActive` starts the copy from the parent
 * once the row is ACTIVE.
 */
interface BackgroundProvisioningOptions {
  deadlineMs?: number;
  onActive?: (projectId: string) => Promise<void>;
  /** Appended to the failure reason, e.g. where a reset left the previous branch. */
  failureNote?: string;
}

/** The setup of a preview branch ran past its deadline; `step` names what was still running. */
export class ProvisioningDeadlineError extends Error {
  constructor(
    readonly deadlineMs: number,
    readonly runningSteps: string[],
  ) {
    super(
      `Branch setup did not finish within ${Math.round(deadlineMs / 60_000)} minute(s)` +
        (runningSteps.length ? ` (still running: ${runningSteps.join(', ')})` : '') +
        '. Its database and auth realm are being removed; retry or delete the branch once the server has finished that (at most 10 minutes).',
    );
  }
}

/** A dedicated Postgres (Docker container or Kubernetes cluster), held until the project row exists. */
interface DedicatedPgHandle {
  host: string;
  containerName: string;
  volumeName: string;
  adminUser: string;
  adminPassword: string;
  memoryMb: number;
  cpuMillis: number;
}

interface ProvisionedResources {
  adminTarget: AdminTarget;
  companion: { user: string; password: string } | null;
  anonKey: string;
  serviceKey: string;
  actualDbHost: string;
  actualDbPort: number;
  dedicatedPg?: DedicatedPgHandle;
}


export interface RlsBootstrapResult {
  bootstrappedAt: Date;
  sentinelPassed: boolean;
  rolesPresent: string[];
  failedRoles: string[];
  currentUser: string | null;
}

export interface RlsDiagnostic {
  projectId: string;
  onSharedHost: boolean;
  currentUser: string | null;
  connectingUser: string;
  rolesPresent: string[];
  /** member rolname → array of granted role rolnames. */
  memberships: Record<string, string[]>;
  /** target role → SET ROLE attempt result. */
  setRoleResults: Record<string, { ok: boolean; error?: string }>;
  failedRoles: string[];
  sentinelPassed: boolean;
}

/** How long activating a project waits for the organization's usage to be counted again. */
const COUNT_WAIT_MS = 2_000;

const AUTH_RECREATED_MESSAGE =
  'Project reactivated. Authentication was recreated; previous users and settings could not be restored.';

/** Never the password: it leaves the API only in the create / rotate answer and the credentials reveal. */
const SELECT_XR = { id: true, label: true, roleName: true, memberOf: true, settings: true, kind: true, createdAt: true } as const;
/** Login roles per project, and group roles per project. */
export const MAX_EXTRA_ROLES_PER_KIND = 10;
type ExtraRoleAuditAction = 'created' | 'updated' | 'password_rotated' | 'dropped';

/** Whether a refused rename had in fact been done before (the old name is gone, the new one is there). */
function onlyNewNameExists(rows: { name: string }[], oldName: string, newName: string): boolean {
  const names = new Set(rows.map((row) => row.name));
  return names.has(newName) && !names.has(oldName);
}

@Injectable()
export class ProjectsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProjectsService.name);
  private readonly wake: ProjectWakeService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly keycloak: KeycloakAdminService,
    private readonly config: ConfigService,
    private readonly pgbouncer: PgBouncerService,
    private readonly activity: ProjectActivityService,
    private readonly quota: QuotaService,
    private readonly usageService: UsageService,
    private readonly infra: InfrastructureService,
    private readonly realtime: RealtimeEventsService,
    private readonly dataEngine: DataEngineService,
    private readonly provisioning: ProjectProvisioningService,
    private readonly readonlyRole: ProjectReadonlyRoleService,
    private readonly extraRole: ProjectExtraRoleService,
    @Optional() private readonly bootTasks?: BootTaskService,
    @Optional() private readonly storage?: StorageService,
    @Optional() private readonly s3Keys?: S3KeysService,
    @Optional() private readonly edgeFunctionsCleanup?: EdgeFunctionsCleanupService,
    @Optional() private readonly walLifecycle?: WalLifecycleService,
    @Optional() private readonly functionsPlans?: FunctionsPlansService,
    @Optional() private readonly dbCertificates?: DbCertificatesService,
    @Optional() private readonly keyCache?: ApiKeyCacheService,
    @Optional() private readonly alerts?: PlatformAlertsService,
    @Optional() wake?: ProjectWakeService,
  ) {
    this.wake =
      wake ??
      new ProjectWakeService(prisma, undefined, {
        keycloak, quota, usage: usageService, pgbouncer, s3Keys, activity, realtime, keyCache,
      });
  }

  /** One replica, once per boot: give the projects that lost their read-only role one. */
  onApplicationBootstrap(): void {
    // A platform repair: the api does it, the migration worker does not.
    if (isMigrationWorkerProcess()) return;
    void this.repairMissingReadonlyRoles();
  }

  /**
   * Between 2026-10-20 and 2026-10-26 every new project was created without its
   * read-only companion role: the provisioning call spread the admin target and
   * then set `password` for the role, so the admin connection used the role's
   * secret and failed. The fix is in the service; this adds the role to the
   * projects created while it was broken. Idempotent, a few at a time, logged.
   */
  async repairMissingReadonlyRoles(): Promise<number> {
    if (this.config.get<boolean>('provisioning.readonlyRole') === false) return 0;
    try {
      if (!((await this.bootTasks?.claim('readonly-role-repair', 6 * 60 * 60_000)) ?? true)) return 0;
      const projects = await this.prisma.project.findMany({
        where: { status: 'ACTIVE', databaseType: 'RELATIONAL', dbReadonlyUser: null, createdAt: { gte: new Date('2026-10-19T00:00:00Z') } },
        orderBy: { createdAt: 'asc' },
        take: 100,
      });
      let repaired = 0;
      for (const project of projects) {
        try {
          const target = this.provisioning.resolveAdminTarget(project);
          const readonlyRole = readonlyRoleNameFor(project.dbUser);
          const rolePassword = randomBytes(24).toString('base64url');
          await this.readonlyRole.provision({ ...target, dbName: project.dbName, ownerUser: project.dbUser, readonlyRole, rolePassword });
          await this.prisma.project.update({ where: { id: project.id }, data: { dbReadonlyUser: readonlyRole, dbReadonlyPassword: rolePassword } });
          repaired++;
        } catch (err: any) {
          this.logger.warn(`Read-only role repair skipped for ${project.slug}: ${err?.message ?? err}`);
        }
      }
      if (repaired > 0) {
        this.logger.log(`Read-only roles repaired for ${repaired} project(s)`);
        this.pgbouncer.regenerateConfig().catch((err) => this.logger.warn(`PgBouncer config update failed: ${err}`));
      }
      return repaired;
    } catch (err: any) {
      this.logger.warn(`Read-only role repair failed: ${err?.message ?? err}`);
      return 0;
    }
  }

  /**
   * Returns the ids of every TeamMember in a given team — used as the
   * Realtime `userIds` recipient list for project-scoped events. Everyone
   * in the team sees "X created project Y", "X deleted project Z", etc.
   * The actor is filtered out at the subscriber (own-action skip).
   */
  private async teamMemberUserIds(teamId: string): Promise<string[]> {
    const members = await this.prisma.teamMember.findMany({
      where: { teamId },
      select: { userId: true },
    });
    return members.map((m) => m.userId);
  }

  /** The project's allowSignup for a rebuilt realm's registration page (SEC-1218-7); true by default. */
  private async allowSignupOf(projectId: string): Promise<boolean> {
    try {
      const row = await this.prisma.projectAuthConfig.findUnique({ where: { projectId }, select: { allowSignup: true } });
      return row?.allowSignup !== false;
    } catch {
      return true;
    }
  }

  /**
   * Resolve "First Last" (or email) for the Realtime payload so the toast
   * can say "Alice created project X" without a follow-up HTTP call.
   */
  private async resolveActorName(userId: string): Promise<string | null> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { firstName: true, lastName: true, email: true },
    });
    if (!u) return null;
    const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
    return name || u.email || null;
  }

  /** A step timer whose finished steps are logged one line each (#287). */
  private createTimer(): StepTimer {
    return timeSteps({
      onStep: (s) => this.logger.log(`project-create step ${s.step} ${s.ok ? 'ok' : 'failed'} ${Math.round(s.ms)}ms`),
    });
  }

  async create(
    dto: CreateProjectDto & { teamId: string },
    userId: string,
    importSource: ProjectImportSource = 'MANUAL',
    opts?: { branch?: ProjectBranchOption },
  ) {
    const timer = this.createTimer();
    try {
      return await this.createTimed(dto, userId, importSource, opts, timer);
    } finally {
      this.logger.log(timer.summary());
    }
  }

  private async createTimed(
    dto: CreateProjectDto & { teamId: string },
    userId: string,
    importSource: ProjectImportSource,
    opts: { branch?: ProjectBranchOption } | undefined,
    timer: StepTimer,
  ) {
    const plan = await this.planProjectCreate(dto, userId, importSource, opts, timer);
    const res = await this.provisionProjectResources(plan, timer);
    const { dedicatedPg } = res;

    const createRow = () =>
      this.prisma.project.create({ data: { ...this.projectRowData(plan), ...this.provisionedRowData(plan, res) } });
    let project: Awaited<ReturnType<typeof createRow>>;
    if (!dedicatedPg) {
      project = await timer.step('project_row', createRow);
    } else {
      try {
        project = await timer.step('project_row', createRow);
      } catch (err: any) {
        // Nothing points at the realm or the container without the row.
        await this.keycloak.deleteRealm(plan.realmName).catch(() =>
          this.logger.warn(`Rollback: could not delete orphaned realm "${plan.realmName}"`),
        );
        return this.refuseDedicatedCreate(plan, 'saving the project', err, dedicatedPg);
      }
    }

    if (dedicatedPg) {
      // Now that the project row exists the foreign key resolves. If this is
      // skipped the container runs unreferenced: reconciliation ignores it and
      // deleting the project leaves it behind.
      try {
        await this.infra.recordPostgresInfrastructure({
          projectId: project.id,
          ...dedicatedPg,
        });
      } catch (err: any) {
        this.logger.error(
          `Project ${project.id} runs on dedicated container ${dedicatedPg.containerName} but its infrastructure record could not be written: ${err.message}`,
        );
      }
    }

    await this.finishProjectCreate(plan, project, res.adminTarget, timer, { publishCreated: true });
    if (!plan.branch) this.usageService.incrementProjectCount(plan.teamId).catch(() => {});
    return project;
  }

  /**
   * The checks a create runs first (membership, the "create projects" permission, the plan's project
   * limit), without creating anything. A restore as a new project calls it before it downloads and
   * unpacks the archive, so a full team is refused at once with the 402 and its plan message (#9).
   */
  async assertCanCreateProjectInTeam(teamId: string, userId: string): Promise<void> {
    const role = await this.assertTeamMember(teamId, userId);
    await requireRolePermission(this.prisma, this.logger, {
      teamId,
      userId,
      role,
      key: 'canCreateProjects',
    });
    await this.quota.assertCanCreateProject(teamId);
  }

  /**
   * Everything cheap that decides whether a create may start: the name, membership and
   * permission, the plan quota, the compute size, the chosen password, the generated names,
   * and Keycloak's health. Nothing is created here.
   */
  private async planProjectCreate(
    dto: CreateProjectDto & { teamId: string },
    userId: string,
    importSource: ProjectImportSource,
    opts: { branch?: ProjectBranchOption } | undefined,
    timer: StepTimer,
  ): Promise<ProjectCreatePlan> {
    const branch = opts?.branch;
    const normalizedName = dto.name.trim();
    if (!normalizedName) {
      throw new BadRequestException(coded('PROJECT_NAME_REQUIRED', 'Project name is required'));
    }
    await timer.step('checks', async () => {
      const existingByName = await this.prisma.project.findFirst({
        where: {
          name: {
            equals: normalizedName,
            mode: 'insensitive',
          },
          teamId: dto.teamId,
          status: { not: 'DELETED' },
        },
        select: { id: true, name: true },
      });
      if (existingByName) {
        throw new BadRequestException(coded('PROJECT_NAME_TAKEN', 'A project with this name already exists in this team'));
      }

      const creatorRole = await this.assertTeamMember(dto.teamId, userId);
      // canCreateProjects was stored and shown but never read; it is applied as
      // far as ORG_PERMISSIONS_ENFORCED allows (logged first, denied later).
      await requireRolePermission(this.prisma, this.logger, {
        teamId: dto.teamId,
        userId,
        role: creatorRole,
        key: 'canCreateProjects',
      });
      if (!branch) await this.quota.assertCanCreateProject(dto.teamId);
    });

    const databaseType: 'RELATIONAL' | 'NOSQL' = dto.databaseType ?? 'RELATIONAL';
    const region = dto.region ?? DEFAULT_REGION;
    // #315: least-privilege defaults for new projects only while SAFE_DATA_ACCESS_DEFAULTS is on.
    const dataAccess = newProjectDataAccess(dto.dataAccess);

    // A password the customer chose meets the same rules as a rotated one;
    // none chosen means one is generated, as before.
    const chosenPassword = dto.dbPassword?.trim();
    if (chosenPassword) this.assertStrongDbPassword(chosenPassword);

    // The compute size is the server's decision, whatever the dialog showed: a
    // dedicated size needs a plan that includes one and a region with room.
    const computeTier: ComputeTierId = branch ? 'shared' : (dto.computeTier ?? 'shared');
    if (computeTier !== 'shared') {
      const dedicatedPlan = await this.quota.getTeamPlan(dto.teamId);
      // The team's own placement, decided here: the client's choice is never trusted.
      const placement = await this.infra.dedicatedPlacement(dto.teamId);
      const refusal = computeTierRefusal(computeTier, {
        planDedicated: dedicatedPlan?.dedicatedDb === true,
        planDisplayName: dedicatedPlan?.displayName ?? 'Free',
        regionHasCapacity: placement.regionHasCapacity,
        fullTiers: placement.full,
      });
      if (refusal) throw new BadRequestException(refusal);
    }

    // A dedicated database is created only for a dedicated size chosen
    // explicitly, and that choice was checked above (plan and a host declared to
    // have room, DEDICATED_DB_ENABLED). Choosing Shared never yields one, on any
    // plan: the project gets exactly what the customer picked, and the row
    // records it.
    //
    // Projects keep whatever placement they were created with; a plan change
    // does not move data between the shared cluster and a dedicated container.
    const needsDedicatedDb = !branch && computeTier !== 'shared';

    const projectId = randomUUID();
    const names = await timer.step('names', async () => {
      const slug = await this.uniqueSlug(this.toSlug(normalizedName));
      const storagePrefix = await this.newProjectStoragePrefix(slug);
      const { dbName, dbUser } = await this.uniqueDatabaseNameAndUser();
      return { slug, storagePrefix, dbName, dbUser };
    });
    const dbPassword = chosenPassword || randomBytes(24).toString('base64url');

    // Fail fast if Keycloak is down — avoids creating orphaned DB resources
    await timer.step('keycloak_health', () => this.keycloak.assertHealthy());

    // Functions start on only when the platform flag says so (off until the GA gate); a branch never inherits it.
    const functionsOn = !branch && this.functionsPlans ? await this.functionsPlans.defaultOnForNewProject(dto.teamId) : false;

    return {
      projectId,
      teamId: dto.teamId,
      userId,
      importSource,
      branch,
      normalizedName,
      description: dto.description,
      starter: dto.starter,
      databaseType,
      region,
      dataAccess,
      computeTier,
      needsDedicatedDb,
      slug: names.slug,
      storagePrefix: names.storagePrefix,
      dbName: names.dbName,
      dbUser: names.dbUser,
      dbPassword,
      realmName: `bf-${names.slug}`,
      dbHost: this.config.get<string>('database.host')!,
      dbPort: this.config.get<number>('database.port')!,
      functionsOn,
    };
  }

  /**
   * A dedicated size that cannot be set up fails the create: never a silent move to the
   * shared server. Whatever was created for it is removed first, and the customer reads what
   * happened and what to do; the cause goes to the log only.
   */
  private async refuseDedicatedCreate(
    plan: ProjectCreatePlan,
    stage: string,
    err: any,
    dedicatedPg: DedicatedPgHandle | undefined,
  ): Promise<never> {
    this.logger.error(
      `Dedicated Postgres (${plan.computeTier}) for "${plan.normalizedName}" (${plan.projectId}) failed at ${stage}; the project was not created: ${err?.message ?? err}`,
      err?.stack,
    );
    if (dedicatedPg) {
      await this.infra.discardPostgresContainer(dedicatedPg.containerName, dedicatedPg.volumeName);
    }
    // The namespace quota refused the size (a create raced the capacity check): nothing was made.
    if (err instanceof ComputeAtCapacityError) throw new BadRequestException(coded('COMPUTE_AT_CAPACITY', DEDICATED_AT_CAPACITY_MESSAGE));
    throw new ServiceUnavailableException({
      code: DEDICATED_PROVISION_FAILED_CODE,
      message: DEDICATED_PROVISION_FAILED_MESSAGE,
    });
  }

  /**
   * Creates the database side (database, owner role, RLS bootstrap, default extensions,
   * read-only companion) and the authentication side (Keycloak realm and clients) side by
   * side: neither needs the other. When either side fails, both are allowed to settle first
   * and then everything is removed: the realm, then the database, the owner role and the
   * companion role (the same order as a permanent delete), or, on a dedicated size, the
   * container. Nothing is left behind and the error goes up.
   *
   * `onStep` hears each customer-visible step start and finish (async create records them).
   */
  private async provisionProjectResources(
    plan: ProjectCreatePlan,
    timer: StepTimer,
    onStep?: (step: ProvisioningStepKey, state: ProvisioningStepState) => void,
  ): Promise<ProvisionedResources> {
    let actualDbHost = plan.dbHost;
    let actualDbPort = plan.dbPort;
    let dedicatedPg: DedicatedPgHandle | undefined;

    if (plan.needsDedicatedDb) {
      try {
        const size = dedicatedSizeFor(plan.computeTier);
        if (!size) throw new Error(`no size defined for compute tier "${plan.computeTier}"`);
        const { memoryMb, cpuMillis } = size;
        const pgResult = await timer.step('dedicated_postgres', () =>
          this.infra.provisionPostgres({
            projectId: plan.projectId,
            projectSlug: plan.slug,
            memoryMb,
            cpuMillis,
            tier: plan.computeTier,
          }),
        );
        actualDbHost = pgResult.host;
        actualDbPort = pgResult.port;
        dedicatedPg = {
          host: pgResult.host,
          containerName: pgResult.containerName,
          volumeName: pgResult.volumeName,
          adminUser: pgResult.adminUser,
          adminPassword: pgResult.adminPassword,
          memoryMb,
          cpuMillis,
        };
      } catch (err: any) {
        // provisionPostgres removes what it created before it throws.
        await this.refuseDedicatedCreate(plan, 'provisioning', err, undefined);
      }
    }

    const adminTarget: AdminTarget = dedicatedPg
      ? { host: actualDbHost, port: actualDbPort, user: dedicatedPg.adminUser, password: dedicatedPg.adminPassword }
      : this.sharedAdminTarget();
    const { dbName, dbUser, dbPassword, dataAccess } = plan;

    const tracked = <T>(step: ProvisioningStepKey, fn: () => Promise<T>): Promise<T> => {
      onStep?.(step, 'running');
      return timer.step(step, fn).then(
        (v) => {
          onStep?.(step, 'done');
          return v;
        },
        (err) => {
          onStep?.(step, 'failed');
          throw err;
        },
      );
    };

    const databaseSide = tracked('database', async () => {
      if (dedicatedPg) {
        const { adminUser, adminPassword } = dedicatedPg;
        await this.createDatabaseOnHost(dbName, actualDbHost, actualDbPort, adminUser, adminPassword);
        await this.createDatabaseUserOnHost(dbUser, dbPassword, dbName, actualDbHost, actualDbPort, adminUser, adminPassword);
        await this.applyRlsBootstrapOnHost(dbName, dbUser, actualDbHost, actualDbPort, adminUser, adminPassword, dataAccess);
      } else {
        await this.createDatabase(dbName);
        await this.createDatabaseUser(dbUser, dbPassword, dbName);
        await this.applyRlsBootstrap(dbName, dbUser, dataAccess, { setup: true });
      }
      if (plan.importSource === 'MANUAL') {
        // Imports bring their own extension layout (the importer installs into an
        // `extensions` schema); pre-installing here would turn its CREATE EXTENSION
        // statements into no-ops and leave the copied schema pointing at nothing.
        // Never throws: a missing extension is reported, not fatal.
        await timer.step('extensions', () => this.provisioning.installDefaultExtensions({ ...adminTarget, dbName }));
      }
      const companion = await timer.step('readonly_role', () => this.provisionReadonlyRole(adminTarget, dbName, dbUser));
      // New projects only (#450): roles of existing projects are left as they are.
      await this.applyNewRoleTimeouts(adminTarget, [dbUser, companion?.user]);
      return companion;
    });

    const authenticationSide = tracked('authentication', async () => {
      // A brand-new project gets the stricter auth defaults; a preview branch keeps the older ones, as its auth config does.
      await this.keycloak.createRealm(plan.realmName, { newProject: !plan.branch, deferSetup: true });
      // Realm settings and the clients do not depend on each other.
      const [clients] = await Promise.all([
        this.keycloak.createClients(plan.realmName),
        this.keycloak.finishRealmSetup(plan.realmName),
      ]);
      return clients;
    });

    const [db, auth] = await Promise.allSettled([databaseSide, authenticationSide]);
    if (db.status === 'fulfilled' && auth.status === 'fulfilled') {
      return {
        adminTarget,
        companion: db.value,
        anonKey: auth.value.anonKey,
        serviceKey: auth.value.serviceKey,
        actualDbHost,
        actualDbPort,
        dedicatedPg,
      };
    }

    // Roll back. The realm first: it may exist even when createRealm threw half way.
    await timer.step('rollback', async () => {
      try {
        await this.keycloak.deleteRealm(plan.realmName);
      } catch {
        this.logger.warn(`Rollback: could not delete orphaned realm "${plan.realmName}"`);
      }
      if (!dedicatedPg) {
        const companion = db.status === 'fulfilled' ? db.value : null;
        await this.dropProvisionedDatabase(plan, companion?.user);
      }
      // A dedicated database lives inside its container: removing the container
      // (below) rolls the database back with it; nothing reached the shared host.
    });

    if (db.status === 'rejected') {
      const err = db.reason;
      // Shared placement: the error goes up unchanged, as before. Dedicated: the honest 503.
      if (!dedicatedPg) throw err;
      return this.refuseDedicatedCreate(plan, 'database setup', err, dedicatedPg);
    }
    const err = (auth as PromiseRejectedResult).reason;
    if (dedicatedPg) {
      await this.infra.discardPostgresContainer(dedicatedPg.containerName, dedicatedPg.volumeName);
    }
    const reason = err?.message || 'unknown error';
    this.logger.error(`Keycloak realm creation failed (${reason}), rolling back`, err);
    throw new InternalServerErrorException(coded('PROJECT_REALM_FAILED', `Failed to provision authentication realm: ${reason}`, { reason }));
  }

  /**
   * Rollback of the shared database side: the database, then the owner role, then the
   * read-only companion (by its stored or derived name). Each step tolerates "not there".
   */
  private async dropProvisionedDatabase(
    plan: { dbName: string; dbUser: string },
    companionUser?: string | null,
  ): Promise<boolean> {
    const dbDropped = await this.dropDatabase(plan.dbName).then(
      () => true,
      (err: any) => {
        this.logger.warn(`Rollback: could not drop database "${plan.dbName}": ${err?.message ?? err}`);
        return false;
      },
    );
    const userDropped = await this.dropDatabaseUser(plan.dbUser).then(
      () => true,
      () => false,
    );
    await this.dropReadonlyRoleQuietly(companionUser ?? readonlyRoleNameFor(plan.dbUser));
    // True when both are gone (or never existed): only then may the row that names them go.
    return dbDropped && userDropped;
  }

  /** The row fields known before anything is provisioned. */
  private projectRowData(plan: ProjectCreatePlan) {
    const { branch, dataAccess } = plan;
    return {
      id: plan.projectId,
      name: plan.normalizedName,
      slug: plan.slug,
      ...(plan.storagePrefix ? { storagePrefix: plan.storagePrefix } : {}),
      description: plan.description,
      dbName: plan.dbName,
      dbHost: plan.dbHost,
      dbPort: plan.dbPort,
      dbUser: plan.dbUser,
      dbPassword: plan.dbPassword,
      keycloakRealm: plan.realmName,
      teamId: plan.teamId,
      createdBy: plan.userId,
      importSource: plan.importSource,
      databaseType: plan.databaseType,
      region: plan.region,
      computeTier: 'shared',
      dataApiEnabled: dataAccess.dataApi,
      autoGrantNewTables: dataAccess.autoGrantNewTables,
      rlsOnNewTables: dataAccess.rlsOnNewTables,
      // New projects start with TLS required; the address list stays off. Existing projects (and the column
      // default) are untouched, so an upgrade never cuts off a self-hosted plaintext client.
      networkRestriction: { create: { enabled: false, tlsRequired: true } },
      ...(plan.functionsOn ? { modules: { edge_functions: true } } : {}),
      ...(branch
        ? {
            parentProjectId: branch.parentProjectId,
            branchName: branch.branchName,
            branchDataMode: branch.dataMode,
            branchSyncStatus: 'pending',
          }
        : {}),
    };
  }

  /** The row fields that exist once provisioning succeeded. */
  private provisionedRowData(plan: ProjectCreatePlan, res: ProvisionedResources) {
    return {
      dbHost: res.actualDbHost,
      dbPort: res.actualDbPort,
      dbReadonlyUser: res.companion?.user ?? null,
      dbReadonlyPassword: res.companion?.password ?? null,
      anonKey: res.anonKey,
      serviceKey: res.serviceKey,
      // What the project actually runs on. A dedicated tier reaches this line
      // only with its container in hand (a failure refused the create above).
      computeTier: res.dedicatedPg ? plan.computeTier : 'shared',
      rlsBootstrappedAt: new Date(),
    };
  }

  /** After the row exists: starter tables, the activity entry, the team event, the pooler. */
  private async finishProjectCreate(
    plan: ProjectCreatePlan,
    project: { id: string; name: string; slug: string; teamId: string },
    adminTarget: AdminTarget,
    timer: StepTimer,
    opts: { publishCreated: boolean },
  ): Promise<void> {
    const { databaseType, userId } = plan;
    this.logger.log(`Project "${project.name}" created (${project.id}, ${databaseType})`);

    // A preview branch follows its parent; a failure leaves the older default, never fails the create.
    if (!plan.branch) {
      try {
        await this.prisma.projectAuthConfig.create({ data: { projectId: project.id, ...NEW_PROJECT_AUTH_CONFIG } });
      } catch (err: any) {
        this.logger.warn(`Auth defaults not written for new project ${project.id}: ${err.message}`);
      }
    }

    if (databaseType === 'NOSQL') {
      // Best-effort: a slow or unreachable document store must not fail
      // project creation. Status is tracked in DataPlaneProvisioning.
      this.provisionNosqlDataPlane(project.id).catch(() => {});
    }

    if (databaseType === 'RELATIONAL' && plan.importSource === 'MANUAL' && isStarterKey(plan.starter)) {
      const starter = plan.starter;
      await timer.step('starter_tables', () =>
        this.createStarterTables(project.id, userId, adminTarget, plan.dbName, plan.dbUser, starter),
      );
    }

    await timer.step('activity', () =>
      this.activity.append(project.id, {
        userId,
        kind: ProjectActivityKind.PROJECT_CREATED,
        title: `Project created: ${project.name} (${databaseType === 'NOSQL' ? 'NoSQL' : 'Relational'})`,
      }),
    );

    // Realtime: notify every team member. Normal users get the toast too —
    // not only ROOT admins — because a new project in their team is
    // relevant to them (they probably want to know which projects exist).
    await timer.step('realtime', () =>
      this.publishProjectEvent(project, userId, opts.publishCreated ? 'created' : 'updated', opts.publishCreated ? {} : { status: 'ACTIVE' }),
    );

    // Off the request path: the pooler reload only reads ACTIVE rows, so it runs once the
    // row is ACTIVE; a client's first pooled connection follows it within moments.
    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
    // The project's database CA and server certificate (only with DB_TLS_HOST_SUFFIX set). In the
    // background and never fatal: a failure leaves it to the backfill pass.
    this.dbCertificates?.issueInBackground(project.id);
  }

  private async publishProjectEvent(
    project: { id: string; name: string; slug: string; teamId: string },
    userId: string,
    action: 'created' | 'updated',
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const memberIds = await this.teamMemberUserIds(project.teamId);
    const actorName = await this.resolveActorName(userId);
    await this.realtime.publish({
      entityType: 'project',
      action,
      entityId: project.id,
      actorUserId: userId,
      teamId: project.teamId,
      userIds: memberIds,
      payload: {
        name: project.name,
        slug: project.slug,
        teamId: project.teamId,
        actorName,
        ...extra,
      },
    });
  }

  /* ─────────────────────── Async create (#287, #331) ─────────────────────── */

  /**
   * Whether `POST /projects?async=1` may answer 202. Off unless `PROJECT_ASYNC_CREATE` is
   * `on`/`true`/`1`: a request for async mode is then served synchronously (201), exactly as
   * before. The switch exists because the PROVISIONING and FAILED statuses are new: an older
   * API image cannot read rows that carry them.
   */
  isAsyncCreateEnabled(): boolean {
    return /^(1|true|on|yes)$/i.test(String(process.env.PROJECT_ASYNC_CREATE ?? '').trim());
  }

  /**
   * Async create. The cheap checks run now (name, membership, permission, quota, compute
   * size, password, Keycloak health); the row is saved as PROVISIONING and counts toward the
   * plan; the database and the realm are set up in the background on this replica. A second
   * request for the same name by the same user while the first is still setting up answers
   * with that project instead of creating another.
   *
   * Dedicated compute and imports keep the synchronous path (`accepted: false`).
   */
  async createAsync(
    dto: CreateProjectDto & { teamId: string },
    userId: string,
  ): Promise<{ project: any; accepted: boolean; existing?: boolean }> {
    const computeTier = dto.computeTier ?? 'shared';
    if (!this.isAsyncCreateEnabled() || computeTier !== 'shared') {
      return { project: await this.create(dto, userId), accepted: false };
    }

    const name = dto.name?.trim();
    if (name) {
      const existing = await this.prisma.project.findFirst({
        where: {
          teamId: dto.teamId,
          createdBy: userId,
          status: 'PROVISIONING',
          name: { equals: name, mode: 'insensitive' },
          createdAt: { gte: new Date(Date.now() - PROVISIONING_DEDUPE_WINDOW_MS) },
        },
      });
      if (existing) return { project: existing, accepted: true, existing: true };
    }

    const timer = this.createTimer();
    let plan: ProjectCreatePlan;
    try {
      plan = await this.planProjectCreate(dto, userId, 'MANUAL', undefined, timer);
    } catch (err) {
      this.logger.log(timer.summary('project-create timings (async, refused)'));
      throw err;
    }

    const state = initialProvisioningState(new Date(), {
      replica: hostname(),
      input: { starter: dto.starter ?? null },
    });
    const placeholder = () => `provisioning_${randomBytes(24).toString('hex')}`;
    const project = await timer.step('project_row', () =>
      this.prisma.project.create({
        data: {
          ...this.projectRowData(plan),
          status: 'PROVISIONING',
          // Replaced by the real keys when the realm exists; never accepted by the key guard
          // (it serves ACTIVE and PAUSED projects only).
          anonKey: placeholder(),
          serviceKey: placeholder(),
          provisioningState: state as any,
        },
      }),
    );
    this.usageService.incrementProjectCount(plan.teamId).catch(() => {});
    this.publishProjectEvent(project, userId, 'created', { status: 'PROVISIONING' }).catch(() => undefined);
    this.logger.log(`Project "${project.name}" accepted for async setup (${project.id})`);

    this.startBackgroundProvisioning(plan, state, timer);
    return { project, accepted: true };
  }

  /**
   * A preview branch, set up like an async create (#178, #297): the cheap checks run now and the
   * row is saved as PROVISIONING (branch fields included) and returned at once; the database and
   * realm are set up in the background with a hard deadline. On success the row turns ACTIVE and
   * `onActive` starts the copy from the parent; on failure or past the deadline the row is FAILED
   * with the reason (also in `branchSyncStatus`/`branchSyncError`) and everything created for it
   * is removed. A branch never counts toward the plan, so no usage counter moves.
   */
  async createBranchAsync(
    dto: CreateProjectDto & { teamId: string },
    userId: string,
    branch: ProjectBranchOption,
    opts: { deadlineMs: number; onActive: (projectId: string) => Promise<void>; failureNote?: string },
  ) {
    const timer = this.createTimer();
    let plan: ProjectCreatePlan;
    try {
      plan = await this.planProjectCreate(dto, userId, 'BRANCH', { branch }, timer);
    } catch (err) {
      this.logger.log(timer.summary('project-create timings (branch, refused)'));
      throw err;
    }
    const state = initialProvisioningState(new Date(), { replica: hostname() });
    const placeholder = () => `provisioning_${randomBytes(24).toString('hex')}`;
    const project = await timer.step('project_row', () =>
      this.prisma.project.create({
        data: {
          ...this.projectRowData(plan),
          status: 'PROVISIONING',
          anonKey: placeholder(),
          serviceKey: placeholder(),
          provisioningState: state as any,
        },
      }),
    );
    this.publishProjectEvent(project, userId, 'created', { status: 'PROVISIONING' }).catch(() => undefined);
    this.logger.log(`Preview branch "${project.name}" accepted for async setup (${project.id})`);
    this.startBackgroundProvisioning(plan, state, timer, opts);
    return project;
  }

  /** Projects this replica is setting up right now. */
  private readonly provisioningInflight = new Set<string>();

  /** Resolves when every background setup of this replica has settled (tests, shutdown). */
  private provisioningRuns = new Map<string, Promise<void>>();

  private startBackgroundProvisioning(
    plan: ProjectCreatePlan,
    state: ProvisioningStateDoc,
    timer: StepTimer,
    opts: BackgroundProvisioningOptions = {},
  ): void {
    this.provisioningInflight.add(plan.projectId);
    const run = this.runBackgroundProvisioning(plan, state, timer, opts)
      .catch((err: any) =>
        this.logger.error(`Async setup of ${plan.projectId} ended with an error: ${err?.message ?? err}`, err?.stack),
      )
      .finally(() => {
        this.provisioningInflight.delete(plan.projectId);
        this.provisioningRuns.delete(plan.projectId);
        this.logger.log(timer.summary('project-create timings (async)'));
      });
    this.provisioningRuns.set(plan.projectId, run);
  }

  /** The background run for one project, if this replica has one (tests). */
  provisioningRunFor(projectId: string): Promise<void> | undefined {
    return this.provisioningRuns.get(projectId);
  }

  private async runBackgroundProvisioning(
    plan: ProjectCreatePlan,
    initial: ProvisioningStateDoc,
    timer: StepTimer,
    opts: BackgroundProvisioningOptions = {},
  ): Promise<void> {
    const id = plan.projectId;
    let doc = initial;
    // State writes are serialised so a late write never overwrites a newer one, and they
    // only touch a row that is still PROVISIONING.
    let writes: Promise<void> = Promise.resolve();
    const save = (next: ProvisioningStateDoc): Promise<void> => {
      doc = next;
      const snapshot = doc;
      writes = writes
        .then(() =>
          this.prisma.project.updateMany({
            where: { id, status: 'PROVISIONING' },
            data: { provisioningState: snapshot as any },
          }),
        )
        .then(
          () => undefined,
          (err: any) => this.logger.warn(`Setup state of ${id} not recorded: ${err?.message ?? err}`),
        );
      return writes;
    };

    let res: ProvisionedResources;
    const work = this.provisionProjectResources(plan, timer, (step, to) => void save(withStep(doc, step, to, new Date())));
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      res = opts.deadlineMs
        ? await Promise.race([
            work,
            new Promise<never>((_, reject) => {
              deadline = setTimeout(() => {
                const running = Object.entries(doc.steps)
                  .filter(([, s]) => s?.state === 'running')
                  .map(([k]) => k);
                reject(new ProvisioningDeadlineError(opts.deadlineMs!, running));
              }, opts.deadlineMs);
              (deadline as any).unref?.();
            }),
          ])
        : await work;
    } catch (err) {
      // provisionProjectResources removed everything it created before it threw.
      await writes;
      await this.markProvisioningFailed(plan, doc, err, opts.failureNote);
      if (err instanceof ProvisioningDeadlineError) {
        // The finished sub-steps are in the summary; whatever is missing from it is what hung.
        this.logger.error(`Setup of ${id} passed its deadline: ${err.message}. ${timer.summary('steps finished so far')}`);
        // Remove what exists now, by the names the row also stores (idempotent), so nothing is
        // left if this replica goes away. The hung work may still create something later: if it
        // succeeds it is rolled back; if it fails it rolled itself back. Retry and delete wait
        // for that (lateCleanupUntil) so attempts never stack.
        await this.deleteProjectRealm(plan.realmName);
        await this.dropProvisionedDatabase(plan).catch(() => false);
        const clearHold = () => this.clearLateCleanupHold(id);
        void work.then(
          (late) =>
            this.rollbackProvisioned(plan, late)
              .catch((e: any) => this.logger.warn(`Late rollback of ${id} failed: ${e?.message ?? e}`))
              .then(clearHold),
          clearHold,
        );
      }
      return;
    } finally {
      if (deadline) clearTimeout(deadline);
    }

    await save(withStep(doc, 'api', 'running', new Date()));
    let flipped = 0;
    try {
      const out = await timer.step('activate', () =>
        this.prisma.project.updateMany({
          where: { id, status: 'PROVISIONING' },
          data: {
            ...this.provisionedRowData(plan, res),
            status: 'ACTIVE',
            provisioningState: completedState(doc, new Date()) as any,
            provisioningError: null,
          },
        }),
      );
      flipped = out.count;
    } catch (err) {
      await this.rollbackProvisioned(plan, res);
      await this.markProvisioningFailed(plan, withStep(doc, 'api', 'failed', new Date()), err, opts.failureNote);
      return;
    }
    if (flipped === 0) {
      // The sweep failed it, or someone deleted it, while it was being set up: what this
      // run created has no row to belong to.
      this.logger.warn(`Project ${id} left PROVISIONING during its setup; removing what the setup created`);
      await this.rollbackProvisioned(plan, res);
      return;
    }

    await this.finishProjectCreate(
      plan,
      { id, name: plan.normalizedName, slug: plan.slug, teamId: plan.teamId },
      res.adminTarget,
      timer,
      { publishCreated: false },
    );

    if (opts.onActive) {
      // Not awaited: a branch copy can run for many minutes and is tracked on its own row.
      void opts.onActive(id).catch((err: any) =>
        this.logger.error(`After-setup step of ${id} failed: ${err?.message ?? err}`),
      );
    }
  }

  /** Removes a finished setup that has no row to belong to: the realm, then the database side. */
  private async rollbackProvisioned(plan: ProjectCreatePlan, res: ProvisionedResources): Promise<void> {
    await this.deleteProjectRealm(plan.realmName);
    await this.dropProvisionedDatabase(plan, res.companion?.user);
  }

  private async markProvisioningFailed(
    plan: {
      projectId: string;
      teamId: string;
      userId: string;
      normalizedName: string;
      slug: string;
      branch?: ProjectBranchOption;
    },
    doc: ProvisioningStateDoc,
    err: unknown,
    note?: string,
  ): Promise<void> {
    const base =
      err instanceof ProvisioningDeadlineError ? err.message.slice(0, 300) : provisioningErrorMessage(err);
    const message = note ? `${base} ${note}`.slice(0, 600) : base;
    const now = new Date();
    let failed = failedState(doc, message, now);
    if (err instanceof ProvisioningDeadlineError) {
      failed = { ...failed, lateCleanupUntil: new Date(now.getTime() + BRANCH_LATE_CLEANUP_HOLD_MS).toISOString() };
    }
    this.logger.error(`Async setup of "${plan.normalizedName}" (${plan.projectId}) failed: ${(err as any)?.message ?? err}`);
    const { count } = await this.prisma.project.updateMany({
      where: { id: plan.projectId, status: 'PROVISIONING' },
      data: {
        status: 'FAILED',
        provisioningError: message,
        provisioningState: failed as any,
        // A branch list reads the copy status: a branch whose setup failed never copies.
        ...(plan.branch ? { branchSyncStatus: 'failed', branchSyncError: message } : {}),
      },
    });
    if (count === 0) return;
    // A failed project does not hold a plan slot; a branch never held one.
    if (!plan.branch) this.usageService.decrementProjectCount(plan.teamId).catch(() => {});
    this.publishProjectEvent(
      { id: plan.projectId, name: plan.normalizedName, slug: plan.slug, teamId: plan.teamId },
      plan.userId,
      'updated',
      { status: 'FAILED' },
    ).catch(() => undefined);
  }

  /**
   * Refuses (409 with the seconds to wait) while a branch setup that passed its deadline may still
   * be running on the server (#178): a retry would stack attempts, a delete would free the limit
   * slot that attempt still uses.
   */
  async assertSetupSettled(id: string, now: Date = new Date()): Promise<void> {
    const row = await this.prisma.project.findFirst({ where: { id }, select: { provisioningState: true } });
    const wait = lateCleanupWaitSeconds(row?.provisioningState, now);
    if (wait > 0) {
      throw new ConflictException({
        code: 'SETUP_STILL_SETTLING',
        retryAfterSeconds: wait,
        message: `The last setup attempt may still be finishing on the server. Try again in ${wait} seconds.`, details: { seconds: wait },
      });
    }
  }

  /**
   * A parent's branches follow it to the trash. A branch still being set up (or failed) is failed
   * and removed outright, so a setup still running finds no row to activate (#178).
   */
  async trashBranchesOf(
    parentId: string,
    userId: string,
    reason?: { reasonCode?: string; reasonLabel?: string; details?: string },
  ): Promise<void> {
    const liveBranches = await this.prisma.project.findMany({
      where: { parentProjectId: parentId, status: { not: 'DELETED' } },
      select: {
        id: true,
        name: true,
        slug: true,
        teamId: true,
        status: true,
        keycloakRealm: true,
        dbName: true,
        dbUser: true,
        dbReadonlyUser: true,
      },
    });
    for (const child of liveBranches) {
      try {
        // A branch still being set up (or failed) has nothing to keep: it is failed first, so its
        // setup, if still running, finds no row to activate and removes what it made, and then
        // removed outright, like a failed setup (#178).
        if (child.status === 'PROVISIONING' || child.status === 'FAILED') {
          const message = 'The parent project was deleted while this branch was being set up.';
          const failed =
            child.status === 'FAILED'
              ? { count: 1 }
              : await this.prisma.project.updateMany({
                  where: { id: child.id, status: 'PROVISIONING' },
                  data: { status: 'FAILED', provisioningError: message, branchSyncStatus: 'failed', branchSyncError: message },
                });
          if (failed.count > 0) {
            await this.removeFailedProject(child, userId);
            continue;
          }
          // The setup finished (ACTIVE) or failed between the list and the update: what the row
          // is now decides; an ACTIVE branch goes to the trash like any other (#178 review).
          const now = await this.prisma.project.findFirst({ where: { id: child.id }, select: { status: true } });
          if (now?.status === 'FAILED') {
            await this.removeFailedProject(child, userId);
            continue;
          }
        }
        await this.remove(child.id, userId, {
          reasonCode: reason?.reasonCode || 'parent_deleted',
          reasonLabel: reason?.reasonLabel || 'Parent project deleted',
          details: reason?.details,
        });
      } catch (err: any) {
        this.logger.warn(
          `Preview branch "${child.name}" could not follow its parent to the trash: ${err?.message}`,
        );
      }
    }
  }

  /** Fails fast when the auth server is down, before anything is removed or created (branch retry/reset). */
  async assertAuthHealthy(): Promise<void> {
    await this.keycloak.assertHealthy();
  }

  /** The hung attempt behind a deadline failure has settled: retry and delete need not wait any more. */
  private async clearLateCleanupHold(id: string): Promise<void> {
    try {
      const row = await this.prisma.project.findFirst({ where: { id, status: 'FAILED' }, select: { provisioningState: true } });
      const doc = parseProvisioningState(row?.provisioningState);
      if (!doc?.lateCleanupUntil) return;
      const { lateCleanupUntil: _done, ...rest } = doc;
      await this.prisma.project.updateMany({ where: { id, status: 'FAILED' }, data: { provisioningState: rest as any } });
    } catch (err: any) {
      this.logger.warn(`Late-cleanup hold of ${id} not cleared (it expires on its own): ${err?.message ?? err}`);
    }
  }

  /**
   * Cron leader, every minute: a project PROVISIONING for longer than ten minutes lost its
   * replica. It is marked FAILED with a clear reason and everything that may have been
   * created for it (realm, database, owner role, read-only role) is removed.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async sweepStuckProvisioning(now: Date = new Date()): Promise<number> {
    let rows: Array<any>;
    try {
      rows = await this.prisma.project.findMany({
        where: { status: 'PROVISIONING' },
        select: {
          id: true,
          name: true,
          slug: true,
          teamId: true,
          createdBy: true,
          keycloakRealm: true,
          dbName: true,
          dbUser: true,
          dbReadonlyUser: true,
          status: true,
          updatedAt: true,
          provisioningState: true,
          parentProjectId: true,
        },
        take: 100,
      });
    } catch (err: any) {
      this.logger.warn(`Provisioning sweep skipped: ${err?.message ?? err}`);
      return 0;
    }
    let swept = 0;
    for (const row of rows) {
      // A branch has its own, shorter deadline on the replica that runs it; the sweep only
      // catches a branch whose replica went away (a restart or a deploy mid-setup).
      const isBranch = !!row.parentProjectId;
      if (!isProvisioningStuck(row, now, isBranch ? BRANCH_STUCK_AFTER_MS : undefined)) continue;
      const doc = parseProvisioningState(row.provisioningState) ?? initialProvisioningState(row.updatedAt);
      const message = isBranch ? BRANCH_STUCK_MESSAGE : PROVISIONING_STUCK_MESSAGE;
      const { count } = await this.prisma.project.updateMany({
        where: { id: row.id, status: 'PROVISIONING' },
        data: {
          status: 'FAILED',
          provisioningError: message,
          provisioningState: failedState(doc, message, now) as any,
          ...(isBranch ? { branchSyncStatus: 'failed', branchSyncError: message } : {}),
        },
      });
      if (count === 0) continue;
      swept++;
      this.logger.warn(`Provisioning sweep: "${row.name}" (${row.id}) was stuck; marked FAILED, removing its resources`);
      await this.deleteProjectRealm(row.keycloakRealm);
      await this.dropProvisionedDatabase(row, row.dbReadonlyUser);
      if (!isBranch) this.usageService.decrementProjectCount(row.teamId).catch(() => {});
      if (row.createdBy) {
        this.publishProjectEvent(row, row.createdBy, 'updated', { status: 'FAILED' }).catch(() => undefined);
      }
    }
    return swept;
  }

  /** `GET /projects/:id/provisioning`: the setup's status and steps, for any team member. */
  async getProvisioning(id: string, userId: string) {
    const row = await this.prisma.project.findFirst({
      where: { id, status: { not: 'DELETED' } },
      select: { id: true, teamId: true, status: true, provisioningState: true, provisioningError: true },
    });
    if (!row) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    await this.assertTeamMember(row.teamId, userId);
    return { id: row.id, ...publicProvisioning(row) };
  }

  /**
   * `POST /projects/:id/provisioning/retry`: set a FAILED project up again under the same
   * names (the failure removed everything). The same checks as a create apply.
   */
  async retryProvisioning(id: string, userId: string) {
    const row = await this.prisma.project.findFirst({ where: { id, status: { not: 'DELETED' } } });
    if (!row) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    if (row.status !== 'FAILED') {
      throw new ConflictException({
        code: 'PROJECT_NOT_FAILED',
        message: row.status === 'PROVISIONING' ? 'The project is still being set up.' : 'Only a project whose setup failed can be retried.',
        details: { reason: row.status === 'PROVISIONING' ? 'setting_up' : 'not_failed' },
      });
    }
    // A branch is set up as a branch (its own realm defaults, no plan slot, a copy from the
    // parent afterwards): this generic path would make it an ordinary empty project.
    if (row.parentProjectId) {
      throw new ConflictException({
        code: 'BRANCH_RETRY_ON_PARENT',
        message: "Retry a preview branch from its parent project's Branches page.",
      });
    }
    const role = await this.assertTeamMember(row.teamId, userId);
    await requireRolePermission(this.prisma, this.logger, {
      teamId: row.teamId,
      userId,
      role,
      key: 'canCreateProjects',
    });
    await this.quota.assertCanCreateProject(row.teamId);
    await this.keycloak.assertHealthy();

    const prev = parseProvisioningState(row.provisioningState);
    const plan: ProjectCreatePlan = {
      projectId: row.id,
      teamId: row.teamId,
      userId,
      importSource: 'MANUAL',
      normalizedName: row.name,
      description: row.description ?? undefined,
      starter: prev?.input?.starter ?? undefined,
      databaseType: row.databaseType as 'RELATIONAL' | 'NOSQL',
      region: row.region,
      dataAccess: {
        dataApi: row.dataApiEnabled,
        autoGrantNewTables: row.autoGrantNewTables,
        rlsOnNewTables: row.rlsOnNewTables,
      },
      computeTier: 'shared',
      needsDedicatedDb: false,
      slug: row.slug,
      storagePrefix: row.storagePrefix ?? null,
      dbName: row.dbName,
      dbUser: row.dbUser,
      dbPassword: row.dbPassword,
      realmName: row.keycloakRealm,
      dbHost: this.config.get<string>('database.host')!,
      dbPort: this.config.get<number>('database.port')!,
    };
    const state = initialProvisioningState(new Date(), {
      replica: hostname(),
      attempt: (prev?.attempt ?? 1) + 1,
      input: prev?.input,
    });
    const { count } = await this.prisma.project.updateMany({
      where: { id, status: 'FAILED' },
      data: { status: 'PROVISIONING', provisioningError: null, provisioningState: state as any },
    });
    if (count === 0) throw new ConflictException({ code: 'PROJECT_NOT_FAILED', message: 'The project changed; reload and try again.', details: { reason: 'changed' } });
    this.usageService.incrementProjectCount(row.teamId).catch(() => {});
    this.startBackgroundProvisioning(plan, state, this.createTimer());
    return { id, ...publicProvisioning({ status: 'PROVISIONING', provisioningState: state }) };
  }

  /**
   * Deleting a FAILED project removes its row outright: there is nothing to keep in the
   * trash. Resource cleanup runs once more in case a rollback was cut short.
   */
  private async removeFailedProject(project: {
    id: string;
    name: string;
    slug: string;
    teamId: string;
    keycloakRealm: string;
    dbName: string;
    dbUser: string;
    dbReadonlyUser?: string | null;
  }, userId: string) {
    // Claimed first, guarded by the status: a retry (which reuses the names) or a second delete
    // running at the same time can no longer take the row, and this one never drops resources
    // a retry has just created. A claim left behind by a crash is purged with the trash.
    const claim = await this.prisma.project.updateMany({
      where: { id: project.id, status: 'FAILED' },
      data: { status: 'DELETED', deletedAt: new Date() },
    });
    if (claim.count === 0) {
      throw new ConflictException({ code: 'PROJECT_NOT_FAILED', message: 'This project was already removed or is being set up again.', details: { reason: 'gone' } });
    }
    await this.deleteProjectRealm(project.keycloakRealm);
    const cleaned = await this.dropProvisionedDatabase(project, project.dbReadonlyUser);
    // The row is the only record of the resource names: keep it (FAILED again) until they are gone.
    if (!cleaned) {
      await this.prisma.project
        .updateMany({ where: { id: project.id, status: 'DELETED' }, data: { status: 'FAILED', deletedAt: null } })
        .catch(() => undefined);
      throw new ServiceUnavailableException({
        code: 'FAILED_SETUP_CLEANUP_PENDING',
        message: 'What the failed setup created could not be removed yet. Try again in a minute.',
      });
    }
    await this.prisma.project.deleteMany({ where: { id: project.id, status: 'DELETED' } });
    this.logger.log(`Failed project "${project.name}" (${project.id}) deleted by user ${userId}`);
    const memberIds = await this.teamMemberUserIds(project.teamId);
    const actorName = await this.resolveActorName(userId);
    await this.realtime.publish({
      entityType: 'project',
      action: 'deleted',
      entityId: project.id,
      actorUserId: userId,
      teamId: project.teamId,
      userIds: memberIds,
      payload: { name: project.name, actorName },
    });
    return { message: 'Project deleted' };
  }

  /**
   * Provision the Data Engine tenant for a NOSQL project. Best-effort:
   * if the engine is disabled or unreachable, record a PENDING row in
   * DataPlaneProvisioning so the tenant can be provisioned later (the
   * engine also auto-provisions lazily on first data access).
   */
  private async provisionNosqlDataPlane(projectId: string): Promise<void> {
    if (this.dataEngine.isAvailable()) {
      try {
        await this.dataEngine.provisionTenant(projectId);
        return;
      } catch (err: any) {
        // provisionTenant already recorded FAILED with the error message.
        this.logger.warn(
          `NoSQL data plane provisioning failed for ${projectId}: ${err.message}`,
        );
        return;
      }
    }

    try {
      await this.prisma.dataPlaneProvisioning.upsert({
        where: { projectId },
        create: {
          projectId,
          status: 'PENDING',
          provider: this.config.get<string>('dataEngine.provider') || 'postgres',
        },
        update: {},
      });
      this.logger.warn(
        `Data Engine unavailable — NoSQL data plane for ${projectId} marked PENDING`,
      );
    } catch (err: any) {
      this.logger.warn(
        `Could not record pending data plane for ${projectId}: ${err.message}`,
      );
    }
  }

  async findAll(teamId: string, userId: string, opts: { sizes?: boolean } = {}) {
    await this.assertTeamMember(teamId, userId);
    return this.listProjects([teamId], false, opts.sizes !== false);
  }

  /** How many projects a team has in each status, the deactivated ones included. */
  async countByStatus(teamId: string, userId: string): Promise<Partial<Record<ProjectStatus, number>>> {
    await this.assertTeamMember(teamId, userId);
    const groups = await this.prisma.project.groupBy({
      by: ['status'],
      where: { teamId, status: { not: 'DELETED' } },
      _count: { _all: true },
    });
    return Object.fromEntries(groups.map((g) => [g.status, g._count._all]));
  }

  /**
   * Every project of every team the user belongs to, in one query and one size lookup (the "All Teams"
   * view used to ask for each team in turn). Each row carries its `teamId` and `teamName`.
   */
  async findAllForUser(userId: string, opts: { sizes?: boolean } = {}) {
    const memberships = await this.prisma.teamMember.findMany({
      where: { userId },
      select: { teamId: true },
    });
    if (memberships.length === 0) return [];
    return this.listProjects(
      memberships.map((m) => m.teamId),
      true,
      opts.sizes !== false,
    );
  }

  /**
   * `withSizes` false skips the size lookup and leaves `projectSizeBytes` out of every row:
   * pg_database_size reads the files of each database, so its cost grows with the project count.
   */
  private async listProjects(teamIds: string[], withTeam: boolean, withSizes: boolean) {
    const projects = await this.prisma.project.findMany({
      // Deactivated projects are hidden from the main list; they live in their
      // own "Deactivated" view (like trash) until reactivated or auto-purged.
      where: { teamId: { in: teamIds }, status: { notIn: ['DELETED', 'DEACTIVATED'] } },
      orderBy: { createdAt: 'desc' },
      select: {
        ...(withTeam ? { teamId: true, team: { select: { name: true } } } : {}),
        id: true,
        name: true,
        slug: true,
        description: true,
        status: true,
        databaseType: true,
        folderId: true,
        folder: { select: { id: true, name: true, color: true } },
        tags: {
          select: {
            tag: { select: { id: true, name: true, color: true } },
          },
        },
        createdBy: true,
        dbName: true,
        createdAt: true,
        updatedAt: true,
        parentProjectId: true,
        branchName: true,
        branchSyncStatus: true,
      },
    });

    const creatorIds = Array.from(
      new Set(
        projects
          .map((project) => project.createdBy)
          .filter((value): value is string => Boolean(value)),
      ),
    );
    const creators =
      creatorIds.length > 0
        ? await this.prisma.user.findMany({
            where: { id: { in: creatorIds } },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          })
        : [];
    const creatorById = new Map(
      creators.map((creator) => {
        const fullName = [creator.firstName, creator.lastName]
          .filter(Boolean)
          .join(' ')
          .trim();
        const displayName = fullName || creator.email;
        return [creator.id, displayName] as const;
      }),
    );

    let dbSizeByName = new Map<string, number>();
    const dbNames = Array.from(new Set(projects.map((project) => project.dbName)));
    if (withSizes && dbNames.length > 0) {
      const startedAt = Date.now();
      try {
        dbSizeByName = await this.dbSizes.get(dbNames);
      } catch (err: any) {
        this.logger.warn(`Failed to resolve project DB sizes: ${err.message}`);
      }
      const tookMs = Date.now() - startedAt;
      if (tookMs >= 1000) this.logger.warn(`Project DB sizes: ${dbNames.length} database(s) measured in ${tookMs}ms`);
    }

    return projects.map(({ createdBy, dbName, ...project }) => {
      const { team, ...rest } = project as typeof project & { team?: { name: string } };
      return {
        ...rest,
        ...(withTeam ? { teamName: team?.name ?? null } : {}),
        createdBy,
        createdByName: createdBy ? creatorById.get(createdBy) ?? null : null,
        ...(withSizes ? { projectSizeBytes: dbSizeByName.get(dbName) ?? null } : {}),
      };
    });
  }

  async update(
    id: string,
    userId: string,
    data: { folderId?: string | null; tags?: string[]; name?: string; description?: string; maxRowsPerTable?: number; base?: ProjectUpdateBase },
    precondition: UpdatePrecondition = {},
  ) {
    const project = await this.prisma.project.findFirst({
      where: { id, status: { not: 'DELETED' } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const role = await this.assertTeamMember(project.teamId, userId);
    // Renaming and describing a project are project-administrator actions (#634), as far as
    // PROJECT_ADMIN_ACTIONS_ENFORCED reaches (off by default). Folders and tags stay with every member.
    if (data.name !== undefined || data.description !== undefined) {
      await requireProjectAdmin(this.prisma, this.logger, {
        teamId: project.teamId,
        userId,
        role,
        createdBy: project.createdBy,
        action: "Changing a project's name or description",
        actionId: 'rename',
      });
    }

    // Whole-record check for clients that sent the updatedAt they loaded (#590); none sent: unchanged behaviour.
    const guarded = !!(precondition.version || precondition.unmodifiedSince);
    if (guarded && isStaleVersion(project.updatedAt, precondition)) throw staleVersionError(project.updatedAt);

    // A stale form (another tab, another member) must not silently overwrite a newer save (#73). Only when the
    // client says what it loaded (`base`); without it the save goes through as before.
    if (data.base && typeof data.base === 'object') {
      const currentTags = 'tags' in data.base && data.tags !== undefined
        ? (await this.prisma.projectTagAssignment.findMany({ where: { projectId: id }, select: { tagId: true } })).map((t) => t.tagId)
        : [];
      const clashing = conflictingFields(
        data,
        data.base,
        {
          name: project.name,
          description: (project as any).description ?? null,
          folderId: (project as any).folderId ?? null,
          tags: currentTags,
        },
      );
      if (clashing.length > 0) {
        throw new ConflictException({
          code: 'PROJECT_EDIT_CONFLICT',
          fields: clashing,
          message: conflictMessage(clashing),
          details: { count: clashing.length, field: clashing.length === 1 ? clashing[0] : 'many', changed: clashing },
        });
      }
    }

    const updateData: any = {};
    if (data.maxRowsPerTable !== undefined) {
      // Same rule as PATCH /:id/max-rows: never accepted and then silently ignored (#627).
      await this.assertRowLimitAllowed(project.teamId, Number(data.maxRowsPerTable));
      updateData.maxRowsPerTable = Number(data.maxRowsPerTable);
    }
    if (data.folderId !== undefined) {
      // A folder and its tags belong to one team; a project may only use its own team's (SEC-1218-17).
      if (data.folderId !== null) {
        if (typeof data.folderId !== 'string') throw new BadRequestException('folderId must be an id or null');
        const folder = await this.prisma.projectFolder.findFirst({
          where: { id: data.folderId, teamId: project.teamId },
          select: { id: true },
        });
        if (!folder) throw new BadRequestException(coded('PROJECT_FOLDER_NOT_FOUND', 'Folder not found in this project\'s team'));
      }
      updateData.folderId = data.folderId;
    }
    if (data.tags !== undefined) {
      if (!Array.isArray(data.tags) || data.tags.some((t) => typeof t !== 'string')) {
        throw new BadRequestException('tags must be a list of tag ids');
      }
      const unique = [...new Set(data.tags)];
      const owned = unique.length
        ? await this.prisma.projectTag.count({ where: { id: { in: unique }, teamId: project.teamId } })
        : 0;
      if (owned !== unique.length) throw new BadRequestException(coded('PROJECT_TAG_OTHER_TEAM', 'A tag does not belong to this project\'s team'));
    }
    if (data.name !== undefined && data.name.trim()) {
      updateData.name = data.name.trim();
      // Slug follows the name so the UI never shows a stale identifier.
      // Storage buckets stay reachable: the MinIO prefix freezes to the
      // pre-rename slug (one-time) and never moves again. The Keycloak
      // realm is a stored auth identifier and intentionally keeps its
      // original value — renaming realms would invalidate end-user logins.
      if (updateData.name !== project.name) {
        const dupe = await this.prisma.project.findFirst({
          where: {
            name: { equals: updateData.name, mode: 'insensitive' },
            teamId: project.teamId,
            id: { not: project.id },
            status: { not: 'DELETED' },
          },
          select: { id: true },
        });
        if (dupe) {
          throw new BadRequestException(
            coded('PROJECT_NAME_TAKEN', 'A project with this name already exists in this team'),
          );
        }
        const nextSlug = await this.uniqueSlug(this.toSlug(updateData.name));
        if (nextSlug !== project.slug) {
          updateData.slug = nextSlug;
          if (!project.storagePrefix) {
            // Keep existing buckets reachable under the old slug, but guarantee
            // the prefix is unique so it can't collide with another project.
            updateData.storagePrefix = await this.uniqueStoragePrefix(project.slug, project.id);
          }
        }
      }
    }
    if (data.description !== undefined) updateData.description = data.description || null;

    // What was there before, so the log names only the fields that really changed (#27).
    const previousTagIds =
      data.tags !== undefined
        ? (await this.prisma.projectTagAssignment.findMany({ where: { projectId: id }, select: { tagId: true } }))
            .map((t) => t.tagId)
            .sort()
        : [];

    const [updatedProject] = await this.prisma.$transaction(async (tx) => {
      let p;
      if (guarded) {
        // The check above can lose a race: only write when the row still carries the version that was checked.
        const done = await tx.project.updateMany({ where: { id, updatedAt: project.updatedAt }, data: updateData });
        if (done.count === 0) {
          const now = await tx.project.findUnique({ where: { id }, select: { updatedAt: true } });
          throw staleVersionError(now?.updatedAt ?? project.updatedAt);
        }
        p = await tx.project.findUniqueOrThrow({ where: { id } });
      } else {
        p = await tx.project.update({ where: { id }, data: updateData });
      }

      if (data.tags !== undefined) {
        await tx.projectTagAssignment.deleteMany({ where: { projectId: id } });
        if (data.tags.length > 0) {
          await tx.projectTagAssignment.createMany({
            data: data.tags.map((tagId) => ({ projectId: id, tagId })),
          });
        }
      }

      return [p];
    });

    const changes: string[] = [];
    if (updateData.name !== undefined && updateData.name !== project.name) changes.push('name');
    if (updateData.description !== undefined && (updateData.description ?? null) !== ((project as any).description ?? null)) {
      changes.push('description');
    }
    if (updateData.folderId !== undefined && (updateData.folderId ?? null) !== ((project as any).folderId ?? null)) {
      changes.push('folder');
    }
    if (data.tags !== undefined && [...data.tags].sort().join(',') !== previousTagIds.join(',')) changes.push('tags');
    if (changes.length > 0) {
      await this.activity.append(id, {
        userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: 'Project updated',
        detail: `Changed: ${changes.join(', ')}`,
        metadata: { fields: changes },
      });

      // Realtime: tell the whole team about renames / folder moves / tag
      // changes. Internal-edit-only fields can be filtered on the subscriber
      // side if we ever want to throttle.
      const memberIds = await this.teamMemberUserIds(project.teamId);
      const actorName = await this.resolveActorName(userId);
      await this.realtime.publish({
        entityType: 'project',
        action: 'updated',
        entityId: id,
        actorUserId: userId,
        teamId: project.teamId,
        userIds: memberIds,
        payload: {
          name: updatedProject.name,
          changes,
          actorName,
        },
      });
    }

    return this.prisma.project.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        status: true,
        folderId: true,
        folder: { select: { id: true, name: true, color: true } },
        tags: { select: { tag: { select: { id: true, name: true, color: true } } } },
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async rotateDatabasePassword(
    projectId: string,
    userId: string,
    nextPassword?: string,
  ) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      include: { infrastructure: DEDICATED_ADMIN_SELECT },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    await this.assertTeamPermission(project.teamId, userId, 'canResetDbPassword');

    // The rule is for a password someone chose; a generated one (32 random base64url characters)
    // often has no special character, and refusing it made rotation fail at random.
    const chosen = nextPassword?.trim();
    if (chosen) this.assertStrongDbPassword(chosen);
    const password = chosen || randomBytes(24).toString('base64url');

    // The role lives on the project's own server: the shared cluster, or its dedicated instance.
    const pool = this.projectAdminPool(project);
    const client = await pool.connect();
    const sanitizedUser = project.dbUser.replace(/[^a-z0-9_]/g, '');

    try {
      await client.query(
        `ALTER USER "${sanitizedUser}" WITH PASSWORD '${password.replace(/'/g, "''")}'`,
      );

      try {
        await this.prisma.project.update({
          where: { id: project.id },
          data: { dbPassword: password },
        });
      } catch (err) {
        // The role must keep the password the platform has stored, or nothing could connect to the project any more.
        await client
          .query(`ALTER USER "${sanitizedUser}" WITH PASSWORD '${project.dbPassword.replace(/'/g, "''")}'`)
          .catch((e: any) => this.logger.error(`Database password of ${project.id} was changed but not stored, and could not be put back: ${e?.code ?? 'no code'}`));
        throw err;
      }

      await this.activity.append(project.id, {
        userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: 'Database password rotated',
      });
    } catch (err: any) {
      throw new InternalServerErrorException(
        coded('DB_PASSWORD_ROTATE_FAILED', `Failed to rotate database password: ${err.message}`, { reason: err.message }),
      );
    } finally {
      client.release();
      await pool.end();
    }

    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );

    return { password };
  }

  /* ───────────── Read-only companion role & pooler limit ───────────── */

  /**
   * Load a project for a database-credential operation: it must exist and the
   * caller needs the team's "reset database password" permission (owners always
   * have it) — the same gate as rotating the owner password.
   */
  private async loadProjectForDbCredentials(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      include: { infrastructure: { select: { pgAdminUser: true, pgAdminPassword: true } } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    await this.assertTeamPermission(project.teamId, userId, 'canResetDbPassword');
    return project;
  }

  /**
   * Create the read-only companion role for an existing project, or repair it
   * (new password, grants refreshed) when it already exists.
   */
  async createReadonlyRole(projectId: string, userId: string) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    const target = this.provisioning.resolveAdminTarget(project);
    const readonlyRole = project.dbReadonlyUser || readonlyRoleNameFor(project.dbUser);
    // A repair keeps the credential clients already hold; only a first creation
    // (or a role whose password was lost) mints a new one. Rotation is explicit.
    const password =
      (project.dbReadonlyUser && project.dbReadonlyPassword) ||
      randomBytes(24).toString('base64url');

    let warnings: string[];
    try {
      ({ warnings } = await this.readonlyRole.provision({
        ...target,
        dbName: project.dbName,
        ownerUser: project.dbUser,
        readonlyRole,
        rolePassword: password,
      }));
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      throw new InternalServerErrorException(coded('READ_ONLY_ROLE_CREATE_FAILED', `Failed to create read-only role: ${err.message}`, { reason: err.message }));
    }

    await this.prisma.project.update({
      where: { id: project.id },
      data: { dbReadonlyUser: readonlyRole, dbReadonlyPassword: password },
    });
    await this.activity.append(project.id, {
      userId,
      kind: ProjectActivityKind.PROJECT_UPDATED,
      title: project.dbReadonlyUser
        ? 'Read-only database role repaired'
        : 'Read-only database role created',
    });
    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
    return { user: readonlyRole, password, warnings };
  }

  async rotateReadonlyPassword(projectId: string, userId: string, nextPassword?: string) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    if (!project.dbReadonlyUser) {
      throw new BadRequestException(coded('READ_ONLY_ROLE_NOT_CREATED', 'This project has no read-only role yet'));
    }
    // The rule is for a password someone chose; a generated one (32 random base64url characters)
    // often has no special character, and refusing it made rotation fail at random.
    const chosen = nextPassword?.trim();
    if (chosen) this.assertStrongDbPassword(chosen);
    const password = chosen || randomBytes(24).toString('base64url');
    const target = this.provisioning.resolveAdminTarget(project);
    try {
      await this.readonlyRole.setPassword({
        ...target,
        readonlyRole: project.dbReadonlyUser,
        rolePassword: password,
      });
    } catch (err: any) {
      throw new InternalServerErrorException(
        coded('READ_ONLY_PASSWORD_ROTATE_FAILED', `Failed to rotate read-only password: ${err.message}`, { reason: err.message }),
      );
    }
    await this.prisma.project.update({
      where: { id: project.id },
      data: { dbReadonlyPassword: password },
    });
    await this.activity.append(project.id, {
      userId,
      kind: ProjectActivityKind.PROJECT_UPDATED,
      title: 'Read-only database password rotated',
    });
    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
    return { password };
  }

  async dropReadonlyRole(projectId: string, userId: string) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    if (!project.dbReadonlyUser) {
      throw new BadRequestException(coded('READ_ONLY_ROLE_NOT_FOUND', 'This project has no read-only role'));
    }
    const target = this.provisioning.resolveAdminTarget(project);
    const { warnings } = await this.readonlyRole.drop({
      ...target,
      readonlyRole: project.dbReadonlyUser,
      dbName: project.dbName,
    });
    await this.prisma.project.update({
      where: { id: project.id },
      data: { dbReadonlyUser: null, dbReadonlyPassword: null },
    });
    await this.activity.append(project.id, {
      userId,
      kind: ProjectActivityKind.PROJECT_UPDATED,
      title: 'Read-only database role removed',
    });
    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
    return { message: 'Read-only role removed', warnings };
  }

  /* ─────────────────────────── Extra database roles ─────────────────────── */

  /**
   * The project's extra roles. Passwords are never in this answer: they are returned once when a
   * role is created or rotated, and afterwards only by the dashboard's credentials reveal.
   */
  async listExtraRoles(projectId: string, userId: string) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    const rows = await this.prisma.projectExtraRole.findMany({
      // The functions database role (kind `function`) is managed by the Functions settings, not listed here.
      where: { projectId: project.id, kind: { not: 'function' } },
      select: SELECT_XR,
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.extraRoleView(r));
  }

  /**
   * `memberOf` stays the stored string; `memberships` is the same as a list, `settings` the limits in ms.
   * `password` is null unless `password` is passed (the one answer of a create).
   */
  private extraRoleView<T extends { memberOf: string; settings?: unknown; kind?: string }>(row: T, password?: string) {
    const group = row.kind === 'group';
    const { password: _stored, ...rest } = row as T & { password?: unknown };
    return {
      ...rest,
      kind: group ? 'group' : 'login',
      // A group cannot log in: no password to show.
      password: group ? null : (password ?? null),
      memberships: memberOfFromColumn(row.memberOf),
      settings: (row.settings ?? {}) as ExtraRoleSettings,
    };
  }

  /** Audit entry for an extra role change: who (userId), the role's real name, the action. Never a password. */
  private async auditExtraRole(
    projectId: string,
    userId: string,
    action: ExtraRoleAuditAction,
    row: { label: string; roleName: string; kind?: string | null },
    title: string,
  ): Promise<void> {
    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.PROJECT_UPDATED,
      title: `${title}: ${row.label} (${row.roleName})`,
      metadata: { event: `db_role.${action}`, roleName: row.roleName, roleKind: row.kind === 'group' ? 'group' : 'login' },
    });
  }

  /** The role prefix and whether it can still change (no role uses it yet). */
  async getRolePrefix(projectId: string, userId: string) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    return { prefix: project.rolePrefix ?? null, locked: await this.rolePrefixLocked(project) };
  }

  private async rolePrefixLocked(project: { id: string; rolePrefix?: string | null }): Promise<boolean> {
    if (!project.rolePrefix) return false;
    const rows = await this.prisma.projectExtraRole.findMany({ where: { projectId: project.id }, select: { roleName: true } });
    return rows.some((r) => usesPrefix(project.rolePrefix, r.roleName));
  }

  /**
   * Choose the project's role prefix. Refused: an invalid or reserved value (400), a prefix another
   * project holds or that a cluster role this project does not manage already uses (409), and any
   * change once a role carries the current prefix (409).
   */
  async setRolePrefix(projectId: string, userId: string, input: unknown) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    const prefix = assertRolePrefix(typeof input === 'string' ? input.trim() : input);
    if (project.rolePrefix === prefix) return { prefix, locked: await this.rolePrefixLocked(project) };
    if (await this.rolePrefixLocked(project)) {
      throw new ConflictException(coded('DB_ROLE_PREFIX_LOCKED', `The role prefix "${project.rolePrefix}" is in use by a role and can no longer change`, { prefix: project.rolePrefix }));
    }
    const taken = await this.prisma.project.findFirst({
      where: { rolePrefix: { equals: prefix, mode: 'insensitive' }, NOT: { id: project.id } },
      select: { id: true },
    });
    if (taken) throw new ConflictException(coded('DB_ROLE_PREFIX_TAKEN', `The role prefix "${prefix}" is taken`, { prefix }));
    const own = await this.prisma.projectExtraRole.findMany({ where: { projectId: project.id }, select: { roleName: true } });
    const target = this.provisioning.resolveAdminTarget(project);
    const foreign = foreignPrefixRoles(
      await this.extraRole.rolesMatchingPrefix(target, prefix),
      own.map((r) => r.roleName),
    );
    if (foreign.length) {
      throw new ConflictException(coded('DB_ROLE_PREFIX_TAKEN_BY_ROLES', `The role prefix "${prefix}" is taken: database roles with that name already exist`, { prefix }));
    }
    try {
      await this.prisma.project.update({ where: { id: project.id }, data: { rolePrefix: prefix } });
    } catch (err: any) {
      if (err?.code === 'P2002') throw new ConflictException(coded('DB_ROLE_PREFIX_TAKEN', `The role prefix "${prefix}" is taken`, { prefix }));
      throw err;
    }
    await this.activity.append(project.id, {
      userId,
      kind: ProjectActivityKind.PROJECT_UPDATED,
      title: `Database role prefix set: ${prefix}`,
      metadata: { event: 'db_role.prefix_set', prefix, previous: project.rolePrefix ?? null },
    });
    return { prefix, locked: false };
  }

  /**
   * Memberships a role may hold. A generated (`kb_xr_`) role keeps the original rule: the built-in
   * roles and the project's own groups. A named (`<prefix>_…`) role may only join the project's
   * own group roles: never anon, authenticated, service_role, the owner or another project's role.
   */
  private async allowedMemberships(
    project: { id: string; rolePrefix?: string | null },
    roleName: string,
    input: unknown,
  ): Promise<string[]> {
    const groups = (await this.projectGroupRoles(project.id)).filter((g) => g !== roleName);
    const members = parseMemberOf(input, groups);
    if (usesPrefix(project.rolePrefix, roleName)) {
      const builtIn = members.filter((m) => isBuiltInMember(m));
      if (builtIn.length) {
        throw new BadRequestException(
          coded('DB_ROLE_MEMBER_OF_BUILT_IN', `A named role can only be a member of this project's group roles, not ${builtIn.join(', ')}`, { roles: builtIn.join(', ') }),
        );
      }
    }
    return members;
  }

  /** Change the memberships or limits of an extra role; the role is re-provisioned with them. */
  async updateExtraRole(
    projectId: string,
    userId: string,
    roleId: string,
    input: { memberOf?: unknown; settings?: unknown },
  ) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    const row = await this.prisma.projectExtraRole.findFirst({ where: { id: roleId, projectId: project.id, kind: { not: 'function' } } });
    if (!row) throw new NotFoundException(coded('DB_ROLE_NOT_FOUND', 'Extra role not found'));
    if (row.kind === 'group') {
      throw new BadRequestException(coded('DB_ROLE_GROUP_NO_LIMITS', 'A group role has no memberships or limits to change; add login roles to it instead'));
    }
    const members =
      input.memberOf === undefined
        ? memberOfFromColumn(row.memberOf)
        : await this.allowedMemberships(project, row.roleName, input.memberOf);
    const settings =
      input.settings === undefined
        ? parseRoleSettings(row.settings ?? {})
        : { ...parseRoleSettings(row.settings ?? {}), ...parseRoleSettings(input.settings) };
    // A null value in the request removes that limit.
    if (input.settings && typeof input.settings === 'object') {
      for (const [k, v] of Object.entries(input.settings as Record<string, unknown>)) {
        if (v === null) {
          const key = (Object.keys(parseRoleSettings({ [k]: 0 }))[0] ?? k) as keyof ExtraRoleSettings;
          delete settings[key];
        }
      }
    }
    const target = this.provisioning.resolveAdminTarget(project);
    try {
      await this.extraRole.provision({
        ...target,
        dbName: project.dbName,
        roleName: row.roleName,
        rolePassword: row.password,
        memberOf: members,
        settings,
      });
      // A session that already did SET ROLE keeps that role until it ends, through the pooler too.
      const removed = memberOfFromColumn(row.memberOf).filter((m) => isBuiltInMember(m) && !members.includes(m));
      if (removed.length) await this.extraRole.endSessions({ ...target, roleName: row.roleName, keepLogin: true });
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      throw new InternalServerErrorException(coded('DB_ROLE_UPDATE_FAILED', `Failed to update extra role: ${err.message}`, { reason: err.message }));
    }
    const updated = await this.prisma.projectExtraRole.update({
      where: { id: roleId },
      data: { memberOf: memberOfColumn(members), settings: settings as any },
      select: SELECT_XR,
    });
    await this.auditExtraRole(project.id, userId, 'updated', row, 'Extra database role updated');
    return this.extraRoleView(updated);
  }

  /** The project's group role names, which login roles may join. */
  private async projectGroupRoles(projectId: string): Promise<string[]> {
    const rows = await this.prisma.projectExtraRole.findMany({
      where: { projectId, kind: 'group' },
      select: { roleName: true },
    });
    return rows.map((r) => r.roleName);
  }

  /**
   * The role's name: `<prefix>_<name>` when `name` is given (the project must have a prefix, and
   * the name must be free in the cluster), otherwise the generated `kb_xr_` / `kb_xg_` name.
   */
  private async extraRoleName(
    project: { id: string; rolePrefix?: string | null },
    kind: 'login' | 'group',
    nameInput: unknown,
  ): Promise<{ roleName: string; named: boolean }> {
    if (nameInput === undefined || nameInput === null || nameInput === '') {
      // Prefix + 10 random hex chars — unique across the shared cluster.
      return { roleName: (kind === 'group' ? 'kb_xg_' : 'kb_xr_') + randomBytes(5).toString('hex'), named: false };
    }
    if (!project.rolePrefix) {
      throw new BadRequestException(
        coded('DB_ROLE_PREFIX_REQUIRED', 'Set a role prefix first (PUT /api/projects/:id/db-role-prefix), then name the role'),
      );
    }
    const roleName = prefixedRoleName(project.rolePrefix, typeof nameInput === 'string' ? nameInput.trim() : nameInput);
    const dup = await this.prisma.projectExtraRole.findFirst({ where: { roleName }, select: { id: true } });
    if (dup) throw new ConflictException(coded('DB_ROLE_EXISTS', `A database role named "${roleName}" already exists; choose another name`, { name: roleName }));
    return { roleName, named: true };
  }

  async createExtraRole(
    projectId: string,
    userId: string,
    label: string,
    memberOfInput: unknown,
    settingsInput?: unknown,
    kindInput?: unknown,
    nameInput?: unknown,
  ) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    const kind = kindInput === undefined || kindInput === null || kindInput === '' ? 'login' : String(kindInput);
    if (kind !== 'login' && kind !== 'group') throw new BadRequestException('kind must be "login" or "group"');
    const trimmedLabel = label?.trim();
    if (!trimmedLabel || trimmedLabel.length > 80) {
      throw new BadRequestException(coded('DB_ROLE_LABEL_LENGTH', 'Label must be 1–80 characters'));
    }
    const existing = await this.prisma.projectExtraRole.count({ where: { projectId: project.id, kind } });
    if (existing >= MAX_EXTRA_ROLES_PER_KIND) {
      throw new BadRequestException(coded('DB_ROLE_LIMIT', `Maximum of ${MAX_EXTRA_ROLES_PER_KIND} extra database ${kind} roles per project`, { max: MAX_EXTRA_ROLES_PER_KIND, kind }));
    }
    const { roleName, named } = await this.extraRoleName(project, kind, nameInput);
    const target = this.provisioning.resolveAdminTarget(project);

    if (kind === 'group') {
      // A group has no password, no limits and no memberships of its own: it only owns and receives.
      if (parseMemberOf(memberOfInput, []).length) throw new BadRequestException('A group role is a member of nothing');
      if (Object.keys(parseRoleSettings(settingsInput)).length) {
        throw new BadRequestException('A group role cannot log in, so it has no run-time limits');
      }
      try {
        await this.extraRole.provisionGroup({ ...target, roleName, ownerRole: project.dbUser, mustNotExist: named });
      } catch (err: any) {
        if (err instanceof BadRequestException || err instanceof ConflictException) throw err;
        throw new InternalServerErrorException(coded('DB_ROLE_GROUP_CREATE_FAILED', `Failed to create group role: ${err.message}`, { reason: err.message }));
      }
      const row = await this.prisma.projectExtraRole.create({
        data: { projectId: project.id, label: trimmedLabel, roleName, password: '', memberOf: 'none', kind: 'group' },
        select: SELECT_XR,
      });
      await this.auditExtraRole(project.id, userId, 'created', row, 'Database group role created');
      return this.extraRoleView(row);
    }

    const members = await this.allowedMemberships(project, roleName, memberOfInput);
    const settings = parseRoleSettings(settingsInput);
    const password = randomBytes(24).toString('base64url');

    try {
      await this.extraRole.provision({
        ...target,
        dbName: project.dbName,
        roleName,
        rolePassword: password,
        memberOf: members,
        settings,
        mustNotExist: named,
      });
    } catch (err: any) {
      if (err instanceof BadRequestException || err instanceof ConflictException) throw err;
      throw new InternalServerErrorException(coded('DB_ROLE_CREATE_FAILED', `Failed to create extra role: ${err.message}`, { reason: err.message }));
    }

    const row = await this.prisma.projectExtraRole.create({
      data: { projectId: project.id, label: trimmedLabel, roleName, password, memberOf: memberOfColumn(members), settings: settings as any, kind: 'login' },
      select: SELECT_XR,
    });
    await this.auditExtraRole(project.id, userId, 'created', row, 'Extra database role created');
    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
    // The only answer that carries the password; store it now.
    return this.extraRoleView(row, password);
  }

  async rotateExtraRolePassword(
    projectId: string,
    userId: string,
    roleId: string,
    nextPassword?: string,
  ) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    const row = await this.prisma.projectExtraRole.findFirst({
      where: { id: roleId, projectId: project.id, kind: { not: 'function' } },
    });
    if (!row) throw new NotFoundException(coded('DB_ROLE_NOT_FOUND', 'Extra role not found'));
    if (row.kind === 'group') throw new BadRequestException(coded('DB_ROLE_GROUP_NO_PASSWORD', 'A group role cannot log in, so it has no password'));

    // The rule is for a password someone chose; a generated one (32 random base64url characters)
    // often has no special character, and refusing it made rotation fail at random.
    const chosen = nextPassword?.trim();
    if (chosen) this.assertStrongDbPassword(chosen);
    const password = chosen || randomBytes(24).toString('base64url');
    const target = this.provisioning.resolveAdminTarget(project);
    try {
      await this.extraRole.setPassword({ ...target, roleName: row.roleName, rolePassword: password });
    } catch (err: any) {
      throw new InternalServerErrorException(coded('DB_ROLE_PASSWORD_ROTATE_FAILED', `Failed to rotate extra role password: ${err.message}`, { reason: err.message }));
    }
    await this.prisma.projectExtraRole.update({
      where: { id: roleId },
      data: { password },
    });
    await this.auditExtraRole(project.id, userId, 'password_rotated', row, 'Extra database role password rotated');
    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
    return { password };
  }

  async dropExtraRole(projectId: string, userId: string, roleId: string) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    const row = await this.prisma.projectExtraRole.findFirst({
      where: { id: roleId, projectId: project.id, kind: { not: 'function' } },
    });
    if (!row) throw new NotFoundException(coded('DB_ROLE_NOT_FOUND', 'Extra role not found'));

    const target = this.provisioning.resolveAdminTarget(project);
    const group = row.kind === 'group';
    const { warnings } = await this.extraRole.drop({
      ...target,
      roleName: row.roleName,
      dbName: project.dbName,
      reassignTo: project.dbUser,
    });
    await this.prisma.projectExtraRole.delete({ where: { id: roleId } });
    if (group) {
      // DROP ROLE already removed the memberships in Postgres; keep the stored lists in step.
      const members = await this.prisma.projectExtraRole.findMany({ where: { projectId: project.id, kind: 'login' } });
      for (const m of members) {
        const list = memberOfFromColumn(m.memberOf);
        if (list.includes(row.roleName)) {
          await this.prisma.projectExtraRole.update({
            where: { id: m.id },
            data: { memberOf: memberOfColumn(list.filter((n) => n !== row.roleName)) },
          });
        }
      }
    }
    await this.auditExtraRole(project.id, userId, 'dropped', row, 'Extra database role removed');
    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
    return { message: 'Extra role removed', warnings };
  }

  /**
   * Project teardown: drop every extra role of the project before its database goes, login roles
   * first, each with what it owns handed to the project owner. Never throws; failures are logged.
   */
  private async dropExtraRolesQuietly(project: { id: string; dbName: string; dbUser: string }): Promise<void> {
    let rows: Array<{ roleName: string; kind: string }>;
    try {
      rows = await this.prisma.projectExtraRole.findMany({ where: { projectId: project.id }, select: { roleName: true, kind: true } });
    } catch (err: any) {
      this.logger.warn(`Extra roles of project ${project.id} could not be listed for cleanup: ${err?.message || err}`);
      return;
    }
    rows.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'group' ? 1 : -1));
    const target = this.sharedAdminTarget();
    for (const r of rows) {
      try {
        const { warnings } = await this.extraRole.drop({ ...target, roleName: r.roleName, dbName: project.dbName, reassignTo: project.dbUser });
        for (const w of warnings) this.logger.warn(`Extra role "${r.roleName}" cleanup: ${w}`);
      } catch (err: any) {
        this.logger.warn(`Extra role "${r.roleName}" cleanup failed: ${err?.message || err}`);
      }
    }
  }

  /**
   * One-off, idempotent: REVOKE CONNECT … FROM PUBLIC on every live project database on the shared
   * cluster (new databases get it at creation). Not run automatically; an operator calls it.
   * Answers the databases that were open to PUBLIC before the call.
   */
  async revokePublicConnectOnProjectDatabases(): Promise<{ checked: number; wereOpen: string[]; failed: string[] }> {
    const projects = await this.prisma.project.findMany({
      where: { status: { not: 'DELETED' } },
      select: { dbName: true, dbHost: true, dbPort: true, infrastructure: { select: { pgAdminUser: true, pgAdminPassword: true } } },
    });
    const wereOpen: string[] = [];
    const failed: string[] = [];
    for (const p of projects) {
      try {
        if (await this.extraRole.revokePublicConnect(this.provisioning.resolveAdminTarget(p), p.dbName)) wereOpen.push(p.dbName);
      } catch {
        failed.push(p.dbName);
      }
    }
    return { checked: projects.length, wereOpen, failed };
  }

  /**
   * Per-database pooler cap. Null returns the project to its plan's value (or
   * the platform default); a number may not exceed what the plan allows.
   */
  async setMaxDbConnections(projectId: string, userId: string, value: number | null) {
    const project = await this.loadProjectForDbCredentials(projectId, userId);
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId: project.teamId },
      select: { plan: { select: { maxDbConnections: true } } },
    });
    const planMax = sub?.plan?.maxDbConnections ?? null;
    const planCeiling = this.pgbouncer.planCeiling(planMax);
    if (value !== null) {
      if (!Number.isInteger(value) || value < 1) {
        throw new BadRequestException(
          coded('CONNECTION_LIMIT_INVALID', 'Connection limit must be a whole number of at least 1, or null for the plan default'),
        );
      }
      if (value > planCeiling) {
        throw new ForbiddenException(
          coded('PLAN_CONNECTION_LIMIT', `Your current plan allows up to ${planCeiling} pooled connections per database. ` +
            'Upgrade your plan to raise this limit.', { max: planCeiling }),
        );
      }
    }
    await this.prisma.project.update({
      where: { id: project.id },
      data: { maxDbConnections: value },
    });
    const { effective, source } = this.pgbouncer.describeDbConnectionLimit({
      maxDbConnections: value,
      planMaxDbConnections: planMax,
    });
    await this.activity.append(project.id, {
      userId,
      kind: ProjectActivityKind.PROJECT_UPDATED,
      title:
        value === null
          ? 'Pooler connection limit reset to plan default'
          : `Pooler connection limit set to ${value}`,
    });
    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
    return { maxDbConnections: value, planCeiling, effective, source };
  }

  /**
   * Raw DB + Keycloak fields for the import worker (internal host/port as stored — not PgBouncer external).
   */
  async getProjectForSupabaseImport(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    await this.assertTeamMember(project.teamId, userId);
    return {
      id: project.id,
      name: project.name,
      slug: project.slug,
      teamId: project.teamId,
      dbHost: project.dbHost,
      dbPort: project.dbPort,
      dbUser: project.dbUser,
      dbPassword: project.dbPassword,
      dbName: project.dbName,
      keycloakRealm: project.keycloakRealm,
      // A ZIP restore re-applies these after replaying the dump (#318).
      dataApiEnabled: project.dataApiEnabled,
      autoGrantNewTables: project.autoGrantNewTables,
      rlsOnNewTables: project.rlsOnNewTables,
    };
  }

  /** Repoint a project at a freshly-provisioned Keycloak realm (auth repair). */
  async updateKeycloakRealm(projectId: string, realmName: string): Promise<void> {
    await this.prisma.project.update({
      where: { id: projectId },
      data: { keycloakRealm: realmName },
    });
  }

  async findOne(id: string, userId?: string) {
    const project = await this.prisma.project.findFirst({
      where: { id, status: { not: 'DELETED' } },
      include: {
        folder: { select: { id: true, name: true, color: true } },
        tags: { select: { tag: { select: { id: true, name: true, color: true } } } },
        parent: { select: { id: true, name: true, slug: true } },
      },
    });

    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    // Whether this caller may deactivate or delete the project (the dashboard disables the
    // buttons otherwise). Same rule the server enforces in sleep() and remove().
    let canManage = true;
    let canAdminister = true;
    if (userId) {
      const role = await this.assertTeamMember(project.teamId, userId);
      canManage =
        role === 'OWNER' ||
        project.createdBy === userId ||
        (await grantedByRole(this.prisma, project.teamId, role, 'canDeleteProjects'));
      // Renaming, describing and exporting have their own switch and also admit ADMIN, so the
      // dashboard cannot read them from `canManage` (#634, #635).
      canAdminister =
        projectAdminMode() !== 'enforce' ||
        (await isProjectAdmin(this.prisma, { teamId: project.teamId, userId, role, createdBy: project.createdBy }));
    }

    // No stored credential leaves the general read (#14): the database passwords, the service
    // key and the integration tokens. The dashboard reveals the connection credentials on
    // demand through POST /projects/:id/secrets/reveal.
    const { folder, tags, parent, provisioningState: _state, provisioningError: _error, ...rest } = project;
    const safe = stripProjectSecrets(rest);
    // A project being set up has placeholder keys: none of them leaves the API, and the
    // setup's progress comes with the read instead (#331).
    const settingUp = isSetupStatus(project.status);
    if (settingUp) (safe as any).anonKey = null;

    const externalHost = this.config.get<string>('pgbouncer.externalHost') || project.dbHost;
    const externalPort = this.config.get<number>('pgbouncer.externalPort') || project.dbPort;

    // The Overview "Last import" card: the newest finished import of any kind
    // (Supabase, ZIP, Data > Import Data).
    const lastImport = await this.prisma.projectActivityLog.findFirst({
      where: {
        projectId: id,
        OR: [
          { kind: { in: ['supabase_import.completed', 'project.zip_imported'] } },
          { title: { startsWith: 'Data import:' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });

    // The Overview "Last migration" card: the newest of an import and a migration file applied
    // from the connected repository, so the card leads to the migration history.
    const lastRepoMigration = await this.prisma.projectRepoMigration.findFirst({
      where: { projectId: id },
      orderBy: { appliedAt: 'desc' },
      select: { appliedAt: true },
    });
    const migrationTimes = [lastImport?.createdAt, lastRepoMigration?.appliedAt].filter((d): d is Date => !!d);
    const lastMigrationAt = migrationTimes.length ? new Date(Math.max(...migrationTimes.map((d) => d.getTime()))) : null;

    return {
      ...safe,
      lastImportAt: lastImport?.createdAt ?? null,
      lastMigrationAt,
      canManage,
      canAdminister,
      provisioning: settingUp ? publicProvisioning(project) : null,
      // Set while the project's app still connects to the pooler without TLS (dashboard notice).
      dbTlsNoticeAt: project.dbTlsNoticeAt ?? null,
      folder,
      tags,
      previewBranch: previewBranchOf({ ...safe, parent }),
      dbHost: externalHost,
      dbPort: externalPort,
      github: project.githubOwner && project.githubRepo
        ? { connected: true, owner: project.githubOwner, repo: project.githubRepo, branch: project.githubBranch || 'main', repoUrl: `https://github.com/${project.githubOwner}/${project.githubRepo}` }
        : { connected: false },
      vercel: project.vercelProjectId
        ? { connected: true, projectId: project.vercelProjectId }
        : { connected: false },
    };
  }

  async moveToTeam(projectId: string, targetTeamId: string, userId: string) {
    if (typeof targetTeamId !== 'string' || !targetTeamId) throw new BadRequestException('teamId is required');
    // Load project and verify caller is a member of source team
    const project = await this.findOne(projectId, userId);

    // The source organization's OWNER may move; so may a role whose stored
    // canMoveProjects flag says so (the role-permissions page has shown it).
    const sourceMembership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!sourceMembership) {
      throw new ForbiddenException(coded('NOT_YOUR_TEAM', 'You are not a member of this team'));
    }
    if (
      sourceMembership.role !== 'OWNER' &&
      !(await grantedByRole(this.prisma, project.teamId, sourceMembership.role, 'canMoveProjects'))
    ) {
      throw new ForbiddenException(coded('PROJECT_MOVE_SOURCE_OWNER_ONLY', 'Only the source team owner can move projects'));
    }

    // Caller must be a member of the target team
    const targetMembership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: targetTeamId, userId } },
    });
    if (!targetMembership) {
      throw new ForbiddenException(coded('PROJECT_MOVE_TARGET_NOT_MEMBER', 'You are not a member of the target team'));
    }

    if (project.teamId === targetTeamId) {
      throw new ForbiddenException(coded('PROJECT_ALREADY_IN_TEAM', 'Project is already in this team'));
    }

    // A project that holds a plan slot takes one in the target organization, so
    // the target's plan limit applies exactly as it does on create (#298). A
    // deactivated project holds no slot; its reactivation is checked then.
    const { status, parentProjectId } = project as { status?: string; parentProjectId?: string | null };
    const held = isProjectHeld(project as { status: string; deactivatedAt?: Date | null });
    if (status !== 'DEACTIVATED' && status !== 'DELETED' && !held && !parentProjectId) {
      try {
        await this.quota.assertCanCreateProject(targetTeamId);
      } catch (err) {
        if (err instanceof QuotaExceededException) {
          throw new QuotaExceededException(
            coded('PROJECT_MOVE_PLAN_LIMIT', `Moving "${project.name}" would exceed the target organization's project limit. ` +
              `Upgrade that organization's plan, or delete or deactivate one of its projects first.`, { project: project.name }),
            'projects',
          );
        }
        throw err;
      }
    }

    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        teamId: targetTeamId,
        // Clear folder assignment since folders are team-specific
        folderId: null,
      },
    });

    this.logger.log(
      `Project "${project.name}" moved from team ${project.teamId} to team ${targetTeamId} by user ${userId}`,
    );

    await this.activity.append(projectId, {
      userId,
      kind: ProjectActivityKind.PROJECT_MOVED_TEAM,
      title: 'Project moved to another team',
      detail: `From team ${project.teamId} to ${targetTeamId}`,
      metadata: { fromTeamId: project.teamId, toTeamId: targetTeamId },
    });

    // Both organizations' cached usage follows the move.
    for (const teamId of [project.teamId, targetTeamId]) {
      this.usageService.recalculateTeamUsage(teamId).catch(() => undefined);
    }

    return { message: 'Project moved successfully' };
  }

  /** Per-plan ceiling for the Data grid's per-table row limit. */
  private static readonly ROW_LIMIT_CEILINGS: Record<string, number> = {
    free: 1000,
    pro: 10000,
    business: 100000,
    enterprise: 100000,
  };

  /** Only grandfathered/legacy organizations can change this; Free always sleeps and paid never does. */
  async setAutoSleep(projectId: string, userId: string, enabled: boolean) {
    const project = await this.findOne(projectId, userId);
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId: project.teamId },
      include: { plan: true },
    });
    if (!isGrandfatheredPlan(sub?.plan as any)) {
      throw new ForbiddenException(coded('SETTING_NOT_AVAILABLE', 'This setting is not available for this project.'));
    }
    await this.prisma.project.update({ where: { id: projectId }, data: { autoSleep: enabled } });
    return { autoSleep: enabled };
  }

  /**
   * Checks a per-table row limit against the allowed sizes and the team's plan ceiling; throws a
   * 400 for an unknown size and a 403 naming the plan limit for one above the ceiling (#627).
   */
  private async assertRowLimitAllowed(teamId: string, value: number): Promise<number> {
    const ALLOWED = [1000, 10000, 100000];
    if (!ALLOWED.includes(value)) {
      throw new BadRequestException(coded('PAGE_SIZE_INVALID', 'Page size must be 1,000, 10,000, or 100,000 rows'));
    }
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      include: { plan: true },
    });
    const planFeatures = (sub?.plan?.features ?? null) as Record<string, unknown> | null;
    const planName =
      planFeatures && planFeatures.enterprise === true ? 'enterprise' : (sub?.plan?.name || 'free').toLowerCase();
    const ceiling = ProjectsService.ROW_LIMIT_CEILINGS[planName] ?? 1000;
    if (value > ceiling) {
      const label = planName.charAt(0).toUpperCase() + planName.slice(1);
      throw new ForbiddenException(
        coded('PLAN_PAGE_SIZE_LIMIT', `${value.toLocaleString('en-US')} rows per page is above the ${label} plan limit of ` +
          `${ceiling.toLocaleString('en-US')} rows per page. Upgrade your plan to raise this limit.`, { rows: value, plan: label, max: ceiling }),
      );
    }
    return ceiling;
  }

  async setMaxRowsPerTable(projectId: string, userId: string, value: number) {
    const project = await this.findOne(projectId, userId);
    const ceiling = await this.assertRowLimitAllowed(project.teamId, value);
    await this.prisma.project.update({
      where: { id: projectId },
      data: { maxRowsPerTable: value },
    });
    return { maxRowsPerTable: value, planCeiling: ceiling };
  }

  /**
   * The compute sizes the New project dialog may offer a team. Mirrors the rule
   * `create()` enforces: a dedicated size needs a plan that includes a dedicated
   * database and a region with room (today: the host's DEDICATED_DB_ENABLED).
   */
  async computeOptions(teamId: string, userId: string): Promise<ComputeOptions> {
    await this.assertTeamMember(teamId, userId);
    const plan = await this.quota.getTeamPlan(teamId);
    const placement = await this.infra.dedicatedPlacement(teamId);
    return computeOptionsFor({
      planDedicated: plan?.dedicatedDb === true,
      planDisplayName: plan?.displayName ?? 'Free',
      regionHasCapacity: placement.regionHasCapacity,
      fullTiers: placement.full,
    });
  }

  /**
   * What the project gets: region, compute, and how much of the plan's database and file
   * storage limits is used. Any member of the organization may read it. The database size
   * is re-measured when the stored figure is older than an hour, so the card is not
   * hours behind a freshly imported database.
   */
  async resources(projectId: string, userId: string): Promise<ProjectResources> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: {
        id: true,
        teamId: true,
        infrastructure: { select: { status: true, pgMemoryMb: true, pgCpuMillis: true } },
      },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    await this.assertTeamMember(project.teamId, userId);

    let usage = await this.prisma.projectUsage.findUnique({ where: { projectId } });
    const stale = !usage?.dbSizeCalculatedAt || Date.now() - usage.dbSizeCalculatedAt.getTime() > 60 * 60 * 1000;
    if (stale) {
      try {
        await this.usageService.refreshProjectDbSizes({ projectIds: [projectId] });
        usage = await this.prisma.projectUsage.findUnique({ where: { projectId } });
      } catch (err: any) {
        this.logger.debug(`Database size refresh for ${projectId} failed: ${err.message}`);
      }
    }
    // Object storage is otherwise measured every six hours; re-measure the organization's
    // buckets when this project's figure is older than ten minutes, so the card follows uploads.
    const storageStale =
      !usage?.storageCalculatedAt || Date.now() - usage.storageCalculatedAt.getTime() > 10 * 60 * 1000;
    if (storageStale && this.storage) {
      try {
        await Promise.race([
          this.storage.recalculateStorageUsage(project.teamId),
          new Promise<void>((resolve) => setTimeout(resolve, 8000).unref?.()),
        ]);
        usage = await this.prisma.projectUsage.findUnique({ where: { projectId } });
      } catch (err: any) {
        this.logger.debug(`Storage size refresh for ${projectId} failed: ${err.message}`);
      }
    }
    // The organization figures come from the same path as the Billing Usage card and
    // the upload quota (#180, #322), not from the six-hourly team snapshot.
    const [plan, teamUsage] = await Promise.all([
      this.quota.getTeamPlan(project.teamId),
      this.usageService.getTeamUsage(project.teamId),
    ]);

    return buildProjectResources({
      plan: plan
        ? {
            name: plan.name,
            displayName: plan.displayName,
            maxDbSizeBytes: plan.maxDbSizeBytes,
            maxStorageBytes: plan.maxStorageBytes,
          }
        : null,
      projectDbSizeBytes: usage?.dbSizeBytes ?? BigInt(0),
      projectStorageBytes: usage?.storageBytes ?? BigInt(0),
      dbSizeMeasuredAt: usage?.dbSizeCalculatedAt ?? null,
      storageMeasuredAt: usage?.storageCalculatedAt ?? null,
      orgDbSizeBytes: teamUsage?.dbSizeBytes ?? BigInt(0),
      orgStorageBytes: teamUsage?.storageBytes ?? BigInt(0),
      infrastructure: project.infrastructure,
    });
  }

  /**
   * Settings → Data access. Owners and admins only: turning automatic grants on
   * widens what the anon key can read. The database statements run first, so a
   * failure leaves the stored settings as they were.
   */
  async updateDataAccess(projectId: string, userId: string, body: UpdateDataAccessDto) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      include: { infrastructure: { select: { pgAdminUser: true, pgAdminPassword: true } } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const role = await this.assertTeamMember(project.teamId, userId);
    if (role !== 'OWNER' && role !== 'ADMIN') {
      throw new ForbiddenException(coded('DATA_ACCESS_ROLE', 'Only team owners and admins can change data access settings'));
    }

    const before = dataAccessOf(project);
    const next: DataAccessFlags = {
      dataApi: body.dataApi ?? before.dataApi,
      autoGrantNewTables: body.autoGrantNewTables ?? before.autoGrantNewTables,
      rlsOnNewTables: body.rlsOnNewTables ?? before.rlsOnNewTables,
    };

    const sqlChanged =
      next.autoGrantNewTables !== before.autoGrantNewTables || next.rlsOnNewTables !== before.rlsOnNewTables;
    if (sqlChanged && project.databaseType === 'RELATIONAL') {
      const target = this.provisioning.resolveAdminTarget(project);
      const owner = project.dbUser.replace(/[^a-z0-9_]/g, '');
      const pool = new Pool({
        host: target.host,
        ssl: platformPgSsl(target.host),
        port: target.port,
        user: target.user,
        password: target.password,
        database: project.dbName.replace(/[^a-z0-9_]/g, ''),
      });
      try {
        await pool.query(renderDataAccessSql(owner, next, { reducedGrants: safeDataAccessDefaultsEnabled() }));
      } catch (err: any) {
        this.logger.error(`Data access update failed for ${project.slug}: ${err?.message ?? err}`);
        throw new InternalServerErrorException(coded('DATA_ACCESS_APPLY_FAILED', `Failed to apply data access settings: ${err?.message ?? err}`, { reason: err?.message ?? err }));
      } finally {
        await pool.end();
      }
    }

    await this.prisma.project.update({
      where: { id: project.id },
      data: {
        dataApiEnabled: next.dataApi,
        autoGrantNewTables: next.autoGrantNewTables,
        rlsOnNewTables: next.rlsOnNewTables,
      },
    });

    const changes: string[] = [];
    if (next.dataApi !== before.dataApi) changes.push(`Data API ${next.dataApi ? 'enabled' : 'disabled'}`);
    if (next.autoGrantNewTables !== before.autoGrantNewTables) {
      changes.push(`automatic grants on new tables ${next.autoGrantNewTables ? 'on' : 'off'}`);
    }
    if (next.rlsOnNewTables !== before.rlsOnNewTables) {
      changes.push(`RLS on new tables ${next.rlsOnNewTables ? 'on' : 'off'}`);
    }
    if (changes.length > 0) {
      await this.activity.append(project.id, {
        userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: 'Data access settings changed',
        detail: changes.join(', '),
      });
    }
    return next;
  }

  /**
   * Settings → Data access → "Tighten table grants" (#315): the explicit opt-in for an existing
   * project. Takes the table privileges row-level security does not govern away from anon and
   * authenticated, on existing tables and in the defaults for new ones (renderTightenGrantsSql).
   * Reads and writes through the data API are unaffected. Owners and admins only; idempotent.
   */
  async tightenDataAccessGrants(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      include: { infrastructure: { select: { pgAdminUser: true, pgAdminPassword: true } } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const role = await this.assertTeamMember(project.teamId, userId);
    if (role !== 'OWNER' && role !== 'ADMIN') {
      throw new ForbiddenException(coded('DATA_ACCESS_ROLE', 'Only team owners and admins can change data access settings'));
    }
    if (project.databaseType !== 'RELATIONAL') {
      throw new BadRequestException(coded('TABLE_GRANTS_RELATIONAL_ONLY', 'Table grants exist only on relational projects'));
    }
    const target = this.provisioning.resolveAdminTarget(project);
    const owner = project.dbUser.replace(/[^a-z0-9_]/g, '');
    const pool = new Pool({
      host: target.host,
      ssl: platformPgSsl(target.host),
      port: target.port,
      user: target.user,
      password: target.password,
      database: project.dbName.replace(/[^a-z0-9_]/g, ''),
    });
    try {
      await pool.query(renderTightenGrantsSql(owner));
    } catch (err: any) {
      this.logger.error(`Tightening grants failed for ${project.slug}: ${err?.message ?? err}`);
      throw new InternalServerErrorException(coded('TABLE_GRANTS_FAILED', `Failed to tighten table grants: ${err?.message ?? err}`, { reason: err?.message ?? err }));
    } finally {
      await pool.end();
    }
    await this.activity.append(project.id, {
      userId,
      kind: ProjectActivityKind.PROJECT_UPDATED,
      title: 'Table grants tightened',
      detail: 'anon and authenticated no longer hold the table privileges row-level security does not govern',
    });
    return { tightened: true };
  }

  /**
   * Settings → API: the schemas the REST data API serves (#264). `public` is always
   * served and listed first; `exposedSchemas` are the extras. Any team member may read it.
   */
  async getRestSchemas(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { id: true, teamId: true, restExposedSchemas: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    await this.assertTeamMember(project.teamId, userId);
    return restSchemasView(project.restExposedSchemas);
  }

  /**
   * Replace the extra exposed schemas. Owners and admins only: exposing a schema widens
   * what the API keys can address. It grants nothing in the database; the API roles still
   * need USAGE on the schema and privileges on its tables, and RLS applies.
   * System and platform schemas are refused.
   */
  async updateRestSchemas(projectId: string, userId: string, input: unknown) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { id: true, teamId: true, restExposedSchemas: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const role = await this.assertTeamMember(project.teamId, userId);
    if (role !== 'OWNER' && role !== 'ADMIN') {
      throw new ForbiddenException(coded('REST_SCHEMAS_ROLE', 'Only team owners and admins can change the exposed REST schemas'));
    }
    let next: string[];
    try {
      next = validateExposedSchemas(input);
    } catch (err) {
      if (err instanceof ExposedSchemasError) throw new BadRequestException(err.refusal);
      throw err;
    }
    const before = project.restExposedSchemas ?? [];
    await this.prisma.project.update({
      where: { id: project.id },
      data: { restExposedSchemas: next },
    });
    if (before.join(',') !== next.join(',')) {
      await this.activity.append(project.id, {
        userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: 'Exposed REST schemas changed',
        detail: next.length ? `public, ${next.join(', ')}` : 'public only',
      });
    }
    return restSchemasView(next);
  }

  /** Settings → API: whether REST answers numeric and date values as PostgREST writes them (#442). */
  async getRestValueFormats(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { id: true, teamId: true, modules: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    await this.assertTeamMember(project.teamId, userId);
    return { postgrestTypes: postgrestTypesEnabled(project.modules) };
  }

  /**
   * Turns the PostgREST value formats on or off (owners and admins: it changes what every app
   * reading this project over REST receives). Stored in `modules`, so no column is added; the
   * API-key cache drops the project on this write, so the next request uses the new format.
   */
  async updateRestValueFormats(projectId: string, userId: string, postgrestTypes: unknown) {
    if (typeof postgrestTypes !== 'boolean') throw new BadRequestException('postgrestTypes must be true or false');
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { id: true, teamId: true, modules: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const role = await this.assertTeamMember(project.teamId, userId);
    if (role !== 'OWNER' && role !== 'ADMIN') {
      throw new ForbiddenException(coded('REST_FORMATS_ROLE', 'Only team owners and admins can change the REST value formats'));
    }
    const before = postgrestTypesEnabled(project.modules);
    if (before !== postgrestTypes) {
      await this.writeModuleSwitch(project.id, REST_POSTGREST_TYPES_KEY, postgrestTypes);
      await this.activity.append(project.id, {
        userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: postgrestTypes ? 'REST value formats set to PostgREST' : 'REST value formats set to the default',
      });
    }
    return { postgrestTypes };
  }

  /**
   * Turns one boolean switch stored in `Project.modules` on or off. Only this key is written, so a
   * concurrent change to another switch stored there (channel access rules, functions settings) is
   * never undone by a stale copy of the whole object.
   */
  private async writeModuleSwitch(projectId: string, key: string, on: boolean): Promise<void> {
    await this.prisma.$executeRawUnsafe(
      on
        ? `UPDATE "projects" SET "modules" = jsonb_set(CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" ELSE '{}'::jsonb END, ARRAY[$1::text], 'true'::jsonb, true) WHERE "id" = $2`
        : `UPDATE "projects" SET "modules" = CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" - $1::text ELSE "modules" END WHERE "id" = $2`,
      key,
      projectId,
    );
    // A raw write passes the cache's Prisma hook by: drop the project's keys here.
    this.keyCache?.invalidateProject(projectId);
  }

  /** Settings → CSV formula protection: whether REST `Accept: text/csv` neutralises formula cells (#622). */
  async getRestCsv(projectId: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { id: true, teamId: true, modules: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    await this.assertTeamMember(project.teamId, userId);
    return { formulaGuard: csvFormulaGuardEnabled(project.modules) };
  }

  /** Off by default: the guard changes the text a program reads back. Owners and admins only. */
  async updateRestCsv(projectId: string, userId: string, formulaGuard: unknown) {
    if (typeof formulaGuard !== 'boolean') throw new BadRequestException('formulaGuard must be true or false');
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { id: true, teamId: true, modules: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const role = await this.assertTeamMember(project.teamId, userId);
    if (role !== 'OWNER' && role !== 'ADMIN') {
      throw new ForbiddenException(coded('CSV_GUARD_ROLE', 'Only team owners and admins can change CSV formula protection'));
    }
    if (csvFormulaGuardEnabled(project.modules) !== formulaGuard) {
      await this.writeModuleSwitch(project.id, REST_CSV_FORMULA_GUARD_KEY, formulaGuard);
      await this.activity.append(project.id, {
        userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: formulaGuard ? 'CSV formula protection turned on' : 'CSV formula protection turned off',
      });
    }
    return { formulaGuard };
  }

  async remove(
    id: string,
    userId: string,
    reason?: {
      reasonCode?: string;
      reasonLabel?: string;
      details?: string;
    },
  ) {
    const project = await this.findOne(id, userId);

    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!membership) {
      throw new ForbiddenException(coded('NOT_YOUR_TEAM', 'You are not a member of this team'));
    }

    // Owners and creators could always delete; a role whose stored
    // canDeleteProjects flag says so now can too. Deleting moves the project
    // to the trash, where restore is available.
    const isCreator = project.createdBy === userId;
    if (
      membership.role !== 'OWNER' &&
      !isCreator &&
      !(await grantedByRole(this.prisma, project.teamId, membership.role, 'canDeleteProjects'))
    ) {
      throw new ForbiddenException(coded('PROJECT_DELETE_NOT_CREATOR', 'You can only delete projects you created'));
    }

    // Async create (#331): a failed setup is removed outright; one still running is refused.
    if (project.status === 'FAILED') {
      await this.assertSetupSettled(id);
      return this.removeFailedProject(project, userId);
    }
    if (project.status === 'PROVISIONING') {
      throw new ConflictException({
        code: 'PROJECT_PROVISIONING',
        message: 'The project is still being set up. Delete it once setup has finished or failed.',
        details: { action: 'delete' },
      });
    }

    const deletedName = await this.uniqueDeletedName(project.name);
    const deletedSlug = await this.uniqueDeletedSlug(project.slug);

    // A project on a reserved compute instance keeps its database and role names (they live on
    // its own server, so nothing on the shared cluster needs them freed); the instance is
    // hibernated below instead. Every other project: exactly as before.
    const computeCluster = computeClusterOf(project);
    let archivedDbName = project.dbName;
    let archivedDbUser = project.dbUser;
    if (!computeCluster) {
      // Derive archived resource names (safe for DB identifier length limits)
      const suffix = `_del${Date.now()}`;
      archivedDbName = `${project.dbName}${suffix}`.slice(0, 63);
      archivedDbUser = `${project.dbUser}${suffix}`.slice(0, 63);

      // Rename DB + user so the original names are free for re-import immediately.
      // All data (tables, auth users, storage) remains intact for a potential restore.
      // The row takes the names the server really has, so a refused rename never points it at nothing.
      archivedDbName = await this.renameDatabase(project.dbName, archivedDbName, project.id);
      archivedDbUser = await this.renameDatabaseUser(project.dbUser, archivedDbUser);
    }

    // Keycloak has no realm rename — the realm keeps its original name and is
    // only disabled here. The DB column must keep that real name too: writing
    // an "_del" archived name into it points every later admin call (restore,
    // auth export, hard delete) at a realm that never existed.
    try {
      await this.keycloak.disableRealm(project.keycloakRealm);
    } catch (err) {
      this.logger.warn(`Soft-delete: failed to disable Keycloak realm for "${project.name}": ${err}`);
    }

    await this.prisma.project.update({
      where: { id },
      data: {
        status: 'DELETED',
        deletedAt: new Date(),
        name: deletedName,
        slug: deletedSlug,
        dbName: archivedDbName,
        dbUser: archivedDbUser,
      },
    });

    // CPU and memory of the reserved instance are freed while the project sits in the trash; its
    // volume stays for a restore. Queued, not waited for: a failure leaves the instance running.
    if (computeCluster) {
      await this.infra.hibernateCompute(id, computeCluster).catch((err: any) =>
        this.logger.warn(`Soft-delete: hibernation of ${computeCluster} not queued: ${err?.message ?? err}`),
      );
    }

    // A parent's preview branches go to the trash with it. Restoring the
    // parent does not bring them back; they are restored one by one if needed.
    if (!project.parentProjectId) await this.trashBranchesOf(id, userId, reason);

    // Branches are not counted, so there is nothing to give back for one. A deactivated
    // project already gave its slot back (#406): recount instead of counting it twice.
    if (!project.parentProjectId) {
      if (isProjectHeld(project)) this.usageService.recalculateTeamUsage(project.teamId).catch(() => {});
      else this.usageService.decrementProjectCount(project.teamId).catch(() => {});
    }

    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );

    this.logger.log(`Project "${project.name}" soft-deleted by user ${userId} (db: ${archivedDbName})`);

    // A missing reason is stored as "no reason", not as "None of the above" (#190).
    const pickedReason = normalizeDeletionReason(reason);
    await recordProjectDeletion(this.prisma, this.logger, {
      kind: 'trashed',
      project,
      actorUserId: userId,
      reason: pickedReason,
    });

    await this.activity.append(id, {
      userId,
      kind: ProjectActivityKind.PROJECT_DELETED,
      title: 'Project moved to trash',
      detail: project.name,
      metadata: {
        originalProjectName: project.name,
        reasonCode: pickedReason.reasonCode,
        reasonLabel: pickedReason.reasonLabel ?? NO_REASON_LABEL,
        details: pickedReason.details,
        // Marks rows that also have a deletion record, so the console list shows them once.
        deletionRecorded: true,
      },
    });

    // Realtime: everyone in the team should know a project is gone so their
    // sidebar / project picker can drop the entry without a refresh.
    {
      const memberIds = await this.teamMemberUserIds(project.teamId);
      const actorName = await this.resolveActorName(userId);
      await this.realtime.publish({
        entityType: 'project',
        action: 'deleted',
        entityId: id,
        actorUserId: userId,
        teamId: project.teamId,
        userIds: memberIds,
        payload: {
          name: project.name,
          actorName,
        },
      });
    }

    return { message: 'Project deleted' };
  }

  /**
   * "Deactivate" and "sleep" are one state now (`PAUSED`). The older
   * deactivation — a frozen project that gave up its plan slot and was purged
   * after 14 days — is gone: the owner's rule is that a deactivated project is
   * never deleted. The route stays so existing clients keep working.
   */
  async deactivate(id: string, userId: string) {
    return this.sleep(id, userId);
  }

  /**
   * Deactivate a project on request: the same state the idle sweep produces,
   * chosen deliberately. Its API answers nothing and its users cannot sign in
   * until it is activated again; nothing is deleted, and it gives its plan slot
   * back (#406): activating it checks the limit again. A team member activates it, or the next
   * request with its key does (owner, 2026-12-24; ProjectWakeService). deactivatedAt tells it from
   * the idle sweep's sleep, which kept its slot. No notice is sent: the person asking is the one who
   * would get it.
   */
  async sleep(id: string, userId: string) {
    const project = await this.findOne(id, userId);

    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!membership) {
      throw new ForbiddenException(coded('NOT_YOUR_TEAM', 'You are not a member of this team'));
    }
    const isCreator = project.createdBy === userId;
    // Same rule as delete: owner, creator, or a role whose stored
    // canDeleteProjects flag grants it (Admin by default).
    if (
      membership.role !== 'OWNER' &&
      !isCreator &&
      !(await grantedByRole(this.prisma, project.teamId, membership.role, 'canDeleteProjects'))
    ) {
      throw new ForbiddenException(coded('PROJECT_DEACTIVATE_NOT_CREATOR', 'You can only deactivate projects you created'));
    }

    if (project.status === 'PAUSED') {
      return { message: 'Project is already deactivated' };
    }
    if (project.status !== 'ACTIVE') {
      throw new ForbiddenException(coded('PROJECT_DEACTIVATE_NOT_ACTIVE', 'Only an active project can be deactivated'));
    }

    // Flip only if it is still active, so two tabs racing deactivate it once.
    const { count } = await this.prisma.project.updateMany({
      where: { id, status: 'ACTIVE' },
      // deactivatedAt marks a deliberate deactivation (#314), which gives the plan slot back. The
      // idle sweep leaves it null.
      data: { status: 'PAUSED', pausedAt: new Date(), deactivatedAt: new Date(), idleWarningSentAt: null },
    });
    if (count === 0) {
      return { message: 'Project is already deactivated' };
    }

    // Its plan slot is free from now on (#406); refresh the cached count the dashboard shows.
    this.usageService.recalculateTeamUsage(project.teamId).catch(() => {});

    // Close sign-in for the project's own users while it is deactivated. Best
    // effort: activation re-enables the realm regardless.
    await this.keycloak.disableRealm(project.keycloakRealm).catch((err: any) =>
      this.logger.warn(`Deactivate: realm not disabled for "${project.name}": ${err?.message ?? err}`),
    );
    // A request may have activated it again in between; sign-in must not stay closed behind it.
    const now = await this.prisma.project.findUnique({ where: { id }, select: { status: true } }).catch(() => null);
    if (now?.status === 'ACTIVE') {
      await this.keycloak.enableRealm(project.keycloakRealm).catch((err: any) =>
        this.logger.warn(`Deactivate: realm not opened again for "${project.name}": ${err?.message ?? err}`),
      );
    }

    // The pooler routes active projects only; drop this one from its config.
    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );

    // Its S3 keys stop reaching the buckets now, not at the next sweep (#314). Best effort, never fails or holds up the request.
    void this.s3Keys?.syncProjectPolicy(id);

    this.logger.log(`Project "${project.name}" deactivated by user ${userId}`);

    await this.activity.append(id, {
      userId,
      kind: ProjectActivityKind.PROJECT_UPDATED,
      title: 'Project deactivated',
      detail:
        'A team member deactivated it from the dashboard. Its API stops answering until it is activated; ' +
        'nothing is deleted, and a request carrying its key activates it again.',
    });

    {
      const memberIds = await this.teamMemberUserIds(project.teamId);
      const actorName = await this.resolveActorName(userId);
      await this.realtime.publish({
        entityType: 'project',
        action: 'updated',
        entityId: id,
        actorUserId: userId,
        teamId: project.teamId,
        userIds: memberIds,
        payload: { name: project.name, status: 'PAUSED', actorName },
      });
    }

    return { message: 'Project deactivated' };
  }

  /**
   * Reactivate a deactivated project. This re-consumes a project slot, so the
   * plan quota is enforced — if the team is already at its limit the caller must
   * upgrade, or delete/deactivate another project first. The opening is the one a request does too
   * (ProjectWakeService.open); only a person's activation may rebuild a realm that is gone.
   */
  async reactivate(id: string, userId: string) {
    const project = await this.prisma.project.findUnique({ where: { id } });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    if (project.status !== 'DEACTIVATED' && project.status !== 'PAUSED') {
      throw new ForbiddenException(coded('PROJECT_NOT_DEACTIVATED', 'Project is not deactivated'));
    }

    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!membership) {
      throw new ForbiddenException(coded('NOT_YOUR_TEAM', 'You are not a member of this team'));
    }
    // Any member may activate: a deactivated project holds data the whole
    // organization is billed for, so reaching it is never gated beyond
    // membership (owner decision, 2026-10-26). Deactivating stays with the
    // owner and the creator.

    let authRecreated = false;
    try {
      // A project a team member deactivated gave its slot back (#406), so the limit is checked, like for
      // a legacy DEACTIVATED one. A project the idle sweep put to sleep never gave its slot up.
      ({ signInRebuilt: authRecreated } = await this.wake.open(project, {
        // Legacy case: the realm is really gone. Rebuild it with the same bootstrap project creation
        // uses (createRealm + createClients).
        rebuildSignIn: async () => {
          await this.keycloak.createRealm(project.keycloakRealm, { registrationAllowed: await this.allowSignupOf(id) });
          const clients = await this.keycloak.createClients(project.keycloakRealm);
          await this.prisma.project.update({
            where: { id },
            data: { anonKey: clients.anonKey, serviceKey: clients.serviceKey },
          });
        },
      }));
    } catch (err: any) {
      if (err instanceof QuotaExceededException) {
        // A message that spells out the user's options.
        throw new QuotaExceededException(
          coded('PROJECT_REACTIVATE_PLAN_LIMIT', `Reactivating "${project.name}" would exceed your plan's project limit. ` +
            `Upgrade your plan, or delete or deactivate another project first.`, { project: project.name }),
          'projects',
        );
      }
      this.logger.error(`Reactivate: sign-in for "${project.name}" could not be restored: ${err?.message ?? err}`);
      await this.activity
        .append(id, {
          userId,
          kind: ProjectActivityKind.PROJECT_UPDATED,
          title: 'Reactivation failed',
          detail: 'Could not re-enable sign-in for this project; nothing was changed',
        })
        .catch(() => undefined);
      throw new BadGatewayException(
        coded('PROJECT_REACTIVATE_SIGN_IN_FAILED', 'Could not re-enable sign-in for this project, try again; nothing was changed'),
      );
    }

    // The answer waits a moment for the new project count, so the page that asked shows it at once.
    await Promise.race([
      this.wake.afterOpen(project),
      new Promise<void>((resolve) => {
        setTimeout(resolve, COUNT_WAIT_MS).unref?.();
      }),
    ]);

    this.logger.log(`Project "${project.name}" reactivated by user ${userId}`);

    await this.activity.append(id, {
      userId,
      kind: ProjectActivityKind.PROJECT_REACTIVATED,
      title: 'Project reactivated',
      detail: project.name,
    });
    if (authRecreated) {
      await this.activity.append(id, {
        userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: 'Authentication recreated',
        detail: AUTH_RECREATED_MESSAGE,
      });
    }

    {
      const memberIds = await this.teamMemberUserIds(project.teamId);
      const actorName = await this.resolveActorName(userId);
      await this.realtime.publish({
        entityType: 'project',
        action: 'updated',
        entityId: id,
        actorUserId: userId,
        teamId: project.teamId,
        userIds: memberIds,
        payload: { name: project.name, status: 'ACTIVE', actorName },
      });
    }

    return { message: authRecreated ? AUTH_RECREATED_MESSAGE : 'Project reactivated', authRecreated };
  }

  async listDeletionReasons(userId: string, limit = 200) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    if (actor?.role !== 'ROOT') {
      throw new ForbiddenException('Only ROOT can view project deletion reasons');
    }
    return listDeletionEntries(this.prisma, limit);
  }

  /**
   * Deleted projects the user can see. When `teamId` is omitted (the "All
   * Teams" view) this spans every team the user belongs to; each row carries
   * its `teamName` and a `canManage` flag (owner / admin / project creator)
   * so the UI can show ownership and gate restore / permanent-delete.
   */
  async findDeleted(teamId: string | undefined, userId: string) {
    // A reserved compute instance's purge (start, dump, remove) takes minutes: left to the hourly run.
    await this.purgeDeletedProjectsPastRetention({ withCompute: false });

    const memberships = await this.prisma.teamMember.findMany({
      where: { userId, ...(teamId ? { teamId } : {}) },
      select: { teamId: true, role: true },
    });
    if (memberships.length === 0) return [];

    const roleByTeam = new Map(memberships.map((m) => [m.teamId, m.role]));
    const teamIds = memberships.map((m) => m.teamId);

    const projects = await this.prisma.project.findMany({
      where: { teamId: { in: teamIds }, status: 'DELETED' },
      orderBy: [{ deletedAt: 'desc' }, { updatedAt: 'desc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        deletedAt: true,
        createdBy: true,
        teamId: true,
        team: { select: { id: true, name: true } },
      },
    });

    return projects.map((p) => {
      const role = roleByTeam.get(p.teamId);
      const canManage =
        role === 'OWNER' || role === 'ADMIN' || p.createdBy === userId;
      const { team, createdBy, ...rest } = p;
      return {
        ...rest,
        // Show the clean original name, not the archived "..._del<ts>" form.
        name: this.stripDeletedSuffix(p.name),
        slug: this.stripDeletedSuffix(p.slug),
        teamId: p.teamId,
        teamName: team?.name ?? null,
        createdBy,
        canManage,
      };
    });
  }

  /**
   * Deactivated projects for a team — the "Deactivated" list. `PAUSED` is
   * the state; the legacy `DEACTIVATED` rows are listed alongside until they
   * are activated, and nothing in this list is ever purged.
   */
  async findDeactivated(teamId: string | undefined, userId: string) {
    const memberships = await this.prisma.teamMember.findMany({
      where: { userId, ...(teamId ? { teamId } : {}) },
      select: { teamId: true, role: true },
    });
    if (memberships.length === 0) return [];

    const roleByTeam = new Map(memberships.map((m) => [m.teamId, m.role]));
    const teamIds = memberships.map((m) => m.teamId);

    const projects = await this.prisma.project.findMany({
      where: { teamId: { in: teamIds }, status: { in: ['PAUSED', 'DEACTIVATED'] } },
      orderBy: [{ pausedAt: 'desc' }, { deactivatedAt: 'desc' }, { updatedAt: 'desc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        deactivatedAt: true,
        pausedAt: true,
        createdBy: true,
        teamId: true,
        team: { select: { id: true, name: true } },
      },
    });

    return projects.map((p) => {
      const role = roleByTeam.get(p.teamId);
      const canManage =
        role === 'OWNER' || role === 'ADMIN' || p.createdBy === userId;
      const { team, pausedAt, ...rest } = p;
      return {
        ...rest,
        // The list shows one "deactivated since" date whichever path got the
        // project here.
        deactivatedAt: rest.deactivatedAt ?? pausedAt,
        teamName: team?.name ?? null,
        canManage,
      };
    });
  }

  /**
   * A deleted project may be restored or permanently removed by the team
   * owner, a team admin, or the user who created the project.
   */
  private async assertCanManageDeleted(
    project: { teamId: string; createdBy: string | null },
    userId: string,
    /** A stored flag that also grants this action to a role (e.g. canRestoreProjects). */
    grantedBy?: PermissionKey,
  ): Promise<void> {
    const membership = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: project.teamId, userId } },
    });
    if (!membership) {
      throw new ForbiddenException(coded('NOT_YOUR_TEAM', 'You are not a member of this team'));
    }
    if (
      membership.role === 'OWNER' ||
      membership.role === 'ADMIN' ||
      project.createdBy === userId
    ) {
      return;
    }
    if (grantedBy && (await grantedByRole(this.prisma, project.teamId, membership.role, grantedBy))) {
      return;
    }
    throw new ForbiddenException(
      coded('PROJECT_ACTION_ROLE', 'Only the team owner, a team admin, or the project creator can do this'),
    );
  }

  async restore(id: string, userId: string) {
    const project = await this.prisma.project.findUnique({ where: { id } });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    if (!computeClusterOf(project)) return this.restoreLoaded(project, userId);
    // A project on a reserved compute instance: under the purge's lock, with the row read again inside it.
    const run = await this.withComputeLock(id, async (assertHeld) => {
      const fresh = await this.prisma.project.findUnique({ where: { id } });
      if (!fresh) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
      return this.restoreLoaded(fresh, userId, assertHeld);
    });
    if (!run.locked) {
      throw new ConflictException(
        coded('PROJECT_REMOVAL_RUNNING', 'This project is being removed permanently right now, so it cannot be restored. If the removal does not finish, it stays in the trash and can be restored then.'),
      );
    }
    return run.value;
  }

  private async restoreLoaded(
    project: Awaited<ReturnType<PrismaService['project']['findUnique']>> & {},
    userId: string,
    assertHeld: () => void = () => undefined,
  ) {
    const id = project.id;
    if (project.status !== 'DELETED') {
      throw new ForbiddenException(coded('PROJECT_NOT_DELETED', 'Project is not deleted'));
    }

    await this.assertCanManageDeleted(project, userId, 'canRestoreProjects');

    // A restored project comes back ACTIVE and takes a plan slot again (#298).
    if (!project.parentProjectId) {
      try {
        await this.quota.assertCanCreateProject(project.teamId);
      } catch (err) {
        if (err instanceof QuotaExceededException) {
          throw new QuotaExceededException(
            coded('PROJECT_RESTORE_PLAN_LIMIT', `Restoring this project would exceed your plan's project limit. ` +
              `Upgrade your plan, or delete or deactivate another project first.`),
            'projects',
          );
        }
        throw err;
      }
    }

    const originalName = this.stripDeletedSuffix(project.name);
    const originalSlug = this.stripDeletedSuffix(project.slug);

    // Name uniqueness is per-team: other teams may freely share project names.
    const nameConflict = await this.prisma.project.findFirst({
      where: {
        name: { equals: originalName, mode: 'insensitive' },
        teamId: project.teamId,
        id: { not: project.id },
        status: { not: 'DELETED' },
      },
      select: { id: true },
    });
    if (nameConflict) {
      throw new ForbiddenException(
        coded('PROJECT_RESTORE_NAME_TAKEN', `A project named "${originalName}" already exists in this team. Delete or rename it before restoring this one.`, { name: originalName }),
      );
    }

    // Slugs are global. If the original got taken while this project sat in
    // the trash, mint a fresh one and freeze the storage prefix to the
    // pre-delete slug so existing buckets stay reachable.
    let restoredSlug = originalSlug;
    const slugTaken = await this.prisma.project.findFirst({
      where: { slug: originalSlug, id: { not: project.id } },
      select: { id: true },
    });
    if (slugTaken) {
      restoredSlug = await this.uniqueSlug(originalSlug);
    }

    // Derive the original DB name / user / realm from the archived names
    // e.g. "kb_usgourmet_del1234567890" → "kb_usgourmet"
    let restoredDbName = project.dbName.replace(/_del\d+$/, '');
    let restoredDbUser = project.dbUser.replace(/_del\d+$/, '');
    // Legacy rows from before the realm-reference fix accumulated one "_del"
    // suffix per trash/restore cycle (the realm itself never carried them) —
    // strip them all.
    const originalRealm  = project.keycloakRealm.replace(/(_del\d+)+$/, '');

    const computeCluster = computeClusterOf(project);
    if (computeCluster) {
      // Its names were never changed; the hibernated instance is started, and the project only
      // comes back once its database answers. Nothing is changed when it does not.
      await this.assertComputeInstanceRestorable(project, computeCluster);
      try {
        await this.infra.wakeCompute(id, computeCluster);
      } catch (err: any) {
        this.logger.error(`Restore: instance ${computeCluster} did not start: ${err?.message ?? err}`);
        throw new ServiceUnavailableException(
          coded('PROJECT_RESTORE_DATABASE_FAILED', 'The database of this project could not be started, so it was not restored; nothing was changed. Try again in a few minutes.'),
        );
      }
    } else {
      // Restore database and user names; one that cannot be renamed keeps working under the name it has.
      restoredDbName = await this.renameDatabase(project.dbName, restoredDbName, project.id);
      restoredDbUser = await this.renameDatabaseUser(project.dbUser, restoredDbUser);
    }

    // Re-enable the Keycloak realm. Keycloak has no rename, so the realm kept
    // its original name while trashed; legacy trash rows (from before this fix)
    // carry an "_del" suffix in the column that the realm itself never had.
    let restoredRealm = originalRealm;
    try {
      if (await this.keycloak.realmExists(originalRealm)) {
        await this.keycloak.enableRealm(originalRealm);
      } else if (await this.keycloak.realmExists(project.keycloakRealm)) {
        restoredRealm = project.keycloakRealm;
        await this.keycloak.enableRealm(restoredRealm);
      } else {
        this.logger.warn(
          `Restore: Keycloak realm "${originalRealm}" not found; auth for this project needs re-provisioning`,
        );
      }
    } catch (err) {
      this.logger.warn(`Restore: could not re-enable Keycloak realm: ${err}`);
    }

    const restoredStoragePrefix =
      restoredSlug !== originalSlug && !project.storagePrefix
        ? await this.uniqueStoragePrefix(originalSlug, id)
        : undefined;
    // A project on a reserved instance: only while the restore still holds its lock.
    try {
      assertHeld();
    } catch {
      throw new ServiceUnavailableException(
        coded('PROJECT_RESTORE_INTERRUPTED', 'The restore was interrupted before the project came back; it is still in the trash. Try again in a minute.'),
      );
    }
    await this.prisma.project.update({
      where: { id },
      data: {
        status: 'ACTIVE',
        deletedAt: null,
        name: originalName,
        slug: restoredSlug,
        ...(restoredStoragePrefix ? { storagePrefix: restoredStoragePrefix } : {}),
        dbName: restoredDbName,
        dbUser: restoredDbUser,
        keycloakRealm: restoredRealm,
      },
    });

    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );

    if (!project.parentProjectId) {
      this.usageService.recalculateTeamUsage(project.teamId).catch(() => undefined);
    }

    this.logger.log(`Project "${originalName}" restored by user ${userId}`);

    await this.activity.append(id, {
      userId,
      kind: ProjectActivityKind.PROJECT_RESTORED,
      title: 'Project restored from trash',
      detail: originalName,
    });

    await recordProjectDeletion(this.prisma, this.logger, {
      kind: 'restored',
      project,
      actorUserId: userId,
    });

    {
      const restoredProject = await this.prisma.project.findUnique({
        where: { id },
        select: { teamId: true, name: true },
      });
      if (restoredProject) {
        const memberIds = await this.teamMemberUserIds(restoredProject.teamId);
        const actorName = await this.resolveActorName(userId);
        await this.realtime.publish({
          entityType: 'project',
          action: 'restored',
          entityId: id,
          actorUserId: userId,
          teamId: restoredProject.teamId,
          userIds: memberIds,
          payload: {
            name: restoredProject.name,
            actorName,
          },
        });
      }
    }

    return { message: 'Project restored' };
  }

  async permanentDelete(id: string, userId: string) {
    const project = await this.prisma.project.findUnique({ where: { id } });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    if (project.status !== 'DELETED') {
      throw new ForbiddenException(coded('PROJECT_PURGE_NOT_DELETED', 'Only deleted projects can be permanently removed'));
    }

    await this.assertCanManageDeleted(project, userId);

    // Tearing down the realm + database can take longer than the client's HTTP
    // timeout, which surfaced as an intermittent "Backend unreachable" (the work
    // actually completed, so a retry "succeeded"). Run it in the background and
    // return immediately. The row stays until teardown finishes; if teardown
    // fails it's left in trash and the hourly purge cron retries it later.
    void this.performPermanentTeardown(project, userId).catch((err) =>
      this.logger.error(`Background teardown failed for "${project.name}" (${id}): ${err}`),
    );

    return { message: 'Project deletion started', status: 'deleting' };
  }

  /**
   * Empties the trash of an organization that is being deleted, a few projects at a time. A project whose
   * teardown fails keeps its row, and its name is returned so the caller keeps the organization too.
   */
  async purgeTrashOfTeam(teamId: string, userId: string): Promise<{ removed: number; failed: string[] }> {
    const queue = await this.prisma.project.findMany({ where: { teamId, status: 'DELETED' } });
    const total = queue.length;
    const failed: string[] = [];
    const worker = async () => {
      for (let project = queue.shift(); project; project = queue.shift()) {
        try {
          await this.performPermanentTeardown(project, userId);
        } catch (err: any) {
          failed.push(project.name);
          this.logger.error(`Teardown failed for "${project.name}" (${project.id}) with its team ${teamId}: ${err?.message ?? err}`);
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { removed: total - failed.length, failed };
  }

  /** Heavy teardown for a permanently-deleted project: realm, database, row. */
  private async performPermanentTeardown(
    project: {
      id: string;
      name: string;
      slug?: string | null;
      teamId?: string | null;
      parentProjectId?: string | null;
      keycloakRealm: string;
      dbName: string;
      dbUser: string;
      dbReadonlyUser?: string | null;
      dbHost?: string | null;
      dbPort?: number | null;
      dbPassword?: string | null;
    },
    userId?: string,
  ): Promise<void> {
    // A project on a reserved compute instance has its own purge (lock, final dump, worker).
    if (computeClusterOf(project)) {
      await this.purgeComputeProject(project, { actorUserId: userId ?? null, record: true });
      return;
    }
    await this.deleteProjectRealm(project.keycloakRealm);
    await this.dropExtraRolesQuietly(project);
    await this.dropDatabaseOrKeepRow(project);
    await this.dropDatabaseUser(project.dbUser).catch(() => {});
    await this.dropReadonlyRoleQuietly(project.dbReadonlyUser);

    await this.removeFunctionsData(project.id);

    // Read before the delete: the activity rows cascade away with the project.
    const reason = await lastTrashReason(this.prisma, project.id);
    await this.prisma.project.delete({ where: { id: project.id } });
    await this.removeFlows(project.id);
    await recordProjectDeletion(this.prisma, this.logger, {
      kind: 'permanent',
      project,
      actorUserId: userId ?? null,
      reason,
    });

    this.logger.log(
      `Project "${project.name}" permanently deleted${userId ? ` by user ${userId}` : ''}`,
    );

    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
  }

  /**
   * The purge of a project on a reserved compute instance, the whole teardown under one lock per
   * project (`withComputeLock`), which restore takes too, so the two never interleave and only one
   * replica purges a project:
   *  1. the row is read again: a project no longer in the trash (restored meanwhile) is left alone;
   *  2. the instance is started, the final dump streamed to object storage and read back;
   *  3. the worker removes the instance (or keeps it retained while COMPUTE_DELETE_VOLUMES is off);
   *  4. realm, Functions data, and the row, the last only while it is still in the trash.
   * Any failure throws before the realm and the row are touched, so the project stays in the trash
   * and the hourly purge tries again. Another replica holding the lock: skipped ('busy').
   */
  private async purgeComputeProject(
    project: { id: string; name: string },
    opts: { actorUserId?: string | null; record: boolean },
  ): Promise<'purged' | 'busy' | 'not-in-trash'> {
    let run: { locked: true; value: 'purged' | 'not-in-trash' } | { locked: false };
    try {
      run = await this.withComputeLock(project.id, (assertHeld) => this.purgeComputeProjectLocked(project, opts, assertHeld));
    } catch (err) {
      await this.notePurgeFailure(project, err);
      throw err;
    }
    if (!run.locked) {
      this.logger.log(`Purge of "${project.name}" skipped: another process holds it`);
      return 'busy';
    }
    return run.value;
  }

  private async purgeComputeProjectLocked(
    project: { id: string },
    opts: { actorUserId?: string | null; record: boolean },
    assertHeld: () => void,
  ): Promise<'purged' | 'not-in-trash'> {
    {
      const fresh = await this.prisma.project.findUnique({ where: { id: project.id } });
      if (!fresh || fresh.status !== 'DELETED') return 'not-in-trash' as const;
      const cluster = computeClusterOf(fresh);
      if (!cluster) return 'not-in-trash' as const;

      await this.purgeComputeInstance(fresh, cluster, assertHeld);

      assertHeld();
      await this.deleteProjectRealm(fresh.keycloakRealm);
      await this.removeFunctionsData(fresh.id);
      const reason = await lastTrashReason(this.prisma, fresh.id);
      assertHeld();
      // Only while it is still in the trash: never the row of a project that came back.
      const { count } = await this.prisma.project.deleteMany({ where: { id: fresh.id, status: 'DELETED' } });
      if (count === 0) {
        this.logger.warn(`Purge of "${fresh.name}": the row was no longer in the trash; left in place`);
        return 'not-in-trash' as const;
      }
      await this.removeFlows(fresh.id);
      if (opts.record) {
        await recordProjectDeletion(this.prisma, this.logger, {
          kind: 'permanent',
          project: fresh,
          actorUserId: opts.actorUserId ?? null,
          reason,
        });
      }
      this.logger.log(`Project "${fresh.name}" permanently deleted with its compute instance ${cluster}`);
      this.pgbouncer.regenerateConfig().catch((err) => this.logger.warn(`PgBouncer config update failed: ${err}`));
      return 'purged' as const;
    }
  }

  /**
   * A failed purge attempt of a project on a reserved instance is recorded on the project; from the
   * third attempt of the same trash on, a `compute_purge_failing` warning is raised, at most once per
   * project per day (the event id carries the day). Best effort: never hides the purge's own error.
   */
  private async notePurgeFailure(project: { id: string; deletedAt?: Date | null }, err: unknown): Promise<void> {
    try {
      const reason = String((err as any)?.message ?? err).slice(0, 300);
      await this.prisma.projectActivityLog.create({
        data: {
          projectId: project.id,
          kind: COMPUTE_PURGE_FAILED_KIND,
          title: 'Permanent removal failed; it is retried',
          detail: reason,
        },
      });
      const attempts = await this.prisma.projectActivityLog.count({
        where: {
          projectId: project.id,
          kind: COMPUTE_PURGE_FAILED_KIND,
          ...(project.deletedAt ? { createdAt: { gt: project.deletedAt } } : {}),
        },
      });
      if (attempts < COMPUTE_PURGE_ALERT_AFTER) return;
      const day = new Date().toISOString().slice(0, 10);
      await this.alerts?.raise({
        kind: 'compute_purge_failing',
        severity: 'warning',
        title: 'The permanent removal of a project on a reserved compute instance keeps failing',
        detail:
          `Project ${project.id}: ${attempts} failed attempts. It stays in the trash (and blocks its team's deletion) ` +
          `until a purge succeeds. Last error: ${reason}`,
        metadata: { projectId: project.id, attempts },
        eventId: `compute_purge_failing:${project.id}:${day}`,
      });
    } catch (e: any) {
      this.logger.warn(`Could not record the failed purge of project ${project.id}: ${e?.message ?? e}`);
    }
  }

  /** Steps 2 and 3 of purgeComputeProject. Throws on any failure. */
  private async purgeComputeInstance(
    project: {
      id: string;
      teamId?: string | null;
      dbName: string;
      dbHost?: string | null;
      dbPort?: number | null;
      dbPassword?: string | null;
      deletedAt?: Date | null;
    },
    cluster: string,
    assertHeld: () => void = () => undefined,
  ): Promise<void> {
    // A purge that already went through for this trash (a later step failed): nothing left to dump.
    // Only one newer than this trash: after a restore and a new trash, the dump is taken again.
    if (project.deletedAt) {
      const purged = await this.prisma.computeJob.findFirst({
        where: {
          clusterName: cluster,
          projectId: project.id,
          kind: 'delete',
          status: 'succeeded',
          payload: { path: ['purge'], equals: true },
          createdAt: { gt: project.deletedAt },
        },
        select: { id: true },
      });
      if (purged) return;
    }
    if (!this.storage) throw new Error(`final dump of ${project.dbName} needs object storage, which is not available`);
    const infrastructure = await this.prisma.projectInfrastructure.findUnique({
      where: { projectId: project.id },
      ...DEDICATED_ADMIN_SELECT,
    });
    const login = projectAdminLogin({ dbHost: project.dbHost, dbPort: project.dbPort, infrastructure }, null);
    if (!login) throw new Error(`no admin login recorded for ${cluster}; not purged`);

    await this.infra.wakeCompute(project.id, cluster);
    const dump = await takeFinalDump(this.storage, {
      projectId: project.id,
      teamId: project.teamId,
      dbName: project.dbName,
      login,
      secrets: project.dbPassword ? [project.dbPassword] : [],
    }, undefined, undefined, (msg) => this.logger.warn(msg));
    this.logger.log(`Final dump of "${project.dbName}" stored: ${dump.bucket}/${dump.key} (${dump.size} bytes)`);
    assertHeld();
    const { retained } = await this.infra.purgeCompute(project.id, cluster);
    this.logger.log(
      retained
        ? `Instance ${cluster} kept hibernated with its volume (COMPUTE_DELETE_VOLUMES is off)`
        : `Instance ${cluster} deleted with its volume`,
    );
  }

  /**
   * Before a restore wakes a reserved instance: a purge of it still queued or running (an earlier
   * attempt whose API process died) refuses; a purge of this trash that removed the instance
   * (COMPUTE_DELETE_VOLUMES on, a later step failed) refuses with what really happened, and the
   * project stays in the trash, never ACTIVE without a database. A retained instance is fine: the
   * wake clears its retained label.
   */
  private async assertComputeInstanceRestorable(
    project: { id: string; deletedAt?: Date | null },
    cluster: string,
  ): Promise<void> {
    const purges = await this.prisma.computeJob.findMany({
      where: {
        clusterName: cluster,
        projectId: project.id,
        kind: 'delete',
        payload: { path: ['purge'], equals: true },
        ...(project.deletedAt ? { createdAt: { gt: project.deletedAt } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      select: { status: true, result: true },
    });
    if (purges.some((j) => j.status === 'queued' || j.status === 'running')) {
      throw new ConflictException(
        coded('PROJECT_REMOVAL_RUNNING', 'This project is being removed permanently right now, so it cannot be restored. If the removal does not finish, it stays in the trash and can be restored then.'),
      );
    }
    const done = purges.find((j) => j.status === 'succeeded');
    if (done && (done.result as { retained?: boolean } | null)?.retained !== true) {
      throw new ConflictException(
        coded('PROJECT_DATABASE_REMOVED', 'The database of this project was already removed permanently, so it cannot be restored. A final backup of it was kept: contact support to recover the data.'),
      );
    }
  }

  /**
   * One process at a time per project for the purge and the restore of a project on a reserved
   * compute instance: a PostgreSQL session advisory lock on the shared cluster, held by a connection
   * of its own (released when it closes, so a crashed replica never leaves it held). Not the Redis
   * cron lease: that one runs every replica when Redis is down, and it does not cover a permanent
   * delete or a restore. Never waits: `{ locked: false }` when another process holds it.
   */
  private async withComputeLock<T>(
    projectId: string,
    fn: (assertHeld: () => void) => Promise<T>,
  ): Promise<{ locked: true; value: T } | { locked: false }> {
    const client = this.computeLockClient();
    // A dropped connection (primary restart or switchover, terminated backend, network) emits
    // 'error'; without a listener that would kill the process. It also means the lock is gone, so
    // every irreversible step checks `assertHeld` first and stops with a retryable error.
    let lost = false;
    const markLost = () => {
      if (lost) return;
      lost = true;
      this.logger.warn(`Compute lock of project ${projectId} lost: its connection dropped`);
    };
    client.on('error', markLost);
    client.on('end', markLost);
    const assertHeld = () => {
      if (lost) throw new ComputeLockLostError(projectId);
    };
    await client.connect();
    try {
      const res = await client.query('SELECT pg_try_advisory_lock($1::int, hashtext($2)) AS ok', [COMPUTE_LOCK_CLASS, projectId]);
      if (!res.rows?.[0]?.ok) return { locked: false };
      try {
        return { locked: true, value: await fn(assertHeld) };
      } finally {
        await client.query('SELECT pg_advisory_unlock($1::int, hashtext($2))', [COMPUTE_LOCK_CLASS, projectId]).catch(() => undefined);
      }
    } finally {
      // Our own close is not a loss.
      client.removeListener('end', markLost);
      await client.end().catch(() => undefined);
    }
  }

  /** The connection that holds a compute lock (a seam for tests). */
  protected computeLockClient(): Pick<Client, 'connect' | 'query' | 'end' | 'on' | 'removeListener'> {
    const host = this.config.get<string>('database.host');
    return new Client({
      host,
      ssl: platformPgSsl(host),
      port: this.config.get<number>('database.port'),
      user: this.config.get<string>('database.user'),
      password: this.config.get<string>('database.password'),
      database: 'postgres',
      connectionTimeoutMillis: 10_000,
    });
  }

  /**
   * Functions rows (secrets, functions, versions) have no foreign key to the project and their
   * artefacts live in a platform bucket: remove them before the project row. A project without
   * Functions rows costs three count queries and never reaches object storage. For one with rows,
   * a failure throws, so the project stays in the trash and the hourly purge retries.
   */
  private async removeFunctionsData(projectId: string): Promise<void> {
    await this.edgeFunctionsCleanup?.removeProjectData(projectId);
  }

  /**
   * Flows (webhook secrets, request headers) have no foreign key to the project; their runs go with them. Called once
   * the project row is gone. Best effort: a flow left behind never runs, the scheduler and the webhook check the project.
   */
  private async removeFlows(projectId: string): Promise<void> {
    try {
      await this.prisma.flow.deleteMany({ where: { projectId } });
    } catch (err: any) {
      this.logger.warn(`Flows of deleted project ${projectId} not removed: ${err?.message ?? err}`);
    }
  }

  /**
   * Delete a project's Keycloak realm, tolerating legacy trash rows whose
   * column carries an "_del" archived suffix the realm itself never had —
   * those rows must still delete the realm under its real (stripped) name,
   * otherwise the disabled realm leaks in Keycloak forever.
   */
  private async deleteProjectRealm(realmName: string): Promise<void> {
    const candidates = [...new Set([realmName, realmName.replace(/(_del\d+)+$/, '')])];
    for (const name of candidates) {
      try {
        await this.keycloak.deleteRealm(name);
        return;
      } catch (err) {
        this.logger.warn(`Realm cleanup: could not delete "${name}": ${err}`);
      }
    }
  }

  async forceDelete(id: string) {
    const project = await this.prisma.project.findUnique({ where: { id } });
    if (!project) return;

    // Mark it dead before tearing anything down. This teardown has been
    // interrupted part-way — a deploy restarting the container between dropping
    // the database and removing the row — and left an ACTIVE project pointing at
    // a database that no longer exists: broken to open, and invisible to the
    // cleanup that only looks at DELETED rows. Ordering it this way means an
    // interruption leaves something recoverable instead.
    await this.prisma.project
      .update({ where: { id }, data: { status: 'DELETED', deletedAt: new Date() } })
      .catch(() => undefined);

    // A reserved compute instance: its own purge (final dump first); a failure leaves it in the trash.
    if (computeClusterOf(project)) {
      await this.purgeComputeProject(project, { record: false });
      return;
    }

    // A failure here must not strand the rest of the teardown.
    await this.deleteProjectRealm(project.keycloakRealm).catch((err) =>
      this.logger.warn(`Realm cleanup failed for "${project.name}": ${err.message}`),
    );

    await this.dropExtraRolesQuietly(project);
    await this.dropDatabaseOrKeepRow(project);
    await this.dropDatabaseUser(project.dbUser).catch(() => {});
    await this.dropReadonlyRoleQuietly(project.dbReadonlyUser);
    await this.removeFunctionsData(id);

    await this.prisma.project.delete({ where: { id } });
    await this.removeFlows(id);

    this.logger.log(`Project "${project.name}" force-deleted (cancelled import)`);

    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed: ${err}`),
    );
  }

  /** Permanently remove soft-deleted projects past the 24-hour retention window. */
  private async purgeDeletedProjectsPastRetention(opts: { withCompute?: boolean } = {}): Promise<number> {
    const cutoff = new Date(Date.now() - TRASH_RETENTION_MS);

    const found = await this.prisma.project.findMany({
      where: {
        status: 'DELETED',
        OR: [
          { deletedAt: { lt: cutoff } },
          { AND: [{ deletedAt: null }, { updatedAt: { lt: cutoff } }] },
        ],
      },
    });

    // Only a project whose row names a compute host is ever held back; every other one as before.
    const expired =
      opts.withCompute === false ? found.filter((p) => !isComputeClusterHost((p as { dbHost?: string | null }).dbHost)) : found;

    if (expired.length === 0) {
      return 0;
    }

    this.logger.log(
      `Trash cleanup: permanently deleting ${expired.length} project(s) past 24h retention`,
    );

    for (const project of expired) {
      try {
        // A reserved compute instance: its own purge (lock, final dump); a failure keeps it in the trash.
        if (computeClusterOf(project)) {
          await this.purgeComputeProject(project, { record: true });
          continue;
        }
        await this.deleteProjectRealm(project.keycloakRealm);

        await this.dropExtraRolesQuietly(project);
        await this.dropDatabaseOrKeepRow(project);
        await this.dropDatabaseUser(project.dbUser).catch(() => {});
        await this.dropReadonlyRoleQuietly(project.dbReadonlyUser);
        await this.removeFunctionsData(project.id);

        const reason = await lastTrashReason(this.prisma, project.id);
        await this.prisma.project.delete({ where: { id: project.id } });
        await this.removeFlows(project.id);
        // No actor: the retention purge did it.
        await recordProjectDeletion(this.prisma, this.logger, { kind: 'permanent', project, reason });

        this.logger.log(`Cleanup: permanently deleted "${project.name}"`);
      } catch (err: any) {
        this.logger.error(`Cleanup: failed to delete project "${project.name}": ${err.message}`);
      }
    }

    this.pgbouncer.regenerateConfig().catch((err) =>
      this.logger.warn(`PgBouncer config update failed after cleanup: ${err}`),
    );

    return expired.length;
  }

  // A deactivated project is never purged. The 14-day cleanup that used to
  // live here is gone on purpose: only the trash (`DELETED`) expires.
  @Cron(CronExpression.EVERY_HOUR)
  async cleanupExpiredDeletedProjects() {
    const n = await this.purgeDeletedProjectsPastRetention();
    if (n > 0) {
      this.logger.log(`Trash cleanup: removed ${n} expired project(s) past 24h retention`);
    }
  }

  /**
   * Settings that change what is stored in the project's database: team owners and admins only.
   * A request made with the project's service key carries no user and is already full access.
   */
  async assertOwnerOrAdmin(teamId: string, userId: string | undefined): Promise<void> {
    if (!userId) return;
    const role = await this.assertTeamMember(teamId, userId);
    if (role !== 'OWNER' && role !== 'ADMIN') {
      throw new ForbiddenException(coded('ORGANIZATION_ADMIN_ONLY', 'Only an organization owner or admin can change this'));
    }
  }

  private async assertTeamMember(teamId: string, userId: string) {
    // Only a string is an id: `?teamId[not]=x` arrives as an object, which Prisma reads as an operator.
    if (typeof teamId !== 'string' || !teamId) throw new ForbiddenException(coded('TEAM_NOT_SPECIFIED', 'No team specified'));
    const m = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!m) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    return m.role;
  }

  /** A flag that has always been enforced (canResetDbPassword): the stored row, else the role defaults. */
  private async assertTeamPermission(
    teamId: string,
    userId: string,
    permission: PermissionKey,
  ) {
    if (!teamId) throw new ForbiddenException(coded('TEAM_NOT_SPECIFIED', 'No team specified'));
    const member = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!member) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));

    if (!(await roleAllows(this.prisma, teamId, member.role, permission))) {
      throw new ForbiddenException(
        coded('TEAM_PERMISSION_REQUIRED', `Your role does not have the "${permission}" permission in this team`, { permission }),
      );
    }
  }

  private assertStrongDbPassword(password: string) {
    if (password.length < 8) {
      throw new BadRequestException(coded('DB_PASSWORD_SHORT', 'Password must be at least 8 characters'));
    }
    if (!/[a-z]/.test(password)) {
      throw new BadRequestException(coded('DB_PASSWORD_LOWERCASE', 'Password must include a lowercase letter'));
    }
    if (!/[A-Z]/.test(password)) {
      throw new BadRequestException(coded('DB_PASSWORD_UPPERCASE', 'Password must include an uppercase letter'));
    }
    if (!/[0-9]/.test(password)) {
      throw new BadRequestException(coded('DB_PASSWORD_NUMBER', 'Password must include a number'));
    }
    if (!/[^A-Za-z0-9]/.test(password)) {
      throw new BadRequestException(coded('DB_PASSWORD_SPECIAL', 'Password must include a special character'));
    }
    if (/\s/.test(password)) {
      throw new BadRequestException(coded('DB_PASSWORD_SPACES', 'Password must not contain spaces'));
    }
  }

  /**
   * Rename a project database and return the name it has afterwards. Clients that reconnect between
   * the disconnect and the rename make Postgres refuse it, so that is tried again; if it stays refused
   * the old name is returned, and the caller stores what is true instead of what it asked for.
   */
  private async renameDatabase(oldName: string, newName: string, projectId?: string): Promise<string> {
    const sanitizedOld = oldName.replace(/[^a-z0-9_]/g, '');
    const sanitizedNew = newName.replace(/[^a-z0-9_]/g, '');
    if (sanitizedOld === sanitizedNew) return oldName;
    const pool = this.getAdminPool();
    const client = await pool.connect();
    // A stream from the database log must not reconnect while the database changes its name.
    if (projectId) await this.walLifecycle?.hold(projectId);
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          // Our log slots keep a walsender connected and would make the rename fail.
          await this.walLifecycle?.beforeDatabaseGone(client, sanitizedOld);
          // Terminate all active connections to the DB before renaming
          await client.query(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [sanitizedOld],
          );
          await client.query(`ALTER DATABASE "${sanitizedOld}" RENAME TO "${sanitizedNew}"`);
          this.logger.log(`Database renamed: "${sanitizedOld}" → "${sanitizedNew}"`);
          return newName;
        } catch (err: any) {
          this.logger.warn(`Failed to rename database "${sanitizedOld}" to "${sanitizedNew}": ${err.message}`);
          if (err?.code === '55006' && attempt < 3) continue; // object_in_use
          break;
        }
      }
      const { rows } = await client.query<{ name: string }>(
        'SELECT datname AS name FROM pg_database WHERE datname = ANY($1::text[])',
        [[sanitizedOld, sanitizedNew]],
      );
      return onlyNewNameExists(rows, sanitizedOld, sanitizedNew) ? newName : oldName;
    } finally {
      client.release();
      await pool.end();
      if (projectId) await this.walLifecycle?.release(projectId);
    }
  }

  /** The same for the project's login role: returns the name the role has afterwards. */
  private async renameDatabaseUser(oldName: string, newName: string): Promise<string> {
    const sanitizedOld = oldName.replace(/[^a-z0-9_]/g, '');
    const sanitizedNew = newName.replace(/[^a-z0-9_]/g, '');
    if (sanitizedOld === sanitizedNew) return oldName;
    const pool = this.getAdminPool();
    const client = await pool.connect();
    try {
      try {
        await client.query(`ALTER USER "${sanitizedOld}" RENAME TO "${sanitizedNew}"`);
        return newName;
      } catch (err: any) {
        this.logger.warn(`Failed to rename database user "${sanitizedOld}" to "${sanitizedNew}": ${err.message}`);
      }
      const { rows } = await client.query<{ name: string }>(
        'SELECT rolname AS name FROM pg_roles WHERE rolname = ANY($1::text[])',
        [[sanitizedOld, sanitizedNew]],
      );
      return onlyNewNameExists(rows, sanitizedOld, sanitizedNew) ? newName : oldName;
    } finally {
      client.release();
      await pool.end();
    }
  }

  private async createDatabase(dbName: string) {
    const pool = this.getAdminPool({ setup: true });
    const client = await pool.connect();
    try {
      const sanitized = dbName.replace(/[^a-z0-9_]/g, '');
      await client.query(`CREATE DATABASE "${sanitized}"`);
      await client.query(`REVOKE CONNECT ON DATABASE "${sanitized}" FROM PUBLIC`);
      this.logger.log(`Database "${sanitized}" created (public connect revoked)`);
    } catch (err: any) {
      if (err.code === '42P04') {
        this.logger.warn(`Database "${dbName}" already exists`);
        // A retried create (the first attempt made the database, then failed) must still close
        // it to PUBLIC, or every other tenant's role could connect to it (#339).
        await client.query(`REVOKE CONNECT ON DATABASE "${dbName.replace(/[^a-z0-9_]/g, '')}" FROM PUBLIC`);
        return;
      }
      throw new InternalServerErrorException(coded('PROJECT_DATABASE_FAILED', 'Failed to create database'));
    } finally {
      client.release();
      await pool.end();
    }
  }

  private async createDatabaseUser(username: string, password: string, dbName: string) {
    const pool = this.getAdminPool({ setup: true });
    const client = await pool.connect();
    const sanitizedUser = username.replace(/[^a-z0-9_]/g, '');
    const sanitizedDb = dbName.replace(/[^a-z0-9_]/g, '');

    try {
      // A role that is already there (a retried create, or a repair of a lost database) still needs
      // its rights on this database: without them the project cannot connect to it.
      await client.query(`CREATE USER "${sanitizedUser}" WITH PASSWORD '${password.replace(/'/g, "''")}'`).catch((err: any) => {
        if (err?.code !== '42710') throw err;
        this.logger.warn(`User "${sanitizedUser}" already exists`);
      });
      await client.query(`GRANT CONNECT ON DATABASE "${sanitizedDb}" TO "${sanitizedUser}"`);
      // Hosted vendor CLI / Prisma migrate may create migration schemas — needs DB-level CREATE.
      await client.query(`GRANT CREATE ON DATABASE "${sanitizedDb}" TO "${sanitizedUser}"`);
      this.logger.log(`User "${sanitizedUser}" ready`);
    } catch (err: any) {
      throw new InternalServerErrorException(coded('PROJECT_DATABASE_USER_FAILED', `Failed to create database user: ${err.message}`, { reason: err.message }));
    } finally {
      client.release();
      await pool.end();
    }

    const projectPool = new Pool({
      host: this.config.get('database.host'),
      ssl: platformPgSsl(this.config.get('database.host')),
      port: this.config.get('database.port'),
      user: this.config.get('database.user'),
      password: this.config.get('database.password'),
      database: sanitizedDb,
      connectionTimeoutMillis: 10_000,
      statement_timeout: SETUP_STATEMENT_TIMEOUT_MS,
    });
    const projectClient = await projectPool.connect();
    try {
      await projectClient.query(`GRANT ALL PRIVILEGES ON SCHEMA public TO "${sanitizedUser}"`);
      await projectClient.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO "${sanitizedUser}"`);
      await projectClient.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO "${sanitizedUser}"`);
      await projectClient.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO "${sanitizedUser}"`);
      // Browser-shippable roles may not call functions that run their argument as SQL.
      // Best effort: only a superuser connection can change pg_catalog functions.
      try {
        await projectClient.query(restrictSqlExecFunctionsSql(sanitizedUser));
      } catch (err: any) {
        this.logger.warn(`Could not restrict SQL-executing functions in "${sanitizedDb}": ${err.message}`);
      }
    } finally {
      projectClient.release();
      await projectPool.end();
    }
  }

  /**
   * Teardown step: remove the project's database, and let a failure stop the teardown before the
   * project row is deleted. The row is the only record of which database it owns; deleting it after a
   * failed removal leaves an orphan database nobody can find (disk guard). The project is already in
   * the trash (DELETED) at every call site, so it stays there and the hourly purge retries it. A
   * database that is already gone is not a failure (the statement is IF EXISTS), so it never blocks
   * deletion.
   */
  private async dropDatabaseOrKeepRow(project: { id: string; name: string; dbName: string }): Promise<void> {
    try {
      await this.dropDatabase(project.dbName);
    } catch (err: any) {
      const reason = err?.message ?? String(err);
      this.logger.error(
        `Teardown: could not remove database "${project.dbName}" of project "${project.name}" (${project.id}): ${reason}. ` +
          'The project row is kept in the trash for the next purge run; the database is not orphaned.',
      );
      throw new Error(`could not remove database "${project.dbName}": ${reason}`);
    }
  }

  private async dropDatabaseUser(username: string) {
    const pool = this.getAdminPool();
    const client = await pool.connect();
    const sanitized = username.replace(/[^a-z0-9_]/g, '');
    try {
      await client.query(`DROP USER IF EXISTS "${sanitized}"`);
      this.logger.log(`User "${sanitized}" dropped`);
    } catch (err: any) {
      this.logger.warn(`Failed to drop user "${sanitized}": ${err.message}`);
    } finally {
      client.release();
      await pool.end();
    }
  }

  private async dropDatabase(dbName: string) {
    const pool = this.getAdminPool();
    const client = await pool.connect();
    try {
      const sanitized = dbName.replace(/[^a-z0-9_]/g, '');
      // A logical slot in the database makes DROP DATABASE fail; ours go first.
      await this.walLifecycle?.beforeDatabaseGone(client, sanitized);
      await client.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [sanitized],
      );
      // FORCE: a pooler that reconnected since the line above must not make the drop fail.
      await client.query(`DROP DATABASE IF EXISTS "${sanitized}" WITH (FORCE)`);
      this.logger.log(`Database "${sanitized}" dropped`);
    } finally {
      client.release();
      await pool.end();
    }
  }

  private async createDatabaseOnHost(
    dbName: string,
    host: string,
    port: number,
    adminUser: string,
    adminPassword: string,
  ) {
    const pool = new Pool({ host, port, ssl: platformPgSsl(host), user: adminUser, password: adminPassword, database: 'postgres' });
    const client = await pool.connect();
    try {
      const sanitized = dbName.replace(/[^a-z0-9_]/g, '');
      await client.query(`CREATE DATABASE "${sanitized}"`);
      await client.query(`REVOKE CONNECT ON DATABASE "${sanitized}" FROM PUBLIC`);
      this.logger.log(`Database "${sanitized}" created on ${host} (public connect revoked)`);
    } catch (err: any) {
      if (err.code === '42P04') {
        this.logger.warn(`Database "${dbName}" already exists on ${host}`);
        // A retried create (the first attempt made the database, then failed) must still close
        // it to PUBLIC, or every other tenant's role could connect to it (#339).
        await client.query(`REVOKE CONNECT ON DATABASE "${dbName.replace(/[^a-z0-9_]/g, '')}" FROM PUBLIC`);
        return;
      }
      throw new InternalServerErrorException(coded('PROJECT_DATABASE_FAILED', 'Failed to create database'));
    } finally {
      client.release();
      await pool.end();
    }
  }

  private async createDatabaseUserOnHost(
    username: string,
    password: string,
    dbName: string,
    host: string,
    port: number,
    adminUser: string,
    adminPassword: string,
  ) {
    const pool = new Pool({ host, port, ssl: platformPgSsl(host), user: adminUser, password: adminPassword, database: 'postgres' });
    const client = await pool.connect();
    const sanitizedUser = username.replace(/[^a-z0-9_]/g, '');
    const sanitizedDb = dbName.replace(/[^a-z0-9_]/g, '');
    try {
      // A role that is already there (a retried create, or a repair of a lost database) still needs
      // its rights on this database: without them the project cannot connect to it.
      await client.query(`CREATE USER "${sanitizedUser}" WITH PASSWORD '${password.replace(/'/g, "''")}'`).catch((err: any) => {
        if (err?.code !== '42710') throw err;
        this.logger.warn(`User "${sanitizedUser}" already exists`);
      });
      await client.query(`GRANT CONNECT ON DATABASE "${sanitizedDb}" TO "${sanitizedUser}"`);
      await client.query(`GRANT CREATE ON DATABASE "${sanitizedDb}" TO "${sanitizedUser}"`);
      this.logger.log(`User "${sanitizedUser}" ready on ${host}`);
    } catch (err: any) {
      throw new InternalServerErrorException(coded('PROJECT_DATABASE_USER_FAILED', `Failed to create database user: ${err.message}`, { reason: err.message }));
    } finally {
      client.release();
      await pool.end();
    }

    const projectPool = new Pool({ host, port, ssl: platformPgSsl(host), user: adminUser, password: adminPassword, database: sanitizedDb });
    const projectClient = await projectPool.connect();
    try {
      await projectClient.query(`GRANT ALL PRIVILEGES ON SCHEMA public TO "${sanitizedUser}"`);
      await projectClient.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO "${sanitizedUser}"`);
      await projectClient.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO "${sanitizedUser}"`);
      await projectClient.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO "${sanitizedUser}"`);
    } finally {
      projectClient.release();
      await projectPool.end();
    }
  }

  /**
   * Ensures the project DB role can create schemas for vendor migration tooling / Prisma migrate.
   * Idempotent. Only applies on the shared control-plane Postgres (matches POSTGRES_HOST/PORT in env).
   */
  async ensureProjectMigrationGrants(
    projectId: string,
    userId?: string,
    opts?: { skipTeamAssert?: boolean },
  ): Promise<void> {
    if (!userId && !opts?.skipTeamAssert) {
      return;
    }
    const row = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: {
        teamId: true,
        dbHost: true,
        dbPort: true,
        dbUser: true,
        dbName: true,
        infrastructure: DEDICATED_ADMIN_SELECT,
      },
    });
    if (!row) return;
    if (userId) {
      await this.assertTeamMember(row.teamId, userId);
    }
    const cfgHost = this.config.get<string>('database.host')!;
    const cfgPort = Number(this.config.get<number>('database.port'));
    const onShared = row.dbHost === cfgHost && Number(row.dbPort) === cfgPort;
    // A dedicated instance is granted through its own admin login; one without a record is skipped as before.
    if (!onShared && !(row.infrastructure?.pgAdminUser && row.infrastructure?.pgAdminPassword)) {
      return;
    }
    const sanitizedDb = row.dbName.replace(/[^a-z0-9_]/g, '');
    const sanitizedUser = row.dbUser.replace(/[^a-z0-9_]/g, '');
    const pool = this.projectAdminPool(row);
    const client = await pool.connect();
    try {
      await client.query(`GRANT CREATE ON DATABASE "${sanitizedDb}" TO "${sanitizedUser}"`);
    } catch (err: any) {
      this.logger.warn(
        `ensureProjectMigrationGrants failed for ${projectId}: ${err?.message || err}`,
      );
    } finally {
      client.release();
      await pool.end();
    }
  }

  private readonly dbSizes = new DbSizeCache((names) => this.measureDbSizes(names));

  private async measureDbSizes(names: string[]): Promise<Map<string, number>> {
    const pool = this.getAdminPool();
    try {
      const { rows } = await pool.query<{ datname: string; size_bytes: string }>(
        `SELECT datname, pg_database_size(datname)::bigint AS size_bytes
           FROM pg_database
          WHERE datname = ANY($1::text[])`,
        [names],
      );
      return new Map(rows.map((r) => [r.datname, Number(r.size_bytes)]));
    } finally {
      await pool.end();
    }
  }

  private getAdminPool(opts: { setup?: boolean } = {}): Pool {
    return new Pool({
      host: this.config.get('database.host'),
      ssl: platformPgSsl(this.config.get('database.host')),
      port: this.config.get('database.port'),
      user: this.config.get('database.user'),
      password: this.config.get('database.password'),
      database: 'postgres',
      // An unreachable server fails the step instead of holding it until the OS gives up.
      connectionTimeoutMillis: 10_000,
      // Setup statements (and lock waits) are cancelled by the server instead of hanging (#178).
      ...(opts.setup ? { statement_timeout: SETUP_STATEMENT_TIMEOUT_MS } : {}),
    });
  }

  /**
   * An admin pool on the server a project lives on: exactly getAdminPool() on the shared cluster
   * (and wherever no dedicated admin login is recorded, as before); the dedicated instance's own
   * admin login otherwise.
   */
  private projectAdminPool(project: ProjectHostRef): Pool {
    const login = projectAdminLogin(project, this.sharedAdminTarget());
    const shared = this.sharedAdminTarget();
    if (!login || (login.host === shared.host && Number(login.port) === Number(shared.port))) return this.getAdminPool();
    return new Pool({
      host: login.host,
      ssl: platformPgSsl(login.host),
      port: login.port,
      user: login.user,
      password: login.password,
      database: 'postgres',
      connectionTimeoutMillis: 10_000,
    });
  }

  /** The platform's own admin credentials for the shared cluster. */
  private sharedAdminTarget(): AdminTarget {
    return {
      host: this.config.get<string>('database.host')!,
      port: Number(this.config.get<number>('database.port')),
      user: this.config.get<string>('database.user')!,
      password: this.config.get<string>('database.password')!,
    };
  }

  /**
   * Read-only companion role for a freshly created database. Never fatal: a
   * project is worth more than its reporting credential, and the Connection
   * page can create the role later.
   */
  private async provisionReadonlyRole(
    target: AdminTarget,
    dbName: string,
    ownerUser: string,
  ): Promise<{ user: string; password: string } | null> {
    if (this.config.get<boolean>('provisioning.readonlyRole') === false) return null;
    const readonlyRole = readonlyRoleNameFor(ownerUser);
    const password = randomBytes(24).toString('base64url');
    try {
      await this.readonlyRole.provision({ ...target, dbName, ownerUser, readonlyRole, rolePassword: password });
      return { user: readonlyRole, password };
    } catch (err: any) {
      this.logger.error(
        `Read-only role for "${dbName}" could not be created: ${err?.message || err}`,
      );
      return null;
    }
  }

  /**
   * statement_timeout 60s and idle_in_transaction_session_timeout 5min on a new project's login
   * roles (#450, see role-timeouts.ts). Never fatal: the project works without them, and
   * scripts/set-role-timeouts.ts writes whatever is missing.
   */
  private async applyNewRoleTimeouts(target: AdminTarget, roles: Array<string | null | undefined>): Promise<void> {
    const names = roles.filter((r): r is string => !!r);
    if (!names.length) return;
    const pool = new Pool({ ...target, ssl: platformPgSsl(target.host), database: 'postgres', max: 1, connectionTimeoutMillis: 10_000 });
    try {
      for (const role of names) {
        for (const sql of roleTimeoutStatements(role)) await pool.query(sql);
      }
    } catch (err: any) {
      this.logger.warn(`Session timeouts not set on the roles of a new project (${names.join(', ')}): ${err?.message || err}`);
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  /** Teardown helper: the companion role is cluster-level, so it outlives DROP DATABASE. */
  private async dropReadonlyRoleQuietly(readonlyRole: string | null | undefined): Promise<void> {
    if (!readonlyRole) return;
    await this.readonlyRole
      .drop({ ...this.sharedAdminTarget(), readonlyRole })
      .catch((err) =>
        this.logger.warn(`Read-only role "${readonlyRole}" cleanup failed: ${err?.message || err}`),
      );
  }

  /* ─────────────────────────── RLS bootstrap ─────────────────────────── */

  private _rlsBootstrapSqlCache: string | null = null;

  private loadRlsBootstrapSql(): string {
    if (this._rlsBootstrapSqlCache) return this._rlsBootstrapSqlCache;
    // At runtime (after `nest build`) this file lives next to the compiled
    // projects.service.js under sql/rls-bootstrap.sql. During `start:dev`
    // (ts-node) __dirname is the ts source folder. Both paths work.
    const candidate = join(__dirname, 'sql', 'rls-bootstrap.sql');
    const sql = readFileSync(candidate, 'utf8');
    this._rlsBootstrapSqlCache = sql;
    return sql;
  }

  /**
   * Install anon/authenticated/service_role roles, the `auth` schema and
   * helper functions into a project DB on the shared/control-plane Postgres.
   * Idempotent — safe to call on existing databases.
   */
  /**
   * The advisor's starter tables (#240), created as the project owner so the project's
   * grants and default privileges apply as to any table the owner makes. Best-effort: a
   * failure is logged and reported in the activity feed; the project itself is ready.
   */
  private async createStarterTables(
    projectId: string,
    userId: string,
    target: AdminTarget,
    dbName: string,
    dbUser: string,
    key: StarterKey,
  ): Promise<void> {
    const owner = dbUser.replace(/[^a-z0-9_]/g, '');
    const pool = new Pool({
      host: target.host,
      ssl: platformPgSsl(target.host),
      port: target.port,
      user: target.user,
      password: target.password,
      database: dbName.replace(/[^a-z0-9_]/g, ''),
      max: 1,
      statement_timeout: 30_000,
    });
    try {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL ROLE "${owner}"`);
        for (const stmt of starterSql(key)) await client.query(stmt);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
      await this.activity.append(projectId, {
        userId,
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: `Starter tables created: ${starterTables(key).join(', ')}`,
      });
    } catch (err: any) {
      this.logger.warn(`Starter tables (${key}) for ${projectId} failed: ${err?.message ?? err}`);
      await this.activity
        .append(projectId, {
          userId,
          kind: ProjectActivityKind.PROJECT_UPDATED,
          title: 'Starter tables could not be created',
          detail: 'The project is ready but empty. Create the tables from the SQL editor.',
        })
        .catch(() => undefined);
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  async applyRlsBootstrap(
    dbName: string,
    dbUser: string,
    flags: DataAccessFlags = withDataAccessDefaults(),
    opts: { setup?: boolean } = {},
  ): Promise<void> {
    const sanitizedDb = dbName.replace(/[^a-z0-9_]/g, '');
    const sanitizedUser = dbUser.replace(/[^a-z0-9_]/g, '');

    const pool = new Pool({
      host: this.config.get('database.host'),
      ssl: platformPgSsl(this.config.get('database.host')),
      port: this.config.get('database.port'),
      user: this.config.get('database.user'),
      password: this.config.get('database.password'),
      database: sanitizedDb,
      connectionTimeoutMillis: 10_000,
      // Only a new project's setup is bounded; re-applying it on an existing database may take longer.
      ...(opts.setup ? { statement_timeout: SETUP_STATEMENT_TIMEOUT_MS } : {}),
    });
    try {
      await this.runRlsBootstrap(pool, sanitizedUser, flags);
      this.logger.log(`RLS bootstrap applied to "${sanitizedDb}"`);
    } catch (err: any) {
      this.logger.error(
        `RLS bootstrap failed for "${sanitizedDb}": ${err.message}`,
        err.stack,
      );
      throw new InternalServerErrorException(
        coded('PROJECT_RLS_BOOTSTRAP_FAILED', `Failed to apply RLS bootstrap: ${err.message}`, { reason: err.message }),
      );
    } finally {
      await pool.end();
    }
  }

  /** Same as applyRlsBootstrap but targets a dedicated-host DB. */
  async applyRlsBootstrapOnHost(
    dbName: string,
    dbUser: string,
    host: string,
    port: number,
    adminUser: string,
    adminPassword: string,
    flags: DataAccessFlags = withDataAccessDefaults(),
  ): Promise<void> {
    const sanitizedDb = dbName.replace(/[^a-z0-9_]/g, '');
    const sanitizedUser = dbUser.replace(/[^a-z0-9_]/g, '');

    const pool = new Pool({
      host,
      ssl: platformPgSsl(host),
      port,
      user: adminUser,
      password: adminPassword,
      database: sanitizedDb,
    });
    try {
      await this.runRlsBootstrap(pool, sanitizedUser, flags);
      this.logger.log(`RLS bootstrap applied to "${sanitizedDb}" on ${host}`);
    } catch (err: any) {
      this.logger.error(
        `RLS bootstrap failed for "${sanitizedDb}" on ${host}: ${err.message}`,
        err.stack,
      );
      throw new InternalServerErrorException(
        coded('PROJECT_RLS_BOOTSTRAP_FAILED', `Failed to apply RLS bootstrap: ${err.message}`, { reason: err.message }),
      );
    } finally {
      await pool.end();
    }
  }

  /**
   * Put back whatever a live project is missing underneath it.
   *
   * Two projects were found ACTIVE in the dashboard with no database at all:
   * every request against them failed and their nightly backup had been
   * failing for months. Creation is transactional today — the row is written
   * only once the database and the realm both exist — so nothing creates that
   * state any more, but the projects left in it had no way back short of
   * hand-written SQL on the server.
   *
   * Only ever additive: each step first asks whether the thing is already
   * there. A project with everything in place comes back with an empty
   * `created` list, so this is safe to run twice.
   *
   * Recreating the realm issues new clients, so the project's anon and service
   * keys change and anything holding the old ones must be updated. That is
   * reported in the result rather than hidden.
   */
  async repairProvisioning(projectId: string): Promise<{
    projectId: string;
    created: string[];
    alreadyPresent: string[];
    keysRotated: boolean;
  }> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: {
        id: true,
        slug: true,
        dbName: true,
        dbHost: true,
        dbPort: true,
        dbUser: true,
        dbPassword: true,
        keycloakRealm: true,
        autoGrantNewTables: true,
        rlsOnNewTables: true,
      },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    const cfgHost = this.config.get<string>('database.host');
    const cfgPort = Number(this.config.get<number>('database.port'));
    if (project.dbHost !== cfgHost || Number(project.dbPort) !== cfgPort) {
      // A dedicated project's database lives inside its own container, whose
      // admin credentials this service does not hold.
      throw new BadRequestException(
        'This project runs on a dedicated database host; repair it through the provisioning flow',
      );
    }

    const created: string[] = [];
    const alreadyPresent: string[] = [];

    const pool = this.getAdminPool();
    const existing = await pool.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datname = $1',
      [project.dbName],
    );
    if (existing.rowCount === 0) {
      await this.createDatabase(project.dbName);
      await this.createDatabaseUser(project.dbUser, project.dbPassword, project.dbName);
      await this.applyRlsBootstrap(project.dbName, project.dbUser, dataAccessOf(project));
      created.push('database', 'database user', 'row-level security bootstrap');
      this.logger.warn(`Repaired missing database "${project.dbName}" for project ${project.slug}`);
    } else {
      alreadyPresent.push('database');
    }

    let keysRotated = false;
    if (project.keycloakRealm) {
      // Only a clean not-found: making a realm again would replace the one that is there, users included.
      const realmThere = await this.keycloak.getRealmState(project.keycloakRealm).then((state) => state !== 'missing', () => true);
      if (!realmThere) {
        await this.keycloak.createRealm(project.keycloakRealm, { registrationAllowed: await this.allowSignupOf(project.id) });
        const clients = await this.keycloak.createClients(project.keycloakRealm);
        await this.prisma.project.update({
          where: { id: project.id },
          data: { anonKey: clients.anonKey, serviceKey: clients.serviceKey },
        });
        created.push('authentication realm', 'anon and service clients');
        keysRotated = true;
        this.logger.warn(
          `Repaired missing realm "${project.keycloakRealm}" for project ${project.slug}; API keys were reissued`,
        );
      } else {
        alreadyPresent.push('authentication realm');
      }
    }

    if (created.length > 0) {
      await this.activity.append(project.id, {
        kind: ProjectActivityKind.PROJECT_UPDATED,
        title: 'Missing infrastructure restored',
        detail: created.join(', ') + (keysRotated ? '; the project API keys were reissued' : ''),
      });
    }

    return { projectId: project.id, created, alreadyPresent, keysRotated };
  }

  /**
   * Idempotent re-application triggered by the admin UI / backfill script.
   * Looks up the project, runs the bootstrap (whose SQL ends in a sentinel
   * SET ROLE round-trip — so silent failure is impossible), stamps
   * `rlsBootstrappedAt`, then runs `diagnoseRls` for an independent post-flight
   * check. The structured return surfaces enough state for callers to decide
   * whether to retry the original request or escalate to a human.
   */
  async ensureRlsBootstrap(
    projectId: string,
  ): Promise<RlsBootstrapResult> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: {
        id: true,
        dbName: true,
        dbHost: true,
        dbPort: true,
        dbUser: true,
        dbPassword: true,
        autoGrantNewTables: true,
        rlsOnNewTables: true,
      },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    const cfgHost = this.config.get<string>('database.host');
    const cfgPort = Number(this.config.get<number>('database.port'));

    if (!(project.dbHost === cfgHost && Number(project.dbPort) === cfgPort)) {
      // Dedicated host — we don't have cached admin creds here.
      // The infra service owns those; for now we just refuse and log.
      throw new InternalServerErrorException(
        'RLS bootstrap for dedicated-host projects must be invoked via the provisioning flow',
      );
    }

    // The SQL itself contains the sentinel; if grants are missing it raises
    // SQLSTATE 42501 with a detailed message. We let that bubble up so callers
    // see the real reason instead of a generic "bootstrap failed".
    await this.applyRlsBootstrap(project.dbName, project.dbUser, dataAccessOf(project));

    // Independent post-flight: connect AS the project owner and try SET ROLE
    // for each of anon/authenticated/service_role. Mirrors what the data API
    // does at request time.
    const diagnose = await this.diagnoseRls(projectId);

    if (diagnose.sentinelPassed) {
      await this.prisma.$executeRawUnsafe(
        `UPDATE "projects" SET "rls_bootstrapped_at" = NOW() WHERE "id" = $1`,
        project.id,
      );
    } else {
      // Don't stamp rls_bootstrapped_at when the sentinel says we're broken —
      // that mark is what the backfill script and the data API treat as
      // "this project is healthy", and stamping it on a failed run is exactly
      // how legacy projects ended up wedged.
      this.logger.error(
        `ensureRlsBootstrap: sentinel failed for project ${projectId} after ` +
          `apply succeeded. Roles missing: ${diagnose.failedRoles.join(', ') || 'n/a'}.`,
      );
    }

    return {
      bootstrappedAt: new Date(),
      sentinelPassed: diagnose.sentinelPassed,
      rolesPresent: diagnose.rolesPresent,
      failedRoles: diagnose.failedRoles,
      currentUser: diagnose.currentUser,
    };
  }

  /**
   * Read-only diagnostic. Connects to the project DB twice:
   *   1. As the control-plane admin, to read pg_roles + pg_auth_members.
   *   2. As the project's connecting user (the same one the data API uses),
   *      to try SET ROLE for each of anon/authenticated/service_role.
   * Returned shape is intended to be exposed via GET /projects/:id/rls-diagnose
   * so support can answer "why is this project's data API 500-ing" in one call
   * without shelling into the DB.
   */
  async diagnoseRls(projectId: string): Promise<RlsDiagnostic> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { id: true, dbName: true, dbHost: true, dbPort: true, dbUser: true, dbPassword: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    const cfgHost = this.config.get<string>('database.host');
    const cfgPort = Number(this.config.get<number>('database.port'));
    const onSharedHost = project.dbHost === cfgHost && Number(project.dbPort) === cfgPort;

    const sanitizedDb = project.dbName.replace(/[^a-z0-9_]/g, '');
    const sanitizedUser = project.dbUser.replace(/[^a-z0-9_]/g, '');

    // Step 1: admin pool — only available on shared host.
    const targetRoles = ['anon', 'authenticated', 'service_role'] as const;
    const rolesPresent: string[] = [];
    const memberships: Record<string, string[]> = {};
    if (onSharedHost) {
      const adminPool = new Pool({
        host: cfgHost,
        ssl: platformPgSsl(cfgHost),
        port: cfgPort,
        user: this.config.get('database.user'),
        password: this.config.get('database.password'),
        database: sanitizedDb,
      });
      try {
        const adminClient = await adminPool.connect();
        try {
          const rolesQ = await adminClient.query<{ rolname: string }>(
            `SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])`,
            [[...targetRoles, sanitizedUser]],
          );
          for (const row of rolesQ.rows) rolesPresent.push(row.rolname);

          const memQ = await adminClient.query<{ member: string; role: string }>(
            `SELECT m.rolname AS member, r.rolname AS role
             FROM pg_auth_members am
             JOIN pg_roles m ON m.oid = am.member
             JOIN pg_roles r ON r.oid = am.roleid
             WHERE m.rolname = $1 OR r.rolname = ANY($2::text[])`,
            [sanitizedUser, [...targetRoles]],
          );
          for (const row of memQ.rows) {
            (memberships[row.member] ||= []).push(row.role);
          }
        } finally {
          adminClient.release();
        }
      } catch (err: any) {
        this.logger.warn(
          `diagnoseRls: admin probe failed for project ${projectId}: ${err.message}`,
        );
      } finally {
        await adminPool.end();
      }
    }

    // Step 2: connect AS the project owner and try SET ROLE for each target.
    const setRoleResults: Record<string, { ok: boolean; error?: string }> = {};
    let currentUser: string | null = null;
    const failedRoles: string[] = [];
    const projectPool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      statement_timeout: 5_000,
    });
    try {
      const c = await projectPool.connect();
      try {
        const cu = await c.query<{ current_user: string }>(`SELECT current_user`);
        currentUser = cu.rows[0]?.current_user ?? null;

        for (const role of targetRoles) {
          await c.query('BEGIN');
          try {
            await c.query(`SET LOCAL ROLE "${role}"`);
            await c.query(`SELECT 1`);
            setRoleResults[role] = { ok: true };
          } catch (err: any) {
            setRoleResults[role] = {
              ok: false,
              error: `${err.code ?? '?'}: ${err.message}`,
            };
            failedRoles.push(role);
          } finally {
            try { await c.query('ROLLBACK'); } catch { /* noop */ }
          }
        }
      } finally {
        c.release();
      }
    } catch (err: any) {
      this.logger.warn(
        `diagnoseRls: project-owner probe failed for ${projectId}: ${err.message}`,
      );
      // Mark all roles as failed if we couldn't even connect.
      for (const role of targetRoles) {
        if (!(role in setRoleResults)) {
          setRoleResults[role] = { ok: false, error: `connect failed: ${err.message}` };
          failedRoles.push(role);
        }
      }
    } finally {
      await projectPool.end();
    }

    return {
      projectId,
      onSharedHost,
      currentUser,
      connectingUser: project.dbUser,
      rolesPresent,
      memberships,
      setRoleResults,
      failedRoles,
      sentinelPassed: failedRoles.length === 0,
    };
  }

  private async runRlsBootstrap(pool: Pool, sanitizedUser: string, flags: DataAccessFlags): Promise<void> {
    const template = this.loadRlsBootstrapSql();
    if (!/^[a-z0-9_]+$/.test(sanitizedUser)) {
      throw new BadRequestException('Invalid project owner identifier');
    }
    const sql = renderRlsBootstrap(template, sanitizedUser, flags, { reducedGrants: safeDataAccessDefaultsEnabled() });

    const client = await pool.connect();
    try {
      // One query, one transaction: the bootstrap grants SELECT on all of `public` to anon,
      // and the statistics views must never be committed in that state (#408).
      await client.query(`${sql}\n${LOCK_STATEMENT_STATS_SQL}`);
    } finally {
      client.release();
    }
  }

  /**
   * Allocate stable Postgres identifiers for a new project. They are not derived from the
   * project name/slug so renaming the project has no effect on connection strings. Existing
   * projects (created with slug-based names) are not migrated.
   */
  private async uniqueDatabaseNameAndUser(): Promise<{ dbName: string; dbUser: string }> {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const nameToken = randomBytes(8).toString('hex');
      const userToken = randomBytes(8).toString('hex');
      const dbName = `kb_${nameToken}`;
      const dbUser = `kb_user_${userToken}`;
      const clash = await this.prisma.project.findFirst({
        where: { OR: [{ dbName }, { dbUser }] },
        select: { id: true },
      });
      if (!clash) {
        return { dbName, dbUser };
      }
    }
    throw new InternalServerErrorException(coded('PROJECT_DATABASE_NAME_FAILED', 'Could not allocate unique database name and user'));
  }

  private toSlug(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
  }

  /**
   * Slugs are globally unique (they seed realm and resource names), so two
   * customers can collide on the same project name. Every slug carries a
   * short random suffix — uniform across all projects, no cross-tenant
   * name leak, no races under concurrent creates. Existing slugs are
   * never rewritten retroactively.
   */
  private async uniqueSlug(base: string): Promise<string> {
    // Keep room for the suffix so realm/db names stay comfortably bounded.
    const trimmedBase = base.slice(0, 48);

    // Every project gets a suffix — uniform identity, zero cross-tenant
    // information leak, and restores/renames can never collide.
    for (let attempt = 0; attempt < 5; attempt++) {
      const suffix = randomBytes(4).toString('base64url')
        .replace(/[^a-zA-Z0-9]/g, '')
        .toLowerCase()
        .slice(0, 6)
        .padEnd(6, '0');
      const candidate = `${trimmedBase}_${suffix}`;
      const found = await this.prisma.project.findFirst({
        where: { slug: candidate },
        select: { id: true },
      });
      if (!found) return candidate;
    }
    // Astronomically unlikely fallback — still random, never sequential.
    return `${trimmedBase}_${randomBytes(8).toString('hex').slice(0, 10)}`;
  }

  private stripDeletedSuffix(value: string): string {
    return value.replace(/_(\d+_)?deleted$/, '');
  }

  /**
   * A project's effective storage prefix (storagePrefix ?? slug) must be unique
   * across active projects — otherwise two projects map to the same MinIO bucket
   * namespace and bucket ownership becomes ambiguous (buckets vanish from one
   * project's list). When a candidate prefix already belongs to another active
   * project, append a short random suffix to keep it unambiguous.
   */
  private async uniqueStoragePrefix(candidate: string, excludeProjectId: string): Promise<string> {
    const clash = await this.prisma.project.findFirst({
      where: {
        status: 'ACTIVE',
        id: { not: excludeProjectId },
        OR: [{ slug: candidate }, { storagePrefix: candidate }],
      },
      select: { id: true },
    });
    if (!clash) return candidate;
    // No hyphen before the suffix: `<candidate>-<hex>` would sit inside the namespace of the
    // project that holds `<candidate>` (bf-x- is a prefix of bf-x-ab12cd-), see bucket-names.ts.
    return `${candidate}${randomBytes(3).toString('hex')}`;
  }

  /**
   * Storage prefix for a new project, or null to use the slug. Physical bucket names are
   * `bf-<prefix>-<bucket>` and the hyphen is ambiguous: when `bf-<slug>-` starts with another
   * project's namespace (any status) or another one starts with it, or it falls in the platform
   * namespace, the project gets a hyphen-free prefix instead (`acmek3j2h1q9w8e7`), so no bucket
   * it ever creates can be read as another project's. Existing projects are never changed.
   */
  private async newProjectStoragePrefix(slug: string): Promise<string | null> {
    const existing = (
      await this.prisma.project.findMany({ select: { slug: true, storagePrefix: true } })
    ).map((p) => p.storagePrefix ?? p.slug);
    if (!prefixIsAmbiguous(slug, existing)) return null;
    const base = slug.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40) || 'p';
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = `${base}${randomBytes(6).toString('hex').slice(0, 8)}`;
      if (!prefixIsAmbiguous(candidate, existing)) return candidate;
    }
    throw new InternalServerErrorException(coded('PROJECT_STORAGE_NAME_FAILED', 'Could not pick a storage namespace for the project; try again'));
  }

  private async uniqueDeletedName(baseName: string): Promise<string> {
    const candidate = `${baseName}_deleted`;
    const existing = await this.prisma.project.findFirst({
      where: { name: candidate },
      select: { id: true },
    });
    if (!existing) return candidate;

    for (let i = 2; i <= 100; i++) {
      const numbered = `${baseName}_${i}_deleted`;
      const found = await this.prisma.project.findFirst({
        where: { name: numbered },
        select: { id: true },
      });
      if (!found) return numbered;
    }
    return `${baseName}_${Date.now()}_deleted`;
  }

  private async uniqueDeletedSlug(baseSlug: string): Promise<string> {
    const candidate = `${baseSlug}_deleted`;
    const existing = await this.prisma.project.findFirst({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!existing) return candidate;

    for (let i = 2; i <= 100; i++) {
      const numbered = `${baseSlug}_${i}_deleted`;
      const found = await this.prisma.project.findFirst({
        where: { slug: numbered },
        select: { id: true },
      });
      if (!found) return numbered;
    }
    return `${baseSlug}_${Date.now()}_deleted`;
  }
}
