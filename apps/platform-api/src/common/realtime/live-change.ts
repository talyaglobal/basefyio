/**
 * Which dashboard area a successful write touched, so open dashboards can refresh just
 * that component without a page reload. Pure: the interceptor feeds it method and path.
 *
 * - /projects/:id/<area>/... -> project channel, area = <area> ("backup", "branches", ...)
 * - /teams|organizations/:id/... -> team channel
 * - account, billing, folders, tags, integrations -> the acting user's own channel
 */
export type LiveChange =
  | { scope: 'project'; id: string; area: string }
  | { scope: 'team'; id: string; area: string }
  | { scope: 'user'; area: string };

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Runtime-data and high-volume paths: they have their own events or must never trigger a refetch. */
const PROJECT_AREA_SKIP = new Set(['agent', 'agents', 'ai', 'ai-usage', 'rag', 'realtime-bindings', 'sql', 'logs']);

const USER_AREAS: Record<string, string> = {
  'account': 'account',
  'project-folders': 'projects',
  'project-tags': 'projects',
  'blueprints': 'blueprints',
  'integrations': 'integrations',
  'team-integrations': 'integrations',
  'billing': 'billing',
};

export function liveChangeFor(method: string, rawPath: string): LiveChange | null {
  if (!MUTATING.has(method.toUpperCase())) return null;
  const path = rawPath.split('?')[0].replace(/^\/+/, '').replace(/^api\//, '').replace(/^v\d+\//, '');
  const seg = path.split('/').filter(Boolean);
  if (seg.length === 0) return null;

  if (seg[0] === 'projects' && seg[1]) {
    const area = seg[2] ?? 'project';
    if (PROJECT_AREA_SKIP.has(area)) return null;
    return { scope: 'project', id: seg[1], area };
  }
  if ((seg[0] === 'teams' || seg[0] === 'organizations') && seg[1] && seg[1] !== 'active') {
    return { scope: 'team', id: seg[1], area: seg[2] ?? 'team' };
  }
  const userArea = USER_AREAS[seg[0]];
  if (userArea) return { scope: 'user', area: userArea };
  return null;
}
