/**
 * Mobile sign-in over HTTP: the real MobileLoginService, AuthService, KeycloakSsoResetService and controller against an
 * in-memory Redis and login_security_states and a fake Keycloak. That real Keycloak behaves like the fake one: test/keycloak-compat.test.mjs and
 * e2e/scripts/mobile-signin-probe.mjs.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));

import { createHash, randomBytes } from 'crypto';
import { HttpService } from '@nestjs/axios';
import { BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as jwt from 'jsonwebtoken';
import { of, throwError } from 'rxjs';
import request from 'supertest';
import { Harness, accessToken, mobileApp } from '../../../test/mobile-harness';
import { AuthService } from '../auth/auth.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { KeycloakSsoResetService } from '../auth/keycloak-sso-reset.service';
import { MobileLoginService, isMobileLoginTripState } from '../auth/mobile-login.service';
import { PrismaService } from '../../prisma/prisma.service';
import { COUNT_HIT, RedisService } from '../redis/redis.service';
import { displayText } from './dto/display-text';
import { MobileAuthController } from './mobile-auth.controller';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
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
  const revoked = new Map<string, string>();
  const client = {
    // The per-email guard of a password check: SET NX, and the release that deletes only its own key.
    set: async (k: string, v: string): Promise<string | null> => (store.has(k) ? null : (store.set(k, v), 'OK')),
    eval: async (script: string, _n: number, k: string, v: string) =>
      script === COUNT_HIT ? count(k) : store.get(k) === v ? Number(store.delete(k)) : 0,
  };
  const count = (k: string, n = 1) => hits.set(k, (hits.get(k) ?? 0) + n).get(k)!;
  return {
    store,
    ttl,
    set: async (k: string, v: string, s: number) => void (store.set(k, v), ttl.set(k, s)),
    get: async (k: string) => store.get(k) ?? null,
    del: async (k: string) => void store.delete(k),
    hit: async (k: string) => count(k),
    incrby: async (k: string, n: number) => count(k, n),
    getdel: async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    },
    durable: () => ({ get: async (k: string) => revoked.get(k) ?? null }),
    /** bf:revoked:platform:*, on the durable instance. */
    revoked,
    getClient: () => client,
  };
}

/** login_security_states, one row per email. */
function securityTable() {
  const rows = new Map<string, Record<string, any>>();
  const apply = (row: Record<string, any>, data: Record<string, any>) => {
    for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === 'object' && 'increment' in v ? row[k] + v.increment : v;
    return { ...row };
  };
  const blank = { failedAttempts: 0, consecutiveFailed: 0, lockedUntil: null, captchaQuestion: null, captchaAnswer: null, captchaExpiresAt: null };
  return {
    rows,
    set: (data: Record<string, any>, email = 'ada@example.test') => void rows.set(email, { ...blank, email, ...data }),
    findUnique: jest.fn(async ({ where }: any) => (rows.has(where.email) ? { ...rows.get(where.email) } : null)),
    upsert: jest.fn(async ({ where, create, update }: any) => {
      if (rows.has(where.email)) return apply(rows.get(where.email)!, update);
      rows.set(where.email, { ...blank, ...create });
      return { ...rows.get(where.email) };
    }),
    update: jest.fn(async ({ where, data }: any) => {
      if (!rows.has(where.email)) throw new Error('No record was found for an update');
      return apply(rows.get(where.email)!, data);
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const row = rows.get(where.email);
      const hit = !!row && (!('captchaAnswer' in where) || (row.captchaAnswer === where.captchaAnswer && row.captchaExpiresAt > where.captchaExpiresAt.gt));
      if (hit) apply(row!, data);
      return { count: hit ? 1 : 0 };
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
  let devices: { register: jest.Mock; announce: jest.Mock };
  /** Rows of the audit log. */
  let audited: Record<string, any>[];
  let ensureUserProfile: jest.Mock;
  let keycloak: Record<string, jest.Mock>;
  let security: ReturnType<typeof securityTable>;
  let turnstile: { enabled: boolean; siteKey: string | null; assertHuman: jest.Mock };
  const nonce = randomBytes(32).toString('hex');
  const device = { nonce, platform: 'ios', deviceName: "Ada's iPhone", appVersion: '1.0.0' };

  async function start(config: Record<string, unknown> = {}) {
    redis = memoryRedis();
    tokens = DEVICE;
    security = securityTable();
    turnstile = { enabled: true, siteKey: 'site-key', assertHuman: jest.fn(async () => undefined) };
    http = {
      post: jest.fn((url: string) => {
        if (url.endsWith('/logout')) return of({ data: {} });
        return 'fails' in tokens ? throwError(() => ({ response: (tokens as any).fails })) : of({ data: tokens });
      }),
    };
    devices = { register: jest.fn(async () => ({ id: 'device-1', isNew: true })), announce: jest.fn(async () => undefined) };
    audited = [];
    ensureUserProfile = jest.fn(async () => ({}));
    keycloak = {
      getPlatformOAuthClientId: jest.fn(() => 'basefyio-platform'),
      getEnabledPlatformProviders: jest.fn(() => ['google', 'github']),
      getPlatformUserSignInMethodsById: jest.fn(async () => ({ signOnMethod: 'local', hasPasswordAuth: true, linkedProviders: [] })),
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
        {
          provide: AuthService,
          inject: [ConfigService, PrismaService],
          useFactory: (config: ConfigService, prisma: PrismaService) =>
            Object.assign(
              new AuthService(config, http as any, keycloak as any, prisma, {} as any, {} as any, redis as any, {} as any, undefined, turnstile as any),
              { ensureUserProfile, onApplicationBootstrap: () => undefined },
            ),
        },
        { provide: KeycloakAdminService, useValue: keycloak },
        {
          provide: APP_INTERCEPTOR,
          useFactory: () => new AuditLogInterceptor(undefined, undefined, { enabled: true, add: (row: any) => void audited.push(row) } as any),
        },
      ],
      prisma: {
        user: { findUnique: jest.fn(async ({ where }: any) => ({ id: where.id, email: 'Ada@Example.test' })) },
        loginSecurityState: security,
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
    keycloak.getPlatformUserSignInMethodsById.mockResolvedValue({ signOnMethod: 'google', hasPasswordAuth: false, linkedProviders: ['google'] });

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
    expect(step).toEqual({ next: 'password', confirmId: expect.stringMatching(/^[0-9a-f]{32}$/), totp: false, challenge: null });
    expect(http.post).not.toHaveBeenCalled();

    const { redirectUrl } = (await confirm(step.confirmId).expect(200)).body;
    expect(redirectUrl).toMatch(new RegExp(`^${APP}/mobile-callback\\?code=[a-f0-9]{64}$`));
    const [grant] = posted('/token');
    expect(Object.fromEntries(grant)).toEqual({
      grant_type: 'password', client_id: 'admin-cli', username: 'ada@example.test', password: PASSWORD, scope: expect.stringContaining('offline_access'),
    });
    // The browser-side twin of the new session is ended.
    expect(keycloak.separatePlatformOfflineSession).toHaveBeenCalledWith('u1', 'device-session', undefined);
    // The code opens the tokens: Redis never holds it, neither as a key nor in a value.
    expect(JSON.stringify([...redis.store])).not.toContain(codeOf(redirectUrl));
    expect(redis.ttl.get(`platform_mobile_login_exchange:${createHash('sha256').update(codeOf(redirectUrl)).digest('hex')}`)).toBe(120);

    const res = await post('exchange', { code: codeOf(redirectUrl), nonce }).expect(200);
    expect(ensureUserProfile).toHaveBeenCalledWith('u1', 'u1@example.test', expect.anything());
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

  it('a device seen for the first time is announced; a known one is not', async () => {
    await start();
    await post('exchange', { code: codeOf(await signIn()), nonce }).expect(200);
    expect(devices.announce).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', deviceName: "Ada's iPhone" }), expect.stringMatching(/127\.0\.0\.1|::1/));
    devices.announce.mockClear();
    devices.register.mockResolvedValue({ id: 'device-1', isNew: false });
    await post('exchange', { code: codeOf(await signIn()), nonce }).expect(200);
    expect(devices.announce).not.toHaveBeenCalled();
  });

  it('the sign-in is in the audit log, with the device and without the code', async () => {
    await start();
    const code = codeOf(await signIn());
    await post('exchange', { code: 'f'.repeat(64), nonce }).expect(404);
    await post('exchange', { code, nonce }).expect(200);
    const refused = codeOf(await signIn());
    devices.register.mockRejectedValue(new Error('database down'));
    await post('exchange', { code: refused, nonce }).expect(500);

    const rows = audited.filter((r) => r.action.endsWith('/exchange'));
    // A wrong code belongs to nobody, so there is nobody to record it for.
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actorUserId: 'u1', resourceType: 'device', resourceId: 'device-1', severity: 'MEDIUM', success: true });
    expect(rows[0].metadataJson).toMatchObject({ event: 'user.device.signed_in', statusCode: 200 });
    expect(rows[1]).toMatchObject({ actorUserId: 'u1', resourceType: 'device', resourceId: null, success: false });
    expect(rows[1].metadataJson).toMatchObject({ event: 'user.device.signed_in.failed', statusCode: 500 });
    for (const secret of [code, refused, nonce, DEVICE.refresh_token]) expect(JSON.stringify(rows)).not.toContain(secret);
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

  it.each([
    ['was ended while the code waited', () => void redis.revoked.set('bf:revoked:platform:sid:device-session', '1')],
    ['cannot be looked up', () => void (redis.durable = () => ({ get: () => Promise.reject(new Error('no Redis')) }))],
  ])('a session that %s is not handed out and adds no device', async (_what, before) => {
    await start();
    const code = codeOf(await signIn());
    before();
    const res = await post('exchange', { code, nonce }).expect(404);
    expect(res.body.code).toBe('login_code_invalid');
    expect(devices.register).not.toHaveBeenCalled();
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
      // The account never failed a sign-in before, so it had no row to count in.
      expect(security.rows.get('ada@example.test')).toMatchObject({ failedAttempts: 3, consecutiveFailed: 3 });
    });

    it('belongs to the user who allowed it', async () => {
      await start();
      const { confirmId } = await allow();
      const foreign = await confirm(confirmId, PASSWORD, {}, 'u2').expect(404);
      expect(foreign.body.code).toBe('login_request_expired');
      expect(http.post).not.toHaveBeenCalled();
      await confirm(confirmId).expect(200);
    });

    // Not over HTTP: both must be past the first look at the request before either finishes.
    const press = (id: string, password = PASSWORD) => login.confirmPassword(id, 'u1', password);

    it('pressed twice: one waits for the other, and only one session is made', async () => {
      await start();
      const { confirmId } = await allow();
      const both = await Promise.allSettled([press(confirmId), press(confirmId)]);
      expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      expect(posted('/token')).toHaveLength(1);
      expect(ended()).toEqual([]);
    });

    it('pressed twice while the guard is away: the second session is ended', async () => {
      await start();
      const { confirmId } = await allow();
      redis.getClient().set = () => Promise.reject(new Error('no Redis'));
      const both = await Promise.allSettled([press(confirmId), press(confirmId)]);
      expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      expect(posted('/token')).toHaveLength(2);
      expect(ended()).toEqual([DEVICE.refresh_token]);
    });

    it('simultaneous guesses share no try: at most three reach Keycloak, also while the guard is away', async () => {
      await start();
      const { confirmId } = await allow();
      tokens = { fails: WRONG_PASSWORD };
      redis.getClient().set = () => Promise.reject(new Error('no Redis'));
      await Promise.allSettled(Array.from({ length: 8 }, () => press(confirmId, 'nope')));
      expect(posted('/token')).toHaveLength(3);
      await confirm(confirmId).expect(404);
    });

    it('a locked account cannot sign in a phone', async () => {
      await start();
      const { confirmId } = await allow();
      security.set({ lockedUntil: new Date(Date.now() + 60_000) });
      expect((await confirm(confirmId).expect(200)).body.redirectUrl).toBe(failed('account_locked'));
      expect(await allow()).toEqual({ next: 'redirect', url: failed('account_locked') });
      expect(http.post).not.toHaveBeenCalled();
    });

    it('the failure that locks the account ends the request', async () => {
      await start();
      security.set({ failedAttempts: 9, consecutiveFailed: 2 });
      const { confirmId } = await allow();
      tokens = { fails: WRONG_PASSWORD };
      expect((await confirm(confirmId, 'nope').expect(200)).body.redirectUrl).toBe(failed('account_locked'));
      expect(security.rows.get('ada@example.test')!.lockedUntil).toBeInstanceOf(Date);
    });

    describe('where the dashboard would ask for a human check', () => {
      const widget = { provider: 'turnstile', siteKey: 'site-key' };

      it("someone else's four wrong passwords do not lock the phone out: the check comes first, then the password counts", async () => {
        await start();
        security.set({ failedAttempts: 4, consecutiveFailed: 4 });
        const step = await allow();
        expect(step).toMatchObject({ next: 'password', challenge: widget });

        const without = await confirm(step.confirmId).expect(400);
        expect(without.body).toMatchObject({ code: 'human_check_required', details: { challenge: widget } });
        expect(http.post).not.toHaveBeenCalled();

        const { redirectUrl } = (await confirm(step.confirmId, PASSWORD, { turnstileToken: 'human' }).expect(200)).body;
        expect(codeOf(redirectUrl)).toMatch(/^[a-f0-9]{64}$/);
        expect(turnstile.assertHuman.mock.calls).toEqual([['human', expect.any(String), 'sign-in']]);
        expect(security.rows.get('ada@example.test')).toMatchObject({ failedAttempts: 0, consecutiveFailed: 0 });
      });

      it('a refused check never reaches the password, costs no try and is not a failed sign-in', async () => {
        await start();
        security.set({ failedAttempts: 4, consecutiveFailed: 4 });
        const { confirmId } = await allow();
        turnstile.assertHuman.mockRejectedValue(new BadRequestException({ code: 'captcha_expired', message: 'expired' }));
        for (let i = 0; i < 4; i++) {
          const res = await confirm(confirmId, PASSWORD, { turnstileToken: 'old' }).expect(400);
          expect(res.body).toMatchObject({ code: 'human_check_failed', details: { challenge: widget } });
        }
        expect(http.post).not.toHaveBeenCalled();
        expect(security.rows.get('ada@example.test')).toMatchObject({ failedAttempts: 4 });
        turnstile.assertHuman.mockResolvedValue(undefined);
        await confirm(confirmId, PASSWORD, { turnstileToken: 'human' }).expect(200);
      });

      it('it becomes due in the middle: the wrong password that reaches the limit brings the check along', async () => {
        await start();
        security.set({ failedAttempts: 3, consecutiveFailed: 3 });
        const step = await allow();
        expect(step.challenge).toBeNull();
        tokens = { fails: WRONG_PASSWORD };
        const res = await confirm(step.confirmId, 'nope').expect(400);
        expect(res.body).toMatchObject({ code: 'password_invalid', details: { triesLeft: 2, challenge: widget } });
        tokens = DEVICE;
        await confirm(step.confirmId).expect(400);
        expect(posted('/token')).toHaveLength(1);
      });

      it('it becomes due while this press waits for another one: asked for, nothing checked', async () => {
        await start();
        const { confirmId } = await allow();
        security.findUnique.mockResolvedValueOnce({ consecutiveFailed: 3, lockedUntil: null });
        security.set({ failedAttempts: 4, consecutiveFailed: 4 });
        expect((await confirm(confirmId).expect(400)).body.code).toBe('human_check_required');
        expect(http.post).not.toHaveBeenCalled();
        // The guard was given back.
        await confirm(confirmId, PASSWORD, { turnstileToken: 'human' }).expect(200);
      });

      it('without Turnstile it is the question of the sign-in page, and an answer works once', async () => {
        await start();
        Object.assign(turnstile, { enabled: false, siteKey: null });
        security.set({ failedAttempts: 4, consecutiveFailed: 4 });
        const { confirmId, challenge } = await allow();
        expect(challenge).toEqual({ provider: 'question', question: expect.stringMatching(/^\d \+ \d = \?$/) });
        const wrong = await confirm(confirmId, PASSWORD, { captchaAnswer: '99' }).expect(400);
        expect(wrong.body).toMatchObject({ code: 'human_check_failed', details: { challenge: { provider: 'question' } } });

        const answer = security.rows.get('ada@example.test')!.captchaAnswer;
        tokens = { fails: WRONG_PASSWORD };
        expect((await confirm(confirmId, 'nope', { captchaAnswer: answer }).expect(400)).body.code).toBe('password_invalid');
        tokens = DEVICE;
        security.rows.get('ada@example.test')!.captchaAnswer = 'another';
        expect((await confirm(confirmId, PASSWORD, { captchaAnswer: answer }).expect(400)).body.code).toBe('human_check_failed');
        expect(posted('/token')).toHaveLength(1);
      });
    });

    it('Keycloak does not answer: an error, and the request stays open', async () => {
      await start();
      const { confirmId } = await allow();
      tokens = { fails: { status: 503 } };
      // Not a try: the password was never looked at.
      for (let i = 0; i < 4; i++) expect((await confirm(confirmId)).status).toBe(503);
      tokens = DEVICE;
      await confirm(confirmId).expect(200);
    });

    it.each([
      ['Keycloak', () => void keycloak.separatePlatformOfflineSession.mockRejectedValue(new Error('ECONNREFUSED'))],
      [
        'Redis',
        () => {
          const { set } = redis;
          redis.set = async (k, v, s) => (k.includes('exchange') ? Promise.reject(new Error('no Redis')) : set(k, v, s));
        },
      ],
    ])('%s goes away after the password was right: the new session is ended, and the app is told', async (_what, goAway) => {
      await start();
      const { confirmId } = await allow();
      goAway();
      expect((await confirm(confirmId).expect(200)).body.redirectUrl).toBe(failed('session_not_created'));
      expect(ended()).toEqual([DEVICE.refresh_token]);
    });

    it('Redis goes away before the confirmation is spent: the new session is ended', async () => {
      await start();
      const { confirmId } = await allow();
      const { getdel } = redis;
      redis.getdel = () => Promise.reject(new Error('no Redis'));
      await confirm(confirmId).expect(500);
      expect(ended()).toEqual([DEVICE.refresh_token]);
      redis.getdel = getdel;
      await confirm(confirmId).expect(200);
    });

    it('any other refusal of Keycloak ends the request, never in another session', async () => {
      await start();
      const { confirmId } = await allow();
      tokens = { fails: { status: 400, data: { error: 'invalid_grant', error_description: 'Account is not fully set up' } } };
      expect((await confirm(confirmId).expect(200)).body.redirectUrl).toBe(failed('session_not_created'));
      expect(security.rows.size).toBe(0);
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

    it.each([
      // Whole seconds and another clock: a session may seem to start a little before the trip.
      ['back at once', 2_000, -5_000],
      ['back after 25 seconds', 25_000, -5_000],
      // A sign-in in another tab 40 seconds into the trip is newer than the trip, and still not this trip's session.
      ['back after two minutes', 120_000, 90_000],
    ])('%s: the session must have started within 30 seconds, and not before the trip', async (_what, after, notBefore) => {
      expect(MobileLoginService.earliestStart(1_000_000, 1_000_000 + after)).toBe(1_000_000 + notBefore);
      await start();
      socialOnly();
      const { url } = await allow();
      const t0 = 1_900_000_000_000;
      const { state } = await trip(url);
      const key = `platform_mobile_login_trip:${state}`;
      redis.store.set(key, JSON.stringify({ ...JSON.parse(redis.store.get(key)!), startedAt: t0 }));
      jest.spyOn(Date, 'now').mockReturnValue(t0 + after);
      await login.finishRoundTrip(state, 'kc-code');
      expect(keycloak.separatePlatformOfflineSession.mock.calls).toEqual([['u1', 'device-session', t0 + notBefore]]);
    });

    it('a session that cannot be told from a browser is not ended, and the log says that it stays', async () => {
      await start();
      socialOnly();
      const { state } = await trip((await allow()).url);
      keycloak.separatePlatformOfflineSession.mockRejectedValue(new Error('ECONNREFUSED'));
      expect(await login.finishRoundTrip(state, 'kc-code')).toBe(failed('session_not_created'));
      expect(ended()).toEqual([]);
      expect(logged.join('\n')).toContain('dropped without ending its session');
      expect(logged.join('\n')).not.toContain(DEVICE.refresh_token);
    });

    it.each([
      ['google', ['google'], 'google'],
      ['github', ['github'], 'github'],
      // Both linked, Google switched off on this installation.
      ['google', ['google', 'github'], 'github'],
    ] as const)('an account linked to %s %j that also has a password: the provider only, as on the dashboard', async (signOnMethod, linkedProviders, hint) => {
      await start();
      keycloak.getPlatformUserSignInMethodsById.mockResolvedValue({ signOnMethod, hasPasswordAuth: true, linkedProviders });
      if (hint !== signOnMethod) keycloak.getEnabledPlatformProviders.mockReturnValue([hint]);
      // Failed passwords and their lock are not about this account's way in.
      security.set({ failedAttempts: 10, consecutiveFailed: 10, lockedUntil: new Date(Date.now() + 60_000) });
      const step = await allow();
      expect(step).toEqual({ next: 'redirect', url: expect.any(String) });
      expect((await trip(step.url)).next.searchParams.get('kc_idp_hint')).toBe(hint);
      expect([...redis.store.keys()].filter((k) => k.includes('confirm'))).toEqual([]);
    });

    it('an account that signs in by password is not offered a provider', async () => {
      await start();
      expect(Object.keys(await allow()).sort()).toEqual(['challenge', 'confirmId', 'next', 'totp']);
      await post('use-provider', { id: 'a'.repeat(32) }, web()).expect(404);
    });

    it('its provider is switched off: no way around it with the password', async () => {
      await start();
      keycloak.getPlatformUserSignInMethodsById.mockResolvedValue({ signOnMethod: 'google', hasPasswordAuth: true, linkedProviders: ['google'] });
      keycloak.getEnabledPlatformProviders.mockReturnValue([]);
      expect(await allow()).toEqual({ next: 'redirect', url: failed('no_sign_in_method') });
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
    for (const [path, body] of [['authorize', { state }], ['deny', { state }], ['confirm', { id, password: 'x' }]] as const) {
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

  it('reading and denying a request, and the exchange, are limited to 120 a minute per address', async () => {
    await start();
    const state = 'a'.repeat(32);
    const from = (ip: string) => ({
      request: (user = 'u1') =>
        request(h.app.getHttpServer()).get(`/api/auth/mobile/request?state=${state}`).set('Authorization', `Bearer ${web(user)}`).set('X-Forwarded-For', ip),
      deny: (user = 'u1') => post('deny', { state }, web(user)).set('X-Forwarded-For', ip),
      exchange: () => post('exchange', { code: 'c'.repeat(43), nonce }).set('X-Forwarded-For', ip),
    });
    const [here, elsewhere] = [from('203.0.113.1'), from('203.0.113.2')];
    for (const route of ['request', 'deny', 'exchange'] as const) {
      for (let i = 0; i < 120; i++) await here[route]().expect(404);
      expect((await here[route]('u2').expect(429)).body.code).toBe('rate_limited');
      await elsewhere[route]().expect(404);
    }
  }, 30_000);

  it('an exchange over the limit does not spend the code', async () => {
    await start();
    const code = codeOf(await signIn());
    for (let i = 0; i < 120; i++) await post('exchange', { code: 'c'.repeat(43), nonce }).expect(404);
    await post('exchange', { code, nonce }).expect(429);
    await post('exchange', { code, nonce }).set('X-Forwarded-For', '203.0.113.2').expect(200);
  });

  it('switched off: every route answers 404 as if it did not exist', async () => {
    await start({ 'mobile.apiEnabled': false });
    expect(login.enabled).toBe(false);
    for (const path of ['start', 'authorize', 'deny', 'confirm', 'exchange']) {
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
