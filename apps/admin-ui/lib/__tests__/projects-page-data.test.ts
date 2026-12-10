import { describe, expect, it, vi } from 'vitest';
import { loadProjectsPageData, type ProjectsPageApi } from '../projects-page-data';

function fakeApi() {
  const calls: string[] = [];
  let releaseTeams!: () => void;
  const teams = new Promise<any[]>((resolve) => {
    releaseTeams = () => resolve([{ id: 'a', role: 'OWNER' }, { id: 'b', role: 'MEMBER' }]);
  });
  const record = <T>(name: string, value: T) => {
    calls.push(name);
    return Promise.resolve(value);
  };
  const api: ProjectsPageApi = {
    teams: { list: () => { calls.push('teams'); return teams; } },
    projects: {
      list: (id) => record(`projects:${id}`, [{ id: 'p1' } as any]),
      listAll: () => record('projects:all', [{ id: 'p1' } as any, { id: 'p2' } as any]),
    },
    folders: { list: (id) => record(`folders:${id}`, [{ id: `f-${id}` } as any]) },
    tags: { list: (id) => record(`tags:${id}`, [{ id: `t-${id}` } as any]) },
  };
  return { api, calls, releaseTeams };
}

describe('loadProjectsPageData', () => {
  it('starts every request of one team without waiting for the team list', async () => {
    const { api, calls, releaseTeams } = fakeApi();
    const result = loadProjectsPageData(api, 'b', false);
    expect(calls).toEqual(['teams', 'projects:b', 'folders:b', 'tags:b']);
    releaseTeams();
    await expect(result).resolves.toMatchObject({ isOwner: false, projects: [{ id: 'p1' }] });
  });

  it('starts the all-teams project list at once and merges folders and tags', async () => {
    const { api, calls, releaseTeams } = fakeApi();
    const result = loadProjectsPageData(api, 'a', true);
    expect(calls).toEqual(['teams', 'projects:all']);
    releaseTeams();
    await expect(result).resolves.toMatchObject({
      isOwner: true,
      folders: [{ id: 'f-a' }, { id: 'f-b' }],
      tags: [{ id: 't-a' }, { id: 't-b' }],
    });
  });

  it('keeps the page when one team has no readable folders in all-teams view', async () => {
    const { api, releaseTeams } = fakeApi();
    api.folders.list = vi.fn(() => Promise.reject(new Error('forbidden')));
    const result = loadProjectsPageData(api, 'a', true);
    releaseTeams();
    await expect(result).resolves.toMatchObject({ folders: [] });
  });
});
