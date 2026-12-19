import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { SupabaseAuthCompatService } from './supabase-auth-compat.service';
import { ProjectSdkAuthService } from './project-sdk-auth.service';

/**
 * Security tick 2026-12-19 (L1): a sign-out answered 204 and recorded no revocation when Keycloak
 * failed, so the session's access tokens kept working on REST and realtime. The record is now
 * written from the VERIFIED access token before Keycloak is asked, and a Keycloak that is down
 * (5xx, timeout, no answer) makes a refresh-token sign-out a 503 instead of a silent 204.
 */
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims: Record<string, unknown>) => `${b64url({ alg: 'HS256' })}.${b64url(claims)}.sig`;
const down = () => Object.assign(new Error('502'), { response: { status: 502, data: {} } });

function build() {
  const svc: any = Object.create(SupabaseAuthCompatService.prototype);
  svc.logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  svc.getProject = jest.fn(async () => ({ id: 'p1', keycloakRealm: 'proj-r' }));
  svc.sdkAuth = { revokeRefreshToken: jest.fn(async () => true) };
  svc.keycloak = {
    revokeUserSession: jest.fn().mockRejectedValue(down()),
    listUserSessions: jest.fn().mockRejectedValue(down()),
    logoutAllUserSessions: jest.fn().mockRejectedValue(down()),
  };
  const set = jest.fn(async () => undefined);
  svc.redis = { durable: () => ({ set }) };
  return { svc, set };
}

const status = (err: unknown) => (err instanceof HttpException ? err.getStatus() : undefined);

describe('logout records the revocation before Keycloak is asked (L1)', () => {
  it('local: the session is recorded even when Keycloak fails, and before the Keycloak call', async () => {
    const { svc, set } = build();
    await svc.logout('p1', { sub: 'u1', sid: 's1' }, 'local');
    expect(set).toHaveBeenCalledWith('bf:revoked:sid:proj-r:s1', '1', expect.any(Number));
    expect(set.mock.invocationCallOrder[0]).toBeLessThan(svc.keycloak.revokeUserSession.mock.invocationCallOrder[0]);
  });

  it('global: the user is recorded even when Keycloak fails, and before the Keycloak call', async () => {
    const { svc, set } = build();
    await svc.logout('p1', { sub: 'u1', sid: 's1' }, 'global').catch(() => undefined);
    expect(set).toHaveBeenCalledWith('bf:revoked:sub:proj-r:u1', expect.any(String), expect.any(Number));
    expect(set.mock.invocationCallOrder[0]).toBeLessThan(svc.keycloak.logoutAllUserSessions.mock.invocationCallOrder[0]);
  });

  it('others: sessions Keycloak cannot list are not reported as ended (503, not 204)', async () => {
    const { svc, set } = build();
    const err = await svc.logout('p1', { sub: 'u1', sid: 's1' }, 'others').catch((e: unknown) => e);
    expect(status(err)).toBe(503);
    expect(set).not.toHaveBeenCalled();
  });

  it('others: the other sessions are recorded before Keycloak ends them', async () => {
    const { svc, set } = build();
    svc.keycloak.listUserSessions = jest.fn(async () => [{ id: 's1' }, { id: 's2' }]);
    await svc.logout('p1', { sub: 'u1', sid: 's1' }, 'others');
    expect(set).toHaveBeenCalledWith('bf:revoked:sid:proj-r:s2', '1', expect.any(Number));
    expect(set).not.toHaveBeenCalledWith('bf:revoked:sid:proj-r:s1', '1', expect.any(Number));
    expect(set.mock.invocationCallOrder[0]).toBeLessThan(svc.keycloak.revokeUserSession.mock.invocationCallOrder[0]);
  });
});

describe('a global sign-out with only the access token while Keycloak is down (L1, remaining)', () => {
  it.each([
    ['a 5xx', down()],
    ['a timeout', Object.assign(new Error('timeout of 5000ms exceeded'), { code: 'ECONNABORTED' })],
    ['no answer', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
  ])('answers 503 for %s, after recording the user', async (_label, failure) => {
    for (const scope of ['global', undefined]) {
      const { svc, set } = build();
      svc.keycloak.logoutAllUserSessions = jest.fn().mockRejectedValue(failure);
      const err = await svc.logout('p1', { sub: 'u1', sid: 's1' }, scope).catch((e: unknown) => e);
      expect(status(err)).toBe(503);
      expect(set).toHaveBeenCalledWith('bf:revoked:sub:proj-r:u1', expect.any(String), expect.any(Number));
      expect(set.mock.invocationCallOrder[0]).toBeLessThan(svc.keycloak.logoutAllUserSessions.mock.invocationCallOrder[0]);
    }
  });

  it('signOutSdk global without a refresh token answers 503 too', async () => {
    const { svc, set } = build();
    const err = await svc.signOutSdk('p1', { sub: 'u1', sid: 's1' }, 'global').catch((e: unknown) => e);
    expect(status(err)).toBe(503);
    expect(set).toHaveBeenCalledWith('bf:revoked:sub:proj-r:u1', expect.any(String), expect.any(Number));
  });

  it('a Keycloak answer that is not an outage (user already gone, 404) still signs out with no error', async () => {
    const { svc, set } = build();
    svc.keycloak.logoutAllUserSessions = jest.fn().mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404, data: {} } }));
    await expect(svc.logout('p1', { sub: 'u1', sid: 's1' }, 'global')).resolves.toBeUndefined();
    expect(set).toHaveBeenCalled();
  });

  it('a local sign-out keeps answering without error when Keycloak fails (recorded already)', async () => {
    const { svc } = build();
    await expect(svc.logout('p1', { sub: 'u1', sid: 's1' }, 'local')).resolves.toBeUndefined();
  });

  it('a revocation that cannot be written is logged as an error and the sign-out goes on', async () => {
    const { svc } = build();
    svc.redis = { durable: () => ({ set: jest.fn().mockRejectedValue(new Error('redis down')) }) };
    svc.keycloak.logoutAllUserSessions = jest.fn(async () => undefined);
    await expect(svc.logout('p1', { sub: 'u1', sid: 's1' }, 'global')).resolves.toBeUndefined();
    expect(svc.logger.error).toHaveBeenCalledWith(expect.stringMatching(/Could not record a signed-out session/));
    expect(svc.keycloak.logoutAllUserSessions).toHaveBeenCalled();
  });
});

describe('signOutSdk with a refresh token while Keycloak is down (L1)', () => {
  it('asks revokeRefreshToken to fail loudly when Keycloak is unavailable', async () => {
    const { svc } = build();
    const rt = jwt({ azp: 'proj-r-anon', typ: 'Refresh', sid: 's1' });
    await svc.signOutSdk('p1', undefined, 'local', rt);
    expect(svc.sdkAuth.revokeRefreshToken).toHaveBeenCalledWith('proj-r', 'proj-r-anon', rt, { failIfUnavailable: true });
  });

  it('records the access token\'s session first, then answers 503', async () => {
    const { svc, set } = build();
    svc.sdkAuth.revokeRefreshToken = jest.fn().mockRejectedValue(new ServiceUnavailableException());
    const rt = jwt({ azp: 'proj-r-anon', typ: 'Refresh', sid: 's1' });
    const err = await svc.signOutSdk('p1', { sub: 'u1', sid: 's1' }, 'local', rt).catch((e: unknown) => e);
    expect(status(err)).toBe(503);
    expect(set).toHaveBeenCalledWith('bf:revoked:sid:proj-r:s1', '1', expect.any(Number));
  });

  it('global records the user first, then answers 503', async () => {
    const { svc, set } = build();
    svc.sdkAuth.revokeRefreshToken = jest.fn().mockRejectedValue(new ServiceUnavailableException());
    const rt = jwt({ azp: 'proj-r-anon', typ: 'Refresh', sid: 's1' });
    const err = await svc.signOutSdk('p1', { sub: 'u1', sid: 's1' }, 'global', rt).catch((e: unknown) => e);
    expect(status(err)).toBe(503);
    expect(set).toHaveBeenCalledWith('bf:revoked:sub:proj-r:u1', expect.any(String), expect.any(Number));
  });

  it('never records a session id read from a refresh token Keycloak did not confirm', async () => {
    const { svc, set } = build();
    svc.sdkAuth.revokeRefreshToken = jest.fn().mockRejectedValue(new ServiceUnavailableException());
    const rt = jwt({ azp: 'proj-r-anon', typ: 'Refresh', sid: 'someone-else' });
    const err = await svc.signOutSdk('p1', undefined, 'local', rt).catch((e: unknown) => e);
    expect(status(err)).toBe(503);
    expect(set).not.toHaveBeenCalled();
  });
});

describe('ProjectSdkAuthService.revokeRefreshToken tells "Keycloak down" from "token refused" (L1)', () => {
  function sdk(post: jest.Mock) {
    const svc: any = Object.create(ProjectSdkAuthService.prototype);
    svc.logger = { warn: jest.fn() };
    svc.config = { get: () => 'http://kc' };
    svc.http = { post };
    return svc as ProjectSdkAuthService;
  }

  it('true when Keycloak ended the session', async () => {
    await expect(sdk(jest.fn(() => of({ status: 204 }))).revokeRefreshToken('r', 'c', 't', { failIfUnavailable: true })).resolves.toBe(true);
  });

  it('false for a token Keycloak refuses (400)', async () => {
    const refused = Object.assign(new Error('400'), { response: { status: 400, data: { error: 'invalid_grant' } } });
    await expect(sdk(jest.fn(() => throwError(() => refused))).revokeRefreshToken('r', 'c', 't', { failIfUnavailable: true })).resolves.toBe(false);
  });

  it.each([
    ['a 5xx', Object.assign(new Error('502'), { response: { status: 502, data: {} } })],
    ['a timeout', Object.assign(new Error('timeout of 5000ms exceeded'), { code: 'ECONNABORTED' })],
    ['no answer', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
  ])('503 for %s', async (_label, failure) => {
    const err = await sdk(jest.fn(() => throwError(() => failure)))
      .revokeRefreshToken('r', 'c', 't', { failIfUnavailable: true })
      .catch((e: unknown) => e);
    expect(status(err)).toBe(503);
  });

  it('best-effort callers keep getting false', async () => {
    await expect(sdk(jest.fn(() => throwError(() => down()))).revokeRefreshToken('r', 'c', 't')).resolves.toBe(false);
  });
});
