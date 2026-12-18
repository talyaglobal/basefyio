import { ForbiddenException } from '@nestjs/common';
import { of } from 'rxjs';
import { TeamIntegrationsService } from './team-integrations.service';

/**
 * SEC-1218-36: a GitHub or Vercel team connection is completed only by the dashboard user who
 * started it. The provider's callback is unauthenticated, so it checks the state and hands the
 * code to the dashboard; the dashboard posts it with the user's session, and the server checks
 * that the state names that user, that the user may still manage the team's integrations, and
 * that the link has not been used before.
 */
function make(opts: { redisSet?: jest.Mock } = {}) {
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
    'oauth.githubTeamsClientSecret': 'gh-secret',
    'oauth.vercelClientId': 'oac_vercel',
    'oauth.vercelClientSecret': 'vc-secret',
  };
  const config: any = { get: (k: string) => values[k] };
  const post = jest.fn((url: string) =>
    of({ data: url.includes('github') ? { access_token: 'gho_new' } : { access_token: 'vc_new', team_id: null } }),
  );
  const get = jest.fn(() => of({ data: { login: 'octo', avatar_url: 'a', user: { username: 'octo' } } }));
  const used = new Set<string>();
  const redisSet =
    opts.redisSet ??
    jest.fn(async (key: string) => {
      if (used.has(key)) return null;
      used.add(key);
      return 'OK';
    });
  const redis: any = { getDurableClient: () => ({ set: redisSet }) };
  const svc = new TeamIntegrationsService(prisma, config, { post, get } as any, {} as any, {} as any, redis);
  return { svc, prisma, post, redisSet };
}

const stateOf = (url: string) => new URL(url).searchParams.get('state')!;
const allow = jest.fn(async () => undefined);
const deny = jest.fn(async () => {
  throw new ForbiddenException('no');
});

describe('team GitHub / Vercel OAuth is bound to the user who started it (SEC-1218-36)', () => {
  afterEach(() => {
    delete process.env.TEAM_OAUTH_STATE_BINDING;
  });

  it('the GitHub callback exchanges nothing and hands the code to the dashboard in a fragment', async () => {
    const { svc, prisma, post } = make();
    const state = stateOf(await svc.getGitHubConnectUrl('t1', 'alice'));
    const target = await svc.handleGitHubCallback('the-code', state);
    const url = new URL(target);
    expect(url.origin + url.pathname).toBe('https://app.example.com/dashboard/team/connect');
    expect(url.search).toBe('');
    const frag = new URLSearchParams(url.hash.slice(1));
    expect(frag.get('provider')).toBe('github');
    expect(frag.get('code')).toBe('the-code');
    expect(frag.get('state')).toBe(state);
    expect(post).not.toHaveBeenCalled();
    expect(prisma.team.update).not.toHaveBeenCalled();
  });

  it('the Vercel callback does the same', async () => {
    const { svc, post } = make();
    const state = decodeURIComponent(new URL(await svc.getVercelConnectUrl('t1', 'alice')).searchParams.get('state')!);
    const target = await svc.handleVercelCallback('vc-code', state);
    expect(target.startsWith('https://app.example.com/dashboard/team/connect#')).toBe(true);
    expect(new URLSearchParams(new URL(target).hash.slice(1)).get('provider')).toBe('vercel');
    expect(post).not.toHaveBeenCalled();
  });

  it('the user who started the connection completes it, once', async () => {
    const { svc, prisma } = make();
    const state = stateOf(await svc.getGitHubConnectUrl('t1', 'alice'));
    await expect(svc.completeOAuth('github', 'the-code', state, 'alice', allow)).resolves.toEqual({
      provider: 'github',
      connected: true,
    });
    expect(prisma.team.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 't1' }, data: expect.objectContaining({ githubOAuthToken: 'gho_new' }) }),
    );
    // The same link a second time is refused.
    await expect(svc.completeOAuth('github', 'the-code', state, 'alice', allow)).resolves.toMatchObject({
      connected: false,
      error: 'invalid_state',
    });
    expect(prisma.team.update).toHaveBeenCalledTimes(1);
  });

  it('another signed-in user cannot complete a connection someone else started', async () => {
    const { svc, prisma, post } = make();
    const state = stateOf(await svc.getGitHubConnectUrl('t1', 'alice'));
    await expect(svc.completeOAuth('github', 'their-code', state, 'mallory', allow)).resolves.toEqual({
      provider: 'github',
      connected: false,
      error: 'wrong_user',
    });
    expect(post).not.toHaveBeenCalled();
    expect(prisma.team.update).not.toHaveBeenCalled();
  });

  it('a user who lost the permission meanwhile is refused', async () => {
    const { svc, prisma } = make();
    const state = stateOf(await svc.getGitHubConnectUrl('t1', 'alice'));
    await expect(svc.completeOAuth('github', 'c', state, 'alice', deny)).resolves.toMatchObject({ error: 'forbidden' });
    expect(prisma.team.update).not.toHaveBeenCalled();
  });

  it('refuses a state without a user, a state for the other provider and a forged state', async () => {
    const { svc, prisma } = make();
    const noUser = stateOf(await svc.getGitHubConnectUrl('t1'));
    await expect(svc.completeOAuth('github', 'c', noUser, '', allow)).resolves.toMatchObject({ error: 'invalid_state' });

    const ghState = stateOf(await svc.getGitHubConnectUrl('t1', 'alice'));
    await expect(svc.completeOAuth('vercel', 'c', ghState, 'alice', allow)).resolves.toMatchObject({ error: 'invalid_state' });

    const forged = Buffer.from(JSON.stringify({ p: 'github', teamId: 't1', uid: 'alice', nonce: 'n', iat: String(Date.now()) })).toString('base64url');
    await expect(svc.completeOAuth('github', 'c', `${forged}.bad`, 'alice', allow)).resolves.toMatchObject({ error: 'invalid_state' });
    expect(prisma.team.update).not.toHaveBeenCalled();
  });

  it('completes a Vercel connection for the user who started it', async () => {
    const { svc, prisma } = make();
    const state = decodeURIComponent(new URL(await svc.getVercelConnectUrl('t1', 'alice')).searchParams.get('state')!);
    await expect(svc.completeOAuth('vercel', 'vc-code', state, 'alice', allow)).resolves.toEqual({
      provider: 'vercel',
      connected: true,
    });
    expect(prisma.team.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ vercelOAuthToken: 'vc_new' }) }),
    );
  });

  it('keeps working when Redis does not answer (the user binding still holds)', async () => {
    const { svc } = make({ redisSet: jest.fn(async () => { throw new Error('down'); }) });
    const state = stateOf(await svc.getGitHubConnectUrl('t1', 'alice'));
    await expect(svc.completeOAuth('github', 'c', state, 'alice', allow)).resolves.toMatchObject({ connected: true });
    await expect(svc.completeOAuth('github', 'c', state, 'mallory', allow)).resolves.toMatchObject({ error: 'wrong_user' });
  });

  it('TEAM_OAUTH_STATE_BINDING=off restores the callback that stores the token itself', async () => {
    process.env.TEAM_OAUTH_STATE_BINDING = 'off';
    const { svc, prisma } = make();
    const state = stateOf(await svc.getGitHubConnectUrl('t1', 'alice'));
    const target = await svc.handleGitHubCallback('code', state);
    expect(target).toBe('https://app.example.com/dashboard/team?github_connected=1#integrations');
    expect(prisma.team.update).toHaveBeenCalledTimes(1);
  });
});

describe('Buildfyio team OAuth is bound the same way (SEC-1218-36)', () => {
  const APP = 'https://app.example.com';
  let prevKey: string | undefined;
  beforeAll(() => {
    prevKey = process.env.DB_CRED_ENC_KEY;
    process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
  });
  afterAll(() => {
    if (prevKey === undefined) delete process.env.DB_CRED_ENC_KEY;
    else process.env.DB_CRED_ENC_KEY = prevKey;
  });

  function makeBuildfyio() {
    const row: Record<string, any> = { id: 't1', buildfyioToken: null, buildfyioAuthMethod: null };
    const prisma: any = {
      team: {
        findUnique: jest.fn(async () => ({ ...row })),
        update: jest.fn(async ({ data }: any) => Object.assign(row, data)),
      },
    };
    const values: Record<string, string> = { appUrl: APP, publicApiUrl: 'https://api.example.com' };
    const config: any = { get: (k: string) => values[k] };
    const tokens: any = {
      oauthConfigured: true,
      authorizeUrl: (state: string) => `https://bf.example.com/authorize?state=${encodeURIComponent(state)}`,
      exchangeCode: jest.fn(async () => ({ accessToken: 'bfy_access', refreshToken: 'rt_1', expiresIn: 3600 })),
      sealTokenSet: () => ({ buildfyioToken: 'sealed', buildfyioAuthMethod: 'oauth' }),
      withTeamLock: jest.fn(async (_t: string, fn: any) => fn(prisma)),
      revoke: jest.fn(async () => undefined),
    };
    const buildfyio: any = { validateToken: jest.fn(async () => ({ email: 'dev@example.com', orgs: [] })) };
    const used = new Set<string>();
    const redis: any = {
      getDurableClient: () => ({
        set: jest.fn(async (key: string) => (used.has(key) ? null : (used.add(key), 'OK'))),
      }),
    };
    const svc = new TeamIntegrationsService(prisma, config, {} as any, buildfyio, tokens, redis);
    return { svc, tokens, row };
  }

  it('the callback hands the code to the dashboard; only the starting user completes it, once', async () => {
    const { svc, tokens, row } = makeBuildfyio();
    const state = new URL(await svc.getBuildfyioConnectUrl('t1', 'alice')).searchParams.get('state')!;

    const target = await svc.handleBuildfyioCallback('bf-code', state, undefined, allow);
    expect(target.startsWith(`${APP}/dashboard/team/connect#`)).toBe(true);
    expect(tokens.exchangeCode).not.toHaveBeenCalled();

    await expect(svc.completeOAuth('buildfyio', 'bf-code', state, 'mallory', allow)).resolves.toMatchObject({
      error: 'wrong_user',
    });
    expect(tokens.exchangeCode).not.toHaveBeenCalled();

    await expect(svc.completeOAuth('buildfyio', 'bf-code', state, 'alice', allow)).resolves.toEqual({
      provider: 'buildfyio',
      connected: true,
    });
    expect(tokens.exchangeCode).toHaveBeenCalledTimes(1);
    expect(row.buildfyioAuthMethod).toBe('oauth');

    await expect(svc.completeOAuth('buildfyio', 'bf-code', state, 'alice', allow)).resolves.toMatchObject({
      error: 'invalid_state',
    });
    expect(tokens.exchangeCode).toHaveBeenCalledTimes(1);
  });

  it('re-checks the permission of the starting user', async () => {
    const { svc, tokens } = makeBuildfyio();
    const state = new URL(await svc.getBuildfyioConnectUrl('t1', 'alice')).searchParams.get('state')!;
    await expect(svc.completeOAuth('buildfyio', 'bf-code', state, 'alice', deny)).resolves.toMatchObject({
      error: 'forbidden',
    });
    expect(tokens.exchangeCode).not.toHaveBeenCalled();
  });
});
