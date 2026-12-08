/**
 * Who may add custom domains. Default deny: the add-on has no price yet (owner decision open), so no plan
 * includes it by its name or by its price. A team gets it only through one of two explicit grants:
 *
 * - the team's plan `features` JSON says `customDomains: true`. This is where a priced add-on or plan is
 *   wired later: set the flag on the plan that carries the price, or extend `customDomainEntitlement` to
 *   read an add-on row. Nothing here creates a billing object.
 * - the team id is listed in CUSTOM_DOMAINS_ALLOWED_TEAMS (an operator's pilot grant).
 *
 * A team without a subscription has no plan and therefore no plan grant.
 */
export const CUSTOM_DOMAIN_PLAN_MESSAGE =
  'Custom domains are not included in your plan yet. Contact support to have them enabled for your team.';

export interface GatePlan {
  name: string;
  priceMonthly?: number | null;
  features?: unknown;
}

export type CustomDomainGrant = 'team_allowlist' | 'plan_feature';

export interface CustomDomainEntitlement {
  allowed: boolean;
  /** Which grant allowed it; null when denied. */
  source: CustomDomainGrant | null;
}

function featuresOf(plan: GatePlan | null | undefined): Record<string, unknown> {
  const f = plan?.features;
  return f && typeof f === 'object' && !Array.isArray(f) ? (f as Record<string, unknown>) : {};
}

/** True only when the plan explicitly includes the add-on (`features.customDomains === true`). */
export function planAllowsCustomDomains(plan: GatePlan | null | undefined): boolean {
  return featuresOf(plan).customDomains === true;
}

/** The one entitlement decision for a team. Pure: the caller loads the plan. */
export function customDomainEntitlement(input: {
  teamId: string | null | undefined;
  plan: GatePlan | null | undefined;
  allowedTeams?: readonly string[];
}): CustomDomainEntitlement {
  if (!input.teamId) return { allowed: false, source: null };
  if ((input.allowedTeams ?? []).includes(input.teamId)) return { allowed: true, source: 'team_allowlist' };
  if (planAllowsCustomDomains(input.plan)) return { allowed: true, source: 'plan_feature' };
  return { allowed: false, source: null };
}
