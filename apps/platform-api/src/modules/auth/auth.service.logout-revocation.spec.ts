/**
 * Dashboard sign-out refuses the signed-out session's access tokens at once (QA 2026-12-19): before
 * this, POST /auth/logout only ended the Keycloak session by refresh token, and the access token
 * held before the sign-out kept working on the platform API until it expired.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import 'reflect-metadata';
import { generateKeyPairSync } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { of, throwError } from 'rxjs';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { KeycloakUnavailableError } from '../../common/auth/keycloak-resilience';

const keyPair = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
const realmKey = keyPair();
const otherKey = keyPair();

function accessToken(sid: string, opts: { expiresIn?: number; key?: string } = {}) {
  return jwt.sign(
    { sub: 'kc-1', email: 'a@example.test', typ: 'Bearer', azp: 'basefyio-platform', sid },
    opts.key ?? realmKey.privateKey,
    { algorithm: 'RS256', keyid: 'k1', expiresIn: opts.expiresIn ?? 1800 },
  );
}

/** Keycloak refresh tokens are HS512-signed with a realm secret the API does not hold. */
function refreshToken(sid: string, azp = 'basefyio-platform') {
  return jwt.sign({ sub: 'kc-1', typ: 'Refresh', azp, sid }, 'realm-secret', { algorithm: 'HS512' });
}

const claimsOf = (token: string) => jwt.decode(token) as Record<string, unknown>;

function sharedRedis(opts: { failWrites?: boolean } = {}) {
  const data = new Map<string, string>();
  const durable = {
    get: jest.fn(async (k: string) => data.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => {
      if (opts.failWrites) throw new Error('redis down');
      data.set(k, v);
    }),
  };
  return { redis: { durable: () => durable } as any, durable, data };
}

type KeycloakAnswer = 'ok' | 400 | 503 | 'down';

function build(redis: any, keycloakAnswers: KeycloakAnswer[] = ['ok']) {
  const values: Record<string, string> = {
    'keycloak.url': 'http://kc.invalid',
    'keycloak.adminClientId': 'admin-cli',
    appUrl: 'https://app.example.test',
  };
  const config = { get: (k: string) => values[k] };
  const answers = [...keycloakAnswers];
  const http = {
    post: jest.fn(() => {
      const a = answers.length > 1 ? answers.shift()! : answers[0];
      if (a === 'ok') return of({ data: {} });
      if (a === 'down') return throwError(() => new KeycloakUnavailableError('keycloak-auth', 'timeout', 5));
      return throwError(() => Object.assign(new Error(`HTTP ${a}`), { response: { status: a } }));
    }),
  };
  const keycloak = { getPlatformOAuthClientId: () => 'basefyio-platform' };
  const svc: AuthService = new (AuthService as any)(config, http, keycloak, {}, {}, {}, redis, {});
  (svc as any).signOutKeyLookup = async (kid: string) => {
    if (kid !== 'k1') throw new Error('unknown key');
    return realmKey.publicKey;
  };
  for (const level of ['error', 'warn', 'log'] as const) {
    jest.spyOn((svc as any).logger, level).mockImplementation(() => undefined);
  }
  return { svc, http };
}

/** Another API pod reading the same Redis. */
function pod(redis: any) {
  const config = { get: (k: string) => (k === 'keycloak.url' ? 'http://kc.invalid' : undefined) };
  const s = new JwtStrategy(config as any, { user: { findUnique: jest.fn(async () => null) } } as any, redis);
  jest.spyOn((s as any).logger, 'warn').mockImplementation(() => undefined);
  return s;
}

describe('dashboard sign-out refuses the session access tokens', () => {
  it('bearer only: the same access token is refused right after, another session is not touched', async () => {
    const { redis } = sharedRedis();
    const { svc, http } = build(redis);
    const token = accessToken('sess-a');
    await expect(pod(redis).validate(claimsOf(token))).resolves.toMatchObject({ sub: 'kc-1' });

    await expect(svc.logout(undefined, undefined, undefined, token)).resolves.toMatchObject({ message: 'Logged out' });

    await expect(pod(redis).validate(claimsOf(token))).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(pod(redis).validate(claimsOf(accessToken('sess-b')))).resolves.toMatchObject({ sid: 'sess-b' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('refresh token only: once Keycloak accepted it, its session access tokens are refused', async () => {
    const { redis } = sharedRedis();
    const { svc, http } = build(redis, ['ok']);
    await svc.logout(refreshToken('sess-r'));
    expect(http.post).toHaveBeenCalledTimes(1);
    await expect(pod(redis).validate(claimsOf(accessToken('sess-r')))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refresh token Keycloak refuses (expired, already ended): no 500, and its unverified session id is not recorded', async () => {
    const { redis, durable } = sharedRedis();
    const { svc, http } = build(redis, [400]);
    await expect(svc.logout(refreshToken('victim'))).resolves.toMatchObject({ message: 'Logged out' });
    expect(http.post).toHaveBeenCalledTimes(2); // issuing client first, then the other one
    expect(durable.set).not.toHaveBeenCalled();
    await expect(pod(redis).validate(claimsOf(accessToken('victim')))).resolves.toMatchObject({ sid: 'victim' });
  });

  it('repeated sign-out is idempotent', async () => {
    const { redis } = sharedRedis();
    const { svc } = build(redis, ['ok', 400]);
    const token = accessToken('sess-a');
    const rt = refreshToken('sess-a');
    await expect(svc.logout(rt, undefined, undefined, token)).resolves.toMatchObject({ message: 'Logged out' });
    await expect(svc.logout(rt, undefined, undefined, token)).resolves.toMatchObject({ message: 'Logged out' });
    await expect(svc.logout(undefined, undefined, undefined, token)).resolves.toMatchObject({ message: 'Logged out' });
    await expect(pod(redis).validate(claimsOf(token))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('an already expired bearer still signs its session out, without an error', async () => {
    const { redis } = sharedRedis();
    const { svc } = build(redis);
    await expect(svc.logout(undefined, undefined, undefined, accessToken('sess-x', { expiresIn: -60 }))).resolves.toMatchObject({
      message: 'Logged out',
    });
    await expect(pod(redis).validate(claimsOf(accessToken('sess-x')))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('a bearer that does not verify (foreign key, garbage) records nothing', async () => {
    const { redis, durable } = sharedRedis();
    const { svc } = build(redis);
    await svc.logout(undefined, undefined, undefined, accessToken('victim', { key: otherKey.privateKey }));
    await svc.logout(undefined, undefined, undefined, 'not-a-jwt');
    await svc.logout(undefined, undefined, undefined, refreshToken('victim'));
    expect(durable.set).not.toHaveBeenCalled();
  });

  it('the bearer session is recorded before Keycloak is asked, so Keycloak being down still refuses it', async () => {
    const { redis, durable } = sharedRedis();
    const { svc, http } = build(redis, ['down']);
    const token = accessToken('sess-a');
    await expect(svc.logout(refreshToken('sess-a'), undefined, undefined, token)).resolves.toMatchObject({
      message: 'Logged out',
    });
    expect(durable.set.mock.invocationCallOrder[0]).toBeLessThan(http.post.mock.invocationCallOrder[0]);
    await expect(pod(redis).validate(claimsOf(token))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refresh token only and Keycloak down: 503 (nothing could be signed out), nothing recorded', async () => {
    for (const answer of ['down', 503] as const) {
      const { redis, durable } = sharedRedis();
      const { svc } = build(redis, [answer]);
      await expect(svc.logout(refreshToken('sess-r'))).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(durable.set).not.toHaveBeenCalled();
    }
  });

  it('Redis down: the sign-out still ends the Keycloak session and answers', async () => {
    const { redis } = sharedRedis({ failWrites: true });
    const { svc, http } = build(redis, ['ok']);
    await expect(svc.logout(refreshToken('sess-a'), undefined, undefined, accessToken('sess-a'))).resolves.toMatchObject({
      message: 'Logged out',
    });
    expect(http.post).toHaveBeenCalledTimes(1);
  });

  it('the controller passes the Authorization bearer and accepts a body without refresh token', async () => {
    const authService = { logout: jest.fn(async () => ({ message: 'Logged out' })) };
    const controller = new AuthController(authService as any, {} as any, {} as any, {} as any, {} as any);
    const req = { headers: { authorization: 'Bearer abc.def.ghi' } } as any;
    await controller.logout(req, undefined, undefined, undefined);
    expect(authService.logout).toHaveBeenCalledWith(undefined, undefined, undefined, 'abc.def.ghi');
    authService.logout.mockClear();
    await expect(controller.logout({ headers: {} } as any, undefined)).resolves.toEqual({ message: 'Logged out' });
    expect(authService.logout).not.toHaveBeenCalled();
  });
});
