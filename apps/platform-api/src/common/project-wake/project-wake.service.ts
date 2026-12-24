import { HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { KeycloakAdminService } from '../../modules/auth/keycloak-admin.service';
import { QuotaExceededException, QuotaService } from '../../modules/billing/quota.service';
import { UsageService } from '../../modules/billing/usage.service';
import { PgBouncerService } from '../../modules/pgbouncer/pgbouncer.service';
import { ProjectActivityKind, ProjectActivityService } from '../../modules/projects/project-activity.service';
import { S3KeysService } from '../../modules/storage/s3-keys.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiKeyCacheService } from '../guards/api-key-cache.service';
import { ProjectHoldFields, isProjectHeld, projectDeactivated, projectActivating } from '../project-hold';
import { RealtimeEventsService } from '../realtime/realtime-events.service';

/** What opening a project touches. Looked up when needed, so this service imports no other module. */
export interface ProjectWakeDeps {
  keycloak?: Pick<KeycloakAdminService, 'getRealmState' | 'enableRealm' | 'disableRealm'>;
  quota?: Pick<QuotaService, 'assertCanCreateProject' | 'takePlanSlot' | 'hasScheduledDowngrade'>;
  usage?: Pick<UsageService, 'recalculateTeamUsage'>;
  pgbouncer?: Pick<PgBouncerService, 'regenerateConfig'>;
  s3Keys?: Pick<S3KeysService, 'syncProjectPolicy'>;
  activity?: Pick<ProjectActivityService, 'append'>;
  realtime?: Pick<RealtimeEventsService, 'publish'>;
  keyCache?: Pick<ApiKeyCacheService, 'invalidateProject'>;
}
/** Tests hand the services over directly. */
export const PROJECT_WAKE_DEPS = 'PROJECT_WAKE_DEPS';

/** What reached the project: a request with its key, a file URL without one, or the start of a social sign-in. */
export type WakeSource = 'key' | 'file' | 'sign_in';

/** `gone`: deleted, or a legacy DEACTIVATED row; the caller answers as for a project it does not know. */
export type WakeOutcome = 'open' | 'gone';

interface OpenableProject extends ProjectHoldFields {
  id: string;
  teamId: string;
  keycloakRealm: string;
  parentProjectId?: string | null;
}

/** Projects of the organization in use once this one is open; null when no plan slot was taken. */
export type PlanSlots = { used: number; max: number | null } | null;

/** The realm is really gone. Only a person's activation may rebuild it: the project gets new keys with it. */
export class SignInMissingError extends Error {}

const WAKE_SELECT = {
  id: true,
  name: true,
  status: true,
  deactivatedAt: true,
  teamId: true,
  parentProjectId: true,
  keycloakRealm: true,
  team: { select: { accountStatus: true } },
} as const;

/** How long a request waits for its project before it is told to come back. The opening goes on. */
const MAX_WAIT_MS = 5_000;
/** A sleeping project answers even when its sign-in is slow to come back. */
const SIGN_IN_WAIT_MS = 3_000;
/** How long a refusal is repeated without asking the database again: steady traffic must cost nothing. */
const REFUSED_FOR_MS = 30_000;
const NOT_READY_FOR_MS = 5_000;
const MAX_REMEMBERED = 5_000;
/** Attempts to count the project again; after them the six-hourly run does it. */
const COUNT_RETRY_MS = [2_000, 15_000, 60_000];
/** A deactivation that was still running when the project opened may close its sign-in afterwards. */
const SETTLE_MS = [0, 3_000, 20_000];

const later = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

/**
 * Opens a closed project: the one path behind a request that reaches it (API key guard, file URLs,
 * social sign-in) and behind a team member's "Activate" (ProjectsService.reactivate).
 *
 * What opening means: sign-in works again, the status turns ACTIVE, the plan slot is taken (only by a
 * project that gave it back), the project counts in the organization's usage again, the pooler and the
 * S3 keys serve it, and open dashboards hear about it. Storage and database size were counted all along,
 * and nothing is back-dated.
 *
 * A request opens a project a person deactivated only while the plan has a free slot and the
 * organization is neither suspended nor about to move to a smaller plan. Never opened here: a project in the trash, one that was never set up,
 * and a legacy DEACTIVATED row (its realm may be gone, and rebuilding it would replace the project's keys).
 */
@Injectable()
export class ProjectWakeService {
  private readonly logger = new Logger(ProjectWakeService.name);
  /** One opening per project at a time in this process; the database decides between processes. */
  private readonly running = new Map<string, Promise<WakeOutcome>>();
  private readonly refused = new Map<string, { error: HttpException; until: number }>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() @Inject(PROJECT_WAKE_DEPS) private readonly given?: ProjectWakeDeps,
  ) {}

  /**
   * Makes sure the project answers, for a request that is entitled to an answer: the caller has checked
   * the key, or that the file is public, or the signature. Throws 423 when it stays closed and 503 when
   * it is not ready within a few seconds.
   */
  async ensureOpen(project: ProjectHoldFields & { id: string; keycloakRealm?: string }, source: WakeSource): Promise<WakeOutcome> {
    if (project.status === 'ACTIVE') return 'open';
    if (this.recentlyRefused(project.id)) throw this.refused.get(project.id)!.error;

    let run = this.running.get(project.id);
    if (!run) {
      run = this.openByRequest(project, source)
        .catch((err: unknown) => {
          const error = err instanceof HttpException ? err : projectActivating();
          if (error !== err) this.logger.error(`Project ${project.id} not opened by a request: ${(err as Error)?.message ?? err}`);
          this.remember(project.id, error);
          throw error;
        })
        .finally(() => this.running.delete(project.id));
      this.running.set(project.id, run);
      // The request may stop waiting before this settles.
      run.catch(() => undefined);
    }
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(projectActivating()), MAX_WAIT_MS);
    });
    try {
      return await Promise.race([run, patience]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Whether ensureOpen would repeat a refusal of the last seconds, so a caller can skip its own checks too. */
  recentlyRefused(projectId: string): boolean {
    const known = this.refused.get(projectId);
    if (!known) return false;
    if (known.until > Date.now()) return true;
    this.refused.delete(projectId);
    return false;
  }

  /**
   * The opening itself, for a request and for a team member. Order matters: the plan is asked before
   * anything changes, sign-in is proven to work before the project turns ACTIVE, and the slot is
   * checked again under the organization's lock in the same transaction that takes it.
   *
   * `opened` is false when somebody else opened it in the meantime.
   */
  async open(
    project: OpenableProject,
    opts: { rebuildSignIn?: () => Promise<void> } = {},
  ): Promise<{ opened: boolean; slots: PlanSlots; signInRebuilt: boolean }> {
    // A sleeping project kept its slot, and a preview branch never takes one.
    const releasedSlot = isProjectHeld(project);
    const needsSlot = releasedSlot && !project.parentProjectId;
    const quota = this.dep('quota', QuotaService);
    if (needsSlot) {
      if (!quota) throw new Error('the plan limit cannot be checked');
      await quota.assertCanCreateProject(project.teamId, { excludeProjectId: project.id });
    }

    const signInRebuilt = await this.restoreSignIn(project.keycloakRealm, opts.rebuildSignIn);

    // The organization too: the slot checked is the one of this organization.
    const where = { id: project.id, teamId: project.teamId, status: { in: ['PAUSED' as const, 'DEACTIVATED' as const] } };
    const data = { status: 'ACTIVE' as const, deactivatedAt: null, pausedAt: null, idleWarningSentAt: null };
    let slots: PlanSlots = null;
    let opened: boolean;
    if (needsSlot && quota) {
      try {
        opened = await this.prisma.$transaction(async (tx) => {
          slots = await quota.takePlanSlot(tx, project.teamId, project.id);
          return (await tx.project.updateMany({ where, data })).count > 0;
        });
      } catch (err) {
        await this.closeSignInAgain(project);
        throw err;
      }
    } else {
      opened = (await this.prisma.project.updateMany({ where, data })).count > 0;
    }
    this.dep('keyCache', ApiKeyCacheService)?.invalidateProject(project.id);
    this.refused.delete(project.id);
    if (!opened) {
      const now = await this.prisma.project.findUnique({ where: { id: project.id }, select: { status: true } });
      if (now?.status !== 'ACTIVE') await this.closeSignInAgain(project);
    }
    return { opened, slots, signInRebuilt };
  }

  /**
   * What follows an opening. Nothing here can fail it. The promise ends when the project has been counted
   * once (or that failed and will be repeated).
   */
  async afterOpen(project: OpenableProject): Promise<void> {
    // Stamp the request now rather than waiting for the usage counters to be flushed: until then the
    // idle sweep would still read the old stamp and could put the project straight back to sleep.
    await this.prisma.projectUsage
      .updateMany({ where: { projectId: project.id }, data: { lastRequestAt: new Date() } })
      .catch(() => undefined);

    // The pooler's configuration holds the projects that are awake. Not awaited: no request that opens a
    // project goes through the pooler, and a config reload would be the slowest part of it.
    void this.dep('pgbouncer', PgBouncerService)
      ?.regenerateConfig()
      .catch((err: any) => this.logger.warn(`Pooler configuration not rewritten after opening ${project.id}: ${err?.message ?? err}`));
    // Its S3 keys reach the buckets again now, not at the next sweep (#314). Never throws.
    void this.dep('s3Keys', S3KeysService)?.syncProjectPolicy(project.id);
    void this.settle(project);

    // Only a deactivated project had released its slot; the cached count follows it.
    if (isProjectHeld(project)) await this.countAgain(project.teamId);
  }

  // ── A request ───────────────────────────────────────────

  private async openByRequest(project: ProjectHoldFields & { id: string; keycloakRealm?: string }, source: WakeSource): Promise<WakeOutcome> {
    if (!isProjectHeld(project) && project.status === 'PAUSED') {
      if (await this.wakeSleeping(project.id, project.keycloakRealm, source)) return 'open';
    }

    // What the caller read may be seconds old (the key cache) or was changed in between.
    const row = await this.prisma.project.findUnique({ where: { id: project.id }, select: WAKE_SELECT });
    if (row?.status === 'ACTIVE') {
      this.dep('keyCache', ApiKeyCacheService)?.invalidateProject(row.id);
      return 'open';
    }
    if (row?.status !== 'PAUSED') return 'gone';
    if (!isProjectHeld(row)) {
      if (await this.wakeSleeping(row.id, row.keycloakRealm, source)) return 'open';
      throw projectActivating(); // it changed twice under this request
    }

    // A suspended organization cannot activate a project by hand either (FrozenAccountInterceptor).
    if (row.team && row.team.accountStatus !== 'ACTIVE') throw projectDeactivated('organization_suspended');

    // Projects deactivated to fit the smaller plan wait for a person; a preview branch takes no slot.
    if (!row.parentProjectId && (await this.dep('quota', QuotaService)?.hasScheduledDowngrade(row.teamId))) {
      throw projectDeactivated('downgrade_scheduled');
    }

    let result: { opened: boolean; slots: PlanSlots };
    try {
      result = await this.open(row);
    } catch (err) {
      // Another replica may have opened it, and taken the slot this one asked for.
      const now = await this.prisma.project.findUnique({ where: { id: row.id }, select: { status: true } });
      if (now?.status === 'ACTIVE') return 'open';
      if (err instanceof QuotaExceededException) throw projectDeactivated('plan_limit');
      if (err instanceof SignInMissingError) throw projectDeactivated('sign_in_missing');
      throw err;
    }
    if (!result.opened) {
      const now = await this.prisma.project.findUnique({ where: { id: row.id }, select: { status: true } });
      if (now?.status === 'PAUSED') throw projectActivating(); // moved to another organization meanwhile
      return now?.status === 'ACTIVE' ? 'open' : 'gone';
    }
    this.logger.log(`Project ${row.id} activated by an incoming request (${source}); a team member had deactivated it`);
    void this.announceWoken(row, result.slots);
    return 'open';
  }

  /** The activity line and the event wait for the count, so the pages they refresh read the new number. */
  private async announceWoken(project: OpenableProject & { name: string }, slots: PlanSlots): Promise<void> {
    try {
      await this.afterOpen(project);
      const counts = !project.parentProjectId;
      const detail =
        'A team member had deactivated it and a request arrived, so it was activated again.' +
        (counts && slots?.max != null
          ? ` It counts toward the project limit again: ${slots.used} of ${slots.max} projects.`
          : counts
            ? ' It counts toward the project limit again.'
            : '');
      await this.log(project.id, detail);
      await this.tell(project, { wasDeactivated: true, ...(slots?.max != null ? { used: slots.used, max: slots.max } : {}) });
    } catch (err: any) {
      this.logger.warn(`Project ${project.id} is open, but not everything after it was done: ${err?.message ?? err}`);
    }
  }

  /**
   * A project the idle sweep put to sleep: the status first, so the request never waits for a busy
   * Keycloak longer than a moment. `updateMany` scoped to the sleeping state makes a burst safe: one
   * request wakes it, the rest carry on. Never matches a held project.
   */
  private async wakeSleeping(id: string, realm: string | undefined, source: WakeSource): Promise<boolean> {
    const { count } = await this.prisma.project.updateMany({
      where: { id, status: 'PAUSED', deactivatedAt: null },
      data: { status: 'ACTIVE', pausedAt: null, idleWarningSentAt: null },
    });
    if (count === 0) return false;
    this.logger.log(`Project ${id} activated by an incoming request (${source})`);

    // The sleep closed sign-in for the project's users. The request that wakes it may be a sign-in or
    // carry a user's token, so it waits a moment for it; a failure is repeated by settle().
    const keycloak = this.dep('keycloak', KeycloakAdminService);
    if (keycloak && realm) {
      const enabled = keycloak.enableRealm(realm).catch((err: any) =>
        this.logger.warn(`Realm ${realm} not re-enabled after activating ${id}: ${err?.message ?? err}`),
      );
      await Promise.race([enabled, later(SIGN_IN_WAIT_MS)]);
    }
    void this.announceAwake(id, realm, source);
    return true;
  }

  private async announceAwake(id: string, realm: string | undefined, source: WakeSource): Promise<void> {
    try {
      // It kept its plan slot, so there is nothing to count.
      await this.afterOpen({ id, status: 'PAUSED', deactivatedAt: null, teamId: '', keycloakRealm: realm ?? '' });
      await this.log(
        id,
        `It had been deactivated after a long quiet spell and a ${source === 'file' ? 'public storage request' : 'request'} arrived, so it was brought back. ` +
          'Nothing was lost while it was deactivated.',
      );
      const row = await this.prisma.project.findUnique({ where: { id }, select: { id: true, name: true, teamId: true } });
      if (row) await this.tell(row, {});
    } catch (err: any) {
      this.logger.warn(`Project ${id} is awake, but not everything after it was done: ${err?.message ?? err}`);
    }
  }

  // ── Steps ───────────────────────────────────────────────

  /** Proves that sign-in works. enableRealm sends only {enabled:true}: users, clients and settings stay as they were. */
  private async restoreSignIn(realm: string, rebuild?: () => Promise<void>): Promise<boolean> {
    const keycloak = this.dep('keycloak', KeycloakAdminService);
    if (!keycloak) throw new Error('sign-in cannot be restored: no Keycloak client');
    const state = await keycloak.getRealmState(realm);
    if (state === 'missing') {
      if (!rebuild) throw new SignInMissingError(`realm ${realm} is missing`);
      await rebuild();
      return true;
    }
    if (state === 'disabled') await keycloak.enableRealm(realm);
    if ((await keycloak.getRealmState(realm)) !== 'enabled') throw new Error('realm still disabled after enabling');
    return false;
  }

  /** The slot went to somebody else after sign-in was opened: close it, unless the project is open after all. */
  private async closeSignInAgain(project: OpenableProject): Promise<void> {
    try {
      const now = await this.prisma.project.findUnique({ where: { id: project.id }, select: { status: true } });
      if (now?.status !== 'ACTIVE') await this.dep('keycloak', KeycloakAdminService)?.disableRealm(project.keycloakRealm);
    } catch (err: any) {
      this.logger.warn(`Sign-in of ${project.id} was not closed again: ${err?.message ?? err}`);
    }
  }

  /**
   * A deactivation closes sign-in after it flips the status, on a replica of the previous version too, so
   * a request in between could open the project and lose its sign-in a moment later. Looks again.
   */
  private async settle(project: Pick<OpenableProject, 'id' | 'keycloakRealm'>): Promise<void> {
    const keycloak = this.dep('keycloak', KeycloakAdminService);
    if (!keycloak || !project.keycloakRealm) return;
    for (const wait of SETTLE_MS) {
      if (wait) await later(wait);
      try {
        const now = await this.prisma.project.findUnique({ where: { id: project.id }, select: { status: true } });
        if (now?.status !== 'ACTIVE') return;
        if ((await keycloak.getRealmState(project.keycloakRealm)) === 'disabled') await keycloak.enableRealm(project.keycloakRealm);
      } catch (err: any) {
        this.logger.warn(`Sign-in of the opened project ${project.id} not confirmed: ${err?.message ?? err}`);
      }
    }
    void this.dep('s3Keys', S3KeysService)?.syncProjectPolicy(project.id);
  }

  private async countAgain(teamId: string): Promise<void> {
    const usage = this.dep('usage', UsageService);
    if (!usage) return;
    const attempt = async (n: number): Promise<void> => {
      try {
        await usage.recalculateTeamUsage(teamId);
      } catch (err: any) {
        const wait = COUNT_RETRY_MS[n];
        this.logger.warn(`Usage of team ${teamId} not counted after a project opened (${wait ? `again in ${wait} ms` : 'left to the scheduled run'}): ${err?.message ?? err}`);
        if (wait) void later(wait).then(() => attempt(n + 1));
      }
    };
    await attempt(0);
  }

  private async log(projectId: string, detail: string): Promise<void> {
    const kind = ProjectActivityKind.PROJECT_UPDATED;
    const activity = this.dep('activity', ProjectActivityService);
    if (activity) await activity.append(projectId, { kind, title: 'Project activated by a request', detail });
    else {
      await this.prisma.projectActivityLog
        .create({ data: { projectId, kind, title: 'Project activated by a request', detail } })
        .catch(() => undefined);
    }
  }

  /** Open dashboards refresh on it; `wasDeactivated` also puts it in the members' bell (bell-message.ts). */
  private async tell(project: { id: string; name: string; teamId: string }, payload: Record<string, unknown>): Promise<void> {
    const realtime = this.dep('realtime', RealtimeEventsService);
    if (!realtime) return;
    const members = await this.prisma.teamMember.findMany({ where: { teamId: project.teamId }, select: { userId: true } });
    await realtime.publish({
      entityType: 'project',
      action: 'updated',
      entityId: project.id,
      teamId: project.teamId,
      userIds: members.map((m) => m.userId),
      payload: { name: project.name, status: 'ACTIVE', byRequest: true, ...payload },
    });
  }

  private remember(id: string, error: HttpException): void {
    if (this.refused.size >= MAX_REMEMBERED) this.refused.clear();
    this.refused.set(id, { error, until: Date.now() + (error.getStatus() === 423 ? REFUSED_FOR_MS : NOT_READY_FOR_MS) });
  }

  private dep<K extends keyof ProjectWakeDeps>(name: K, token: unknown): ProjectWakeDeps[K] {
    if (this.given && name in this.given) return this.given[name];
    try {
      return this.moduleRef?.get(token as any, { strict: false });
    } catch {
      return undefined;
    }
  }
}
