/**
 * Which sidebar entry a dashboard address belongs to. Organization pages and billing share
 * the `/dashboard/org/<id>/` prefix, so billing has to be told apart from the rest.
 */
export function isBillingPath(pathname: string): boolean {
  return /^\/dashboard\/(org\/[^/]+\/)?billing(\/|$)/.test(pathname);
}

export function isOrganizationPath(pathname: string): boolean {
  if (isBillingPath(pathname)) return false;
  return pathname.startsWith('/dashboard/team') || pathname.startsWith('/dashboard/org/');
}
