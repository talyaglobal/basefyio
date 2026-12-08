import { ForbiddenException } from '@nestjs/common';
import { TeamIntegrationsController } from './team-integrations.controller';

/**
 * Security audit 2026-12-08 (team-integrations/read-routes-no-team-membership): the five read
 * routes used a team's stored GitHub or Vercel token for any signed-in user who knew the team
 * id. They now require membership of that team, like the write routes.
 */
function build(memberOf: string[]) {
  const service = {
    getGitHubStatus: jest.fn(async () => ({ connected: true })),
    listGitHubRepos: jest.fn(async () => [{ name: 'private-repo' }]),
    listGitHubBranches: jest.fn(async () => [{ name: 'main' }]),
    getVercelStatus: jest.fn(async () => ({ connected: true })),
    listVercelProjects: jest.fn(async () => [{ id: 'vp' }]),
  };
  const teams = {
    assertMember: jest.fn(async (teamId: string, userId: string) => {
      if (!memberOf.includes(teamId)) throw new ForbiddenException('Not a member of this team');
      return { teamId, userId, role: 'MEMBER' };
    }),
  };
  const ctrl = new TeamIntegrationsController(service as any, teams as any);
  return { ctrl, service, teams };
}

const user = { sub: 'u1' } as any;

describe('team integration read routes', () => {
  const calls = (ctrl: TeamIntegrationsController, teamId: string) => [
    () => (ctrl as any).getGitHubStatus(teamId, user),
    () => (ctrl as any).listGitHubRepos(teamId, user),
    () => (ctrl as any).listGitHubBranches(teamId, 'o', 'r', user),
    () => (ctrl as any).getVercelStatus(teamId, user),
    () => (ctrl as any).listVercelProjects(teamId, user),
  ];

  it('refuses a user who is not a member of the team, without touching its tokens', async () => {
    const { ctrl, service } = build(['mine']);
    for (const call of calls(ctrl, 'victim')) {
      await expect(call()).rejects.toBeInstanceOf(ForbiddenException);
    }
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  it('answers a member of the team', async () => {
    const { ctrl, service, teams } = build(['mine']);
    for (const call of calls(ctrl, 'mine')) await expect(call()).resolves.toBeDefined();
    expect(teams.assertMember).toHaveBeenCalledTimes(5);
    expect(teams.assertMember).toHaveBeenCalledWith('mine', 'u1');
    expect(service.listGitHubBranches).toHaveBeenCalledWith('mine', 'o', 'r');
  });
});
