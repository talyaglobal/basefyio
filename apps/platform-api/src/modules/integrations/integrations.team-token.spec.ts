import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { IntegrationsService } from './integrations.service';

/**
 * Security audit 2026-12-08 (integrations/team-oauth-token-copied-without-membership): the
 * connect routes copied the GitHub or Vercel OAuth token of any team named in the body onto
 * the caller's project. Only the project's own team's token may be used.
 */
const TEAMS: Record<string, any> = {
  own: { id: 'own', githubOAuthToken: 'gho_own', vercelOAuthToken: 'vc_own', vercelOAuthTeamId: 'vt_own' },
  victim: { id: 'victim', githubOAuthToken: 'gho_victim', vercelOAuthToken: 'vc_victim', vercelOAuthTeamId: 'vt_victim' },
  empty: { id: 'empty', githubOAuthToken: null, vercelOAuthToken: null, vercelOAuthTeamId: null },
};

function build(projectTeamId = 'own') {
  const svc = Object.create(IntegrationsService.prototype) as any;
  svc.logger = { log: jest.fn(), warn: jest.fn() };
  svc.getProjectWithAccess = jest.fn().mockResolvedValue({ id: 'p1', teamId: projectTeamId });
  svc.prisma = {
    team: { findUnique: jest.fn(async ({ where }: any) => TEAMS[where.id] ?? null) },
    project: { update: jest.fn(async () => ({})) },

    // The caller owns the team: connecting and syncing everything works as it always did.
    teamMember: { findUnique: jest.fn(async () => ({ role: 'OWNER' })) },
  };
  svc.github = { validateToken: jest.fn(async () => undefined) };
  svc.vercel = { validateToken: jest.fn(async () => undefined) };
  svc.activity = { append: jest.fn(async () => undefined) };
  return svc;
}

describe('connecting a project with a team OAuth token', () => {
  it("refuses another team's GitHub token", async () => {
    const svc = build();
    await expect(
      svc.connectGitHub('p1', 'u1', { owner: 'o', repo: 'r', useTeamToken: true, teamId: 'victim' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(svc.prisma.project.update).not.toHaveBeenCalled();
  });

  it("refuses another team's Vercel token", async () => {
    const svc = build();
    await expect(
      svc.connectVercel('p1', 'u1', { projectId: 'vp', useTeamToken: true, sourceTeamId: 'victim' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(svc.prisma.project.update).not.toHaveBeenCalled();
  });

  it("uses the project's own team GitHub token", async () => {
    const svc = build();
    await svc.connectGitHub('p1', 'u1', { owner: 'o', repo: 'r', useTeamToken: true, teamId: 'own' });
    expect(svc.prisma.project.update.mock.calls[0][0].data.githubToken).toBe('gho_own');
  });

  it("uses the project's own team Vercel token and its Vercel team", async () => {
    const svc = build();
    await svc.connectVercel('p1', 'u1', { projectId: 'vp', useTeamToken: true, sourceTeamId: 'own' });
    const data = svc.prisma.project.update.mock.calls[0][0].data;
    expect(data.vercelToken).toBe('vc_own');
    expect(data.vercelTeamId).toBe('vt_own');
  });

  it('says so when the own team has no connection, instead of saving an empty token', async () => {
    const svc = build('empty');
    await expect(
      svc.connectGitHub('p1', 'u1', { owner: 'o', repo: 'r', useTeamToken: true, teamId: 'empty' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.connectVercel('p1', 'u1', { projectId: 'vp', useTeamToken: true, sourceTeamId: 'empty' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('still accepts a personal token without any team', async () => {
    const svc = build();
    await svc.connectGitHub('p1', 'u1', { owner: 'o', repo: 'r', token: 'ghp_mine' });
    expect(svc.prisma.project.update.mock.calls[0][0].data.githubToken).toBe('ghp_mine');
  });
});
