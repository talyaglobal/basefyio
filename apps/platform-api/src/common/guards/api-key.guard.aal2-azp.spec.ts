/**
 * SEC-1218-22 — a user token is admitted only from the realm's two public clients, and its aal2
 * claim only when the API minted the session.
 *
 * Attack: with a victim's password, POST grant_type=password&client_id=<realm>-anon-aal2 (or a
 * browser sign-in on that public client) to the realm's token endpoint and get a token that says
 * aal=aal2 / amr=totp without a second factor; or use the realm's own `admin-cli` client. The
 * token is genuine (right realm, right key). These tests run the guard's and the verifier's real
 * verification with only the key fetch stubbed.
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
import { ProjectJwtVerifier } from '../auth/project-jwt-verifier';
import { requireEmailVerifyMemo } from '../auth/unverified-email-token';

const REALM = 'bf-demo';
const PUBLIC_URL = 'https://auth.example.test';
const PROJECT = { id: 'p1', anonKey: 'anon-key', serviceKey: 'svc-key', keycloakRealm: REALM, status: 'ACTIVE' };

function setup(env: Record<string, string> = {}) {
  const values: Record<string, string> = { 'keycloak.publicUrl': PUBLIC_URL, 'keycloak.url': 'http://kc:8080', ...env };
  const config = { get: jest.fn((k: string) => values[k]) } as any;
  const prisma = {
    project: { findFirst: jest.fn().mockResolvedValue(PROJECT) },
    projectAuthConfig: { findUnique: jest.fn().mockResolvedValue({ requireEmailVerify: true }) },
  };
  const guard = new ApiKeyGuard(prisma as any, config, { getAllAndOverride: jest.fn().mockReturnValue(undefined) } as any);
  const verifier = new ProjectJwtVerifier(config, undefined as any);
  return { guard, verifier };
}

function ctx(token: string, apikey = 'anon-key', url = '/api/rest/v1/notes') {
  const req: any = { method: 'GET', url, originalUrl: url, headers: { apikey, authorization: `Bearer ${token}` } };
  return {
    req,
    context: { switchToHttp: () => ({ getRequest: () => req }), getHandler: () => undefined, getClass: () => undefined } as any,
  };
}

/** A token as Keycloak signs it for this realm; `azp: undefined` leaves the claim out. */
function token(claims: Record<string, unknown>) {
  const payload: Record<string, unknown> = {
    sub: '11111111-2222-4333-8444-555555555555',
    typ: 'Bearer',
    email: 'victim@example.com',
    email_verified: true,
    role: 'authenticated',
    ...claims,
  };
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  return jwt.sign(payload, privateKey, { algorithm: 'RS256', keyid: KID, issuer: `${PUBLIC_URL}/realms/${REALM}`, expiresIn: 600 });
}

const anon = (extra: Record<string, unknown> = {}) => token({ azp: `${REALM}-anon`, aal: 'aal1', ...extra });
/** What a password grant or browser sign-in on the aal2 client hands out: aal2 claims, no marker. */
const unmintedAal2 = (extra: Record<string, unknown> = {}) =>
  token({ azp: `${REALM}-anon-aal2`, aal: 'aal2', amr: [{ method: 'totp' }], ...extra });
/** What the API's mint (impersonation + code exchange) hands out: the session note is in bf_mint. */
const mintedAal2 = () => unmintedAal2({ bf_mint: 'c0ffee00-0000-4000-8000-000000000001' });

beforeEach(() => requireEmailVerifyMemo.forget());

describe('ApiKeyGuard — token client and aal2 (SEC-1218-22)', () => {
  it('an aal1 token of <realm>-anon is an authenticated user, unchanged', async () => {
    const { guard } = setup();
    const { context, req } = ctx(anon());
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
    expect(req.apiKeyPayload.jwtClaims).toMatchObject({ azp: `${REALM}-anon`, aal: 'aal1' });
  });

  it('a minted aal2 token keeps aal2 and amr', async () => {
    const { guard } = setup();
    const { context, req } = ctx(mintedAal2());
    await guard.canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
    expect(req.apiKeyPayload.jwtClaims).toMatchObject({ aal: 'aal2', amr: [{ method: 'totp' }] });
  });

  it('the attack: an unminted aal2 token is the same user at aal1 (RLS aal2 policies do not pass)', async () => {
    const { guard } = setup();
    const { context, req } = ctx(unmintedAal2());
    await guard.canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
    expect(req.apiKeyPayload.jwtClaims.aal).toBe('aal1');
    expect(req.apiKeyPayload.jwtClaims.amr).toBeUndefined();
    expect(req.apiKeyPayload.jwtClaims.sub).toBe('11111111-2222-4333-8444-555555555555');
  });

  it.each(['admin-cli', 'account-console', 'security-admin-console', `${REALM}-service`])(
    'a token of the realm client %s is refused like a forged one',
    async (azp) => {
      const { guard } = setup();
      const { context } = ctx(token({ azp }));
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it('a token without azp is refused', async () => {
    const { guard } = setup();
    await expect(guard.canActivate(ctx(token({ azp: undefined })).context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('PROJECT_TOKEN_AZP_CHECK=log admits a foreign-client token (rollback switch)', async () => {
    const { guard } = setup({ PROJECT_TOKEN_AZP_CHECK: 'log' });
    const { context, req } = ctx(token({ azp: 'admin-cli' }));
    await guard.canActivate(context);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
  });

  it('AAL2_CLIENT_HARDENING=log and =off keep an unminted aal2 token at aal2 (rollback switch)', async () => {
    for (const mode of ['log', 'off']) {
      const { guard } = setup({ AAL2_CLIENT_HARDENING: mode });
      const { context, req } = ctx(unmintedAal2());
      await guard.canActivate(context);
      expect(req.apiKeyPayload.jwtClaims.aal).toBe('aal2');
    }
  });

  it('the service key still ignores the Bearer, whatever client it names', async () => {
    const { guard } = setup();
    const { context, req } = ctx(token({ azp: 'admin-cli' }), 'svc-key');
    await guard.canActivate(context);
    expect(req.apiKeyPayload).toMatchObject({ role: 'service', dbRole: 'service_role', jwtClaims: undefined });
  });

  it('SEC-1218-7 is kept: an unconfirmed address on a minted aal2 token still counts as the anon key alone', async () => {
    const { guard } = setup();
    const { context, req } = ctx(unmintedAal2({ email_verified: false, bf_mint: 'x' }));
    await guard.canActivate(context);
    expect(req.apiKeyPayload).toMatchObject({ role: 'anon', dbRole: 'anon', jwtClaims: undefined });
  });
});

describe('ProjectJwtVerifier — token client and aal2 (SEC-1218-22)', () => {
  it('accepts both public clients, minted aal2 as aal2', async () => {
    const { verifier } = setup();
    await expect(verifier.verify(anon(), REALM)).resolves.toMatchObject({ aal: 'aal1' });
    await expect(verifier.verify(mintedAal2(), REALM)).resolves.toMatchObject({ aal: 'aal2', amr: [{ method: 'totp' }] });
  });

  it('reads an unminted aal2 token as aal1, so GoTrue unenroll of a verified factor is refused', async () => {
    const { verifier } = setup();
    const claims = await verifier.verify(unmintedAal2(), REALM);
    expect(claims).toMatchObject({ aal: 'aal1' });
    expect(claims!.amr).toBeUndefined();
  });

  it('refuses another client and a missing azp (no log mode here: it already refused other clients)', async () => {
    const { verifier } = setup({ PROJECT_TOKEN_AZP_CHECK: 'log' });
    await expect(verifier.verify(token({ azp: 'admin-cli' }), REALM)).resolves.toBeNull();
    await expect(verifier.verify(token({ azp: undefined }), REALM)).resolves.toBeNull();
  });

  it('AAL2_CLIENT_HARDENING=off keeps the old reading', async () => {
    const { verifier } = setup({ AAL2_CLIENT_HARDENING: 'off' });
    await expect(verifier.verify(unmintedAal2(), REALM)).resolves.toMatchObject({ aal: 'aal2' });
  });
});
