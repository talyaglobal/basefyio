/**
 * Keycloak's "You are already authenticated as different user 'x' in this session. Please sign
 * out first." page: every Keycloak-rendered platform login (social sign-in, authenticator setup)
 * first passes a silent prompt=none hop that ends a leftover Keycloak browser session, and the
 * hop's code never signs anyone in.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));
jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { createHash } from 'crypto';
import { of, throwError } from 'rxjs';
import { isKeycloakSsoResetState, KeycloakSsoResetService } from './keycloak-sso-reset.service';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { PlatformMfaService } from './platform-mfa.service';
import { encodeOAuthState } from './oauth-redirect';

const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const LOGIN_URL = 'https://auth.example/realms/master/protocol/openid-connect/auth?client_id=basefyio-platform&kc_idp_hint=google';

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

function build(opts: { enabled?: boolean; sessionSub?: string; tokenError?: boolean } = {}) {
  const values: Record<string, unknown> = {
    'keycloak.url': 'http://kc:8080',
    'keycloak.publicUrl': 'https://auth.example',
    publicApiUrl: 'https://api.example',
    appUrl: 'https://app.example',
    keycloakSsoReset: opts.enabled ?? true,
  };
  const config = { get: (k: string) => values[k] };
  const redis = memoryRedis();
  const keycloak = { getPlatformOAuthClientId: () => 'basefyio-platform' };
  const http = {
    post: jest.fn((url: string, _body?: string, _opts?: unknown) => {
      if (url.endsWith('/logout')) return of({ data: {} });
      if (opts.tokenError) return throwError(() => ({ response: { status: 400, data: { error: 'invalid_grant' } } }));
      return of({
        data: {
          access_token: jwt({ sub: opts.sessionSub ?? 'user-a' }),
          refresh_token: jwt({ sub: opts.sessionSub ?? 'user-a', typ: 'Refresh' }),
        },
      });
    }),
  };
  const svc = new KeycloakSsoResetService(config as any, http as any, keycloak as any, redis as any);
  return { svc, redis, http, config, keycloak };
}

async function hop(svc: KeycloakSsoResetService, keepUserId?: string) {
  const url = new URL(await svc.wrap(LOGIN_URL, { keepUserId }));
  return { url, state: url.searchParams.get('state')! };
}

const postedTo = (http: ReturnType<typeof build>['http'], suffix: string) =>
  http.post.mock.calls.filter(([u]) => String(u).endsWith(suffix));

describe('KeycloakSsoResetService', () => {
  it('sends the browser through a silent prompt=none hop with PKCE on the registered callback', async () => {
    const { svc, redis } = build();
    const { url, state } = await hop(svc);
    expect(url.origin + url.pathname).toBe('https://auth.example/realms/master/protocol/openid-connect/auth');
    expect(url.searchParams.get('prompt')).toBe('none');
    expect(url.searchParams.get('client_id')).toBe('basefyio-platform');
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.example/api/auth/oauth/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(isKeycloakSsoResetState(state)).toBe(true);
    const stored = JSON.parse([...redis.store.values()][0]);
    expect(stored.next).toBe(LOGIN_URL);
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(stored.pkceVerifier).digest('base64url'));
  });

  it('ends the browser session the hop found, then continues to the login', async () => {
    const { svc, http, redis } = build();
    const { state } = await hop(svc);
    const stored = JSON.parse([...redis.store.values()][0]);
    await expect(svc.complete(state, 'code-1')).resolves.toBe(LOGIN_URL);
    const [, tokenBody] = postedTo(http, '/token')[0];
    const tokenForm = new URLSearchParams(tokenBody);
    expect(tokenForm.get('code')).toBe('code-1');
    expect(tokenForm.get('code_verifier')).toBe(stored.pkceVerifier);
    const logout = postedTo(http, '/logout');
    expect(logout).toHaveLength(1);
    expect(logout[0][0]).toBe('http://kc:8080/realms/master/protocol/openid-connect/logout');
    expect(new URLSearchParams(logout[0][1]).get('refresh_token')).toBe(jwt({ sub: 'user-a', typ: 'Refresh' }));
  });

  it('with no browser session (login_required) goes straight on, asking Keycloak nothing', async () => {
    const { svc, http } = build();
    const { state } = await hop(svc);
    await expect(svc.complete(state, undefined)).resolves.toBe(LOGIN_URL);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('keeps a session of the user who is setting up their own authenticator', async () => {
    const { svc, http } = build({ sessionSub: 'user-b' });
    const { state } = await hop(svc, 'user-b');
    await expect(svc.complete(state, 'code-1')).resolves.toBe(LOGIN_URL);
    expect(postedTo(http, '/logout')).toHaveLength(0);
  });

  it('ends a session of another user even when one is to be kept', async () => {
    const { svc, http } = build({ sessionSub: 'user-a' });
    const { state } = await hop(svc, 'user-b');
    await svc.complete(state, 'code-1');
    expect(postedTo(http, '/logout')).toHaveLength(1);
  });

  it('still opens the login when the code exchange fails', async () => {
    const { svc, http } = build({ tokenError: true });
    const { state } = await hop(svc);
    await expect(svc.complete(state, 'code-1')).resolves.toBe(LOGIN_URL);
    expect(postedTo(http, '/logout')).toHaveLength(0);
  });

  it('is single use; an unknown or expired hop returns to the sign-in page without touching Keycloak', async () => {
    const { svc, http } = build();
    const { state } = await hop(svc);
    await svc.complete(state, undefined);
    const again = await svc.complete(state, 'code-2');
    expect(again.startsWith('https://app.example/login?error=')).toBe(true);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('opens the login directly when switched off or when Redis fails', async () => {
    expect(await build({ enabled: false }).svc.wrap(LOGIN_URL)).toBe(LOGIN_URL);
    const b = build();
    b.redis.set.mockRejectedValueOnce(new Error('redis down'));
    expect(await b.svc.wrap(LOGIN_URL)).toBe(LOGIN_URL);
  });

  it('recognises only its own states', () => {
    expect(isKeycloakSsoResetState(`kcsso-${'a'.repeat(32)}`)).toBe(true);
    expect(isKeycloakSsoResetState(encodeOAuthState({ redirectTo: '/' }))).toBe(false);
    expect(isKeycloakSsoResetState('a'.repeat(32))).toBe(false);
    expect(isKeycloakSsoResetState(`kcsso-${'a'.repeat(31)}.x`)).toBe(false);
    expect(isKeycloakSsoResetState(undefined)).toBe(false);
  });
});

describe('social sign-in and the OAuth callback', () => {
  function authService() {
    const b = build();
    const values: Record<string, unknown> = {
      'keycloak.url': 'http://kc:8080',
      'keycloak.publicUrl': 'https://auth.example',
      publicApiUrl: 'https://api.example',
      appUrl: 'https://app.example',
    };
    const config = { get: (k: string) => values[k] };
    const auth: AuthService = new (AuthService as any)(
      config, b.http, b.keycloak, {}, {}, {}, b.redis, {}, undefined, undefined, b.svc,
    );
    return { auth, ...b };
  }

  it('Continue with Google opens the hop, which then continues to the Google login with account picker', async () => {
    const { auth, svc } = authService();
    const { url } = await auth.getOAuthRedirectUrl('google', 'https://app.example/login');
    const hopUrl = new URL(url);
    expect(hopUrl.searchParams.get('prompt')).toBe('none');
    const next = new URL(await svc.complete(hopUrl.searchParams.get('state')!, undefined));
    expect(next.searchParams.get('kc_idp_hint')).toBe('google');
    expect(next.searchParams.get('prompt')).toBe('select_account login');
  });

  it('never treats the hop code as a sign-in', async () => {
    const { auth, http } = authService();
    await expect(auth.handleOAuthCallback('code-1', `kcsso-${'b'.repeat(32)}`)).rejects.toBeTruthy();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('the callback routes the hop to its continuation, passing the code only on success', async () => {
    const authSvc = {
      handleOAuthCallback: jest.fn(),
      continueAfterSsoReset: jest.fn(async () => LOGIN_URL),
    };
    const controller = new AuthController(authSvc as any, {} as any, {} as any, {} as any, {} as any);
    const state = `kcsso-${'c'.repeat(32)}`;

    const ok = { redirect: jest.fn() };
    await controller.oauthCallback(ok as any, 'code-1', state, undefined as any, undefined as any);
    expect(ok.redirect).toHaveBeenCalledWith(LOGIN_URL);
    expect(authSvc.continueAfterSsoReset).toHaveBeenLastCalledWith(state, 'code-1');

    const none = { redirect: jest.fn() };
    await controller.oauthCallback(none as any, undefined as any, state, 'login_required', undefined as any);
    expect(none.redirect).toHaveBeenCalledWith(LOGIN_URL);
    expect(authSvc.continueAfterSsoReset).toHaveBeenLastCalledWith(state, undefined);
    expect(authSvc.handleOAuthCallback).not.toHaveBeenCalled();
  });
});

describe('authenticator setup', () => {
  it('opens the setup page through the hop, keeping a session of the same user', async () => {
    const b = build();
    const keycloak = { ...b.keycloak, directGrantValidatesOtp: jest.fn(async () => true), getPlatformUsername: jest.fn() };
    const prisma = { user: { findUnique: jest.fn(async () => ({ email: 'b@example.com' })) }, teamMember: { count: jest.fn(async () => 0) } };
    const mfa = new PlatformMfaService(b.config as any, b.http as any, keycloak as any, prisma as any, {} as any, b.svc);
    jest.spyOn(mfa as any, 'isServiceAccount').mockResolvedValue(false);
    const url = new URL(await mfa.enrollUrlFor('user-b'));
    expect(url.searchParams.get('prompt')).toBe('none');
    const stored = JSON.parse([...b.redis.store.values()][0]);
    expect(stored.keepUserId).toBe('user-b');
    expect(new URL(stored.next).searchParams.get('kc_action')).toBe('CONFIGURE_TOTP');
  });
});
