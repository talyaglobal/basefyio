import { UnauthorizedException } from '@nestjs/common';
import { throwError } from 'rxjs';
import { ProjectSdkAuthService } from './project-sdk-auth.service';

/** SEC-58: a reused refresh token is recorded as signed out before Keycloak is asked to end it. */
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const R0 = `${b64url({ alg: 'HS512' })}.${b64url({ typ: 'Refresh', sid: 'sess-1' })}.sig`;
const stale = () =>
  Object.assign(new Error('400'), {
    response: { status: 400, data: { error: 'invalid_grant', error_description: 'Stale token' } },
  });

function build(opts: { keycloakFails?: boolean; recordFails?: boolean } = {}) {
  const calls: string[] = [];
  const rotations = new Map<string, string>();
  const revoked = new Map<string, string>();
  const svc: any = Object.create(ProjectSdkAuthService.prototype);
  svc.logger = { warn: jest.fn(), log: jest.fn() };
  svc.config = { get: (k: string) => (k === 'keycloak.url' ? 'http://kc.test' : undefined) };
  svc.http = { post: jest.fn(() => throwError(() => stale())) };
  svc.redis = {
    getClient: () => ({
      set: async (k: string, v: string, _ex: string, _ttl: number, nx?: string) => {
        if (nx && rotations.has(k)) return null;
        rotations.set(k, v);
        return 'OK';
      },
      get: async (k: string) => rotations.get(k) ?? null,
      del: async (k: string) => rotations.delete(k),
    }),
    durable: () => ({
      set: async (k: string, v: string) => {
        calls.push('record');
        if (opts.recordFails) throw new Error('redis down');
        revoked.set(k, v);
      },
      mget: async () => [],
    }),
  };
  svc.keycloak = {
    revokeUserSession: jest.fn(async () => {
      calls.push('keycloak');
      if (opts.keycloakFails) throw new Error('keycloak delete failed');
    }),
  };
  return { svc, calls, revoked };
}

describe('refresh token reuse ends the session (SEC-58)', () => {
  it('writes the revocation record before the Keycloak delete', async () => {
    const { svc, calls, revoked } = build();
    await expect(svc.refreshInRealm('r', 'r-anon', R0)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(calls).toEqual(['record', 'keycloak']);
    expect([...revoked.keys()]).toEqual(['bf:revoked:sid:r:sess-1']);
    expect(svc.keycloak.revokeUserSession).toHaveBeenCalledWith('r', 'sess-1');
  });

  it('keeps the record when the Keycloak delete fails, and refuses the token as before', async () => {
    const { svc, calls, revoked } = build({ keycloakFails: true });
    await expect(svc.refreshInRealm('r', 'r-anon', R0)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(calls).toEqual(['record', 'keycloak']);
    expect(revoked.has('bf:revoked:sid:r:sess-1')).toBe(true);
    expect(svc.logger.warn).toHaveBeenCalledWith(expect.stringContaining('Could not end session sess-1'));
  });

  it('still ends the Keycloak session when the record cannot be written', async () => {
    const { svc, calls } = build({ recordFails: true });
    await expect(svc.refreshInRealm('r', 'r-anon', R0)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(calls).toEqual(['record', 'keycloak']);
    expect(svc.logger.warn).toHaveBeenCalledWith(expect.stringContaining('Could not end session sess-1'));
  });
});
