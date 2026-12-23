// Page guides for the AI side panel: what each dashboard page is for, what is on it, tips, and a
// longer explanation. Pure data plus a resolver, so it is tested without a browser. The sentences are in
// messages/en/pageGuide.json; each describes what the page's code really does, so keep them that way
// when a page changes.
import type { AppMessages } from '@/lib/i18n/messages';
import { sectionOf, type SectionKey } from '@/lib/section-title';

/** Icon names; components/page-guide.tsx maps them to the sidebar's Lucide icons. */
export type PageGuideIcon =
  | 'overview'
  | 'projects'
  | 'project'
  | 'tables'
  | 'sql'
  | 'database'
  | 'advisors'
  | 'storage'
  | 'auth'
  | 'api'
  | 'realtime'
  | 'connect'
  | 'backup'
  | 'branches'
  | 'integrations'
  | 'flows'
  | 'functions'
  | 'embeddings'
  | 'settings'
  | 'logs'
  | 'team'
  | 'usage'
  | 'billing'
  | 'account'
  | 'tokens'
  | 'mcp'
  | 'feedback'
  | 'changelog'
  | 'blueprints'
  | 'organization'
  | 'admin'
  | 'page';

export type PageGuideId = keyof AppMessages['pageGuide']['pages'];
export type PageGuideSection = keyof AppMessages['pageGuide']['section'];

/**
 * One page's guide. Its texts are messages, `pages.<id>` in messages/en/pageGuide.json: `title`, `summary`
 * (one sentence: what the page is for), `items` ("What's on this page", 3 to 6 short lines), `tips` (2 to 4)
 * and `details` (2 to 4 short paragraphs: what the page is for, who uses it, what happens when you act).
 */
export interface PageGuide {
  /** Stable id: the group of its messages, the React key and the name in tests. */
  id: PageGuideId | 'admin';
  /** Route patterns; `[name]` matches one address segment. */
  patterns: string[];
  /** Where the page sits (shown above the title). `admin` is for operators and has its texts elsewhere. */
  section: PageGuideSection | 'admin';
  icon: PageGuideIcon;
  /** A page without a guide of its own: the name its browser tab has, shown as the title. */
  tab?: SectionKey;
}

/** Code inside the texts of the guides: the same in every language, and passed as an argument for its braces. */
export const PAGE_GUIDE_VALUES = { inputPlaceholder: '{{input.id}}' };

export const PAGE_GUIDES: PageGuide[] = [
  // ── Workspace ──────────────────────────────────────────────────────────────
  { id: 'overview', patterns: ['/dashboard'], section: 'workspace', icon: 'overview' },
  { id: 'projects', patterns: ['/dashboard/projects'], section: 'workspace', icon: 'projects' },
  { id: 'blueprints', patterns: ['/dashboard/blueprints'], section: 'workspace', icon: 'blueprints' },
  { id: 'blueprint', patterns: ['/dashboard/blueprints/[id]'], section: 'sheetToApp', icon: 'blueprints' },
  { id: 'changelog', patterns: ['/dashboard/changelog'], section: 'workspace', icon: 'changelog' },
  { id: 'changelogEntry', patterns: ['/dashboard/changelog/[slug]'], section: 'whatsNew', icon: 'changelog' },

  // ── Project ────────────────────────────────────────────────────────────────
  { id: 'projectOverview', patterns: ['/dashboard/projects/[id]'], section: 'project', icon: 'project' },
  { id: 'projectTables', patterns: ['/dashboard/projects/[id]/tables', '/dashboard/projects/[id]/collections', '/dashboard/projects/[id]/data'], section: 'project', icon: 'tables' },
  { id: 'projectSql', patterns: ['/dashboard/projects/[id]/sql'], section: 'project', icon: 'sql' },
  { id: 'projectDatabase', patterns: ['/dashboard/projects/[id]/database'], section: 'project', icon: 'database' },
  { id: 'projectAdvisors', patterns: ['/dashboard/projects/[id]/advisors'], section: 'project', icon: 'advisors' },
  { id: 'projectStorage', patterns: ['/dashboard/projects/[id]/storage'], section: 'project', icon: 'storage' },
  { id: 'projectAuth', patterns: ['/dashboard/projects/[id]/auth'], section: 'project', icon: 'auth' },
  { id: 'projectApi', patterns: ['/dashboard/projects/[id]/api-explorer'], section: 'project', icon: 'api' },
  { id: 'projectRealtime', patterns: ['/dashboard/projects/[id]/realtime'], section: 'project', icon: 'realtime' },
  { id: 'projectConnect', patterns: ['/dashboard/projects/[id]/connect'], section: 'project', icon: 'connect' },
  { id: 'projectBackup', patterns: ['/dashboard/projects/[id]/backup', '/dashboard/projects/[id]/export'], section: 'project', icon: 'backup' },
  { id: 'projectBranches', patterns: ['/dashboard/projects/[id]/branches'], section: 'project', icon: 'branches' },
  { id: 'projectIntegrations', patterns: ['/dashboard/projects/[id]/integrations'], section: 'project', icon: 'integrations' },
  { id: 'projectFlows', patterns: ['/dashboard/projects/[id]/flows'], section: 'project', icon: 'flows' },
  { id: 'projectFunctions', patterns: ['/dashboard/projects/[id]/functions'], section: 'project', icon: 'functions' },
  { id: 'projectFunction', patterns: ['/dashboard/projects/[id]/functions/[slug]'], section: 'functions', icon: 'functions' },
  { id: 'projectEmbeddings', patterns: ['/dashboard/projects/[id]/embeddings'], section: 'project', icon: 'embeddings' },
  { id: 'projectLogs', patterns: ['/dashboard/projects/[id]/logs'], section: 'project', icon: 'logs' },
  { id: 'projectSettings', patterns: ['/dashboard/projects/[id]/settings'], section: 'project', icon: 'settings' },

  // ── Team and organization ─────────────────────────────────────────────────
  { id: 'team', patterns: ['/dashboard/team', '/dashboard/org/[publicId]/members'], section: 'team', icon: 'team' },
  { id: 'usage', patterns: ['/dashboard/usage'], section: 'team', icon: 'usage' },
  { id: 'billing', patterns: ['/dashboard/billing', '/dashboard/org/[publicId]/billing'], section: 'team', icon: 'billing' },
  { id: 'orgNew', patterns: ['/dashboard/org/new'], section: 'organization', icon: 'organization' },
  { id: 'org', patterns: ['/dashboard/org/[publicId]'], section: 'organization', icon: 'organization' },
  { id: 'orgProjects', patterns: ['/dashboard/org/[publicId]/projects'], section: 'organization', icon: 'projects' },
  { id: 'orgSettings', patterns: ['/dashboard/org/[publicId]/settings'], section: 'organization', icon: 'settings' },

  // ── Account ────────────────────────────────────────────────────────────────
  { id: 'account', patterns: ['/dashboard/account', '/dashboard/profile'], section: 'account', icon: 'account' },
  { id: 'apiTokens', patterns: ['/dashboard/account/api-tokens'], section: 'account', icon: 'tokens' },
  { id: 'apiTokenEdit', patterns: ['/dashboard/account/api-tokens/new', '/dashboard/account/api-tokens/[id]/edit'], section: 'apiTokens', icon: 'tokens' },
  { id: 'mcp', patterns: ['/dashboard/account/mcp'], section: 'account', icon: 'mcp' },
  { id: 'feedbacks', patterns: ['/dashboard/feedbacks'], section: 'account', icon: 'feedback' },

  // ── Platform administration: operators only, texts in messages/en/consoleGuide.json ──
  { id: 'admin', patterns: ['/dashboard/admin'], section: 'admin', icon: 'admin' },
];

/** Converts a pattern to a regular expression; `[name]` matches one non-empty segment. */
function patternToRegExp(pattern: string): RegExp {
  const body = pattern
    .split('/')
    .map((seg) => (/^\[[^\]]+\]$/.test(seg) ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${body}/?$`);
}

/** How many literal segments a pattern has: a literal match beats a dynamic one. */
function staticWeight(pattern: string): number {
  return pattern.split('/').filter((s) => s && !/^\[[^\]]+\]$/.test(s)).length;
}

const COMPILED = PAGE_GUIDES.flatMap((guide) =>
  guide.patterns.map((pattern) => ({ guide, re: patternToRegExp(pattern), weight: staticWeight(pattern) })),
);

/** Removes the query, the hash and a trailing slash. */
function normalise(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] || '/';
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

/** A plain guide for a page without its own entry, titled like the browser tab. */
export function fallbackGuide(pathname: string): PageGuide {
  // sectionOf matches by prefix: an unknown address would borrow its parent's name ("Overview",
  // "Projects"), which misleads in a guide, so only a title of the page itself is kept.
  const tab = sectionOf(pathname);
  const projectSubPage = /^\/dashboard\/projects\/[^/]+\/./.test(pathname);
  const own = tab && !(tab.key === 'overview' && pathname !== '/dashboard') && !(projectSubPage && !tab.inProject);
  return {
    id: 'fallback',
    patterns: [],
    section: pathname.startsWith('/dashboard/projects/') ? 'project' : 'workspace',
    icon: 'page',
    ...(own ? { tab: tab.key } : {}),
  };
}

/** The guide for a dashboard address; a plain fallback when no entry matches. */
export function resolvePageGuide(pathname: string): PageGuide {
  const path = normalise(pathname || '/');
  let best: { guide: PageGuide; weight: number } | null = null;
  for (const entry of COMPILED) {
    if (entry.re.test(path) && (!best || entry.weight > best.weight)) best = entry;
  }
  return best ? best.guide : fallbackGuide(path);
}
