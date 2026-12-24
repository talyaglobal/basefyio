import type { AppMessages } from '@/lib/i18n/messages';

export interface HelpContent {
  /** The group of its texts: `pages.<key>` in messages/en/contextHelp.json (title, description, steps, tips). */
  key: keyof AppMessages['contextHelp']['pages'];
  docPath: string;
}

/**
 * Maps project sub-paths to contextual help content.
 * The key is matched against the pathname after `/dashboard/projects/[id]`.
 */
export const HELP_MAP: Record<string, HelpContent> = {
  '': { key: 'overview', docPath: '/docs/projects' },
  '/tables': { key: 'tables', docPath: '/docs/api#table-management' },
  '/sql': { key: 'sql', docPath: '/docs/api#sql-execution' },
  '/storage': { key: 'storage', docPath: '/docs/storage' },
  '/auth': { key: 'auth', docPath: '/docs/auth' },
  '/api-explorer': { key: 'apiExplorer', docPath: '/docs/api' },
  '/connect': { key: 'connect', docPath: '/docs/connect' },
  '/backup': { key: 'backup', docPath: '/docs/backups' },
  '/integrations': { key: 'integrations', docPath: '/docs/integrations' },
  '/embeddings': { key: 'embeddings', docPath: '/docs/ai' },
  '/settings': { key: 'settings', docPath: '/docs/projects#deactivate' },
};

/**
 * Finds help content for a given full pathname.
 * Extracts the sub-path after `/dashboard/projects/[id]` and matches against HELP_MAP.
 */
export function getHelpForPath(pathname: string): HelpContent | null {
  // Extract sub-path: "/dashboard/projects/abc123/tables" → "/tables"
  const match = pathname.match(/\/dashboard\/projects\/[^/]+(.*)$/);
  if (!match) return null;

  const subPath = match[1] || '';

  // Direct match first
  if (HELP_MAP[subPath]) return HELP_MAP[subPath];

  // Try prefix match for nested routes (e.g. /settings/foo → /settings)
  const segment = '/' + (subPath.split('/')[1] || '');
  return HELP_MAP[segment] ?? null;
}
