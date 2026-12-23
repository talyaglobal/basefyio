/**
 * Mobile sign-in over HTTP: the real MobileLoginService, KeycloakSsoResetService and controller against an in-memory
 * Redis and a fake Keycloak. That real Keycloak behaves like the fake one: test/keycloak-compat.test.mjs and
 * e2e/scripts/mobile-signin-probe.mjs.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));

import { randomBytes } from 'crypto';
import { HttpService } from '@nestjs/axios';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as jwt from 'jsonwebtoken';
import { of, throwError } from 'rxjs';
import request from 'supertest';
import { Harness, accessToken, mobileApp } from '../../../test/mobile-harness';
import { AuthService } from '../auth/auth.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { KeycloakSsoResetService } from '../auth/keycloak-sso-reset.service';
import { MobileLoginService, isMobileLoginTripState } from '../auth/mobile-login.service';
import { RedisService } from '../redis/redis.service';
import { displayText } from './dto/display-text';
import { MobileAuthController } from './mobile-auth.controller';
import { MobileDevicesService } from './mobile-devices.service';

const APP = 'https://app.example';
const PASSWORD = 'correct horse';
const unsigned = (claims: Record<string, unknown>) => jwt.sign(claims, 'realm-secret');
const session = (sub = 'u1', sid = 'device-session', typ = 'Offline') => ({
  access_token: unsigned({ sub, typ: 'Bearer', sid }),
  refresh_token: unsigned({ sub, typ, azp: 'basefyio-platform', sid }),
  id_token: 'id',
  expires_in: 1800,
  token_type: 'Bearer',
});
const DEVICE = session();
const WRONG_PASSWORD = { status: 400, data: { error: 'invalid_grant', error_description: 'Invalid user credentials' } };

function memoryRedis() {
  const store = new Map<string, string>();
  const ttl = new Map<string, number>();
  const hits = new Map<string, number>();
  return {
    store,
    ttl,
    set: async (k: string, v: string, s: number) => void (store.set(k, v), ttl.set(k, s)),
    get: async (k: string) => store.get(k) ?? null,
    del: async (k: string) => void store.delete(k),
    getdel: async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    },
    durable: () => ({ get: async () => null }),
    getClient: () => ({
      eval: async (_script: string, _n: number, key: string) => {
        hits.set(key, (hits.get(key) ?? 0) + 1);
        return hits.get(key);
      },
    }),
  };
}

describe('mobile sign-in', () => {
  let h: Harness;
  let login: MobileLoginService;
  let redis: ReturnType<typeof memoryRedis>;
  /** What the token endpoint answers, or the error response. */
  let tokens: Record<string, unknown> | { fails: unknown };
  let http: { post: jest.Mock };
  let logged: string[];
  let devices: { register: jest.Mock };
  let auth: { ensureUserProfile: jest.Mock; registerFailedLogin: jest.Mock };
  let keycloak: Record<string, jest.Mock>;
  let security: { lockedUntil: Date | null; consecutiveFailed: number } | null;
  const nonce = randomBytes(32).toString('hex');
  const device = { nonce, platform: 'ios', deviceName: "Ada's iPhone", appVersion: '1.0.0' };

  async function start(config: Record<string, unknown> = {}) {
    redis = memoryRedis();
    tokens = DEVICE;
    security = null;
    http = {
      post: jest.fn((url: string) => {
        if (url.endsWith('/logout')) return of({ data: {} });
        return 'fails' in tokens ? throwError(() => ({ response: (tokens as any).fails })) : of({ data: tokens });
      }),
    };
    devices = { register: jest.fn(async () => 'device-1') };
    auth = { ensureUserProfile: jest.fn(async () => ({})), registerFailedLogin: jest.fn(async () => ({})) };
    keycloak = {
      getPlatformOAuthClientId: jest.fn(() => 'basefyio-platform'),
      getEnabledPlatformProviders: jest.fn(() => ['google', 'github']),
      getPlatformUserSignInMethodsById: jest.fn(async () => ({ hasPasswordAuth: true, linkedProviders: [] })),
      userHasOtpCredential: jest.fn(async () => false),
      separatePlatformOfflineSession: jest.fn(async () => true),
    };
    h = await mobileApp({
      controllers: [MobileAuthController],
      providers: [
        MobileLoginService,
        KeycloakSsoResetService,
        { provide: RedisService, useValue: redis },
        { provide: HttpService, useValue: http },
        { provide: MobileDevicesService, useValue: devices },
        { provide: AuthService, useValue: auth },
        { provide: KeycloakAdminService, useValue: keycloak },
      ],
      prisma: {
        user: { findUnique: jest.fn(async ({ where }: any) => ({ id: where.id, email: 'Ada@Example.test' })) },
        loginSecurityState: { findUnique: jest.fn(async () => security), update: jest.fn(async () => ({})) },
      },
      config: {
        appUrl: `${APP}/`,
        publicApiUrl: 'https://api.example',
        'keycloak.publicUrl': 'https://auth.example',
        'keycloak.adminClientId': 'admin-cli',
        ...config,
      },
    });
    login = h.app.get(MobileLoginService);
  }
  const socialOnly = () =>
    keycloak.getPlatformUserSignInMethodsById.mockResolvedValue({ hasPasswordAuth: false, linkedProviders: ['google'] });

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
  });
  afterEach(async () => {
    await h.close();
    jest.restoreAllMocks();
  });

  const post = (path: string, body: object, token?: string) => {
    const r = request(h.app.getHttpServer()).post(`/api/auth/mobile/${path}`).send(body);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };
  const web = (user = 'u1') => accessToken(user);
  const begin = async (body: object = device) => (await post('start', body).expect(200)).body as { state: string; authorizeUrl: string };
  const allow = async () => (await post('authorize', { state: (await begin()).state }, web()).expect(200)).body;
  const confirm = (id: string, password = PASSWORD, extra: object = {}, user = 'u1') =>
    post('confirm', { id, password, ...extra }, web(user));
  /** Through the password step; the callback address. */
  const signIn = async () => (await confirm((await allow()).confirmId).expect(200)).body.redirectUrl as string;
  const codeOf = (url: string) => new URL(url).searchParams.get('code')!;
  const failed = (error: string) => `${APP}/mobile-callback?error=${error}`;
  /** The provider round trip of a social-only account up to its return; the reset hop found no browser session. */
  const trip = async (url: string) => {
    const hop = new URL(url);
    expect(hop.searchParams.get('prompt')).toBe('none');
    const next = new URL(await h.app.get(KeycloakSsoResetService).complete(hop.searchParams.get('state')!, undefined));
    return { next, state: next.searchParams.get('state')! };
  };
  const posted = (end: string) =>
    http.post.mock.calls.filter(([url]) => String(url).endsWith(end)).map(([, body]) => new URLSearchParams(body));
  const ended = () => posted('/logout').map((b) => b.get('refresh_token'));

  it('start, ask, allow, password, exchange: the device gets a session of its own', async () => {
    await start();
    const { state, authorizeUrl } = await begin();
    expect(authorizeUrl).toBe(`${APP}/mobile-authorize?state=${state}`);

    const asked = await request(h.app.getHttpServer())
      .get(`/api/auth/mobile/request?state=${state}`)
      .set('Authorization', `Bearer ${web()}`)
      .expect(200);
    expect(asked.body).toEqual({ platform: 'ios', deviceName: "Ada's iPhone", appVersion: '1.0.0', startedAt: expect.any(String) });
    expect(Math.abs(Date.parse(asked.body.startedAt) - Date.now())).toBeLessThan(5_000);

    const step = (await post('authorize', { state }, web()).expect(200)).body;
    expect(step).toEqual({ next: 'password', confirmId: expect.stringMatching(/^[0-9a-f]{32}$/), totp: false, provider: null });
    expect(http.post).not.toHaveBeenCalled();

    const { redirectUrl } = (await confirm(step.confirmId).expect(200)).body;
    expect(redirectUrl).toMatch(new RegExp(`^${APP}/mobile-callback\\?code=[a-f0-9]{64}$`));
    const [grant] = posted('/token');
    expect(Object.fromEntries(grant)).toEqual({
      grant_type: 'password', client_id: 'admin-cli', username: 'ada@example.test', password: PASSWORD, scope: expect.stringContaining('offline_access'),
    });
    // The browser-side twin of the new session is ended.
    expect(keycloak.separatePlatformOfflineSession).toHaveBeenCalledWith('u1', 'device-session', undefined);
    expect(redis.ttl.get(`platform_mobile_login_exchange:${codeOf(redirectUrl)}`)).toBe(120);

    const res = await post('exchange', { code: codeOf(redirectUrl), nonce }).expect(200);
    expect(auth.ensureUserProfile).toHaveBeenCalledWith('u1', 'u1@example.test', expect.anything());
    expect(devices.register).toHaveBeenCalledWith(
      { userId: 'u1', keycloakUserId: 'u1', platform: 'ios', deviceName: "Ada's iPhone", appVersion: '1.0.0', sessionId: 'device-session' },
      undefined,
    );
    expect(res.body).toEqual({
      deviceId: 'device-1',
      accessToken: DEVICE.access_token,
      refreshToken: DEVICE.refresh_token,
      expiresIn: expect.any(Number),
      tokenType: 'Bearer',
    });
    expect(res.body.expiresIn).toBeGreaterThan(1790);
    expect(res.body.expiresIn).toBeLessThanOrEqual(1800);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(redis.store.size).toBe(0);
    expect(ended()).toEqual([]);

    for (const secret of [DEVICE.access_token, DEVICE.refresh_token, PASSWORD, nonce, codeOf(redirectUrl)]) {
      expect(logged.join('\n')).not.toContain(secret);
    }
  });

  it('expiresIn is what is left of the token when the app collects it', async () => {
    await start();
    const url = await signIn();
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    const res = await post('exchange', { code: codeOf(url), nonce }).expect(200);
    expect(res.body.expiresIn).toBeLessThanOrEqual(1740);
  });

  it('a code works once, and only with the nonce of the app that started; a wrong nonce ends that session only', async () => {
    await start();
    const first = codeOf(await signIn());
    await post('exchange', { code: first, nonce }).expect(200);
    const again = await post('exchange', { code: first, nonce }).expect(404);
    expect(again.body.code).toBe('login_code_invalid');
    expect(ended()).toEqual([]);

    const second = codeOf(await signIn());
    const wrong = await post('exchange', { code: second, nonce: 'f'.repeat(64) }).expect(404);
    expect({ ...wrong.body, timestamp: 0 }).toEqual({ ...again.body, timestamp: 0 });
    // Spent by the wrong attempt too.
    await post('exchange', { code: second, nonce }).expect(404);
    expect(ended()).toEqual([DEVICE.refresh_token]);
  });

  it('two exchanges at once: one gets the session', async () => {
    await start();
    const code = codeOf(await signIn());
    const both = await Promise.all([post('exchange', { code, nonce }), post('exchange', { code, nonce })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(ended()).toEqual([]);
  });

  it('passes on what the app says about the device, and refuses unknown fields without spending the code', async () => {
    await start();
    const code = codeOf(await signIn());
    const bad = await post('exchange', { code, nonce, device: { userId: 'someone-else' } }).expect(400);
    expect(bad.body.code).toBe('validation_failed');
    const details = { id: 'd1', model: 'iPhone18,1', osVersion: '26.2', locale: 'tr-TR', timezone: 'Europe/Istanbul' };
    await post('exchange', { code, nonce, device: details }).expect(200);
    expect(devices.register.mock.calls).toEqual([[expect.objectContaining({ userId: 'u1' }), details]]);
  });

  it('a device that cannot be stored gets no tokens, and its session is ended', async () => {
    await start();
    const code = codeOf(await signIn());
    devices.register.mockRejectedValue(new Error('database down'));
    const res = await post('exchange', { code, nonce }).expect(500);
    expect(res.body.code).toBe('internal_error');
    expect(JSON.stringify(res.body)).not.toContain(DEVICE.refresh_token);
    expect(ended()).toEqual([DEVICE.refresh_token]);
  });

  describe('the password step', () => {
    it('asks for the authenticator code when the account has one, and passes it on', async () => {
      await start();
      keycloak.userHasOtpCredential.mockResolvedValue(true);
      const step = await allow();
      expect(step.totp).toBe(true);
      await confirm(step.confirmId, PASSWORD, { totp: '123456' }).expect(200);
      expect(posted('/token')[0].get('totp')).toBe('123456');
    });

    it('three wrong passwords end the request, and each counts as a failed sign-in of the account', async () => {
      await start();
      const { confirmId } = await allow();
      tokens = { fails: WRONG_PASSWORD };
      for (const triesLeft of [2, 1]) {
        const res = await confirm(confirmId, 'nope').expect(400);
        expect(res.body).toMatchObject({ code: 'password_invalid', details: { triesLeft } });
      }
      expect((await confirm(confirmId, 'nope').expect(200)).body.redirectUrl).toBe(failed('too_many_attempts'));
      tokens = DEVICE;
      await confirm(confirmId).expect(404);
      expect(auth.registerFailedLogin.mock.calls).toEqual([['ada@example.test'], ['ada@example.test'], ['ada@example.test']]);
    });

    it('belongs to the user who allowed it', async () => {
      await start();
      const { confirmId } = await allow();
      const foreign = await confirm(confirmId, PASSWORD, {}, 'u2').expect(404);
      expect(foreign.body.code).toBe('login_request_expired');
      await post('use-provider', { id: confirmId }, web('u2')).expect(404);
      expect(http.post).not.toHaveBeenCalled();
      await confirm(confirmId).expect(200);
    });

    it('pressed twice: the second session is ended', async () => {
      await start();
      const { confirmId } = await allow();
      // Not over HTTP: both must be past the first look at the request before either finishes.
      const press = () => login.confirmPassword(confirmId, 'u1', PASSWORD);
      const both = await Promise.allSettled([press(), press()]);
      expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      expect(posted('/token')).toHaveLength(2);
      expect(ended()).toEqual([DEVICE.refresh_token]);
    });

    it.each([
      ['locked', { lockedUntil: new Date(Date.now() + 60_000), consecutiveFailed: 0 }],
      ['at the point where the dashboard asks for a human check', { lockedUntil: null, consecutiveFailed: 4 }],
    ])('an account that is %s cannot sign in a phone', async (_why, state) => {
      await start();
      const { confirmId } = await allow();
      security = state;
      expect((await confirm(confirmId).expect(200)).body.redirectUrl).toBe(failed('account_locked'));
      expect(await allow()).toEqual({ next: 'redirect', url: failed('account_locked') });
      expect(http.post).not.toHaveBeenCalled();
    });

    it('Keycloak does not answer: an error, and the request stays open', async () => {
      await start();
      const { confirmId } = await allow();
      tokens = { fails: { status: 503 } };
      expect((await confirm(confirmId)).status).toBe(503);
      tokens = DEVICE;
      await confirm(confirmId).expect(200);
    });

    it('any other refusal of Keycloak ends the request, never in another session', async () => {
      await start();
      const { confirmId } = await allow();
      tokens = { fails: { status: 400, data: { error: 'invalid_grant', error_description: 'Account is not fully set up' } } };
      expect((await confirm(confirmId).expect(200)).body.redirectUrl).toBe(failed('session_not_created'));
      expect(auth.registerFailedLogin).not.toHaveBeenCalled();
    });

    it('is limited to 10 a minute per user', async () => {
      await start();
      for (let i = 0; i < 10; i++) await confirm('a'.repeat(32)).expect(404);
      await confirm('a'.repeat(32)).expect(429);
      await confirm('a'.repeat(32), PASSWORD, {}, 'u2').expect(404);
    });
  });

  describe('the provider step', () => {
    it('an account without a password signs in once more with its provider, after the browser session was ended', async () => {
      await start();
      socialOnly();
      const step = await allow();
      expect(step.next).toBe('redirect');
      const { next, state } = await trip(step.url);
      expect(isMobileLoginTripState(state)).toBe(true);
      expect(next.searchParams.get('prompt')).toBeNull();
      expect(next.searchParams.get('kc_idp_hint')).toBe('google');
      expect(next.searchParams.get('scope')).toContain('offline_access');
      expect(next.searchParams.get('code_challenge_method')).toBe('S256');
      expect(next.searchParams.get('redirect_uri')).toBe('https://api.example/api/auth/oauth/callback');

      const url = await login.finishRoundTrip(state, 'kc-code');
      const exchanged = await post('exchange', { code: codeOf(url), nonce }).expect(200);
      expect(exchanged.body.refreshToken).toBe(DEVICE.refresh_token);
      expect(await login.finishRoundTrip(state, 'kc-code')).toBe(failed('session_not_created'));
    });

    it('allows for whole seconds and another clock when it asks whether the session is new', async () => {
      await start();
      socialOnly();
      const before = Date.now();
      await login.finishRoundTrip((await trip((await allow()).url)).state, 'kc-code');
      const [, , notBefore] = keycloak.separatePlatformOfflineSession.mock.calls[0];
      expect(before - notBefore).toBeGreaterThan(3_000);
      expect(before - notBefore).toBeLessThanOrEqual(5_000);
    });

    it('can be chosen instead of the password', async () => {
      await start();
      keycloak.getPlatformUserSignInMethodsById.mockResolvedValue({ hasPasswordAuth: true, linkedProviders: ['github'] });
      const { confirmId, provider } = await allow();
      expect(provider).toBe('github');
      const { redirectUrl } = (await post('use-provider', { id: confirmId }, web()).expect(200)).body;
      expect((await trip(redirectUrl)).next.searchParams.get('kc_idp_hint')).toBe('github');
      await confirm(confirmId).expect(404);
    });

    it.each([
      ["the browser's session, by its id", session('u1', 'sid-u1'), true, 'session_not_created', []],
      ["the browser's session, by its age", DEVICE, false, 'session_not_created', []],
      ['someone else', session('u2'), true, 'wrong_account', [session('u2').refresh_token]],
      ['a session that is not offline', session('u1', 'x', 'Refresh'), true, 'session_not_created', [session('u1', 'x', 'Refresh').refresh_token]],
    ])('Keycloak answers with %s: no sign-in, and no browser is signed out', async (_what, answer, own, error, endedTokens) => {
      await start();
      socialOnly();
      const { state } = await trip((await allow()).url);
      tokens = answer;
      keycloak.separatePlatformOfflineSession.mockResolvedValue(own);
      expect(await login.finishRoundTrip(state, 'kc-code')).toBe(failed(error));
      expect(ended()).toEqual(endedTokens);
      expect([...redis.store.keys()]).toEqual([]);
    });

    it('cancelled, or the code exchange fails: an error for the app', async () => {
      await start();
      socialOnly();
      expect(await login.finishRoundTrip((await trip((await allow()).url)).state, undefined)).toBe(failed('access_denied'));
      const { state } = await trip((await allow()).url);
      tokens = { fails: { status: 400, data: { error: 'invalid_grant' } } };
      expect(await login.finishRoundTrip(state, 'kc-code')).toBe(failed('session_not_created'));
    });

    it('no password and no enabled provider: the sign-in is not possible, and says so', async () => {
      await start();
      socialOnly();
      keycloak.getEnabledPlatformProviders.mockReturnValue([]);
      expect(await allow()).toEqual({ next: 'redirect', url: failed('no_sign_in_method') });
    });
  });

  it("never takes the dashboard's refresh token", async () => {
    await start();
    const { state } = await begin();
    const res = await post('authorize', { state, refreshToken: 'r' }, web()).expect(400);
    expect(res.body.code).toBe('validation_failed');
  });

  it('an unknown, expired, used or malformed state is refused, and asking does not consume it', async () => {
    await start();
    const expired = await post('authorize', { state: 'a'.repeat(32) }, web()).expect(404);
    expect(expired.body.code).toBe('login_request_expired');
    await post('authorize', { state: '../x' }, web()).expect(400);

    const { state } = await begin();
    expect(redis.ttl.get(`platform_mobile_login_state:${state}`)).toBe(900);
    await post('authorize', { state }, web()).expect(200);
    await post('authorize', { state }, web()).expect(404);
  });

  it('deny: the app is told, and the request cannot be allowed afterwards', async () => {
    await start();
    const { state } = await begin();
    const res = await post('deny', { state }, web()).expect(200);
    expect(res.body).toEqual({ redirectUrl: failed('access_denied') });
    await post('authorize', { state }, web()).expect(404);
  });

  it('every step on the dashboard needs a dashboard session', async () => {
    await start();
    const { state } = await begin();
    const id = 'a'.repeat(32);
    for (const [path, body] of [['authorize', { state }], ['deny', { state }], ['confirm', { id, password: 'x' }], ['use-provider', { id }]] as const) {
      await post(path, body).expect(401);
      await post(path, body, `bf_pat_${'a'.repeat(40)}`).expect(403);
    }
    await request(h.app.getHttpServer()).get(`/api/auth/mobile/request?state=${state}`).expect(401);
    await post('authorize', { state }, web()).expect(200);
  });

  it('start refuses bad input and stores nothing', async () => {
    await start();
    for (const [bad, code] of [
      [{ ...device, nonce: 'ab' }, 'invalid_nonce'],
      [{ ...device, nonce: 'z'.repeat(64) }, 'invalid_nonce'],
      [{ ...device, platform: 'web' }, 'validation_failed'],
      [{ ...device, deviceName: '\u202e \u0000' }, 'validation_failed'],
      [{ ...device, appVersion: '1' }, 'validation_failed'],
      [{ ...device, returnTo: 'https://evil.example' }, 'validation_failed'],
    ] as const) {
      const res = await post('start', bad).expect(400);
      expect(res.body.code).toBe(code);
      expect(typeof res.body.message).toBe('string');
    }
    expect(redis.store.size).toBe(0);
  });

  it('start is limited to 120 a minute per address, allow to 20 a minute per user', async () => {
    await start();
    for (let i = 0; i < 120; i++) await begin();
    expect((await post('start', device).expect(429)).body.code).toBe('rate_limited');
    for (let i = 0; i < 20; i++) await post('authorize', { state: 'a'.repeat(32) }, web()).expect(404);
    await post('authorize', { state: 'a'.repeat(32) }, web()).expect(429);
    await post('authorize', { state: 'a'.repeat(32) }, web('u2')).expect(404);
  });

  it('switched off: every route answers 404 as if it did not exist', async () => {
    await start({ 'mobile.apiEnabled': false });
    expect(login.enabled).toBe(false);
    for (const path of ['start', 'authorize', 'deny', 'confirm', 'use-provider', 'exchange']) {
      const res = await post(path, {}, web()).expect(404);
      expect(res.body.message).toBe(`Cannot POST /api/auth/mobile/${path}`);
    }
    await request(h.app.getHttpServer()).get('/api/auth/mobile/request?state=x').expect(404);
    expect(redis.store.size).toBe(0);
  });
});

describe('displayText', () => {
  it('drops characters that could disguise a name and cuts it by characters, not code units', () => {
    expect(displayText('  My\u202e  phone\n\u200b ')).toBe('My phone');
    expect(displayText('📱'.repeat(70))).toBe('📱'.repeat(64));
    expect(displayText(5)).toBe(5);
  });
});
