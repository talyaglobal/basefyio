/**
 * A refresh token is valid only for the client that issued it. refresh() tries the issuing client
 * (the token's `azp`) first so a password login costs one Keycloak call, not a rejected one plus a
 * retry; the other client remains the fallback and an unreadable token keeps the old order.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import { UnauthorizedException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { AuthService } from './auth.service';

const config = {
  get: (k: string) => ({ 'keycloak.url': 'http://kc', 'keycloak.adminClientId': 'admin-cli' } as Record<string, string>)[k],
};
const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const ACCESS = jwt({ sub: 'u1' });
const OK = { data: { access_token: ACCESS, refresh_token: 'r2', expires_in: 300 } };

/** `accepts` = the clients Keycloak would accept the token for. */
function build(accepts: string[]) {
  const calls: string[] = [];
  const http = {
    post: jest.fn((_url: string, body: string) => {
      const client = new URLSearchParams(body).get('client_id') as string;
      calls.push(client);
      return accepts.includes(client) ? of(OK) : throwError(() => ({ response: { status: 400 } }));
    }),
  };
  const keycloak = { getPlatformOAuthClientId: () => 'kolaybase-platform' };
  const svc: AuthService = new (AuthService as any)(config, http, keycloak, {}, {}, {}, {}, {}, {});
  (svc as any).touchLastLogin = jest.fn();
  return { svc, calls };
}

describe('AuthService.refresh client order', () => {
  it('asks the admin client first for a token it issued', async () => {
    const { svc, calls } = build(['admin-cli']);
    await svc.refresh(jwt({ azp: 'admin-cli' }));
    expect(calls).toEqual(['admin-cli']);
  });

  it('asks the platform client first for an OAuth token', async () => {
    const { svc, calls } = build(['kolaybase-platform']);
    await svc.refresh(jwt({ azp: 'kolaybase-platform' }));
    expect(calls).toEqual(['kolaybase-platform']);
  });

  it('keeps the old order, with fallback, for an unreadable token', async () => {
    const { svc, calls } = build(['admin-cli']);
    await svc.refresh('opaque');
    expect(calls).toEqual(['kolaybase-platform', 'admin-cli']);
  });

  it('falls back to the other client when the claim names the wrong one', async () => {
    const { svc, calls } = build(['kolaybase-platform']);
    await svc.refresh(jwt({ azp: 'admin-cli' }));
    expect(calls).toEqual(['admin-cli', 'kolaybase-platform']);
  });

  it('still rejects a token neither client accepts', async () => {
    const { svc } = build([]);
    await expect(svc.refresh(jwt({ azp: 'admin-cli' }))).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('AuthService.refresh with a token that names no subject (Keycloak 26 lightweight tokens)', () => {
  const answer = (access: object, refresh: string) => of({ data: { access_token: jwt(access), refresh_token: refresh, expires_in: 300 } });
  const setup = (posts: Array<() => unknown>) => {
    const sent: string[] = [];
    const http = {
      post: jest.fn((_url: string, body: string) => {
        sent.push(new URLSearchParams(body).get('refresh_token') as string);
        return posts[sent.length - 1]();
      }),
    };
    const keycloak = { getPlatformOAuthClientId: () => 'kolaybase-platform', ensureFullSignInTokens: jest.fn(async () => undefined) };
    const svc: AuthService = new (AuthService as any)(config, http, keycloak, {}, {}, {}, {}, {}, {});
    (svc as any).touchLastLogin = jest.fn();
    return { svc, sent, keycloak };
  };
  const token = jwt({ azp: 'admin-cli' });

  it('repairs the client and answers with a full token', async () => {
    const { svc, sent, keycloak } = setup([() => answer({ exp: 1 }, 'r2'), () => answer({ exp: 1, sub: 'u1' }, 'r3')]);
    await expect(svc.refresh(token)).resolves.toMatchObject({ accessToken: jwt({ exp: 1, sub: 'u1' }), refreshToken: 'r3' });
    expect(keycloak.ensureFullSignInTokens).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([token, 'r2']);
  });

  it('does not touch the client for a full token', async () => {
    const { svc, keycloak } = setup([() => answer({ exp: 1, sub: 'u1' }, 'r2')]);
    await svc.refresh(token);
    expect(keycloak.ensureFullSignInTokens).not.toHaveBeenCalled();
  });

  it('keeps what Keycloak sent when the repair fails', async () => {
    const { svc } = setup([() => answer({ exp: 1 }, 'r2'), () => throwError(() => new Error('down'))]);
    await expect(svc.refresh(token)).resolves.toMatchObject({ refreshToken: 'r2' });
  });
});
