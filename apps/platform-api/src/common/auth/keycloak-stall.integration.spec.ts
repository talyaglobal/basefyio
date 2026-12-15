/**
 * The Keycloak call sites against a real HTTP server that plays Keycloak: answers normally, answers
 * 500, answers slowly, or never answers. Real sockets and real timers, with the timeouts shortened
 * through the environment so the suite stays fast.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../../modules/email/email.service', () => ({ EmailService: class {} }));
jest.mock('../../modules/billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../../modules/redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('../../modules/auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../../modules/organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));
jest.mock('../../modules/projects/project-auth-config.service', () => ({ ProjectAuthConfigService: class {} }));
jest.mock('../../modules/projects/project-mfa.service', () => ({ ProjectMfaService: class {} }));
jest.mock('../../modules/projects/imported-password.service', () => ({ ImportedPasswordService: class {} }));

import { Logger, UnauthorizedException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import axios from 'axios';
import * as http from 'http';
import { AddressInfo } from 'net';
import { generateKeyPairSync, createPublicKey, KeyObject } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { AuthService } from '../../modules/auth/auth.service';
import { ProjectSdkAuthService } from '../../modules/projects/project-sdk-auth.service';
import { ProjectJwtVerifier } from './project-jwt-verifier';
import {
  KEYCLOAK_UNAVAILABLE_CODE,
  KeycloakUnavailableError,
  isKeycloakUnavailable,
  keycloakBreaker,
  resetKeycloakResilienceForTests,
} from './keycloak-resilience';

type Mode = 'ok' | 'hang' | 'slow' | 'error500' | 'notfound' | 'nokeys';

/** A stand-in for Keycloak's token, userinfo and certs endpoints. */
class FakeKeycloak {
  mode: Mode = 'ok';
  slowMs = 0;
  received = 0;
  active = 0;
  maxActive = 0;
  jwks: { keys: unknown[] } = { keys: [] };
  /** Realms that never answer whatever the mode (one slow realm next to healthy ones). */
  hungRealms = new Set<string>();
  private server!: http.Server;
  private held: http.ServerResponse[] = [];

  async start(): Promise<string> {
    this.server = http.createServer((req, res) => {
      this.received++;
      this.active++;
      this.maxActive = Math.max(this.maxActive, this.active);
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        this.active--;
      };
      res.on('close', end);
      req.on('close', () => {
        if (res.writableEnded) end();
      });
      req.resume();
      const answer = () => {
        if (res.destroyed) return end();
        if (this.mode === 'error500') {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'unknown_error' }));
          return;
        }
        const path = (req.url || '').split('?')[0];
        if (path.endsWith('/protocol/openid-connect/certs')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(this.jwks));
        } else if (path.endsWith('/protocol/openid-connect/userinfo')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ sub: 'u1', email: 'ada@example.com', email_verified: true }));
        } else {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ access_token: 'h.e30.s', refresh_token: 'r2', expires_in: 300, token_type: 'Bearer' }));
        }
      };
      const realm = /\/realms\/([^/]+)/.exec(req.url || '')?.[1];
      if (this.mode === 'hang' || (realm && this.hungRealms.has(realm))) {
        this.held.push(res);
        return;
      }
      if (this.mode === 'notfound') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Realm does not exist' }));
        return;
      }
      if (this.mode === 'nokeys') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({}));
        return;
      }
      if (this.mode === 'slow') {
        setTimeout(answer, this.slowMs);
        return;
      }
      answer();
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  reset(): void {
    for (const res of this.held) res.destroy();
    this.held = [];
    this.received = 0;
    this.maxActive = 0;
    this.mode = 'ok';
    this.hungRealms.clear();
  }

  async stop(): Promise<void> {
    this.reset();
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

const ENV = {
  KEYCLOAK_TIMEOUT_AUTH_MS: '400',
  KEYCLOAK_TIMEOUT_ADMIN_MS: '400',
  KEYCLOAK_TIMEOUT_JWKS_MS: '400',
  KEYCLOAK_BREAKER_COOLDOWN_MS: '60000',
};

describe('Keycloak call sites against a stalled Keycloak', () => {
  const kc = new FakeKeycloak();
  let base = '';
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    base = await kc.start();
  });
  afterAll(async () => {
    await kc.stop();
  });
  beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    resetKeycloakResilienceForTests();
    kc.reset();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    for (const k of Object.keys(ENV)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetKeycloakResilienceForTests();
  });

  const config = () => ({
    get: (k: string) =>
      (({
        'keycloak.url': base,
        'keycloak.publicUrl': 'https://auth.example.test',
        'keycloak.adminClientId': 'admin-cli',
        publicApiUrl: 'https://api.example.test',
      }) as Record<string, string>)[k],
  });

  /** The dashboard's AuthService on the global axios (AuthModule's plain HttpModule). */
  function authService() {
    const prisma = {
      user: {
        findUnique: jest.fn(async () => ({ id: 'u1', mfaEnrolledAt: null, teamMembers: [] })),
        update: jest.fn(async () => ({})),
      },
      loginSecurityState: {
        upsert: jest.fn(async () => ({ consecutiveFailed: 0, lockedUntil: null })),
        update: jest.fn(async () => ({ failedAttempts: 1, consecutiveFailed: 1, lockedUntil: null })),
        findUnique: jest.fn(async () => ({ failedAttempts: 0, consecutiveFailed: 0 })),
      },
    };
    const keycloak = {
      getPlatformOAuthClientId: () => 'basefyio-platform',
      getPlatformUserEnabledById: jest.fn(async () => true),
      getPlatformUserSignInMethodsById: jest.fn(async () => ({
        authProvider: 'local',
        signOnMethod: 'local',
        linkedProviders: [],
        hasPasswordAuth: true,
      })),
      getPlatformUserForcePasswordChangeById: jest.fn(async () => false),
    };
    const svc: AuthService = new (AuthService as any)(config(), new HttpService(axios), keycloak, prisma, {}, {}, {}, {});
    (svc as any).touchLastLogin = () => undefined;
    return { svc, prisma };
  }

  /** The SDK auth service on its own axios instance (ProjectsModule registers HttpModule with options). */
  function sdkAuthService() {
    const prisma = {
      project: { findFirst: jest.fn(async () => ({ id: 'p1', name: 'P', keycloakRealm: 'realm-p1', anonKey: 'x' })) },
    };
    return new ProjectSdkAuthService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      new HttpService(axios.create({ timeout: 60_000 })),
      config() as any,
      {} as any,
      {} as any,
      {} as any,
    );
  }

  const elapsed = async <T>(p: Promise<T>) => {
    const t0 = Date.now();
    const result = await p.then(
      (value) => ({ value, error: undefined as any }),
      (error) => ({ value: undefined as T | undefined, error }),
    );
    return { ...result, ms: Date.now() - t0 };
  };

  describe('dashboard refresh (token endpoint)', () => {
    it('answers normally when Keycloak does', async () => {
      const { svc } = authService();
      await expect(svc.refresh('r1')).resolves.toMatchObject({ accessToken: 'h.e30.s', refreshToken: 'r2' });
    });

    it('a Keycloak that answers 500 is a 503 (the session is kept, never a 401), and does not open the circuit', async () => {
      kc.mode = 'error500';
      const { svc } = authService();
      for (let i = 0; i < 8; i++) {
        const err = await svc.refresh('r1').catch((e) => e);
        expect(err).toBeInstanceOf(KeycloakUnavailableError);
        expect(err.reason).toBe('server_error');
      }
      expect(keycloakBreaker('auth', 'master').state).toBe('closed');
    });

    it('a Keycloak that answers 400 (bad refresh token) is still a 401', async () => {
      kc.mode = 'notfound';
      const { svc } = authService();
      await expect(svc.refresh('r1')).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('a Keycloak that never answers gives a 503 within the timeout, not a 401 that signs the user out', async () => {
      kc.mode = 'hang';
      const { svc } = authService();
      const { error, ms } = await elapsed(svc.refresh('r1'));
      expect(error).toBeInstanceOf(KeycloakUnavailableError);
      expect(error.getStatus()).toBe(503);
      expect(error.getResponse()).toMatchObject({ code: KEYCLOAK_UNAVAILABLE_CODE });
      // One attempt, bounded by the 400 ms auth timeout: the second client is not tried.
      expect(ms).toBeLessThan(1_500);
      expect(kc.received).toBe(1);
    });

    it('slow but within the timeout succeeds; slower than the timeout is a 503', async () => {
      const { svc } = authService();
      kc.mode = 'slow';
      kc.slowMs = 100;
      await expect(svc.refresh('r1')).resolves.toMatchObject({ refreshToken: 'r2' });
      kc.slowMs = 900;
      const { error } = await elapsed(svc.refresh('r1'));
      expect(isKeycloakUnavailable(error)).toBe(true);
    });

    it('300 concurrent refreshes against a hung Keycloak: bounded in flight, all settle fast, circuit opens', async () => {
      kc.mode = 'hang';
      const { svc } = authService();
      const t0 = Date.now();
      const results = await Promise.all(Array.from({ length: 300 }, () => svc.refresh('r1').catch((e) => e)));
      const ms = Date.now() - t0;

      expect(results.every((e) => isKeycloakUnavailable(e))).toBe(true);
      // Never more than the per-class cap (64) at Keycloak at once; the rest failed fast.
      expect(kc.maxActive).toBeLessThanOrEqual(64);
      expect(kc.received).toBeLessThanOrEqual(64);
      expect(ms).toBeLessThan(2_000);
      expect(keycloakBreaker('auth', 'master').state).toBe('open');
      expect(keycloakBreaker('auth', 'master').inFlight).toBe(0);

      // While open: no request reaches Keycloak and the answer takes milliseconds.
      const before = kc.received;
      const { error, ms: openMs } = await elapsed(svc.refresh('r1'));
      expect(error.reason).toBe('circuit_open');
      expect(error.retryAfterSeconds).toBeGreaterThan(1);
      expect(openMs).toBeLessThan(50);
      expect(kc.received).toBe(before);
    });
  });

  describe('dashboard login (password grant)', () => {
    it('a hung Keycloak is a 503 and does not count as a failed sign-in', async () => {
      kc.mode = 'hang';
      const { svc, prisma } = authService();
      const { error, ms } = await elapsed(svc.login('ada@example.com', 'pw'));
      expect(isKeycloakUnavailable(error)).toBe(true);
      expect(ms).toBeLessThan(1_500);
      const counted = prisma.loginSecurityState.update.mock.calls.some(
        (c: any[]) => c[0]?.data?.failedAttempts?.increment === 1,
      );
      expect(counted).toBe(false);
    });
  });

  describe('dashboard login, Keycloak answering 5xx', () => {
    it('a 500 on the password grant is a 503 and does not count as a failed sign-in', async () => {
      kc.mode = 'error500';
      const { svc, prisma } = authService();
      const err = await svc.login('ada@example.com', 'pw').catch((e) => e);
      expect(isKeycloakUnavailable(err)).toBe(true);
      const counted = prisma.loginSecurityState.update.mock.calls.some(
        (c: any[]) => c[0]?.data?.failedAttempts?.increment === 1,
      );
      expect(counted).toBe(false);
    });
  });

  describe('SDK auth (userinfo and refresh on the projects HttpService instance)', () => {
    it('userinfo against a hung Keycloak is a 503 within the timeout, never a user', async () => {
      kc.mode = 'hang';
      const sdk = sdkAuthService();
      const { value, error, ms } = await elapsed(sdk.me('p1', 'some-token'));
      expect(value).toBeUndefined();
      expect(isKeycloakUnavailable(error)).toBe(true);
      expect(ms).toBeLessThan(1_500);
    });

    it('userinfo when Keycloak answers', async () => {
      const sdk = sdkAuthService();
      (sdk as any).keycloak = { listUserFederatedIdentities: async () => [] };
      await expect(sdk.me('p1', 'some-token')).resolves.toMatchObject({ id: 'u1', email: 'ada@example.com' });
    });

    it('refresh against a hung Keycloak is a 503, Keycloak answering 500 is a 503 too, 404 stays a 401', async () => {
      const sdk = sdkAuthService();
      kc.mode = 'notfound';
      await expect(sdk.refresh('p1', 'r1')).rejects.toBeInstanceOf(UnauthorizedException);
      kc.mode = 'error500';
      expect(isKeycloakUnavailable(await sdk.refresh('p1', 'r1').catch((e) => e))).toBe(true);
      kc.mode = 'hang';
      const { error } = await elapsed(sdk.refresh('p1', 'r1'));
      expect(isKeycloakUnavailable(error)).toBe(true);
    });
  });

  describe('one slow realm next to healthy ones', () => {
    it('a realm that never answers opens its own circuit only; other realms and master keep answering', async () => {
      kc.hungRealms.add('realm-slow');
      const prisma = {
        project: {
          findFirst: jest.fn(async ({ where }: any) => ({ id: where.id, name: 'P', keycloakRealm: `realm-${where.id}`, anonKey: 'x' })),
        },
      };
      const sdk = new ProjectSdkAuthService(
        prisma as any, {} as any, {} as any, {} as any,
        new HttpService(axios.create()), config() as any, {} as any, {} as any, {} as any,
      );
      const slow = await Promise.all(Array.from({ length: 60 }, () => sdk.refresh('slow', 'r').catch((e) => e)));
      expect(slow.every((e) => isKeycloakUnavailable(e))).toBe(true);
      expect(keycloakBreaker('auth', 'realm-slow').state).toBe('open');
      // The per-realm cap (KEYCLOAK_BREAKER_MAX_INFLIGHT, 48).
      expect(kc.maxActive).toBeLessThanOrEqual(48);

      const { value, ms } = await elapsed(sdk.refresh('fast', 'r'));
      expect(value).toMatchObject({ refreshToken: 'r2' });
      expect(ms).toBeLessThan(200);
      const { svc } = authService();
      await expect(svc.refresh('r1')).resolves.toMatchObject({ refreshToken: 'r2' });
    });
  });

  describe('access-token verification (local, against cached keys)', () => {
    const REALM = 'realm-p1';
    const ISSUER = `https://auth.example.test/realms/${REALM}`;
    let privateKey: KeyObject;
    let otherKey: KeyObject;

    beforeAll(() => {
      ({ privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }));
      ({ privateKey: otherKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }));
    });

    beforeEach(() => {
      const jwk = createPublicKey(privateKey).export({ format: 'jwk' });
      kc.jwks = { keys: [{ ...jwk, kid: 'k1', use: 'sig', alg: 'RS256' }] };
    });

    const sign = (claims: Record<string, unknown>, opts: { key?: KeyObject; kid?: string; expiresIn?: number } = {}) =>
      jwt.sign(
        { typ: 'Bearer', azp: `${REALM}-anon`, sub: 'u1', ...claims },
        (opts.key ?? privateKey).export({ format: 'pem', type: 'pkcs8' }),
        { algorithm: 'RS256', keyid: opts.kid ?? 'k1', issuer: ISSUER, expiresIn: opts.expiresIn ?? 600 },
      );

    const verifier = () => new ProjectJwtVerifier(config() as any, new HttpService(axios.create()));

    it('with keys cached, a stalled Keycloak is never asked: valid tokens verify, bad ones are refused', async () => {
      const v = verifier();
      await expect(v.verify(sign({}), REALM)).resolves.toMatchObject({ sub: 'u1' });

      kc.mode = 'hang';
      const before = kc.received;
      const { value, ms } = await elapsed(v.verify(sign({}), REALM));
      expect(value).toMatchObject({ sub: 'u1' });
      expect(ms).toBeLessThan(100);
      expect(kc.received).toBe(before);

      // Expired, signed by another key under the same kid, or for another issuer: refused.
      await expect(v.verify(sign({}, { expiresIn: -10 }), REALM)).resolves.toBeNull();
      await expect(v.verify(sign({}, { key: otherKey }), REALM)).resolves.toBeNull();
      await expect(v.verify(sign({ azp: 'other-client' }), REALM)).resolves.toBeNull();
    });

    it('after the key cache expires, a stalled Keycloak still lets valid tokens verify (last fetched keys) and refuses invalid ones', async () => {
      // A first instance fetches the key set while Keycloak answers.
      await expect(verifier().verify(sign({}), REALM)).resolves.toMatchObject({ sub: 'u1' });

      kc.mode = 'hang';
      // A second instance has an empty key cache: the state after the 10-minute cache expired.
      const v = verifier();
      const { value, ms } = await elapsed(v.verify(sign({}), REALM));
      expect(value).toMatchObject({ sub: 'u1' });
      expect(ms).toBeLessThan(1_500);

      await expect(v.verify(sign({}, { expiresIn: -10 }), REALM)).resolves.toBeNull();
      await expect(v.verify(sign({}, { key: otherKey }), REALM)).resolves.toBeNull();
      // A kid Keycloak never published cannot be verified while Keycloak is down: refused, not accepted.
      await expect(v.verify(sign({}, { kid: 'unknown-kid' }), REALM)).resolves.toBeNull();
    });

    it('with no key set ever fetched, a stalled Keycloak is a 503 for the token (never accepted, never called invalid)', async () => {
      kc.mode = 'hang';
      const { value, error, ms } = await elapsed(verifier().verify(sign({}), REALM));
      expect(value).toBeUndefined();
      expect(isKeycloakUnavailable(error)).toBe(true);
      expect(ms).toBeLessThan(1_500);
    });

    it('stale keys older than KEYCLOAK_JWKS_STALE_MAX_MS are not used: 503, not accepted', async () => {
      await expect(verifier().verify(sign({}), REALM)).resolves.toMatchObject({ sub: 'u1' });
      kc.mode = 'hang';
      const realNow = Date.now;
      // One hour and a second later (the default maximum is one hour).
      jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 60 * 60 * 1000 + 1_000);
      const token = jwt.sign(
        { typ: 'Bearer', azp: `${REALM}-anon`, sub: 'u1', exp: Math.floor(Date.now() / 1000) + 600 },
        privateKey.export({ format: 'pem', type: 'pkcs8' }),
        { algorithm: 'RS256', keyid: 'k1', issuer: ISSUER },
      );
      const { value, error } = await elapsed(verifier().verify(token, REALM));
      expect(value).toBeUndefined();
      expect(isKeycloakUnavailable(error)).toBe(true);
    });

    it('a deleted realm (404 on the key set) or an answer without keys gets no stale keys: the token is refused', async () => {
      await expect(verifier().verify(sign({}), REALM)).resolves.toMatchObject({ sub: 'u1' });
      kc.mode = 'notfound';
      await expect(verifier().verify(sign({}), REALM)).resolves.toBeNull();
      kc.mode = 'nokeys';
      await expect(verifier().verify(sign({}), REALM)).resolves.toBeNull();
    });

    it('a key set request Keycloak answers with an error (500) is not replaced by stale keys', async () => {
      await expect(verifier().verify(sign({}), REALM)).resolves.toMatchObject({ sub: 'u1' });
      kc.mode = 'error500';
      // 500 is an answer, not an outage: no stale keys.
      await expect(verifier().verify(sign({}), REALM)).resolves.toBeNull();
    });

    it('the public JWKS route serves the cached key set while Keycloak is stalled', async () => {
      const v = verifier();
      const fresh = await v.getJwks(REALM);
      expect(fresh.keys).toHaveLength(1);
      kc.mode = 'hang';
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + ProjectJwtVerifier.JWKS_TTL_MS + 1_000);
      const { value, ms } = await elapsed(v.getJwks(REALM));
      expect(value).toEqual(fresh);
      expect(ms).toBeLessThan(1_500);
    });
  });
});
