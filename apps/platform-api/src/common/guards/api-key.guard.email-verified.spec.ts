/**
 * SEC-1218-7 — a user token whose address was never confirmed is no identity on a project that
 * requires confirmation.
 *
 * Attack: sign up through the facade with the victim's address, skip the confirmation, then ask
 * Keycloak's token endpoint directly (grant_type=password, client_id=<realm>-anon). The token is
 * genuine (right realm, right client, right key) but says email=<victim>, email_verified=false.
 * These tests run the guard's real verifier with only the key fetch stubbed.
 */
import { generateKeyPairSync } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { ForbiddenException } from '@nestjs/common';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const KID = 'kid-1';

jest.mock('jwks-rsa', () => ({
  JwksClient: jest.fn().mockImplementation(() => ({
    getSigningKey: jest.fn(async (kid: string) => {
      if (kid !== KID) throw new Error('unknown kid');
      return { getPublicKey: () => PUBLIC_PEM };
    }),
  })),
}));

import { ApiKeyGuard } from './api-key.guard';
import { requireEmailVerifyMemo } from '../auth/unverified-email-token';

const REALM = 'bf-demo';
const PUBLIC_URL = 'https://auth.example.test';
const PROJECT = { id: 'p1', anonKey: 'anon-key', serviceKey: 'svc-key', keycloakRealm: REALM, status: 'ACTIVE' };

function setup(opts: { authConfig?: { requireEmailVerify: boolean } | null | Error; env?: Record<string, string>; scope?: string } = {}) {
  const env: Record<string, string> = {
    'keycloak.publicUrl': PUBLIC_URL,
    'keycloak.url': 'http://kc:8080',
    ...(opts.env ?? {}),
  };
  const findUnique = jest.fn(async () => {
    if (opts.authConfig instanceof Error) throw opts.authConfig;
    return opts.authConfig === undefined ? { requireEmailVerify: true } : opts.authConfig;
  });
  const prisma = {
    project: { findFirst: jest.fn().mockResolvedValue(PROJECT) },
    projectAuthConfig: { findUnique },
  };
  const guard = new ApiKeyGuard(
    prisma as any,
    { get: jest.fn((k: string) => env[k]) } as any,
    { getAllAndOverride: jest.fn().mockReturnValue(opts.scope) } as any,
  );
  return { guard, findUnique };
}

function ctx(token: string, url = '/api/rest/v1/notes') {
  const req: any = { method: 'GET', url, originalUrl: url, headers: { apikey: 'anon-key', authorization: `Bearer ${token}` } };
  return {
    req,
    context: {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => undefined,
      getClass: () => undefined,
    } as any,
  };
}

/** What Keycloak's password grant on `<realm>-anon` hands out (email scope: email + email_verified). */
function userToken(overrides: Record<string, unknown> = {}) {
  return jwt.sign(
    {
      sub: '11111111-2222-4333-8444-555555555555',
      azp: `${REALM}-anon`,
      typ: 'Bearer',
      scope: 'openid email profile',
      email: 'victim@example.com',
      email_verified: false,
      preferred_username: 'victim@example.com',
      ...overrides,
    },
    privateKey,
    { algorithm: 'RS256', keyid: KID, issuer: `${PUBLIC_URL}/realms/${REALM}`, expiresIn: 1800 },
  );
}

beforeEach(() => requireEmailVerifyMemo.forget());

describe('ApiKeyGuard — unconfirmed address (SEC-1218-7)', () => {
  it('a confirmed user is an authenticated user, and the project setting is not even read', async () => {
    const { guard, findUnique } = setup();
    const { context, req } = ctx(userToken({ email_verified: true }));
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
    expect(req.apiKeyPayload.jwtClaims.email).toBe('victim@example.com');
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('the attack token counts as the anon key alone when the project requires confirmation', async () => {
    const { guard, findUnique } = setup({ authConfig: { requireEmailVerify: true } });
    const { context, req } = ctx(userToken());
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.apiKeyPayload).toMatchObject({ projectId: 'p1', role: 'anon', dbRole: 'anon' });
    expect(req.apiKeyPayload.jwtClaims).toBeUndefined();
    expect(findUnique).toHaveBeenCalledWith({ where: { projectId: 'p1' }, select: { requireEmailVerify: true } });
  });

  it('a token without email_verified is no confirmation either', async () => {
    const { guard } = setup();
    const { context, req } = ctx(userToken({ email_verified: undefined }));
    await guard.canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('anon');
  });

  it("is refused on a route that needs a signed-in user", async () => {
    const { guard } = setup({ scope: 'authenticated' });
    const { context } = ctx(userToken());
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a project with no auth config row gets the default (confirmation required)', async () => {
    const { guard } = setup({ authConfig: null });
    const { context, req } = ctx(userToken());
    await guard.canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('anon');
  });

  it('a project that does not require confirmation keeps today\'s behaviour', async () => {
    const { guard } = setup({ authConfig: { requireEmailVerify: false } });
    const { context, req } = ctx(userToken());
    await guard.canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
    expect(req.apiKeyPayload.jwtClaims.email).toBe('victim@example.com');
  });

  it('a failed settings read never turns the token into a user', async () => {
    const { guard } = setup({ authConfig: new Error('db down') });
    const { context, req } = ctx(userToken());
    await guard.canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('anon');
  });

  it('anonymous users (placeholder address) and tokens without an address are untouched', async () => {
    const a = setup();
    const anon = ctx(userToken({ email: 'anon_0123456789abcdef@anonymous.invalid', is_anonymous: true }));
    await a.guard.canActivate(anon.context);
    expect(anon.req.apiKeyPayload.dbRole).toBe('authenticated');

    const noEmail = ctx(userToken({ email: undefined, email_verified: undefined, preferred_username: 'x_handle' }));
    await a.guard.canActivate(noEmail.context);
    expect(noEmail.req.apiKeyPayload.dbRole).toBe('authenticated');
    expect(a.findUnique).not.toHaveBeenCalled();
  });

  it('the native SDK\'s own-account routes still see the session (verify-email, sign-out)', async () => {
    const { guard } = setup();
    for (const url of ['/api/rest/v1/auth/verify-email', '/api/rest/v1/auth/signout?scope=local']) {
      const { context, req } = ctx(userToken(), url);
      await guard.canActivate(context);
      expect(req.apiKeyPayload.dbRole).toBe('authenticated');
    }
  });

  it('a path that only contains those words elsewhere is not an own-account route', async () => {
    const { guard } = setup();
    for (const url of [
      '/api/storage/v1/object/public/bucket/rest/v1/auth/x',
      '/api/rest/v1/notes?next=/rest/v1/auth/x',
      '/api/rest/v1/auth',
    ]) {
      const { context, req } = ctx(userToken(), url);
      await guard.canActivate(context);
      expect(req.apiKeyPayload.dbRole).toBe('anon');
    }
  });

  it('EMAIL_VERIFIED_TOKEN_CHECK=log admits the token (documented opt-out)', async () => {
    const { guard } = setup({ env: { EMAIL_VERIFIED_TOKEN_CHECK: 'log' } });
    const { context, req } = ctx(userToken());
    await guard.canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
  });

  it('the setting is read once per project for a while, not on every request', async () => {
    const { guard, findUnique } = setup();
    for (let i = 0; i < 3; i++) await guard.canActivate(ctx(userToken()).context);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
