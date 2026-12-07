/**
 * The plan name a customer may see (#331). "Legacy" is the platform's internal plan for
 * accounts that predate pricing: operators (root) see it, customers do not. Badges and
 * labels hide it; the billing page calls it "Grandfathered" instead.
 */
export const INTERNAL_PLAN_NAMES = new Set(['legacy']);

export function isInternalPlan(plan: { name?: string | null } | null | undefined): boolean {
  return !!plan?.name && INTERNAL_PLAN_NAMES.has(plan.name);
}

/** The label for a plan badge, or null when nothing should be shown. */
export function customerPlanLabel(
  plan: { name?: string | null; displayName?: string | null } | null | undefined,
  isRoot = false,
): string | null {
  if (!plan?.displayName) return null;
  if (isInternalPlan(plan) && !isRoot) return null;
  return plan.displayName;
}
