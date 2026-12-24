import { of, throwError } from 'rxjs';
import { TeamIntegrationsService } from './team-integrations.service';

/** The status endpoint must not report a token GitHub has rejected as healthy. */
describe('TeamIntegrationsService.getGitHubStatus', () => {
  function make(get: jest.Mock, token: string | null = 'ghp_x') {
    const prisma: any = {
      team: {
        findUnique: jest.fn().mockResolvedValue({
          id: 't1',
          githubOAuthToken: token,
          githubOAuthLogin: 'talyaglobal',
          githubOAuthAvatar: null,
        }),
      },
    };
    const config: any = { get: () => undefined };
    return new TeamIntegrationsService(prisma, config, { get } as any, {} as any, {} as any);
  }

  it('flags a token GitHub answers 401 to as expired', async () => {
    const svc = make(jest.fn().mockReturnValue(throwError(() => ({ response: { status: 401 } }))));
    expect(await svc.getGitHubStatus('t1')).toMatchObject({ connected: true, expired: true });
  });

  it('keeps a valid token as connected, not expired', async () => {
    const svc = make(jest.fn().mockReturnValue(of({ data: { login: 'talyaglobal' } })));
    expect(await svc.getGitHubStatus('t1')).toMatchObject({ connected: true, expired: false });
  });

  it('does not call a network failure an expired token', async () => {
    const svc = make(jest.fn().mockReturnValue(throwError(() => new Error('ETIMEDOUT'))));
    expect(await svc.getGitHubStatus('t1')).toMatchObject({ connected: true, expired: false });
  });

  it('does not call a used-up request limit an expired token', async () => {
    const limited = { response: { status: 403, headers: { 'x-ratelimit-remaining': '0' } } };
    const svc = make(jest.fn().mockReturnValue(throwError(() => limited)));
    expect(await svc.getGitHubStatus('t1')).toMatchObject({ connected: true, expired: false });
    await expect(svc.listGitHubBranches('t1', 'acme', 'app')).rejects.toThrow('limiting requests');
  });

  it('refuses a repository name that is not one, without calling GitHub', async () => {
    const get = jest.fn();
    await expect(make(get).listGitHubBranches('t1', '..', 'user')).rejects.toThrow('Not a GitHub repository name');
    expect(get).not.toHaveBeenCalled();
  });

  it('does not call GitHub when no token is stored', async () => {
    const get = jest.fn();
    const svc = make(get, null);
    expect(await svc.getGitHubStatus('t1')).toMatchObject({ connected: false, expired: false });
    expect(get).not.toHaveBeenCalled();
  });
});

/** #379 / #380 / #309: the GitHub connect link and what comes back to the callback. */
describe('TeamIntegrationsService GitHub connect flow', () => {
  function make(cfg: Record<string, string>, post = jest.fn(), get = jest.fn()) {
    const prisma: any = {
      team: {
        findUnique: jest.fn().mockResolvedValue({ id: 't1' }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const values: Record<string, string> = {
      appUrl: 'https://app.example.com',
      publicApiUrl: 'https://api.example.com',
      'oauth.githubTeamsClientId': 'Ov23liExampleClient1',
      'oauth.githubTeamsClientSecret': 'shh',
      ...cfg,
    };
    const config: any = { get: (k: string) => values[k] };
    return { svc: new TeamIntegrationsService(prisma, config, { post, get } as any, {} as any, {} as any), prisma };
  }

  const stateOf = (url: string) => new URL(url).searchParams.get('state')!;

  it('builds the authorize link with a trimmed client id and the API callback', async () => {
    const { svc } = make({ 'oauth.githubTeamsClientId': '  "Ov23liExampleClient1"\n' });
    const url = new URL(await svc.getGitHubConnectUrl('t1'));
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('Ov23liExampleClient1');
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.example.com/api/team-integrations/github/callback');
  });

  it('treats a numeric App ID as not configured, since GitHub answers it with a 404 page', async () => {
    const { svc } = make({ 'oauth.githubTeamsClientId': '123456' });
    expect(svc.getGitHubOAuthConfigured()).toBe(false);
    await expect(svc.getGitHubConnectUrl('t1')).rejects.toThrow(/App ID/);
  });

  it('sends Cancel on the GitHub screen back to the dashboard as cancelled, without a token exchange', async () => {
    const post = jest.fn();
    const { svc } = make({}, post);
    const state = stateOf(await svc.getGitHubConnectUrl('t1'));
    const target = await svc.handleGitHubCallback(undefined as any, state, 'access_denied');
    expect(target).toBe('https://app.example.com/dashboard/team?github_error=cancelled#integrations');
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses a state it did not sign, so a callback cannot name another team', async () => {
    const post = jest.fn();
    const { svc, prisma } = make({}, post);
    const forged = Buffer.from(JSON.stringify({ teamId: 'victim', returnUrl: 'https://evil.example', iat: String(Date.now()) })).toString('base64url');
    const target = await svc.handleGitHubCallback('code', `${forged}.bad`);
    expect(target).toBe('https://app.example.com/dashboard/team?github_error=invalid_state');
    expect(post).not.toHaveBeenCalled();
    expect(prisma.team.update).not.toHaveBeenCalled();
  });

  it('with TEAM_OAUTH_STATE_BINDING=off, stores the token for the signed team and returns to the integrations section', async () => {
    process.env.TEAM_OAUTH_STATE_BINDING = 'off';
    try {
      const post = jest.fn().mockReturnValue(of({ data: { access_token: 'gho_x' } }));
      const get = jest.fn().mockReturnValue(of({ data: { login: 'octo', avatar_url: 'a' } }));
      const { svc, prisma } = make({}, post, get);
      const state = stateOf(await svc.getGitHubConnectUrl('t1'));
      const target = await svc.handleGitHubCallback('code', state);
      expect(target).toBe('https://app.example.com/dashboard/team?github_connected=1#integrations');
      expect(prisma.team.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 't1' } }));
    } finally {
      delete process.env.TEAM_OAUTH_STATE_BINDING;
    }
  });
});

describe('TeamIntegrationsService.listVercelProjects', () => {
  it('answers the site address and never a deploy hook', async () => {
    const hook = 'https://api.vercel.com/v1/integrations/deploy/prj_1/secret';
    const projects = [
      { id: 'a', name: 'a', link: { deployHooks: [{ url: hook }] }, targets: { production: { url: 'a.vercel.app' } } },
      { id: 'b', name: 'b', link: { deployHooks: [{ url: hook }] } },
    ];
    const prisma: any = { team: { findUnique: jest.fn().mockResolvedValue({ id: 't1', vercelOAuthToken: 'v' }) } };
    const http: any = { get: jest.fn().mockReturnValue(of({ data: { projects } })) };
    const list = await new TeamIntegrationsService(prisma, { get: () => undefined } as any, http, {} as any, {} as any).listVercelProjects('t1');
    expect(list.map((p) => p.url)).toEqual(['https://a.vercel.app', null]);
    expect(JSON.stringify(list)).not.toContain('secret');
  });
});
