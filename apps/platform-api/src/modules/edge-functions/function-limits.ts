import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Per-plan limits of Functions, table v2 (owner decision O3 of 2026-12-15: every plan including Free,
 * HARD STOP at the limit, no overage billing, no Stripe change). One helper, code defaults per plan name;
 * a plan's `features.edge_functions_limits` object may override single values (operator console), never
 * loosen past the server caps.
 *
 * v2 against v1 (roadmap section B): wall clock Free 10 s -> 30 s and Pro 60 s -> 150 s (B1, an AI stream
 * fits); functions per project 3 / 25 / 100 -> 10 / 50 / 100 (B5). Calls in flight (B6) are unchanged
 * until Stage 12 measures the pool.
 *
 * `legacy` is treated as `pro` (plan N8, recommendation; the same rule as embeddings on 2026-11-28).
 * A plan this table does not know gets the `free` values.
 */
export const FUNCTION_LIMITS_VERSION = 2;

export interface FunctionLimits {
  wallClockMs: number;
  cpuMs: number;
  memoryMb: number;
  /** Calls one project may run at once. */
  concurrency: number;
  /** Functions one project may have. */
  functions: number;
  /** Calls one project may make per calendar month. */
  invocationsMonth: number;
  /** Request and response body cap. */
  maxBodyBytes: number;
  /** Shortest interval between two runs of one cron schedule, in minutes. */
  scheduleMinMinutes: number;
}

const MB = 1024 * 1024;

export const PLAN_FUNCTION_LIMITS: Record<string, FunctionLimits> = {
  free: { wallClockMs: 30_000, cpuMs: 1_000, memoryMb: 128, concurrency: 2, functions: 10, invocationsMonth: 100_000, maxBodyBytes: 10 * MB, scheduleMinMinutes: 5 },
  pro: { wallClockMs: 150_000, cpuMs: 2_000, memoryMb: 256, concurrency: 10, functions: 50, invocationsMonth: 2_000_000, maxBodyBytes: 10 * MB, scheduleMinMinutes: 1 },
  business: { wallClockMs: 150_000, cpuMs: 2_000, memoryMb: 256, concurrency: 30, functions: 100, invocationsMonth: 10_000_000, maxBodyBytes: 10 * MB, scheduleMinMinutes: 1 },
  enterprise: { wallClockMs: 150_000, cpuMs: 2_000, memoryMb: 256, concurrency: 30, functions: 100, invocationsMonth: 50_000_000, maxBodyBytes: 10 * MB, scheduleMinMinutes: 1 },
};
PLAN_FUNCTION_LIMITS.legacy = PLAN_FUNCTION_LIMITS.pro;

/** The ceiling no plan override can pass. */
export const SERVER_FUNCTION_CAPS: FunctionLimits = {
  wallClockMs: 150_000,
  cpuMs: 10_000,
  memoryMb: 1024,
  concurrency: 100,
  functions: 100,
  invocationsMonth: 1_000_000_000,
  maxBodyBytes: 10 * MB,
  scheduleMinMinutes: 60,
};

/**
 * Whether a project on this plan draws from the free share of the platform (pool-fill rule, Stage 19):
 * the `free` plan, a team without a subscription and any plan this table does not know. A paid plan, an
 * Enterprise plan under another name, or a plan an operator marked `edge_functions_paid_pool: true` is not.
 */
export function isFreeTier(planName: string | null | undefined, features?: Record<string, unknown> | null): boolean {
  const name = String(planName ?? '').toLowerCase();
  if (features?.edge_functions_paid_pool === true || features?.enterprise === true) return false;
  return !PLAN_FUNCTION_LIMITS[name] || name === 'free';
}

export function limitsForPlan(planName: string | null | undefined, features?: Record<string, unknown> | null): FunctionLimits {
  const name = String(planName ?? '').toLowerCase();
  const base = { ...(PLAN_FUNCTION_LIMITS[name] ?? (features?.enterprise === true ? PLAN_FUNCTION_LIMITS.enterprise : PLAN_FUNCTION_LIMITS.free)) };
  const over = features?.edge_functions_limits;
  if (over && typeof over === 'object' && !Array.isArray(over)) {
    for (const k of Object.keys(SERVER_FUNCTION_CAPS) as Array<keyof FunctionLimits>) {
      const v = Number((over as Record<string, unknown>)[k]);
      if (Number.isFinite(v) && v > 0) base[k] = Math.min(Math.floor(v), SERVER_FUNCTION_CAPS[k]);
    }
  }
  return base;
}

export interface ProjectFunctionPlan {
  limits: FunctionLimits;
  /** Draws from the free share of the platform (see isFreeTier). */
  freeTier: boolean;
  planName: string;
}

@Injectable()
export class FunctionLimitsService {
  private readonly cache = new Map<string, { at: number; plan: ProjectFunctionPlan }>();

  constructor(private readonly prisma: PrismaService) {}

  /** The project's limits by its team's plan; cached for 30 s. */
  async forProject(projectId: string): Promise<FunctionLimits> {
    return (await this.planForProject(projectId)).limits;
  }

  /** Limits, tier and plan name of the project's team; cached for 30 s. No subscription row counts as Free. */
  async planForProject(projectId: string): Promise<ProjectFunctionPlan> {
    const hit = this.cache.get(projectId);
    if (hit && Date.now() - hit.at < 30_000) return hit.plan;
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { teamId: true } });
    const sub = project?.teamId
      ? await this.prisma.subscription.findUnique({ where: { teamId: project.teamId }, select: { plan: { select: { name: true, features: true } } } })
      : null;
    const name = sub?.plan?.name ?? 'free';
    const features = (sub?.plan?.features as Record<string, unknown> | null) ?? null;
    const plan: ProjectFunctionPlan = { limits: limitsForPlan(name, features), freeTier: isFreeTier(name, features), planName: String(name) };
    this.cache.set(projectId, { at: Date.now(), plan });
    if (this.cache.size > 5000) this.cache.clear();
    return plan;
  }
}
