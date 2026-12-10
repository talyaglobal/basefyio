import { encodeOAuthState } from './oauth-redirect';
/**
 * `basefyio login` gets a session of its own: an offline session from a silent
 * prompt=none round trip, never weaker than the old behaviour (the dashboard
 * session's tokens) when that round trip fails.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import { createHash } from 'crypto';
import { of, throwError } from 'rxjs';
import { AuthService } from './auth.service';

const jwt = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

const DASH_ACCESS = jwt({ sub: 'u1', typ: 'Bearer' });
const DASH_REFRESH = jwt({ sub: 'u1', typ: 'Refresh' });
const OFFLINE_TOKENS = {
  access_token: jwt({ sub: 'u1', typ: 'Bearer', azp: 'basefyio-platform' }),
  refresh_token: jwt({ sub: 'u1', typ: 'Offline' }),
  id_token: 'id',
  expires_in: 1800,
  token_type: 'Bearer',
};

function memoryRedis() {
  const store = new Map<string, string>();
  return {
    store,
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    getdel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
  };
}

function build(opts: { enabled?: boolean; token?: 'ok' | 'error'; tokens?: Record<string, unknown> } = {}) {
  const values: Record<string, unknown> = {
    'keycloak.url': 'http://kc:8080',
    'keycloak.publicUrl': 'https://auth.example',
    'keycloak.adminClientId': 'admin-cli',
    publicApiUrl: 'https://api.example',
    appUrl: 'https://app.example',
    cliOfflineSessions: opts.enabled ?? true,
  };
  const config = { get: (k: string) => values[k] };
  const redis = memoryRedis();
  const keycloak = { getPlatformOAuthClientId: () => 'basefyio-platform' };
  const http = {
    post: jest.fn((url: string, _body?: string, _opts?: unknown) => {
      if (url.endsWith('/logout')) return of({ data: {} });
      if (opts.token === 'error') {
        return throwError(() => ({ response: { status: 400, data: { error: 'invalid_grant' } } }));
      }
      return of({ data: opts.tokens ?? OFFLINE_TOKENS });
    }),
  };
  const prisma = { user: { updateMany: jest.fn(async () => ({ count: 1 })) } };
  const svc: AuthService = new (AuthService as any)(config, http, keycloak, prisma, {}, {}, redis, {});
  return { svc, redis, http };
}

async function startLogin(svc: AuthService, redis: ReturnType<typeof memoryRedis>) {
  redis.store.set('platform_cli_login_state:st1', JSON.stringify({ port: 51234, nonce: 'n1' }));
  return svc.authorizeCliAccess('st1', DASH_ACCESS, DASH_REFRESH);
}

describe('CLI login: an offline session of its own', () => {
  it('offers a silent Keycloak round trip with offline_access and PKCE, keeping the dashboard tokens as fallback', async () => {
    const { svc, redis } = build();
    const r = await startLogin(svc, redis);
    expect(r.port).toBe(51234);
    expect(r.offlineUrl).toBeDefined();

    const url = new URL(r.offlineUrl!);
    expect(url.origin + url.pathname).toBe('https://auth.example/realms/master/protocol/openid-connect/auth');
    expect(url.searchParams.get('prompt')).toBe('none');
    expect(url.searchParams.get('scope')!.split(' ')).toEqual(expect.arrayContaining(['openid', 'offline_access']));
    expect(url.searchParams.get('client_id')).toBe('basefyio-platform');
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.example/api/auth/oauth/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    const attempt = JSON.parse(redis.store.get(`platform_cli_offline_attempt:${url.searchParams.get('state')}`)!);
    expect(attempt).toMatchObject({ exchangeCode: r.exchangeCode, port: 51234, sub: 'u1' });
    expect(createHash('sha256').update(attempt.pkceVerifier).digest('base64url')).toBe(
      url.searchParams.get('code_challenge'),
    );
    // The verifier never leaves the server.
    expect(r.offlineUrl).not.toContain(attempt.pkceVerifier);

    // Until the round trip ends, the one-time code still holds the dashboard session.
    const fallback = await svc.exchangeCliCode(r.exchangeCode, 'n1');
    expect(fallback.refreshToken).toBe(DASH_REFRESH);
  });

  it('switched off (CLI_OFFLINE_SESSIONS=false): behaves exactly as before', async () => {
    const { svc, redis } = build({ enabled: false });
    const r = await startLogin(svc, redis);
    expect(r).toEqual({ exchangeCode: r.exchangeCode, port: 51234 });
    expect([...redis.store.keys()].some((k) => k.startsWith('platform_cli_offline_attempt:'))).toBe(false);
  });

  it('a code from Keycloak becomes the CLI session; the dashboard tokens are never handed out', async () => {
    const { svc, redis, http } = build();
    const r = await startLogin(svc, redis);
    const state = new URL(r.offlineUrl!).searchParams.get('state')!;

    const result = (await svc.handleOAuthCallback('kc-code', state)) as { cliRedirectUrl: string };
    expect(result.cliRedirectUrl).toBe(`http://127.0.0.1:51234/callback?code=${r.exchangeCode}`);

    const sent = new URLSearchParams(http.post.mock.calls[0][1] as string);
    expect(sent.get('grant_type')).toBe('authorization_code');
    expect(sent.get('code')).toBe('kc-code');
    expect(sent.get('client_id')).toBe('basefyio-platform');
    expect(sent.get('code_verifier')).toBeTruthy();

    // The nonce still binds the code to the CLI process that started the login.
    await expect(svc.exchangeCliCode(r.exchangeCode, 'other-nonce')).rejects.toThrow();
    redis.store.clear();
    const again = await startLogin(svc, redis);
    const state2 = new URL(again.offlineUrl!).searchParams.get('state')!;
    await svc.handleOAuthCallback('kc-code', state2);
    const tokens = await svc.exchangeCliCode(again.exchangeCode, 'n1');
    expect(tokens.refreshToken).toBe(OFFLINE_TOKENS.refresh_token);
    expect(tokens.accessToken).toBe(OFFLINE_TOKENS.access_token);
    expect(tokens.expiresIn).toBe(1800);

    // One-time: the attempt and the code are both gone.
    expect(await svc.resolveCliOfflineFallback(state2)).toBeNull();
    await expect(svc.exchangeCliCode(again.exchangeCode, 'n1')).rejects.toThrow();
  });

  it('Keycloak answers login_required (no browser session): the CLI gets the dashboard session as before', async () => {
    const { svc, redis } = build();
    const r = await startLogin(svc, redis);
    const state = new URL(r.offlineUrl!).searchParams.get('state')!;

    expect(await svc.resolveCliOfflineFallback(state)).toBe(`http://127.0.0.1:51234/callback?code=${r.exchangeCode}`);
    expect(await svc.resolveCliOfflineFallback(state)).toBeNull();
    expect((await svc.exchangeCliCode(r.exchangeCode, 'n1')).refreshToken).toBe(DASH_REFRESH);
  });

  it('a failed code exchange falls back to the dashboard session', async () => {
    const { svc, redis } = build({ token: 'error' });
    const r = await startLogin(svc, redis);
    const state = new URL(r.offlineUrl!).searchParams.get('state')!;
    const result = (await svc.handleOAuthCallback('kc-code', state)) as { cliRedirectUrl: string };
    expect(result.cliRedirectUrl).toBe(`http://127.0.0.1:51234/callback?code=${r.exchangeCode}`);
    expect((await svc.exchangeCliCode(r.exchangeCode, 'n1')).refreshToken).toBe(DASH_REFRESH);
  });

  it('no offline token issued (scope or role missing): falls back and never logs the browser session out', async () => {
    const { svc, redis, http } = build({
      tokens: { ...OFFLINE_TOKENS, refresh_token: jwt({ sub: 'u1', typ: 'Refresh' }) },
    });
    const r = await startLogin(svc, redis);
    const state = new URL(r.offlineUrl!).searchParams.get('state')!;
    await svc.handleOAuthCallback('kc-code', state);
    expect((await svc.exchangeCliCode(r.exchangeCode, 'n1')).refreshToken).toBe(DASH_REFRESH);
    expect(http.post.mock.calls.some(([url]) => String(url).endsWith('/logout'))).toBe(false);
  });

  it('a Keycloak browser session of another user is not bound to this login; its offline session is ended', async () => {
    const other = {
      ...OFFLINE_TOKENS,
      access_token: jwt({ sub: 'someone-else' }),
      refresh_token: jwt({ sub: 'someone-else', typ: 'Offline' }),
    };
    const { svc, redis, http } = build({ tokens: other });
    const r = await startLogin(svc, redis);
    const state = new URL(r.offlineUrl!).searchParams.get('state')!;
    await svc.handleOAuthCallback('kc-code', state);
    expect((await svc.exchangeCliCode(r.exchangeCode, 'n1')).refreshToken).toBe(DASH_REFRESH);
    const logout = http.post.mock.calls.find(([url]) => String(url).endsWith('/logout'));
    expect(new URLSearchParams(logout![1] as string).get('refresh_token')).toBe(other.refresh_token);
  });

  it('the one-time code expired during the round trip: the CLI is told, and the new offline session is ended', async () => {
    const { svc, redis, http } = build();
    const r = await startLogin(svc, redis);
    const state = new URL(r.offlineUrl!).searchParams.get('state')!;
    redis.store.delete(`platform_cli_login_exchange:${r.exchangeCode}`);
    const result = (await svc.handleOAuthCallback('kc-code', state)) as { cliRedirectUrl: string };
    expect(result.cliRedirectUrl).toMatch(/^http:\/\/127\.0\.0\.1:51234\/callback\?error=/);
    expect(http.post.mock.calls.some(([url]) => String(url).endsWith('/logout'))).toBe(true);
  });

  it('a web OAuth callback is not taken for a CLI attempt', async () => {
    const { svc, redis } = build();
    await startLogin(svc, redis);
    const webState = encodeOAuthState({ redirectTo: '/projects' });
    const result = (await svc.handleOAuthCallback('kc-code', webState)) as { redirectTo?: string };
    expect(result.redirectTo).toBe('/projects');
  });

  it('trusts nothing in an unsigned web state, but still completes the sign-in', async () => {
    const { svc, redis } = build();
    await startLogin(svc, redis);
    const forged = Buffer.from(JSON.stringify({ redirectTo: '@evil.example', mfaEnroll: true })).toString('base64url');
    const result = (await svc.handleOAuthCallback('kc-code', forged)) as { redirectTo?: string; accessToken?: string };
    expect(result.redirectTo).toBeUndefined();
    expect(result.accessToken).toBeDefined();
  });

  it('a /cli-authorize state sent through the OAuth callback tells the loopback, with no token request', async () => {
    const { svc, redis, http } = build();
    redis.store.set('platform_cli_login_state:st9', JSON.stringify({ port: 51235, nonce: 'n9' }));
    const result = (await svc.handleOAuthCallback('kc-code', 'st9')) as { cliRedirectUrl: string };
    expect(result.cliRedirectUrl).toBe(`http://127.0.0.1:51235/callback?error=${encodeURIComponent('Authentication failed')}`);
    // The old branch posted code_verifier=undefined to Keycloak; nothing is sent now.
    expect(http.post).not.toHaveBeenCalled();
    // One-time: the state is gone.
    expect(redis.store.has('platform_cli_login_state:st9')).toBe(false);
  });
});
