// Tab titles of the root console. The server renders them through `metadata` (one tiny layout per
// route, see consoleMetadata), so a hard load, a bookmark and a crawler all see the right title;
// the client only refines the dynamic ones (admin tab, project name) in components/console/title-sync.

export const CONSOLE_SUFFIX = 'basefyio console';

/** Label of each console route, also used by the sidebar. */
export const CONSOLE_TITLES: Record<string, string> = {
  '/console': 'Overview',
  '/console/projects': 'Projects',
  '/console/storage': 'Storage',
  '/console/costs': 'Infrastructure costs',
  '/console/manage': 'Users & billing',
  '/console/reliability': 'Reliability',
  '/console/capacity': 'Capacity',
  '/console/functions': 'Functions',
  '/console/tests': 'Tests',
  '/console/techdocs': 'Technical docs',
  '/console/marketing-strategy': 'Marketing strategy',
  '/console/go-to-market': 'Go-to-market',
  '/console/product-presentation': 'Product presentation',
  '/console/investor-presentation': 'Investor presentation',
  '/console/seo': 'SEO manager',
  '/console/marketing-agency': 'Marketing agency',
  '/console/gamification': 'Gamification',
  '/console/careers': 'Careers',
};

/** Tab labels of /console/manage?tab=. A missing or unknown key is the default Users tab. */
export const MANAGE_TAB_TITLES: Record<string, string> = {
  users: 'Users',
  plans: 'Pricing plans',
  teams: 'Organizations',
  organizations: 'Organizations',
  rootAlerts: 'Root alerts',
  audit: 'Audit logs',
  permissions: 'Permissions',
  deletionReasons: 'Project deletion reasons',
  searchConsole: 'Search Console',
  analytics: 'Analytics',
  stripe: 'Stripe',
  quickbooks: 'QuickBooks',
  emailReports: 'Email reports',
  infraCosts: 'Infrastructure costs',
};

/** `<label> · basefyio console`; no label gives the bare product name. */
export function formatConsoleTitle(...parts: Array<string | null | undefined>): string {
  const labels = parts.filter((p): p is string => !!p && p.trim() !== '');
  return [...labels, CONSOLE_SUFFIX].join(' · ');
}

function stripTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

/** The route's label: exact match first, otherwise the longest route that is a parent of the path. */
export function consoleSectionLabel(pathname: string): string | null {
  const clean = stripTrailingSlash(pathname);
  if (CONSOLE_TITLES[clean]) return CONSOLE_TITLES[clean];
  const parent = Object.keys(CONSOLE_TITLES)
    .filter((href) => href !== '/console' && clean.startsWith(`${href}/`))
    .sort((a, b) => b.length - a.length)[0];
  return parent ? CONSOLE_TITLES[parent] : null;
}

/**
 * The full title for the current address. `projectName` names a /console/projects/<id> page once the
 * page has loaded it; `search` is the query string (for ?tab=).
 */
export function consoleTitle(pathname: string, search = '', projectName: string | null = null): string {
  const clean = stripTrailingSlash(pathname);
  if (/^\/console\/projects\/[^/]+$/.test(clean)) {
    return formatConsoleTitle(projectName, 'Projects');
  }
  const section = consoleSectionLabel(clean);
  if (clean === '/console/manage') {
    const tab = new URLSearchParams(search).get('tab');
    const tabLabel = tab && tab !== 'users' ? MANAGE_TAB_TITLES[tab] : null;
    return formatConsoleTitle(tabLabel, section);
  }
  return formatConsoleTitle(section);
}
