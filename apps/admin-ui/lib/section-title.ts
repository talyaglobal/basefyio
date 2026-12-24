// Tab and history titles per dashboard section (the pages are client components, so no per-page metadata).
// The names are messages: `shell.tab.page` in messages/en/shell.json.
import type { AppMessages } from '@/lib/i18n/messages';
import type { Translator } from '@/lib/i18n/translator';

export type SectionKey = keyof AppMessages['shell']['tab']['page'];

const SECTION_KEYS: Record<string, SectionKey> = {
  '/dashboard': 'overview',
  '/dashboard/projects': 'projects',
  '/dashboard/team': 'team',
  '/dashboard/billing': 'billing',
  '/dashboard/usage': 'usage',
  '/dashboard/account': 'account',
  '/dashboard/profile': 'profile',
  '/dashboard/feedbacks': 'feedback',
  '/dashboard/changelog': 'whatsNew',
  '/dashboard/blueprints': 'blueprints',
  '/dashboard/admin': 'admin',
};

const ORGANIZATION_TAB_KEYS: Record<string, SectionKey> = {
  projects: 'projects',
  members: 'members',
  billing: 'billing',
  settings: 'settings',
};

// A project's pages are named after the tool they open, so the tab and the history say where you are (#425).
const PROJECT_PAGE_KEYS: Record<string, SectionKey> = {
  advisors: 'advisors',
  'api-explorer': 'apiExplorer',
  auth: 'auth',
  backup: 'backup',
  branches: 'branches',
  collections: 'collections',
  connect: 'connect',
  data: 'data',
  database: 'database',
  embeddings: 'embeddings',
  export: 'export',
  flows: 'flows',
  functions: 'functions',
  integrations: 'integrations',
  logs: 'logs',
  realtime: 'realtime',
  settings: 'settings',
  sql: 'sqlEditor',
  storage: 'storage',
  tables: 'tables',
};

export interface Section {
  key: SectionKey;
  /** The page is a tool inside a project: its name alone does not say so. */
  inProject: boolean;
}

/** What a dashboard address is called in the browser tab, or null when the page sets its own title. */
export function sectionOf(pathname: string): Section | null {
  const page = (key: SectionKey, inProject = false): Section => ({ key, inProject });
  if (pathname.startsWith('/dashboard/changelog/')) return null;
  if (pathname === '/dashboard/org/new') return page('newOrganization');
  // An organization's address carries its id, so its tabs are read from the segment after it (#294).
  const org = /^\/dashboard\/org\/[^/]+(?:\/([^/]+))?/.exec(pathname);
  if (org) return page((org[1] && ORGANIZATION_TAB_KEYS[org[1]]) || 'organization');
  const project = /^\/dashboard\/projects\/[^/]+\/([^/]+)/.exec(pathname);
  if (project && PROJECT_PAGE_KEYS[project[1]]) return page(PROJECT_PAGE_KEYS[project[1]], true);
  if (/^\/dashboard\/projects\/[^/]+\/?$/.test(pathname)) return page('projectOverview');
  const section = Object.keys(SECTION_KEYS)
    .filter((k) => pathname === k || pathname.startsWith(k + '/'))
    .sort((a, b) => b.length - a.length)[0];
  return section ? page(SECTION_KEYS[section]) : null;
}

/**
 * The full tab title: the section, then the open project's or organization's name when the address
 * belongs to one ("Tables · My project | basefyio", "Members · Idea | basefyio"). Null when the page
 * sets its own title. `t` is useTranslations('shell.tab').
 */
export function tabTitle(
  pathname: string,
  names: { projectName?: string | null; orgName?: string | null },
  t: Translator<'shell.tab'>,
): string | null {
  const section = sectionOf(pathname);
  if (!section) return null;
  const page = t(`page.${section.key}`);
  const inProject = pathname.startsWith('/dashboard/projects/') && pathname !== '/dashboard/projects';
  if (inProject && names.projectName) {
    return t('named', { page: section.key === 'projectOverview' ? t('page.overview') : page, name: names.projectName });
  }
  const inOrg = /^\/dashboard\/org\/(?!new(?:\/|$))[^/]+/.test(pathname);
  if (inOrg && names.orgName) return t('named', { page, name: names.orgName });
  return section.inProject ? t('unnamedProject', { page }) : t('plain', { page });
}
