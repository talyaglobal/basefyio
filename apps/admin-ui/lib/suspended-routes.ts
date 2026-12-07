/**
 * Where a suspended (FROZEN) account may go (#345, #346).
 *
 * The dashboard sends a suspended account to billing so it can pay. It used to
 * allow only `/dashboard/billing`, while that page forwards to the
 * organization's own billing address (`/dashboard/org/<id>/billing`): the
 * layout sent it back, the page forwarded again, and every round trip
 * remounted the page and fired all its requests (hundreds a second, the page
 * stuck on "Loading..."). The organization billing page, the account page
 * (sign out, profile) and the feedback page (support) stay open too.
 */
const OPEN_PREFIXES = ['/dashboard/billing', '/dashboard/account', '/dashboard/feedbacks'];
const ORG_BILLING = /^\/dashboard\/org\/[^/]+\/billing(\/|$)/;

export function isOpenWhileSuspended(pathname: string): boolean {
  if (ORG_BILLING.test(pathname)) return true;
  return OPEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * The page a suspended account is sent to from `pathname`, or null to stay.
 * `billingPath` is the active organization's billing page when the
 * organization pages are on, else `/dashboard/billing`.
 */
export function suspendedRedirect(pathname: string, billingPath: string): string | null {
  if (isOpenWhileSuspended(pathname)) return null;
  return billingPath || '/dashboard/billing';
}
