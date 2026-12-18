/**
 * #533 / #537 item 2 — which database role a signed-in project user gets on POST /api/sql/execute
 * (the route basefyio-js uses), through the guard chain that serves it: JwtOrApiKeyGuard tries the
 * Bearer token as a dashboard session first (it is signed by the project realm, not the platform
 * one, so that fails) and then the project key with the token, through ApiKeyGuard.
 *
 * The report: a password user's token ran as `anon`, while an anonymous user's token ran as
 * `authenticated`. The chain gives a confirmed address `authenticated` with its `sub`; only a token
 * whose `email_verified` is not true, on a project that requires confirmation (SEC-1218-7), counts
 * as the anon key. An upgraded anonymous user on such a project is exactly that until confirmed.
 */
import { generateKeyPairSync } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { UnauthorizedException } from '@nestjs/common';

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
import { JwtOrApiKeyGuard } from './jwt-or-apikey.guard';
import { requireEmailVerifyMemo } from '../auth/unverified-email-token';

const REALM = 'bf-qa';
const PUBLIC_URL = 'https://auth.example.test';
const PROJECT = { id: 'p1', anonKey: 'anon-key', serviceKey: 'svc-key', keycloakRealm: REALM, status: 'ACTIVE' };
const SUB = '11111111-2222-4333-8444-555555555555';

function chain(requireEmailVerify: boolean) {
  const env: Record<string, string> = { 'keycloak.publicUrl': PUBLIC_URL, 'keycloak.url': 'http://kc:8080' };
  const prisma = {
    project: { findFirst: jest.fn().mockResolvedValue(PROJECT) },
    projectAuthConfig: { findUnique: jest.fn().mockResolvedValue({ requireEmailVerify }) },
  };
  const apiKeyGuard = new ApiKeyGuard(
    prisma as any,
    { get: jest.fn((k: string) => env[k]) } as any,
    { getAllAndOverride: jest.fn().mockReturnValue(undefined) } as any,
  );
  // The dashboard strategy reads the platform realm's keys only; a project token fails there.
  const jwtGuard = { canActivate: jest.fn().mockRejectedValue(new UnauthorizedException()) };
  return new JwtOrApiKeyGuard(jwtGuard as any, apiKeyGuard);
}

function sqlRequest(token: string) {
  const req: any = {
    method: 'POST',
    url: '/api/sql/execute',
    originalUrl: '/api/sql/execute',
    headers: { apikey: 'anon-key', authorization: `Bearer ${token}` },
    body: { projectId: 'p1', query: 'select current_user, auth.uid()::text as uid' },
    query: {},
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as any;
  return { req, context };
}

/** What the realm's `-anon` client hands out for a password grant (email scope on). */
function token(claims: Record<string, unknown>) {
  return jwt.sign(
    { sub: SUB, azp: `${REALM}-anon`, typ: 'Bearer', role: 'authenticated', aud: ['authenticated', 'account'], ...claims },
    privateKey,
    { algorithm: 'RS256', keyid: KID, issuer: `${PUBLIC_URL}/realms/${REALM}`, expiresIn: 1800 },
  );
}

beforeEach(() => requireEmailVerifyMemo.forget());

describe('POST /api/sql/execute — database role of a signed-in project user (#533, #537)', () => {
  it('a password user with a confirmed address runs as authenticated, with its sub', async () => {
    const { req, context } = sqlRequest(token({ email: 'qa.user1@example.com', email_verified: true }));
    await expect(chain(true).canActivate(context)).resolves.toBe(true);
    expect(req.apiKeyPayload).toMatchObject({ projectId: 'p1', dbRole: 'authenticated' });
    expect(req.apiKeyPayload.jwtClaims.sub).toBe(SUB);
  });

  it('an anonymous user (placeholder address) runs as authenticated', async () => {
    const { req, context } = sqlRequest(
      token({ email: `anon_${'a'.repeat(16)}@anonymous.invalid`, email_verified: false, is_anonymous: true }),
    );
    await chain(true).canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
  });

  it('the same user after upgrade, address not yet confirmed, counts as the anon key (SEC-1218-7)', async () => {
    const { req, context } = sqlRequest(token({ email: 'qa.anon.up@example.com', email_verified: false }));
    await chain(true).canActivate(context);
    expect(req.apiKeyPayload).toMatchObject({ dbRole: 'anon', role: 'anon' });
    expect(req.apiKeyPayload.jwtClaims).toBeUndefined();
  });

  it('an unconfirmed address is a user where the project does not require confirmation', async () => {
    const { req, context } = sqlRequest(token({ email: 'qa.g11c@example.com', email_verified: false }));
    await chain(false).canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
  });

  it('a token that does not verify is refused, never run as anon', async () => {
    const forged = jwt.sign({ sub: SUB, azp: `${REALM}-anon`, email_verified: true }, 'not-the-key');
    const { context } = sqlRequest(forged);
    await expect(chain(true).canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
