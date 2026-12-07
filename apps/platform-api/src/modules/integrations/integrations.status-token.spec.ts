import { IntegrationsService } from './integrations.service';

// The status routes are readable by every team member. They must never hand back the stored
// third-party access tokens.
function build(project: Record<string, unknown>) {
  const svc = Object.create(IntegrationsService.prototype) as any;
  svc.getProjectWithAccess = jest.fn().mockResolvedValue(project);
  svc.vercel = {
    listProjects: jest.fn().mockResolvedValue([{ id: 'vp1', name: 'site', url: 'https://site.vercel.app' }]),
    getProjectDashboardUrl: jest.fn().mockResolvedValue('https://vercel.com/team/site'),
  };
  return svc as IntegrationsService;
}

describe('integration status responses', () => {
  it('GitHub status does not return the stored token', async () => {
    const svc = build({
      githubToken: 'ghp_secret',
      githubOwner: 'acme',
      githubRepo: 'web',
      githubBranch: 'main',
    });
    const status = await svc.getGitHubStatus('p1', 'u1');
    expect(status).toMatchObject({ connected: true, owner: 'acme', repo: 'web', branch: 'main' });
    expect(JSON.stringify(status)).not.toContain('ghp_secret');
    expect(status).not.toHaveProperty('token');
  });

  it('Vercel status does not return the stored token', async () => {
    const svc = build({
      vercelToken: 'vercel_secret',
      vercelProjectId: 'vp1',
      vercelTeamId: 'team1',
    });
    const status = await svc.getVercelStatus('p1', 'u1');
    expect(status).toMatchObject({ connected: true, projectId: 'vp1', projectName: 'site', teamId: 'team1' });
    expect(JSON.stringify(status)).not.toContain('vercel_secret');
    expect(status).not.toHaveProperty('token');
  });
});
