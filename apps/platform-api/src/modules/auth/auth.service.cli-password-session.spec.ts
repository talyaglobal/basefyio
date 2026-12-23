/**
 * CLI login after a dashboard password sign-in: no Keycloak browser session,
 * so the silent round trip answers login_required. /cli-authorize then offers
 * an optional password confirmation for a separate (offline) CLI session;
 * skipping it, or any failure, keeps the shared dashboard session as before.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import { of, throwError } from 'rxjs';
import { AuthService } from './auth.service';

const jwt = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

const DASH_ACCESS = jwt({ sub: 'u1', typ: 'Bearer' });
const DASH_REFRESH = jwt({ sub: 'u1', typ: 'Refresh' });
const OFFLINE = {
  access_token: jwt({ sub: 'u1', azp: 'admin-cli' }),
  refresh_token: jwt({ sub: 'u1', typ: 'Offline', azp: 'admin-cli' }),
  expires_in: 1800,
  token_type: 'Bearer',
};
const PASSWORD = 'correct horse battery staple';

type Grant = 'offline' | 'online' | 'wrong' | 'not-set-up' | 'other-user';

function memoryRedis() {
  const store = new Map<string, string>();
  const hits = new Map<string, number>();
  return {
    store,
    set: jest.fn(async (k: string, v: string, _ttl?: number) => void store.set(k, v)),
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    del: jest.fn(async (k: string) => void store.delete(k)),
    getdel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
    getClient: () => ({
      eval: jest.fn(async (_script: string, _n: number, key: string) => {
        hits.set(key, (hits.get(key) ?? 0) + 1);
        return hits.get(key);
      }),
    }),
  };
}

function build(
  opts: {
    grant?: Grant;
    hasOtp?: boolean;
    hasPassword?: boolean;
    consecutiveFailed?: number;
    locked?: boolean;
    passwordConfirm?: boolean;
  } = {},
) {
  const values: Record<string, unknown> = {
    'keycloak.url': 'http://kc:8080',
    'keycloak.publicUrl': 'https://auth.example',
    'keycloak.adminClientId': 'admin-cli',
    publicApiUrl: 'https://api.example',
    appUrl: 'https://app.example',
    cliOfflineSessions: true,
    cliOfflinePasswordConfirm: opts.passwordConfirm ?? true,
  };
  const config = { get: (k: string) => values[k] };
  const redis = memoryRedis();
  const keycloak = {
    getPlatformOAuthClientId: () => 'basefyio-platform',
    getPlatformUserSignInMethodsById: jest.fn(async () => ({ hasPasswordAuth: opts.hasPassword ?? true })),
  };
  const prisma = {
    user: {
      findUnique: jest.fn(async () => ({ id: 'u1', email: 'A@B.c', mfaEnrolledAt: opts.hasOtp ? new Date() : null })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    loginSecurityState: {
      findUnique: jest.fn(async () => ({
        failedAttempts: 0,
        consecutiveFailed: opts.consecutiveFailed ?? 0,
        lockedUntil: opts.locked ? new Date(Date.now() + 60_000) : null,
      })),
      update: jest.fn(async () => ({})),
      upsert: jest.fn(async () => ({ failedAttempts: 1, consecutiveFailed: 1 })),
    },
  };
  const mfa = {
    resolveLoginMfa: jest.fn(async (u: { mfaEnrolledAt: Date | null }) => ({
      hasOtp: !!u.mfaEnrolledAt,
      required: false,
      requiredBy: [],
    })),
  };
  const grant = opts.grant ?? 'offline';
  const http = {
    post: jest.fn((url: string, _body?: string, _opts?: unknown) => {
      if (url.endsWith('/logout')) return of({ data: {} });
      if (grant === 'wrong') {
        return throwError(() => ({
          response: { status: 401, data: { error: 'invalid_grant', error_description: 'Invalid user credentials' } },
        }));
      }
      if (grant === 'not-set-up') {
        return throwError(() => ({
          response: { status: 400, data: { error: 'invalid_grant', error_description: 'Account is not fully set up' } },
        }));
      }
      if (grant === 'online') return of({ data: { ...OFFLINE, refresh_token: jwt({ sub: 'u1', typ: 'Refresh' }) } });
      if (grant === 'other-user') {
        return of({ data: { ...OFFLINE, access_token: jwt({ sub: 'u2' }), refresh_token: jwt({ sub: 'u2', typ: 'Offline' }) } });
      }
      return of({ data: OFFLINE });
    }),
  };
  const svc: AuthService = new (AuthService as any)(config, http, keycloak, prisma, {}, {}, redis, {}, mfa);
  return { svc, redis, http, prisma, mfa };
}

/** Allow on /cli-authorize, then Keycloak answers login_required. Returns the confirmation id. */
async function reachPasswordStep(svc: AuthService, redis: ReturnType<typeof memoryRedis>) {
  redis.store.set('platform_cli_login_state:st1', JSON.stringify({ port: 51234, nonce: 'n1' }));
  const r = await svc.authorizeCliAccess('st1', DASH_ACCESS, DASH_REFRESH);
  const state = new URL(r.offlineUrl!).searchParams.get('state')!;
  const next = await svc.resolveCliOfflineFallback(state, 'login_required');
  return { exchangeCode: r.exchangeCode, next: next! };
}

const loopback = (code: string) => `http://127.0.0.1:51234/callback?code=${code}`;
const tokenCalls = (http: { post: jest.Mock }) =>
  http.post.mock.calls.filter(([url]) => String(url).endsWith('/token'));

describe('CLI login: optional password confirmation for a separate session', () => {
  it('login_required sends the browser to the confirmation page and keeps the shared code alive for it', async () => {
    const { svc, redis } = build();
    const { next, exchangeCode } = await reachPasswordStep(svc, redis);
    const url = new URL(next);
    expect(url.origin + url.pathname).toBe('https://app.example/cli-authorize');
    const id = url.searchParams.get('cli_password')!;
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    // The exchange code now lives for the password step (5 minutes), not 60 s.
    const ttls = redis.set.mock.calls.filter(([k]) => k === `platform_cli_login_exchange:${exchangeCode}`).map((c) => c[2]);
    expect(ttls).toContain(300);
    expect(await svc.getCliPasswordConfirm(id, 'u1')).toEqual({ eligible: true });
  });

  it('other Keycloak errors, or the switch off, go straight to the CLI with the shared session', async () => {
    for (const [error, on] of [['consent_required', true], ['login_required', false]] as const) {
      const { svc, redis } = build({ passwordConfirm: on });
      redis.store.set('platform_cli_login_state:st1', JSON.stringify({ port: 51234, nonce: 'n1' }));
      const r = await svc.authorizeCliAccess('st1', DASH_ACCESS, DASH_REFRESH);
      const state = new URL(r.offlineUrl!).searchParams.get('state')!;
      expect(await svc.resolveCliOfflineFallback(state, error)).toBe(loopback(r.exchangeCode));
    }
  });

  it('the right password gives the CLI an offline session of its own via admin-cli', async () => {
    const { svc, redis, http } = build();
    const { next, exchangeCode } = await reachPasswordStep(svc, redis);
    const id = new URL(next).searchParams.get('cli_password')!;

    const r = await svc.confirmCliPassword(id, 'u1', PASSWORD);
    expect(r).toEqual({ redirectUrl: loopback(exchangeCode), session: 'offline' });

    const sent = new URLSearchParams(tokenCalls(http)[0][1] as string);
    expect(sent.get('grant_type')).toBe('password');
    expect(sent.get('client_id')).toBe('admin-cli');
    expect(sent.get('username')).toBe('a@b.c');
    expect(sent.get('scope')!.split(' ')).toEqual(expect.arrayContaining(['openid', 'offline_access']));

    const tokens = await svc.exchangeCliCode(exchangeCode, 'n1');
    expect(tokens.refreshToken).toBe(OFFLINE.refresh_token);
    // One use: the confirmation is gone.
    await expect(svc.confirmCliPassword(id, 'u1', PASSWORD)).rejects.toThrow('not found');
  });

  it('is bound to the user who started the login', async () => {
    const { svc, redis, http } = build();
    const { next } = await reachPasswordStep(svc, redis);
    const id = new URL(next).searchParams.get('cli_password')!;
    await expect(svc.getCliPasswordConfirm(id, 'u2')).rejects.toThrow('not found');
    await expect(svc.confirmCliPassword(id, 'u2', PASSWORD)).rejects.toThrow('not found');
    await expect(svc.skipCliPasswordConfirm(id, 'u2')).rejects.toThrow('not found');
    await expect(svc.confirmCliPassword('nope', 'u1', PASSWORD)).rejects.toThrow('not found');
    expect(tokenCalls(http)).toHaveLength(0);
  });

  it('skip keeps the shared session, exactly as before', async () => {
    const { svc, redis } = build();
    const { next, exchangeCode } = await reachPasswordStep(svc, redis);
    const id = new URL(next).searchParams.get('cli_password')!;
    expect(await svc.skipCliPasswordConfirm(id, 'u1')).toEqual({ redirectUrl: loopback(exchangeCode), session: 'shared' });
    expect((await svc.exchangeCliCode(exchangeCode, 'n1')).refreshToken).toBe(DASH_REFRESH);
  });

  it('a wrong password counts as a failed sign-in, can be retried, and the third miss falls back to shared', async () => {
    const { svc, redis, prisma } = build({ grant: 'wrong' });
    const { next, exchangeCode } = await reachPasswordStep(svc, redis);
    const id = new URL(next).searchParams.get('cli_password')!;

    await expect(svc.confirmCliPassword(id, 'u1', 'nope')).rejects.toMatchObject({
      status: 400, // never 401: the dashboard would refresh and resend the password
      response: { code: 'CLI_PASSWORD_INVALID', details: { triesLeft: 2 } },
    });
    await expect(svc.confirmCliPassword(id, 'u1', 'nope')).rejects.toMatchObject({
      response: { details: { triesLeft: 1 } },
    });
    expect(await svc.confirmCliPassword(id, 'u1', 'nope')).toEqual({
      redirectUrl: loopback(exchangeCode),
      session: 'shared',
    });
    expect(prisma.loginSecurityState.upsert).toHaveBeenCalledTimes(3);
    expect((await svc.exchangeCliCode(exchangeCode, 'n1')).refreshToken).toBe(DASH_REFRESH);
  });

  it('is rate limited per user', async () => {
    const { svc, redis } = build({ grant: 'wrong' });
    const { next } = await reachPasswordStep(svc, redis);
    const id = new URL(next).searchParams.get('cli_password')!;
    const rec = redis.store.get(`platform_cli_offline_password:${id}`)!;
    for (let i = 0; i < 5; i++) {
      redis.store.set(`platform_cli_offline_password:${id}`, rec); // keep the record from running out of tries
      await svc.confirmCliPassword(id, 'u1', 'nope').catch(() => undefined);
    }
    redis.store.set(`platform_cli_offline_password:${id}`, rec);
    await expect(svc.confirmCliPassword(id, 'u1', 'nope')).rejects.toMatchObject({ status: 429 });
  });

  it('accounts with an authenticator app keep the shared session: no form, no grant', async () => {
    const { svc, redis, http } = build({ hasOtp: true });
    const { next, exchangeCode } = await reachPasswordStep(svc, redis);
    const id = new URL(next).searchParams.get('cli_password')!;
    expect(await svc.getCliPasswordConfirm(id, 'u1')).toEqual({ eligible: false });
    expect(await svc.confirmCliPassword(id, 'u1', PASSWORD)).toEqual({ redirectUrl: loopback(exchangeCode), session: 'shared' });
    expect(tokenCalls(http)).toHaveLength(0);
  });

  it('social-only accounts, locked accounts and accounts at the captcha threshold are not offered the form', async () => {
    for (const o of [{ hasPassword: false }, { locked: true }, { consecutiveFailed: 4 }]) {
      const { svc, redis } = build(o);
      const { next } = await reachPasswordStep(svc, redis);
      const id = new URL(next).searchParams.get('cli_password')!;
      expect(await svc.getCliPasswordConfirm(id, 'u1')).toEqual({ eligible: false });
    }
  });

  it('Keycloak refusing for another reason (required action, second factor) falls back to shared', async () => {
    const { svc, redis, prisma } = build({ grant: 'not-set-up' });
    const { next, exchangeCode } = await reachPasswordStep(svc, redis);
    const id = new URL(next).searchParams.get('cli_password')!;
    expect(await svc.confirmCliPassword(id, 'u1', PASSWORD)).toEqual({ redirectUrl: loopback(exchangeCode), session: 'shared' });
    expect(prisma.loginSecurityState.upsert).not.toHaveBeenCalled();
  });

  it('no offline token (admin-cli lacks offline_access) or another user: shared session, and the new session is ended', async () => {
    for (const grant of ['online', 'other-user'] as const) {
      const { svc, redis, http } = build({ grant });
      const { next, exchangeCode } = await reachPasswordStep(svc, redis);
      const id = new URL(next).searchParams.get('cli_password')!;
      expect(await svc.confirmCliPassword(id, 'u1', PASSWORD)).toEqual({ redirectUrl: loopback(exchangeCode), session: 'shared' });
      const logout = http.post.mock.calls.find(([url]) => String(url).endsWith('/logout'));
      expect(new URLSearchParams(logout![1] as string).get('client_id')).toBe('admin-cli');
      expect((await svc.exchangeCliCode(exchangeCode, 'n1')).refreshToken).toBe(DASH_REFRESH);
    }
  });
});
