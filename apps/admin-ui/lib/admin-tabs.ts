// The tabs of the admin page (/console/manage?tab=...), kept apart from the page so the address
// handling can be tested.

export const ADMIN_TABS = [
  'users',
  'plans',
  'organizations',
  'rootAlerts',
  'audit',
  'permissions',
  'deletionReasons',
  'searchConsole',
  'analytics',
  'stripe',
  'quickbooks',
  'emailReports',
  'infraCosts',
] as const;

export type AdminTab = (typeof ADMIN_TABS)[number];

/** Keys older links and bookmarks still carry: the Teams tab is now called Organizations. */
const TAB_ALIASES: Record<string, AdminTab> = { teams: 'organizations' };

/** The tab named by a query string; a missing or unknown key is the default Users tab. */
export function tabFromSearch(search: string): AdminTab {
  const t = new URLSearchParams(search).get('tab');
  if (t && TAB_ALIASES[t]) return TAB_ALIASES[t];
  return ADMIN_TABS.find((x) => x === t) ?? 'users';
}
