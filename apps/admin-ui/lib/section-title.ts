// Tab and history titles per dashboard section (the pages are client components, so no per-page metadata).
const SECTION_TITLES: Record<string, string> = {
  '/dashboard': 'Overview',
  '/dashboard/projects': 'Projects',
  '/dashboard/team': 'Team',
  '/dashboard/billing': 'Billing',
  '/dashboard/usage': 'Usage',
  '/dashboard/account': 'Account',
  '/dashboard/profile': 'Profile',
  '/dashboard/feedbacks': 'Feedback',
  '/dashboard/changelog': "What's new",
  '/dashboard/blueprints': 'Blueprints',
  '/dashboard/admin': 'Admin',
};

const ORGANIZATION_TAB_TITLES: Record<string, string> = {
  projects: 'Projects',
  members: 'Members',
  billing: 'Billing',
  settings: 'Settings',
};

// A project's pages are named after the tool they open, so the tab and the history say where you are (#425).
const PROJECT_PAGE_TITLES: Record<string, string> = {
  advisors: 'Advisors',
  'api-explorer': 'API explorer',
  auth: 'Auth',
  backup: 'Backup',
  branches: 'Branches',
  collections: 'Collections',
  connect: 'Connect',
  data: 'Data',
  database: 'Database',
  embeddings: 'Embeddings',
  export: 'Export',
  flows: 'Flows',
  functions: 'Functions',
  integrations: 'Integrations',
  logs: 'Logs',
  realtime: 'Realtime',
  settings: 'Settings',
  sql: 'SQL editor',
  storage: 'Storage',
  tables: 'Tables',
};

/** The browser tab title for a dashboard address, or null when the page sets its own. */
export function sectionTitle(pathname: string): string | null {
  if (pathname.startsWith('/dashboard/changelog/')) return null;
  if (pathname === '/dashboard/org/new') return 'New organization';
  // An organization's address carries its id, so its tabs are read from the segment after it (#294).
  const org = /^\/dashboard\/org\/[^/]+(?:\/([^/]+))?/.exec(pathname);
  if (org) return org[1] ? ORGANIZATION_TAB_TITLES[org[1]] ?? 'Organization' : 'Organization';
  const project = /^\/dashboard\/projects\/[^/]+\/([^/]+)/.exec(pathname);
  if (project && PROJECT_PAGE_TITLES[project[1]]) return `${PROJECT_PAGE_TITLES[project[1]]} · Project`;
  if (/^\/dashboard\/projects\/[^/]+\/?$/.test(pathname)) return 'Project overview';
  const section = Object.keys(SECTION_TITLES)
    .filter((k) => pathname === k || pathname.startsWith(k + '/'))
    .sort((a, b) => b.length - a.length)[0];
  return section ? SECTION_TITLES[section] : null;
}

/**
 * The full tab title: the section, then the open project's or organization's name when the address
 * belongs to one ("Tables · My project | basefyio", "Members · Idea | basefyio"). Null when the page
 * sets its own title.
 */
export function tabTitle(pathname: string, names: { projectName?: string | null; orgName?: string | null }): string | null {
  const section = sectionTitle(pathname);
  if (!section) return null;
  const inProject = pathname.startsWith('/dashboard/projects/') && pathname !== '/dashboard/projects';
  if (inProject && names.projectName) {
    return `${section.replace(/ · Project$/, '').replace(/^Project overview$/, 'Overview')} · ${names.projectName} | basefyio`;
  }
  const inOrg = /^\/dashboard\/org\/(?!new(?:\/|$))[^/]+/.test(pathname);
  if (inOrg && names.orgName) return `${section} · ${names.orgName} | basefyio`;
  return `${section} | basefyio`;
}
