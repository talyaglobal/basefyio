// Tab and history titles per dashboard section (the pages are client components, so no per-page metadata).
const SECTION_TITLES: Record<string, string> = {
  '/dashboard': 'Overview',
  '/dashboard/projects': 'Projects',
  '/dashboard/team': 'Team',
  '/dashboard/billing': 'Billing',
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

/** The browser tab title for a dashboard address, or null when the page sets its own. */
export function sectionTitle(pathname: string): string | null {
  if (pathname.startsWith('/dashboard/changelog/')) return null;
  if (pathname === '/dashboard/org/new') return 'New organization';
  // An organization's address carries its id, so its tabs are read from the segment after it (#294).
  const org = /^\/dashboard\/org\/[^/]+(?:\/([^/]+))?/.exec(pathname);
  if (org) return org[1] ? ORGANIZATION_TAB_TITLES[org[1]] ?? 'Organization' : 'Organization';
  const section = Object.keys(SECTION_TITLES)
    .filter((k) => pathname === k || pathname.startsWith(k + '/'))
    .sort((a, b) => b.length - a.length)[0];
  return section ? SECTION_TITLES[section] : null;
}
