import type { Team } from './types';

/**
 * Whether a team is on a plan that costs nothing: no plan at all (no subscription), or a plan
 * whose monthly price is 0. This is the rule the server applies in
 * `TeamsService.countOwnedFreeOrganizations` ("not on a paid plan"), so the dashboard warns
 * about exactly what the server would refuse. An older API build sends no price; then the plan
 * name decides (`free`, `legacy`).
 */
export function isFreePlan(plan: Team['plan']): boolean {
  if (!plan) return true;
  if (typeof plan.priceMonthly === 'number') return plan.priceMonthly <= 0;
  return ['free', 'legacy'].includes(plan.name);
}

/**
 * The person already owns an organization that is not on a paid plan, so a second free one
 * would be refused (error code `free_organization_limit`). Only a hint before they try: the
 * server also skips organizations that are not active, which the team list does not carry.
 */
export function ownsFreeOrganization(teams: Pick<Team, 'role' | 'plan'>[]): boolean {
  return teams.some((t) => t.role === 'OWNER' && isFreePlan(t.plan));
}
