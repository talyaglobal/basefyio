// Set a 32-byte key before importing (field-crypto reads the env lazily and caches it).
process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { createHash } from 'crypto';
import { of, throwError } from 'rxjs';
import { TeamIntegrationsService } from './team-integrations.service';
import { TeamIntegrationsController } from './team-integrations.controller';
import { BuildfyioTeamTokenService } from '../integrations/buildfyio-team-token.service';
import { decryptField, encryptField, isEncrypted } from '../../common/crypto/field-crypto';

const ORGS = [{ id: 'org_1', slug: 'acme', name: 'Acme', role: 'owner' }];
const APP = 'https://app.basefyio.test';
const API = 'https://api.basefyio.test';
const REDIRECT_URI = `${API}/api/team-integrations/buildfyio/callback`;

function makeService(opts: { team?: Record<string, any>; clientId?: string; post?: jest.Mock } = {}) {
  const row: Record<string, any> = {
    id: 't1',
    buildfyioToken: null,
    buildfyioUser: null,
    buildfyioRefreshToken: null,
    buildfyioTokenExpiresAt: null,
    buildfyioAuthMethod: null,
    ...opts.team,
  };
  const prisma: any = {
    team: {
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(async ({ data }: any) => Object.assign(row, data)),
    },
    $executeRaw: jest.fn(async () => 0),
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  const values: Record<string, string | undefined> = {
    appUrl: APP,
    publicApiUrl: API,
    'buildfyio.oauthClientId': opts.clientId ?? 'bfy_client',
  };
  const config: any = { get: (k: string) => values[k] };
  const post =
    opts.post ??
    jest.fn((url: string) =>
      url.endsWith('/mcp/token')
        ? of({ data: { access_token: 'bfy_access', token_type: 'Bearer', expires_in: 3600, refresh_token: 'rt_1' } })
        : of({ data: {} }),
    );
  const http: any = { post };
  const buildfyio: any = {
    validateToken: jest.fn(async () => ({ email: 'dev@example.com', orgs: ORGS })),
    fetchProjects: jest.fn(async () => []),
  };
  const tokens = new BuildfyioTeamTokenService(prisma, config, http);
  const svc = new TeamIntegrationsService(prisma, config, http, buildfyio, tokens);
  return { svc, prisma, row, post, buildfyio };
}

const allow = jest.fn(async () => undefined);

async function connectUrl(svc: TeamIntegrationsService) {
  return new URL(await svc.getBuildfyioConnectUrl('t1', 'u1'));
}

describe('Buildfyio OAuth: connect-url', () => {
  it('is a Buildfyio authorize URL with an S256 challenge and no verifier', async () => {
    const { svc } = makeService();
    const url = await connectUrl(svc);
    expect(`${url.origin}${url.pathname}`).toBe('https://api.buildfyio.com/v1/mcp/authorize');
    const q = Object.fromEntries(url.searchParams);
    expect(q).toMatchObject({
      response_type: 'code',
      client_id: 'bfy_client',
      redirect_uri: REDIRECT_URI,
      scope: 'read env:read env:write',
      code_challenge_method: 'S256',
    });
    expect(q.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.state).toBeTruthy();
    expect(url.searchParams.has('code_verifier')).toBe(false);
    // The state is sealed: no team id, user id or verifier readable in it.
    const stateText = Buffer.from(q.state, 'base64url').toString('utf8');
    expect(isEncrypted(stateText)).toBe(true);
    // Quoted, as the ids would stand in readable JSON: a bare 't1' can turn up by chance in the ciphertext.
    expect(stateText).not.toContain('"t1"');
    expect(stateText).not.toContain('"u1"');
    expect(url.toString()).not.toContain('verifier');
  });

  it('answers 400 cleanly when BUILDFYIO_OAUTH_CLIENT_ID is not set', async () => {
    const { svc } = makeService({ clientId: '' });
    await expect(svc.getBuildfyioConnectUrl('t1', 'u1')).rejects.toBeInstanceOf(BadRequestException);
    expect((await svc.getBuildfyioStatus('t1')).oauthConfigured).toBe(false);
  });
});

describe('Buildfyio OAuth: callback', () => {
  // The callback that exchanges the code itself is the TEAM_OAUTH_STATE_BINDING=off path; by
  // default the dashboard completes it through completeOAuth (team-integrations.oauth-binding.spec),
  // which runs the same checks and exchange.
  beforeEach(() => {
    process.env.TEAM_OAUTH_STATE_BINDING = 'off';
  });
  afterEach(() => {
    delete process.env.TEAM_OAUTH_STATE_BINDING;
  });

  it('exchanges the code with the PKCE verifier and stores both tokens encrypted', async () => {
    const { svc, row, post, buildfyio } = makeService();
    const url = await connectUrl(svc);
    const challenge = url.searchParams.get('code_challenge')!;

    const target = await svc.handleBuildfyioCallback('code_1', url.searchParams.get('state')!, undefined, allow);

    expect(target).toBe(`${APP}/dashboard/team?buildfyio_connected=1#integrations`);
    expect(allow).toHaveBeenCalledWith('t1', 'u1');
    const [tokenUrl, body] = post.mock.calls[0] as any[];
    expect(tokenUrl).toBe('https://api.buildfyio.com/v1/mcp/token');
    const form = Object.fromEntries(new URLSearchParams(body));
    expect(form).toMatchObject({
      grant_type: 'authorization_code',
      code: 'code_1',
      redirect_uri: REDIRECT_URI,
      client_id: 'bfy_client',
    });
    expect(createHash('sha256').update(form.code_verifier).digest('base64url')).toBe(challenge);
    expect(buildfyio.validateToken).toHaveBeenCalledWith('bfy_access');

    expect(isEncrypted(row.buildfyioToken)).toBe(true);
    expect(isEncrypted(row.buildfyioRefreshToken)).toBe(true);
    expect(decryptField(row.buildfyioToken)).toBe('bfy_access');
    expect(decryptField(row.buildfyioRefreshToken)).toBe('rt_1');
    expect(row.buildfyioAuthMethod).toBe('oauth');
    expect(row.buildfyioUser).toBe('dev@example.com');
    expect(row.buildfyioTokenExpiresAt.getTime()).toBeGreaterThan(Date.now() + 3500_000);
    expect(target).not.toContain('bfy_access');

    const status = await svc.getBuildfyioStatus('t1');
    expect(status).toEqual({ connected: true, method: 'oauth', user: 'dev@example.com', oauthConfigured: true });
    expect(JSON.stringify(status)).not.toMatch(/bfy_access|rt_1|enc:v1:/);
  });

  it('rejects a missing, garbled or tampered state without a token exchange', async () => {
    const { svc, post, row } = makeService();
    const good = (await connectUrl(svc)).searchParams.get('state')!;
    const sealed = Buffer.from(good, 'base64url').toString('utf8');
    const tampered = Buffer.from(sealed.slice(0, -4) + (sealed.endsWith('AAAA') ? 'BBBB' : 'AAAA')).toString('base64url');
    // A state of the GitHub kind (HMAC-signed JSON) is not a Buildfyio state.
    const foreign = Buffer.from(JSON.stringify({ teamId: 't1' })).toString('base64url') + '.sig';

    for (const state of [undefined, '', 'garbage', tampered, foreign]) {
      const target = await svc.handleBuildfyioCallback('code_1', state, undefined, allow);
      expect(target).toBe(`${APP}/dashboard/team?buildfyio_error=invalid_state#integrations`);
    }
    expect(post).not.toHaveBeenCalled();
    expect(row.buildfyioToken).toBeNull();
  });

  it('rejects an expired state', async () => {
    const { svc, post } = makeService();
    const state = (await connectUrl(svc)).searchParams.get('state')!;
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(now + 16 * 60_000);
    try {
      const target = await svc.handleBuildfyioCallback('code_1', state, undefined, allow);
      expect(target).toContain('buildfyio_error=invalid_state');
    } finally {
      spy.mockRestore();
    }
    expect(post).not.toHaveBeenCalled();
  });

  it('rejects a sealed state that is not a Buildfyio connect state', async () => {
    const { svc, post } = makeService();
    const forged = Buffer.from(
      encryptField(JSON.stringify({ kind: 'other', teamId: 't1', userId: 'u1', verifier: 'v', returnUrl: APP, iat: Date.now() })) as string,
    ).toString('base64url');
    const target = await svc.handleBuildfyioCallback('code_1', forged, undefined, allow);
    expect(target).toContain('buildfyio_error=invalid_state');
    expect(post).not.toHaveBeenCalled();
  });

  it('a user who lost canManageIntegrations meanwhile cannot finish the flow', async () => {
    const { svc, post, row } = makeService();
    const state = (await connectUrl(svc)).searchParams.get('state')!;
    const deny = jest.fn(async () => {
      throw new ForbiddenException('Missing permission');
    });
    const target = await svc.handleBuildfyioCallback('code_1', state, undefined, deny);
    expect(target).toContain('buildfyio_error=forbidden');
    expect(post).not.toHaveBeenCalled();
    expect(row.buildfyioToken).toBeNull();
  });

  it('Cancel on the Buildfyio screen comes back as cancelled', async () => {
    const { svc, post } = makeService();
    const state = (await connectUrl(svc)).searchParams.get('state')!;
    const target = await svc.handleBuildfyioCallback(undefined, state, 'access_denied', allow);
    expect(target).toContain('buildfyio_error=cancelled');
    expect(post).not.toHaveBeenCalled();
  });

  it('a refused code exchange reports oauth_failed and stores nothing', async () => {
    const post = jest.fn(() =>
      throwError(() => Object.assign(new Error('400'), { response: { status: 400, data: { error: 'invalid_grant' } } })),
    );
    const { svc, row } = makeService({ post });
    const state = (await connectUrl(svc)).searchParams.get('state')!;
    const target = await svc.handleBuildfyioCallback('code_1', state, undefined, allow);
    expect(target).toContain('buildfyio_error=oauth_failed');
    expect(row.buildfyioToken).toBeNull();
  });

  it('replacing an earlier OAuth connection revokes its grant', async () => {
    const { svc, post } = makeService({
      team: {
        buildfyioToken: encryptField('bfy_prev') as string,
        buildfyioRefreshToken: encryptField('rt_prev') as string,
        buildfyioAuthMethod: 'oauth',
      },
    });
    const state = (await connectUrl(svc)).searchParams.get('state')!;
    await svc.handleBuildfyioCallback('code_1', state, undefined, allow);
    const revoke = post.mock.calls.find((c: any[]) => String(c[0]).endsWith('/mcp/revoke')) as any[];
    expect(Object.fromEntries(new URLSearchParams(revoke[1])).token).toBe('rt_prev');
  });
});

describe('Buildfyio OAuth: status and disconnect', () => {
  it('a grant Buildfyio ended reads reconnect_required', async () => {
    const { svc } = makeService({ team: { buildfyioAuthMethod: 'oauth', buildfyioUser: 'dev@example.com' } });
    expect(await svc.getBuildfyioStatus('t1')).toEqual({
      connected: false,
      reason: 'reconnect_required',
      method: 'oauth',
      user: 'dev@example.com',
      oauthConfigured: true,
    });
  });

  it('disconnect revokes the OAuth grant and clears every column', async () => {
    const { svc, post, row } = makeService({
      team: {
        buildfyioToken: encryptField('bfy_access') as string,
        buildfyioRefreshToken: encryptField('rt_1') as string,
        buildfyioTokenExpiresAt: new Date(Date.now() + 3600_000),
        buildfyioAuthMethod: 'oauth',
        buildfyioUser: 'dev@example.com',
      },
    });
    await svc.disconnectBuildfyio('t1');
    const [url, body] = post.mock.calls[0] as any[];
    expect(url).toBe('https://api.buildfyio.com/v1/mcp/revoke');
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({ token: 'rt_1', client_id: 'bfy_client' });
    expect(row).toMatchObject({
      buildfyioToken: null,
      buildfyioRefreshToken: null,
      buildfyioTokenExpiresAt: null,
      buildfyioAuthMethod: null,
      buildfyioUser: null,
    });
  });

  it('disconnect succeeds when Buildfyio revoke fails', async () => {
    const post = jest.fn(() => throwError(() => new Error('ECONNREFUSED')));
    const { svc, row } = makeService({
      post,
      team: {
        buildfyioToken: encryptField('bfy_access') as string,
        buildfyioRefreshToken: encryptField('rt_1') as string,
        buildfyioAuthMethod: 'oauth',
      },
    });
    await expect(svc.disconnectBuildfyio('t1')).resolves.toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
    expect(row.buildfyioToken).toBeNull();
    expect(row.buildfyioRefreshToken).toBeNull();
  });

  it('a pasted token is not revoked on disconnect (it is the user\'s own token)', async () => {
    const { svc, post } = makeService({
      team: { buildfyioToken: encryptField('bfy_pasted') as string, buildfyioAuthMethod: 'token' },
    });
    await svc.disconnectBuildfyio('t1');
    expect(post).not.toHaveBeenCalled();
  });
});

describe('Buildfyio OAuth: controller guards', () => {
  function build(manager: boolean) {
    const service = {
      getBuildfyioConnectUrl: jest.fn(async () => 'https://api.buildfyio.com/v1/mcp/authorize?x=1'),
      handleBuildfyioCallback: jest.fn(async (_c: any, _s: any, _e: any, authorize: any) => {
        await authorize('t1', 'u1').catch(() => undefined);
        return `${APP}/dashboard/team?buildfyio_connected=1#integrations`;
      }),
    };
    const teams = {
      assertMember: jest.fn(async () => undefined),
      assertPermission: jest.fn(async () => {
        if (!manager) throw new ForbiddenException('Missing permission');
      }),
    };
    return { ctrl: new TeamIntegrationsController(service as any, teams as any), service, teams };
  }
  const user = { sub: 'u1' } as any;

  it('a member without canManageIntegrations cannot start the flow', async () => {
    const { ctrl, service, teams } = build(false);
    await expect(ctrl.getBuildfyioConnectUrl('t1', user)).rejects.toBeInstanceOf(ForbiddenException);
    expect(teams.assertPermission).toHaveBeenCalledWith('t1', 'u1', 'canManageIntegrations');
    expect(service.getBuildfyioConnectUrl).not.toHaveBeenCalled();
  });

  it('a manager gets { url } bound to their user id', async () => {
    const { ctrl, service } = build(true);
    await expect(ctrl.getBuildfyioConnectUrl('t1', user)).resolves.toEqual({
      url: 'https://api.buildfyio.com/v1/mcp/authorize?x=1',
    });
    expect(service.getBuildfyioConnectUrl).toHaveBeenCalledWith('t1', 'u1');
  });

  it('the callback re-checks the permission of the user in the state and redirects', async () => {
    const { ctrl, teams } = build(true);
    const res: any = { redirect: jest.fn() };
    await ctrl.buildfyioCallback('code_1', 'state', undefined, res);
    expect(teams.assertPermission).toHaveBeenCalledWith('t1', 'u1', 'canManageIntegrations');
    expect(res.redirect).toHaveBeenCalledWith(`${APP}/dashboard/team?buildfyio_connected=1#integrations`);
  });
});
