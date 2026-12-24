import {
  Injectable,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { scheduledFreeKey, scheduledPlanKey } from './scheduled-change';
import { UsageService } from './usage.service';
import { PLAN_SLOT_WHERE } from '../../common/project-hold';
import { coded, codedBody, type CodedError } from '../../common/errors/coded';

export class QuotaExceededException extends HttpException {
  constructor(message: string | CodedError, public readonly resource: string) {
    super(
      codedBody(message, { statusCode: HttpStatus.PAYMENT_REQUIRED, resource, error: 'Quota Exceeded' }),
      HttpStatus.PAYMENT_REQUIRED,
    );
  }
}

@Injectable()
export class QuotaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usage: UsageService,
  ) {}

  private async getTeamPlanAndUsage(teamId: string) {
    let sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      include: { plan: true },
    });

    if (!sub) {
      const freePlan = await this.prisma.plan.findUnique({
        where: { name: 'free' },
      });

      if (!freePlan) {
        throw new ForbiddenException('Team has no subscription (free plan is not initialized)');
      }

      // Two first requests of a team may arrive together: the second one takes the row of the first.
      // (No `include` here: with one the upsert is a read and a write, and no longer safe against that.)
      await this.prisma.subscription.upsert({
        where: { teamId },
        update: {},
        create: { teamId, planId: freePlan.id, status: 'ACTIVE' },
      });
      sub = await this.prisma.subscription.findUniqueOrThrow({ where: { teamId }, include: { plan: true } });

      await this.prisma.teamUsage.upsert({
        where: { teamId },
        update: {},
        create: {
          teamId,
          projectCount: 0,
          storageBytes: BigInt(0),
          memberCount: 1,
          dbSizeBytes: BigInt(0),
          apiRequestsMonth: 0,
          bandwidthMonth: BigInt(0),
          mauCount: 0,
        },
      });
    }

    const currentUsage = await this.usage.getTeamUsage(teamId);
    return { plan: sub.plan, usage: currentUsage, subscription: sub };
  }

  /**
   * Projects that hold a plan slot right now, counted from the projects table.
   * ACTIVE and a sleeping PAUSED project count (a request wakes it); a project a
   * team member deactivated (#406), DEACTIVATED, DELETED and preview branches do not. The cached `team_usage.projectCount`
   * is not used for enforcement: it drifts when a project changes team or is
   * restored from the trash, which let a Free team reach "3 of 2" (#298).
   */
  async countPlanProjects(teamId: string, excludeProjectId?: string, db: Pick<Prisma.TransactionClient, 'project'> = this.prisma): Promise<number> {
    return db.project.count({
      where: {
        teamId,
        ...PLAN_SLOT_WHERE,
        parentProjectId: null,
        ...(excludeProjectId ? { id: { not: excludeProjectId } } : {}),
      },
    });
  }

  /**
   * Refuses (402) when one more active project would exceed the team's plan.
   * Every path that adds an active project to a team goes through here:
   * create, import, reactivate, restore from the trash and move to team.
   */
  async assertCanCreateProject(teamId: string, opts: { excludeProjectId?: string } = {}): Promise<void> {
    const { plan } = await this.getTeamPlanAndUsage(teamId);
    if (plan.maxProjects === null || plan.maxProjects === undefined) return;

    const count = await this.countPlanProjects(teamId, opts.excludeProjectId);
    if (count >= plan.maxProjects) this.refuseProject(plan);
  }

  /**
   * The same limit, checked inside the transaction that opens a deactivated project. The lock lets
   * one project of an organization through at a time, so two that open together (two requests, two
   * replicas) cannot both take the last slot. Call assertCanCreateProject first: it answers most
   * refusals without a lock. Returns the projects in use once this one is open, and the limit.
   */
  async takePlanSlot(tx: Prisma.TransactionClient, teamId: string, projectId: string): Promise<{ used: number; max: number | null }> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`plan-slot:${teamId}`}))`;
    const plan = (await tx.subscription.findUnique({ where: { teamId }, include: { plan: true } }))?.plan;
    if (!plan) throw new Error(`team ${teamId} has no plan`); // assertCanCreateProject gave it one
    const count = await this.countPlanProjects(teamId, projectId, tx);
    if (plan.maxProjects !== null && plan.maxProjects !== undefined && count >= plan.maxProjects) this.refuseProject(plan);
    return { used: count + 1, max: plan.maxProjects ?? null };
  }

  /**
   * Whether the organization moves to a cheaper plan at the end of its paid period. The projects it
   * deactivated to fit that plan must stay closed until then (owner, 2026-12-24). As in BillingService,
   * a bare `cancelAtPeriodEnd` without our marker is no scheduled move.
   */
  async hasScheduledDowngrade(teamId: string): Promise<boolean> {
    const [sub, markers] = await Promise.all([
      this.prisma.subscription.findUnique({ where: { teamId }, select: { cancelAtPeriodEnd: true, stripeSubscriptionId: true } }),
      this.prisma.systemSetting.findMany({ where: { key: { in: [scheduledFreeKey(teamId), scheduledPlanKey(teamId)] } }, select: { key: true } }),
    ]);
    const marked = (key: string) => markers.some((m) => m.key === key);
    return marked(scheduledPlanKey(teamId)) || (!!sub?.cancelAtPeriodEnd && (!!sub.stripeSubscriptionId || marked(scheduledFreeKey(teamId))));
  }

  private refuseProject(plan: { maxProjects: number | null; displayName: string }): never {
    const max = plan.maxProjects as number;
    throw new QuotaExceededException(
      coded('PLAN_PROJECT_LIMIT', `You have reached the maximum of ${max} projects on the ${plan.displayName} plan. Please upgrade to create more projects.`, { max, plan: plan.displayName }),
      'projects',
    );
  }

  async assertCanUploadStorage(teamId: string, additionalBytes: number): Promise<void> {
    const { plan, usage } = await this.getTeamPlanAndUsage(teamId);

    if (plan.maxStorageBytes !== null && usage) {
      const newTotal = usage.storageBytes + BigInt(additionalBytes);
      if (newTotal > plan.maxStorageBytes) {
        const limitMb = Number(plan.maxStorageBytes) / (1024 * 1024);
        throw new QuotaExceededException(
          coded('PLAN_STORAGE_LIMIT', `Storage limit exceeded. Your ${plan.displayName} plan allows ${limitMb >= 1024 ? `${(limitMb / 1024).toFixed(0)} GB` : `${limitMb} MB`} of storage. Please upgrade for more storage.`, { plan: plan.displayName, limit: limitMb >= 1024 ? `${(limitMb / 1024).toFixed(0)} GB` : `${limitMb} MB` }),
          'storage',
        );
      }
    }
  }

  /** Storage the team's plan has left, in bytes (never below 0); null when the plan has no storage limit. */
  async storageHeadroomBytes(teamId: string): Promise<number | null> {
    const { plan, usage } = await this.getTeamPlanAndUsage(teamId);
    if (plan.maxStorageBytes === null || plan.maxStorageBytes === undefined) return null;
    const left = plan.maxStorageBytes - (usage?.storageBytes ?? BigInt(0));
    return left > BigInt(0) ? Number(left) : 0;
  }

  /**
   * Count bytes just stored in a project's buckets toward the quota right away (#322).
   * Without this the total only moved when storage was measured, so a free
   * organization could upload far past its limit between two measurements.
   * Best effort: the upload has already succeeded.
   */
  async recordStoredBytes(projectId: string, teamId: string, bytes: number): Promise<void> {
    try {
      await this.usage.addStorageBytes(projectId, teamId, bytes);
    } catch {
      // The next measurement still counts the object.
    }
  }

  /**
   * Members are counted from the memberships themselves. The cached `team_usage.memberCount` is recounted every six
   * hours only: a member who deleted their account kept their seat until then, and a new invite was refused.
   */
  private async seats(teamId: string): Promise<{ full: boolean; max: number | null; planName: string }> {
    const { plan } = await this.getTeamPlanAndUsage(teamId);
    const max = plan.maxTeamMembers ?? null;
    if (max === null) return { full: false, max, planName: plan.displayName };
    return { full: (await this.prisma.teamMember.count({ where: { teamId } })) >= max, max, planName: plan.displayName };
  }

  async assertCanInviteMember(teamId: string): Promise<void> {
    const { full, max, planName } = await this.seats(teamId);
    if (full) {
      throw new QuotaExceededException(
        coded('PLAN_MEMBER_LIMIT', `You have reached the maximum of ${max} team members on the ${planName} plan. Please upgrade to invite more members.`, { max, plan: planName }),
        'team_members',
      );
    }
  }

  /** The same limit when an invite is accepted: several invites may have been sent while one seat was free. */
  async assertCanJoinTeam(teamId: string): Promise<void> {
    const { full, max } = await this.seats(teamId);
    if (full) {
      throw new QuotaExceededException(
        coded('PLAN_MEMBER_LIMIT_ON_ACCEPT', `This organization already has the ${max} members its plan allows. Ask its owner to upgrade the plan or free a seat, then accept the invite again.`, { max }),
        'team_members',
      );
    }
  }

  async assertCanMakeApiRequest(teamId: string): Promise<void> {
    const { plan, usage } = await this.getTeamPlanAndUsage(teamId);

    if (plan.maxApiRequests !== null && usage && usage.apiRequestsMonth >= plan.maxApiRequests) {
      throw new QuotaExceededException(
        coded('PLAN_API_REQUEST_LIMIT', `API request limit reached. Your ${plan.displayName} plan allows ${plan.maxApiRequests.toLocaleString()} requests per month. Please upgrade for higher limits.`, { plan: plan.displayName, max: plan.maxApiRequests }),
        'api_requests',
      );
    }
  }

  async assertCanUseBandwidth(teamId: string, bytes: number): Promise<void> {
    const { plan, usage } = await this.getTeamPlanAndUsage(teamId);

    if (plan.maxBandwidthBytes !== null && usage) {
      const newTotal = usage.bandwidthMonth + BigInt(bytes);
      if (newTotal > plan.maxBandwidthBytes) {
        const limitGb = Number(plan.maxBandwidthBytes) / (1024 * 1024 * 1024);
        throw new QuotaExceededException(
          coded('PLAN_BANDWIDTH_LIMIT', `Bandwidth limit reached. Your ${plan.displayName} plan allows ${limitGb} GB per month. Please upgrade for more bandwidth.`, { plan: plan.displayName, limitGb }),
          'bandwidth',
        );
      }
    }
  }

  async shouldUseDedicatedDb(teamId: string): Promise<boolean> {
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      include: { plan: true },
    });
    return sub?.plan?.dedicatedDb ?? false;
  }

  async shouldUseDedicatedStorage(teamId: string): Promise<boolean> {
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      include: { plan: true },
    });
    return sub?.plan?.dedicatedStorage ?? false;
  }

  async getTeamPlan(teamId: string) {
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      include: { plan: true },
    });
    return sub?.plan ?? null;
  }
}
