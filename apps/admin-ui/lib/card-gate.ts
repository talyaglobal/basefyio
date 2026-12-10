/**
 * An organization on a plan other than Free keeps a card on file. Until it does, the dashboard keeps
 * its members on its billing page. The server decides `cardRequired`; this decides which addresses
 * stay open, so nobody is trapped: the account, feedback, other organizations and the admin pages.
 */
export const CARDS_CHANGED_EVENT = 'basefyio:cards-changed';

const ALWAYS_OPEN = [
  '/dashboard/billing',
  '/dashboard/account',
  '/dashboard/profile',
  '/dashboard/feedbacks',
  '/dashboard/changelog',
  '/dashboard/admin',
  '/dashboard/org/new',
];

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

export function cardGateRedirect(input: {
  pathname: string;
  /** The billing address of the active organization. */
  billingPath: string;
  /** Every id the active organization can appear under in an address. */
  activeOrgIds: Array<string | null | undefined>;
  /** The server's answer for the active organization; null while unknown. */
  cardRequired: boolean | null;
}): string | null {
  const { pathname, billingPath, activeOrgIds, cardRequired } = input;
  if (cardRequired !== true) return null;
  if (!under(pathname, '/dashboard') || under(pathname, billingPath)) return null;
  if (ALWAYS_OPEN.some((base) => under(pathname, base))) return null;
  // Another organization's address: it becomes the active one in a moment, and is judged then.
  const org = /^\/dashboard\/org\/([^/]+)/.exec(pathname)?.[1];
  if (org && !activeOrgIds.includes(org)) return null;
  return billingPath;
}
