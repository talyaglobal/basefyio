/**
 * Keeps an organization's address and the active organization in step. The pages under
 * /dashboard/org/<id> read the active organization, so showing them while the two differ puts one
 * organization's name above another's billing.
 */
export type OrgSyncStep = 'wait' | 'in-step' | 'adopt-route' | 'follow-pick';

export function orgSyncStep(input: {
  routeId: string;
  organization: { id: string; publicId?: string | null; organizationId?: string | null } | null;
  activeTeamId: string | null | undefined;
  /** The route's organization has been the active one at least once on this address. */
  confirmed: boolean;
}): OrgSyncStep {
  const { routeId, organization, activeTeamId, confirmed } = input;
  // The previous address's organization is still loaded, or the dashboard has not yet restored the
  // last active one: acting now would be overwritten a moment later.
  if (!organization || !activeTeamId) return 'wait';
  if (![organization.id, organization.publicId, organization.organizationId].includes(routeId)) return 'wait';
  if (activeTeamId === organization.id) return 'in-step';
  // Before the first match the address wins; afterwards a change means the user picked another one.
  return confirmed ? 'follow-pick' : 'adopt-route';
}
