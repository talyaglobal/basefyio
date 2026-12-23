/**
 * Mobile sign-in over HTTP: the real AuthService and controller against an in-memory Redis and a fake Keycloak
 * token endpoint. The browser steps go through AuthService's OAuth callback methods, as AuthController calls them.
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
import { RedisService } from '../redis/redis.service';
import { displayText } from './dto/display-text';
import { MobileAuthController } from './mobile-auth.controller';
import { MobileDevicesService } from './mobile-devices.service';

const APP = 'https://app.example';
const unsigned = (claims: Record<string, unknown>) => jwt.sign(claims, 'realm-secret');
const DASH_REFRESH = unsigned({ sub: 'u1', typ: 'Refresh', azp: 'basefyio-platform', sid: 'browser' });
const OFFLINE = {
  access_token: unsigned({ sub: 'u1', typ: 'Bearer', sid: 'device-session' }),
  refresh_token: unsigned({ sub: 'u1', typ: 'Offline', azp: 'basefyio-platform', sid: 'device-session' }),
  id_token: 'id',
  expires_in: 1800,
  token_type: 'Bearer',
};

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
  let auth: AuthService;
  let redis: ReturnType<typeof memoryRedis>;
  let keycloakTokens: Record<string, unknown> | 'error';
  let http: { post: jest.Mock };
  let logged: string[];
  let devices: { register: jest.Mock };
  let profile: jest.SpyInstance;
  const nonce = randomBytes(32).toString('hex');
  const device = { nonce, platform: 'ios', deviceName: "Ada's iPhone", appVersion: '1.0.0' };

  async function start(config: Record<string, unknown> = {}) {
    redis = memoryRedis();
    keycloakTokens = OFFLINE;
    http = {
      post: jest.fn((url: string) => {
        if (url.endsWith('/logout')) return of({ data: {} });
        return keycloakTokens === 'error'
          ? throwError(() => ({ response: { status: 400, data: { error: 'invalid_grant' } } }))
          : of({ data: keycloakTokens });
      }),
    };
    devices = { register: jest.fn(async () => 'device-1') };
    const keycloak = { getPlatformOAuthClientId: () => 'basefyio-platform' };
    h = await mobileApp({
      controllers: [MobileAuthController],
      providers: [
        { provide: RedisService, useValue: redis },
        { provide: HttpService, useValue: http },
        { provide: MobileDevicesService, useValue: devices },
        {
          provide: AuthService,
          inject: [ConfigService],
          useFactory: (cfg: ConfigService) => new (AuthService as any)(cfg, http, keycloak, {}, {}, {}, redis, {}),
        },
      ],
      config: {
        appUrl: `${APP}/`,
        publicApiUrl: 'https://api.example',
        'keycloak.publicUrl': 'https://auth.example',
        'keycloak.adminClientId': 'admin-cli',
        ...config,
      },
    });
    auth = h.app.get(AuthService);
    profile = jest.spyOn(auth, 'ensureUserProfile').mockResolvedValue({} as any);
  }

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
  const begin = async (body: object = device) => (await post('start', body).expect(200)).body as { state: string; authorizeUrl: string };
  const allow = async (state: string) =>
    (await post('authorize', { state, refreshToken: DASH_REFRESH }, accessToken('u1')).expect(200)).body as {
      redirectUrl: string;
      offlineUrl?: string;
    };
  const codeOf = (url: string) => new URL(url).searchParams.get('code')!;
  const attemptOf = (offlineUrl: string) => new URL(offlineUrl).searchParams.get('state')!;
  const revoked = () =>
    http.post.mock.calls.filter(([url]) => String(url).endsWith('/logout')).map(([, body]) => new URLSearchParams(body).get('refresh_token'));

  it('start, ask, allow, silent round trip, exchange: the device gets an offline session of its own', async () => {
    await start();
    const { state, authorizeUrl } = await begin();
    expect(authorizeUrl).toBe(`${APP}/mobile-authorize?state=${state}`);

    const asked = await request(h.app.getHttpServer())
      .get(`/api/auth/mobile/request?state=${state}`)
      .set('Authorization', `Bearer ${accessToken('u1')}`)
      .expect(200);
    expect(asked.body).toEqual({ platform: 'ios', deviceName: "Ada's iPhone", appVersion: '1.0.0' });

    const { redirectUrl, offlineUrl } = await allow(state);
    expect(redirectUrl).toMatch(new RegExp(`^${APP}/mobile-callback\\?code=[a-f0-9]{64}$`));
    const kc = new URL(offlineUrl!);
    expect(kc.searchParams.get('prompt')).toBe('none');
    expect(kc.searchParams.get('scope')).toContain('offline_access');
    expect(kc.searchParams.get('code_challenge_method')).toBe('S256');
    expect(kc.searchParams.get('redirect_uri')).toBe('https://api.example/api/auth/oauth/callback');

    const back = (await auth.handleOAuthCallback('kc-code', attemptOf(offlineUrl!))) as { cliRedirectUrl: string };
    expect(back.cliRedirectUrl).toBe(redirectUrl);

    const res = await post('exchange', { code: codeOf(redirectUrl), nonce }).expect(200);
    expect(profile).toHaveBeenCalledWith('u1', 'u1@example.test', expect.anything());
    expect(devices.register).toHaveBeenCalledWith(
      { userId: 'u1', platform: 'ios', deviceName: "Ada's iPhone", appVersion: '1.0.0', sessionId: 'device-session' },
      undefined,
    );
    expect(res.body).toEqual({
      deviceId: 'device-1',
      accessToken: OFFLINE.access_token,
      refreshToken: OFFLINE.refresh_token,
      expiresIn: 1800,
      tokenType: 'Bearer',
    });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(redis.store.size).toBe(0);
    expect(revoked()).toEqual([]);

    // No token in a URL, no secret in a log line.
    for (const secret of [OFFLINE.access_token, OFFLINE.refresh_token, DASH_REFRESH, nonce, codeOf(redirectUrl)]) {
      expect([authorizeUrl, offlineUrl, back.cliRedirectUrl.split('?code=')[0], ...logged].join('\n')).not.toContain(secret);
    }
  });

  it('a code works once, and only with the nonce of the app that started', async () => {
    await start({ cliOfflineSessions: false });
    const first = codeOf((await allow((await begin()).state)).redirectUrl);
    await post('exchange', { code: first, nonce }).expect(200);
    const again = await post('exchange', { code: first, nonce }).expect(404);
    expect(again.body.code).toBe('login_code_invalid');

    const second = codeOf((await allow((await begin()).state)).redirectUrl);
    const wrong = await post('exchange', { code: second, nonce: randomBytes(32).toString('hex') }).expect(404);
    expect({ ...wrong.body, timestamp: 0 }).toEqual({ ...again.body, timestamp: 0 });
    // Spent by the wrong attempt too.
    await post('exchange', { code: second, nonce }).expect(404);
    // The dashboard's own session was not touched.
    expect(revoked()).toEqual([]);
  });

  it("a wrong nonce ends the device's own offline session, which nobody can use any more", async () => {
    await start();
    const { redirectUrl, offlineUrl } = await allow((await begin()).state);
    await auth.handleOAuthCallback('kc-code', attemptOf(offlineUrl!));
    await post('exchange', { code: codeOf(redirectUrl), nonce: 'f'.repeat(64) }).expect(404);
    expect(revoked()).toEqual([OFFLINE.refresh_token]);
  });

  it('passes on what the app says about the device, and refuses unknown fields without spending the code', async () => {
    await start();
    const { redirectUrl } = await allow((await begin()).state);
    const code = codeOf(redirectUrl);
    const bad = await post('exchange', { code, nonce, device: { userId: 'someone-else' } }).expect(400);
    expect(bad.body.code).toBe('validation_failed');
    const details = { id: 'd1', model: 'iPhone18,1', osVersion: '26.2', locale: 'tr-TR', timezone: 'Europe/Istanbul' };
    await post('exchange', { code, nonce, device: details }).expect(200);
    expect(devices.register).toHaveBeenCalledTimes(1);
    expect(devices.register.mock.calls[0]).toEqual([expect.objectContaining({ userId: 'u1', sessionId: null }), details]);
  });

  it('a device that cannot be stored gets no tokens, and its own session is ended', async () => {
    await start();
    const { redirectUrl, offlineUrl } = await allow((await begin()).state);
    await auth.handleOAuthCallback('kc-code', attemptOf(offlineUrl!));
    devices.register.mockRejectedValue(new Error('database down'));
    const res = await post('exchange', { code: codeOf(redirectUrl), nonce }).expect(500);
    expect(res.body.code).toBe('internal_error');
    expect(JSON.stringify(res.body)).not.toContain(OFFLINE.refresh_token);
    expect(revoked()).toEqual([OFFLINE.refresh_token]);
  });

  it('an unknown, expired, used or malformed state is refused, and asking does not consume it', async () => {
    await start();
    const expired = await post('authorize', { state: 'a'.repeat(32), refreshToken: 'r' }, accessToken('u1')).expect(404);
    expect(expired.body.code).toBe('login_request_expired');
    await post('authorize', { state: '../x', refreshToken: 'r' }, accessToken('u1')).expect(400);

    const { state } = await begin();
    expect(redis.ttl.get(`platform_mobile_login_state:${state}`)).toBe(900);
    await allow(state);
    await post('authorize', { state, refreshToken: 'r' }, accessToken('u1')).expect(404);
  });

  it('deny: the app is told, and the request cannot be allowed afterwards', async () => {
    await start();
    const { state } = await begin();
    const res = await post('deny', { state }, accessToken('u1')).expect(200);
    expect(res.body).toEqual({ redirectUrl: `${APP}/mobile-callback?error=access_denied` });
    await post('authorize', { state, refreshToken: 'r' }, accessToken('u1')).expect(404);
  });

  it('allow, deny and the question itself need a dashboard session', async () => {
    await start();
    const { state } = await begin();
    await post('authorize', { state, refreshToken: 'r' }).expect(401);
    await post('deny', { state }).expect(401);
    await request(h.app.getHttpServer()).get(`/api/auth/mobile/request?state=${state}`).expect(401);
    await post('authorize', { state, refreshToken: 'r' }, `bf_pat_${'a'.repeat(40)}`).expect(403);
    await allow(state);
  });

  it.each([
    ['a failed code exchange', 'error' as const, []],
    ['no offline token', { ...OFFLINE, refresh_token: DASH_REFRESH }, []],
    [
      'a Keycloak browser session of someone else',
      { ...OFFLINE, access_token: unsigned({ sub: 'other' }) },
      [OFFLINE.refresh_token],
    ],
  ])('%s: falls back to the dashboard session', async (_why, tokens, ended) => {
    await start();
    const { redirectUrl, offlineUrl } = await allow((await begin()).state);
    keycloakTokens = tokens;
    await auth.handleOAuthCallback('kc-code', attemptOf(offlineUrl!));
    const res = await post('exchange', { code: codeOf(redirectUrl), nonce }).expect(200);
    expect(res.body.refreshToken).toBe(DASH_REFRESH);
    expect(revoked()).toEqual(ended);
  });

  it('no Keycloak browser session: the password step on /mobile-authorize, or straight back when it is off', async () => {
    await start();
    const one = await allow((await begin()).state);
    const confirm = new URL((await auth.resolveCliOfflineFallback(attemptOf(one.offlineUrl!), 'login_required'))!);
    expect(confirm.origin + confirm.pathname).toBe(`${APP}/mobile-authorize`);
    const id = confirm.searchParams.get('confirm')!;
    await expect(auth.skipCliPasswordConfirm(id, 'someone-else')).rejects.toThrow();
    expect(await auth.skipCliPasswordConfirm(id, 'u1')).toEqual({ redirectUrl: one.redirectUrl, session: 'shared' });
    await post('exchange', { code: codeOf(one.redirectUrl), nonce }).expect(200);

    h.config.cliOfflinePasswordConfirm = false;
    const two = await allow((await begin()).state);
    expect(await auth.resolveCliOfflineFallback(attemptOf(two.offlineUrl!), 'login_required')).toBe(two.redirectUrl);
  });

  it('a state or code of one flow is unknown to the other', async () => {
    await start({ cliOfflineSessions: false });
    const { state } = await begin();
    await expect(auth.getCliStatePort(state)).rejects.toThrow();
    await expect(auth.authorizeCliAccess(state, accessToken('u1'), 'r')).rejects.toThrow();
    const code = codeOf((await allow(state)).redirectUrl);
    await expect(auth.exchangeCliCode(code, nonce)).rejects.toThrow();
    await post('exchange', { code, nonce }).expect(200);

    const cli = new URL(await auth.startCliLogin(51234, nonce)).searchParams.get('cli_state')!;
    await post('authorize', { state: cli, refreshToken: 'r' }, accessToken('u1')).expect(404);
    const granted = await auth.authorizeCliAccess(cli, accessToken('u1'), 'r');
    await post('exchange', { code: granted.exchangeCode, nonce }).expect(404);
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

  it('start is limited to 20 a minute per address', async () => {
    await start();
    for (let i = 0; i < 20; i++) await begin();
    const res = await post('start', device).expect(429);
    expect(res.body.code).toBe('rate_limited');
  });

  it('switched off: every route answers 404 as if it did not exist', async () => {
    await start({ 'mobile.apiEnabled': false });
    for (const path of ['start', 'authorize', 'deny', 'exchange']) {
      const res = await post(path, {}, accessToken('u1')).expect(404);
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
