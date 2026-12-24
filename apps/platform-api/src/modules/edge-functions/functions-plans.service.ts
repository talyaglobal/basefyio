import { BadRequestException, ForbiddenException, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { planIncludesFunctions } from '../entitlement/entitlement-key';
import {
  EdgeFunctionsGatesService,
  FUNCTIONS_MODULE_KEY,
  FUNCTIONS_PLAN_REQUIRED_CODE,
  FUNCTIONS_SUSPENDED_CODE,
  FUNCTIONS_SUSPENDED_MESSAGE,
  functionsSwitchOn,
  suspensionOf,
} from './edge-functions-gates.service';
import { functionsAccess } from './edge-functions-access';
import { FunctionLimits, isFreeTier, limitsForPlan } from './function-limits';
import { FunctionUsageService } from './function-usage.service';
import { auditFunctions } from './functions-audit';
import { coded } from '../../common/errors/coded';

export const FUNCTIONS_FREE_PROJECT_LIMIT_CODE = 'FUNCTIONS_FREE_PROJECT_LIMIT';
/** Default of EDGE_FREE_PROJECTS_PER_ACCOUNT. */
export const DEFAULT_FREE_PROJECTS_PER_ACCOUNT = 2;

type PlanRow = { name: string; displayName?: string; features: unknown } | null | undefined;

function featuresOf(plan: PlanRow): Record<string, unknown> | null {
  const f = plan?.features;
  return f && typeof f === 'object' && !Array.isArray(f) ? (f as Record<string, unknown>) : null;
}

/** A team's plan for Functions purposes; no subscription row counts as Free. */
function planFacts(sub: { plan?: PlanRow } | null | undefined): { name: string; displayName: string; features: Record<string, unknown> | null; included: boolean; freeTier: boolean } {
  const name = sub ? String(sub.plan?.name ?? '') : 'free';
  const features = featuresOf(sub?.plan);
  const displayName = sub ? sub.plan?.displayName || name : 'Free';
  return { name, displayName, features, included: planIncludesFunctions(name, features), freeTier: isFreeTier(name, features) };
}

/**
 * Plans and the project switch of Functions (Stage 19, owner decision O3): every named plan includes Functions
 * with its per-plan limits and a hard stop; nothing is billed.
 *
 * Pool-fill rule (API side; the router already shares its pods fairly): one account may hold at most
 * EDGE_FREE_PROJECTS_PER_ACCOUNT Functions-enabled projects across the Free-plan teams it owns. Many free teams
 * of one person therefore cannot wake many sandboxes. Checked when the switch is turned on, when a new project
 * starts with it on, and by the batch backfill script.
 */
@Injectable()
export class FunctionsPlansService {
  private readonly logger = new Logger(FunctionsPlansService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly usage?: FunctionUsageService,
  ) {}

  freeProjectsPerAccount(): number {
    const n = Number(this.config?.get<number>('edgeFunctions.freeProjectsPerAccount') ?? DEFAULT_FREE_PROJECTS_PER_ACCOUNT);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_FREE_PROJECTS_PER_ACCOUNT;
  }

  /** The account of a team: its first owner (the same rule as the router's per-account cap). */
  private async accountOf(teamId: string): Promise<string | null> {
    const owner = await this.prisma.teamMember.findFirst({
      where: { teamId, role: 'OWNER' },
      orderBy: { createdAt: 'asc' },
      select: { userId: true },
    });
    return owner?.userId ?? null;
  }

  /**
   * Functions-enabled projects of the account across the Free-plan teams it owns, not counting `exceptProjectId`.
   * Returns the count and the cap.
   */
  async freeProjectsInUse(teamId: string, exceptProjectId?: string): Promise<{ used: number; cap: number; accountId: string | null }> {
    const cap = this.freeProjectsPerAccount();
    const accountId = await this.accountOf(teamId);
    if (!accountId) return { used: 0, cap, accountId };
    const owned = await this.prisma.teamMember.findMany({
      where: { userId: accountId, role: 'OWNER' },
      select: { teamId: true, team: { select: { subscription: { select: { plan: { select: { name: true, features: true } } } } } } },
    });
    const freeTeams = owned.filter((m: any) => planFacts(m.team?.subscription ?? null).freeTier).map((m: any) => m.teamId as string);
    if (!freeTeams.includes(teamId)) freeTeams.push(teamId);
    const used = await this.prisma.project.count({
      where: {
        teamId: { in: freeTeams },
        status: { not: 'DELETED' },
        modules: { path: [FUNCTIONS_MODULE_KEY], equals: true },
        ...(exceptProjectId ? { id: { not: exceptProjectId } } : {}),
      },
    });
    return { used, cap, accountId };
  }

  private async teamPlan(teamId: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { teamId }, select: { plan: { select: { name: true, displayName: true, features: true } } } });
    return planFacts(sub);
  }

  /**
   * Whether a project created now for `teamId` starts with the switch on: the platform flag
   * `functions_default_on_for_new_projects`, a plan that includes Functions and, on a Free plan, room under the
   * account's cap. Never throws: any failure means off.
   */
  async defaultOnForNewProject(teamId: string): Promise<boolean> {
    try {
      if (!(await this.gates.defaultOnForNewProjects())) return false;
      const plan = await this.teamPlan(teamId);
      if (!plan.included) return false;
      if (!plan.freeTier) return true;
      const { used, cap } = await this.freeProjectsInUse(teamId);
      return used < cap;
    } catch (err: any) {
      this.logger.warn(`Functions default for a new project of team ${teamId} not decided: ${err?.message ?? err}`);
      return false;
    }
  }

  /** What the project settings card shows. Gates 1-2 closed: a plain 404. */
  async settings(projectId: string, userId: string | undefined) {
    await this.gates.assertPlatformOpen();
    const { teamId } = await functionsAccess(this.prisma, projectId, userId, false);
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { modules: true } });
    const plan = await this.teamPlan(teamId);
    const suspension = suspensionOf(project?.modules);
    const limits = limitsForPlan(plan.name, plan.features);
    const free = plan.freeTier ? await this.freeProjectsInUse(teamId, projectId) : null;
    return {
      enabled: functionsSwitchOn(project?.modules),
      suspended: !!suspension,
      suspendedReason: suspension ? suspension.reason || null : null,
      planIncluded: plan.included,
      planName: plan.name,
      planDisplayName: plan.displayName,
      freeTier: plan.freeTier,
      freeProjects: free ? { used: free.used, cap: free.cap } : null,
      limits: publicLimits(limits),
    };
  }

  /**
   * Turn the project switch on or off. Off always works; on needs a plan that includes Functions, no suspension
   * and, on a Free plan, room under the account's cap. Who may: the credentials permission (as for deploys).
   * One SQL statement on the JSON column, so a concurrent change of another module key is not lost.
   */
  async setSwitch(projectId: string, enabled: unknown, userId: string | undefined, via: 'session' | 'token' = 'session') {
    if (typeof enabled !== 'boolean') throw new BadRequestException('enabled must be true or false.');
    await this.gates.assertPlatformOpen();
    const { teamId } = await functionsAccess(this.prisma, projectId, userId, true);
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { modules: true } });
    const before = functionsSwitchOn(project?.modules);
    if (enabled) {
      if (suspensionOf(project?.modules)) {
        throw new ForbiddenException({ statusCode: 403, code: FUNCTIONS_SUSPENDED_CODE, message: FUNCTIONS_SUSPENDED_MESSAGE });
      }
      const plan = await this.teamPlan(teamId);
      if (!plan.included) {
        throw new ForbiddenException({ statusCode: 403, code: FUNCTIONS_PLAN_REQUIRED_CODE, message: "Functions are not included in this team's plan." });
      }
      if (plan.freeTier && !before) {
        const { used, cap } = await this.freeProjectsInUse(teamId, projectId);
        if (used >= cap) {
          throw new ForbiddenException({
            statusCode: 403,
            code: FUNCTIONS_FREE_PROJECT_LIMIT_CODE,
            message: `On the Free plan, Functions can be on in ${cap} project${cap === 1 ? '' : 's'} per account. Turn it off in another project or upgrade the plan.`,
            details: { count: cap },
          });
        }
      }
    }
    if (before !== enabled) {
      await this.prisma.$executeRawUnsafe(
        `UPDATE "projects" SET "modules" = jsonb_set(CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" ELSE '{}'::jsonb END, ARRAY[$1::text], $2::jsonb, true) WHERE "id" = $3`,
        FUNCTIONS_MODULE_KEY,
        JSON.stringify(enabled),
        projectId,
      );
      await auditFunctions(this.prisma, this.logger, {
        userId,
        via,
        action: enabled ? 'functions.switch_on' : 'functions.switch_off',
        projectId,
        metadata: { teamId },
      });
    }
    return this.settings(projectId, userId);
  }

  /**
   * The Functions line of the Billing / Usage page: the team's plan limits and this month's calls per project.
   * Any team member may read it. Nothing here is billed (O3: hard stop, no overage).
   */
  async teamUsage(teamId: string, userId: string | undefined) {
    await this.gates.assertPlatformOpen();
    if (!userId) throw new ForbiddenException(coded('FUNCTION_MEMBER_REQUIRED', 'A signed-in team member is required.'));
    const member = await this.prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId } } });
    if (!member) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    const plan = await this.teamPlan(teamId);
    const limits = limitsForPlan(plan.name, plan.features);
    const projects = (await this.prisma.project.findMany({
      where: { teamId, status: { not: 'DELETED' } },
      select: { id: true, name: true, modules: true },
      orderBy: { createdAt: 'asc' },
    })) as Array<{ id: string; name: string; modules: unknown }>;
    const rows = [];
    for (const p of projects) {
      const enabled = functionsSwitchOn(p.modules);
      const suspended = !!suspensionOf(p.modules);
      if (!enabled && !suspended) continue;
      const u = this.usage ? await this.usage.current(p.id) : { invocationsMonth: 0, computeMsMonth: 0 };
      rows.push({ projectId: p.id, name: p.name, enabled, suspended, invocationsMonth: u.invocationsMonth, computeMsMonth: u.computeMsMonth });
    }
    return {
      planName: plan.name,
      planIncluded: plan.included,
      freeTier: plan.freeTier,
      billed: false,
      limits: publicLimits(limits),
      projects: rows,
      totals: {
        invocationsMonth: rows.reduce((n, r) => n + r.invocationsMonth, 0),
        computeMsMonth: rows.reduce((n, r) => n + r.computeMsMonth, 0),
      },
    };
  }
}

/** The limits a customer sees (numbers only). */
export function publicLimits(l: FunctionLimits) {
  return {
    invocationsMonth: l.invocationsMonth,
    wallClockMs: l.wallClockMs,
    cpuMs: l.cpuMs,
    memoryMb: l.memoryMb,
    concurrency: l.concurrency,
    functions: l.functions,
    maxBodyBytes: l.maxBodyBytes,
    scheduleMinMinutes: l.scheduleMinMinutes,
  };
}
