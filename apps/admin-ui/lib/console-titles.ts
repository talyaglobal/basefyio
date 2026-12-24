// Tab titles of the root console. The server renders them through `generateMetadata` (one tiny layout
// per route, see consoleMetadata), so a hard load, a bookmark and a crawler all see the right title;
// the client only refines the dynamic ones (admin tab, project name) in components/console/title-sync.
// The words are in the catalog (consoleShell): a route is named there as the sidebar names it.

/** A translator of the `consoleShell` namespace. */
export type ConsoleTitleText = (key: any) => string;

/** The key of each console route in consoleShell.nav, which the sidebar reads too. */
export const CONSOLE_ROUTES: Record<string, string> = {
  '/console': 'overview',
  '/console/projects': 'projects',
  '/console/storage': 'storage',
  '/console/costs': 'costs',
  '/console/manage': 'manage',
  '/console/reliability': 'reliability',
  '/console/capacity': 'capacity',
  '/console/functions': 'functions',
  '/console/tests': 'tests',
  '/console/techdocs': 'techdocs',
  '/console/marketing-strategy': 'marketingStrategy',
  '/console/go-to-market': 'goToMarket',
  '/console/product-presentation': 'productPresentation',
  '/console/investor-presentation': 'investorPresentation',
  '/console/seo': 'seo',
  '/console/marketing-agency': 'marketingAgency',
  '/console/gamification': 'gamification',
  '/console/careers': 'careers',
};

/** The key in consoleShell.title.manage of /console/manage?tab=. A missing or unknown tab is the default Users tab. */
export const MANAGE_TAB_KEYS: Record<string, string> = {
  users: 'users',
  plans: 'plans',
  teams: 'organizations',
  organizations: 'organizations',
  rootAlerts: 'rootAlerts',
  audit: 'audit',
  permissions: 'permissions',
  deletionReasons: 'deletionReasons',
  searchConsole: 'searchConsole',
  analytics: 'analytics',
  stripe: 'stripe',
  quickbooks: 'quickbooks',
  emailReports: 'emailReports',
  infraCosts: 'infraCosts',
};

/** `<label> · basefyio console`; no label gives the bare product name. */
export function formatConsoleTitle(t: ConsoleTitleText, ...parts: Array<string | null | undefined>): string {
  const labels = parts.filter((p): p is string => !!p && p.trim() !== '');
  return [...labels, t('title.suffix')].join(' · ');
}

function stripTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

/** The route's label: exact match first, otherwise the longest route that is a parent of the path. */
export function consoleSectionLabel(t: ConsoleTitleText, pathname: string): string | null {
  const clean = stripTrailingSlash(pathname);
  const route = CONSOLE_ROUTES[clean]
    ? clean
    : Object.keys(CONSOLE_ROUTES)
        .filter((href) => href !== '/console' && clean.startsWith(`${href}/`))
        .sort((a, b) => b.length - a.length)[0];
  return route ? t(`nav.${CONSOLE_ROUTES[route]}`) : null;
}

/**
 * The full title for the current address. `projectName` names a /console/projects/<id> page once the
 * page has loaded it; `search` is the query string (for ?tab=).
 */
export function consoleTitle(t: ConsoleTitleText, pathname: string, search = '', projectName: string | null = null): string {
  const clean = stripTrailingSlash(pathname);
  if (/^\/console\/projects\/[^/]+$/.test(clean)) {
    return formatConsoleTitle(t, projectName, t('nav.projects'));
  }
  const section = consoleSectionLabel(t, clean);
  if (clean === '/console/manage') {
    const tab = new URLSearchParams(search).get('tab');
    const key = tab && tab !== 'users' ? MANAGE_TAB_KEYS[tab] : null;
    return formatConsoleTitle(t, key ? t(`title.manage.${key}`) : null, section);
  }
  return formatConsoleTitle(t, section);
}
