import type { ProjectFolder, ProjectListItem, ProjectTag, Team } from './types';

export interface ProjectsPageApi {
  teams: { list: () => Promise<Team[]> };
  projects: {
    list: (teamId: string, opts?: { sizes?: boolean }) => Promise<ProjectListItem[]>;
    listAll: (opts?: { sizes?: boolean }) => Promise<ProjectListItem[]>;
  };
  folders: { list: (teamId: string) => Promise<ProjectFolder[]> };
  tags: { list: (teamId: string) => Promise<ProjectTag[]> };
}

/**
 * Everything the Projects page needs for its first render. Requests that do not
 * depend on each other start together, so the page is not delayed by a chain of
 * round trips. The rows come without `projectSizeBytes` (slow to measure); the page
 * asks for the sizes afterwards and adds them with {@link withProjectSizes}.
 */
export async function loadProjectsPageData(
  api: ProjectsPageApi,
  activeTeamId: string,
  isAllTeams: boolean,
) {
  const teamsRequest = api.teams.list();

  if (!isAllTeams) {
    const [teams, projects, folders, tags] = await Promise.all([
      teamsRequest,
      api.projects.list(activeTeamId, { sizes: false }),
      api.folders.list(activeTeamId),
      api.tags.list(activeTeamId),
    ]);
    const isOwner = teams.some((t) => t.id === activeTeamId && t.role === 'OWNER');
    return { teams, projects, folders, tags, isOwner };
  }

  // Folders and tags of one team failing must not empty the whole page.
  const [teams, projects, folders, tags] = await Promise.all([
    teamsRequest,
    api.projects.listAll({ sizes: false }),
    teamsRequest.then((all) =>
      Promise.all(all.map((t) => api.folders.list(t.id).catch(() => [] as ProjectFolder[]))),
    ),
    teamsRequest.then((all) =>
      Promise.all(all.map((t) => api.tags.list(t.id).catch(() => [] as ProjectTag[]))),
    ),
  ]);
  return { teams, projects, folders: folders.flat(), tags: tags.flat(), isOwner: true };
}

/** `rows` with the sizes known in `source`; a row `source` does not know keeps its own value. */
export function withProjectSizes(rows: ProjectListItem[], source: ProjectListItem[]): ProjectListItem[] {
  const sizes = new Map(source.filter((p) => p.projectSizeBytes !== undefined).map((p) => [p.id, p.projectSizeBytes]));
  return rows.map((p) => (sizes.has(p.id) ? { ...p, projectSizeBytes: sizes.get(p.id) } : p));
}
