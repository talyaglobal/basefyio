import { describe, expect, it, vi } from 'vitest';
import { loadProjectsPageData, withProjectSizes, type ProjectsPageApi } from '../projects-page-data';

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
      list: (id, opts) => record(`projects:${id}${opts?.sizes === false ? '' : ':sizes'}`, [{ id: 'p1' } as any]),
      listAll: (opts) => record(`projects:all${opts?.sizes === false ? '' : ':sizes'}`, [{ id: 'p1' } as any, { id: 'p2' } as any]),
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

describe('withProjectSizes', () => {
  const p = (id: string, extra = {}) => ({ id, name: id, ...extra }) as any;

  it('adds the sizes that arrive later without touching other fields or removed rows', () => {
    const shown = [p('a', { name: 'renamed' }), p('b')];
    const out = withProjectSizes(shown, [p('a', { projectSizeBytes: 10 }), p('b', { projectSizeBytes: null }), p('gone', { projectSizeBytes: 5 })]);
    expect(out).toEqual([p('a', { name: 'renamed', projectSizeBytes: 10 }), p('b', { projectSizeBytes: null })]);
  });

  it('keeps a size on screen when the refreshed list has none yet', () => {
    expect(withProjectSizes([p('a')], [p('a', { projectSizeBytes: 7 })])[0].projectSizeBytes).toBe(7);
    expect(withProjectSizes([p('new')], [p('a', { projectSizeBytes: 7 })])[0].projectSizeBytes).toBeUndefined();
  });
});
