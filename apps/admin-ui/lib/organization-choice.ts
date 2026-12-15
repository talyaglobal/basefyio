/**
 * The organization pages (overview, members, settings) and billing belong to one organization.
 * With "All organizations" picked in the top bar they ask which one first, instead of quietly
 * showing whichever organization happens to be active. A return from a payment provider or an
 * integration, or a card link, belongs to the active organization and never waits on the choice.
 */
import { isBillingActionQuery, showsAllOrganizations } from './billing-summary';

/** Query keys of the OAuth returns that land on the members page (GitHub, Vercel, Buildfyio). */
const INTEGRATION_RETURN_KEYS = [
  'github_connected', 'github_error', 'vercel_connected', 'vercel_error', 'buildfyio_connected', 'buildfyio_error',
];

/** The address carries a step that belongs to the active organization (payment, card, integration). */
export function hasOrganizationActionQuery(params: { get(key: string): string | null }): boolean {
  return isBillingActionQuery(params) || INTEGRATION_RETURN_KEYS.some((key) => params.get(key) !== null);
}

export type OrganizationChoice = 'choose' | 'wait' | 'show';

/** What an organization or billing page shows for the top bar's choice. */
export function organizationChoice(input: {
  viewTeamId: string;
  organizationCount: number;
  action: boolean;
}): OrganizationChoice {
  const { viewTeamId, organizationCount, action } = input;
  if (action || viewTeamId !== 'all') return 'show';
  // The list of organizations is still loading: do not flash one organization's page first.
  if (organizationCount === 0) return 'wait';
  return showsAllOrganizations(viewTeamId, organizationCount) ? 'choose' : 'show';
}
