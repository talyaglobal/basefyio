import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { SupabaseAuthCompatService } from './supabase-auth-compat.service';

/** POST /rest/v1/auth/signout — what basefyio-js signOut() calls (#247). */
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims: Record<string, unknown>) => `${b64url({ alg: 'HS256' })}.${b64url(claims)}.sig`;

function build() {
  const svc: any = Object.create(SupabaseAuthCompatService.prototype);
  svc.logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  svc.getProject = jest.fn(async () => ({ id: 'p1', keycloakRealm: 'proj-r' }));
  svc.sdkAuth = { revokeRefreshToken: jest.fn(async () => undefined) };
  svc.keycloak = {
    revokeUserSession: jest.fn(async () => undefined),
    listUserSessions: jest.fn(async () => [{ id: 's1' }, { id: 's2' }]),
    logoutAllUserSessions: jest.fn(async () => undefined),
  };
  return svc;
}

describe('SupabaseAuthCompatService.signOutSdk', () => {
  it('revokes the refresh token with the client that issued it, no access token needed', async () => {
    const svc = build();
    const rt = jwt({ azp: 'proj-r-anon-aal2', typ: 'Refresh' });
    await svc.signOutSdk('p1', undefined, 'local', rt);
    expect(svc.sdkAuth.revokeRefreshToken).toHaveBeenCalledWith('proj-r', 'proj-r-anon-aal2', rt, { failIfUnavailable: true });
    expect(svc.keycloak.logoutAllUserSessions).not.toHaveBeenCalled();
  });

  it('falls back to the realm public client for a token from elsewhere', async () => {
    const svc = build();
    const rt = jwt({ azp: 'some-other-client' });
    await svc.signOutSdk('p1', undefined, 'local', rt);
    expect(svc.sdkAuth.revokeRefreshToken).toHaveBeenCalledWith('proj-r', 'proj-r-anon', rt, { failIfUnavailable: true });
  });

  it('ends only the access token session for local without a refresh token', async () => {
    const svc = build();
    await svc.signOutSdk('p1', { sub: 'u1', sid: 's1' }, 'local');
    expect(svc.keycloak.revokeUserSession).toHaveBeenCalledWith('proj-r', 's1');
    expect(svc.keycloak.logoutAllUserSessions).not.toHaveBeenCalled();
  });

  it('never ends every session when a local sign-out has no session id', async () => {
    const svc = build();
    await svc.signOutSdk('p1', { sub: 'u1' }, 'local');
    expect(svc.keycloak.logoutAllUserSessions).not.toHaveBeenCalled();
    expect(svc.keycloak.revokeUserSession).not.toHaveBeenCalled();
  });

  it('global and others need the user and do what they say', async () => {
    const svc = build();
    await expect(svc.signOutSdk('p1', undefined, 'global')).rejects.toBeInstanceOf(UnauthorizedException);
    await svc.signOutSdk('p1', { sub: 'u1', sid: 's1' }, 'others');
    expect(svc.keycloak.revokeUserSession).toHaveBeenCalledWith('proj-r', 's2');
    expect(svc.keycloak.revokeUserSession).not.toHaveBeenCalledWith('proj-r', 's1');
    await svc.signOutSdk('p1', { sub: 'u1' }, 'global');
    expect(svc.keycloak.logoutAllUserSessions).toHaveBeenCalledWith('proj-r', 'u1');
  });

  it('refuses a local sign-out with neither token', async () => {
    const svc = build();
    await expect(svc.signOutSdk('p1', undefined, 'local')).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('sign-out records the ended sessions for the REST API (#445)', () => {
  it('local, others and global each record what they ended', async () => {
    const svc = build();
    const set = jest.fn(async () => undefined);
    svc.redis = { durable: () => ({ set }) };
    await svc.signOutSdk('p1', { sub: 'u1', sid: 's1' }, 'local');
    expect(set).toHaveBeenCalledWith('bf:revoked:sid:proj-r:s1', '1', expect.any(Number));
    set.mockClear();
    await svc.signOutSdk('p1', { sub: 'u1', sid: 's1' }, 'others');
    expect(set).toHaveBeenCalledWith('bf:revoked:sid:proj-r:s2', '1', expect.any(Number));
    expect(set).not.toHaveBeenCalledWith('bf:revoked:sid:proj-r:s1', '1', expect.any(Number));
    set.mockClear();
    await svc.signOutSdk('p1', { sub: 'u1' }, 'global');
    expect(set).toHaveBeenCalledWith('bf:revoked:sub:proj-r:u1', expect.any(String), expect.any(Number));
  });

  it('still signs out when the record cannot be written', async () => {
    const svc = build();
    svc.redis = { durable: () => ({ set: jest.fn().mockRejectedValue(new Error('down')) }) };
    await expect(svc.signOutSdk('p1', { sub: 'u1' }, 'global')).resolves.toBeUndefined();
    expect(svc.keycloak.logoutAllUserSessions).toHaveBeenCalled();
  });
});

describe('sign-out by refresh token and scope others (#543)', () => {
  function withRedis(revokeAccepted: boolean) {
    const svc = build();
    svc.sdkAuth.revokeRefreshToken = jest.fn(async () => revokeAccepted);
    const set = jest.fn(async () => undefined);
    svc.redis = { durable: () => ({ set }) };
    return { svc, set };
  }

  it('a refresh-token sign-out refuses that session\'s access tokens on REST and realtime too', async () => {
    const { svc, set } = withRedis(true);
    const rt = jwt({ azp: 'proj-r-anon', typ: 'Refresh', sid: 'sess-9' });
    await svc.signOutSdk('p1', { sub: 'u1', sid: 'sess-9' }, 'local', rt);
    expect(set).toHaveBeenCalledWith('bf:revoked:sid:proj-r:sess-9', '1', expect.any(Number));
  });

  it('records nothing for a refresh token Keycloak did not accept (a forged session id ends nothing)', async () => {
    const { svc, set } = withRedis(false);
    const rt = jwt({ azp: 'proj-r-anon', typ: 'Refresh', sid: 'someone-else' });
    await svc.signOutSdk('p1', undefined, 'local', rt);
    expect(set).not.toHaveBeenCalled();
  });

  it('a refused refresh token still ends the access token\'s own session', async () => {
    const { svc, set } = withRedis(false);
    const rt = jwt({ azp: 'proj-r-anon', typ: 'Refresh', sid: 'gone' });
    await svc.signOutSdk('p1', { sub: 'u1', sid: 's1' }, 'local', rt);
    expect(svc.keycloak.revokeUserSession).toHaveBeenCalledWith('proj-r', 's1');
    expect(set).toHaveBeenCalledWith('bf:revoked:sid:proj-r:s1', '1', expect.any(Number));
    expect(set).not.toHaveBeenCalledWith('bf:revoked:sid:proj-r:gone', '1', expect.any(Number));
  });

  it('others keeps the current session even when its refresh token is in the body', async () => {
    const { svc, set } = withRedis(true);
    const rt = jwt({ azp: 'proj-r-anon', typ: 'Refresh', sid: 's1' });
    await svc.signOutSdk('p1', { sub: 'u1', sid: 's1' }, 'others', rt);
    expect(svc.sdkAuth.revokeRefreshToken).not.toHaveBeenCalled();
    expect(svc.keycloak.revokeUserSession).toHaveBeenCalledWith('proj-r', 's2');
    expect(svc.keycloak.revokeUserSession).not.toHaveBeenCalledWith('proj-r', 's1');
    expect(set).not.toHaveBeenCalledWith('bf:revoked:sid:proj-r:s1', '1', expect.any(Number));
  });

  it('others with a token that names no session ends nothing', async () => {
    const { svc } = withRedis(true);
    await expect(svc.signOutSdk('p1', { sub: 'u1' }, 'others')).rejects.toBeInstanceOf(BadRequestException);
    expect(svc.keycloak.revokeUserSession).not.toHaveBeenCalled();
    expect(svc.keycloak.logoutAllUserSessions).not.toHaveBeenCalled();
  });

  it('reads the session id from session_state when a token has no sid', async () => {
    const { svc, set } = withRedis(true);
    await svc.signOutSdk('p1', { sub: 'u1', session_state: 's1' }, 'local');
    expect(svc.keycloak.revokeUserSession).toHaveBeenCalledWith('proj-r', 's1');
    expect(set).toHaveBeenCalledWith('bf:revoked:sid:proj-r:s1', '1', expect.any(Number));
  });
});
