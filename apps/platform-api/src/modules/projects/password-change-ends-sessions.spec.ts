import { BadRequestException } from '@nestjs/common';
import { ProjectAuthController } from './project-auth.controller';
import { SupabaseAuthCompatService } from './supabase-auth-compat.service';

/**
 * #585: a password set by an administrator left the user's sessions working (access token and
 * refresh token both kept going). The dashboard's reset-password, the dashboard's PATCH (which
 * dropped `password` without a word) and the service-key admin update now end every session.
 */

function controller(env: Record<string, string> = {}) {
  const projects = { findOne: jest.fn().mockResolvedValue({ id: 'p1', keycloakRealm: 'bf-p1' }) };
  const keycloak = {
    resetRealmUserPassword: jest.fn().mockResolvedValue(undefined),
    logoutAllUserSessions: jest.fn().mockResolvedValue(undefined),
    updateRealmUser: jest.fn().mockResolvedValue(undefined),
  };
  const authConfig = { getOrCreate: jest.fn().mockResolvedValue({ minPasswordLength: 8 }) };
  const config = { get: jest.fn((k: string) => env[k]) };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const store = { set: jest.fn().mockResolvedValue(undefined) };
  const redis = { durable: () => store };
  const c = new ProjectAuthController(
    projects as any, keycloak as any, authConfig as any, config as any, activity as any, {} as any,
    undefined, undefined, redis as any,
  );
  return { c, keycloak, store };
}

describe('#585 dashboard reset-password', () => {
  it('sets the password and ends every session, in Keycloak and on the REST API', async () => {
    const { c, keycloak, store } = controller();
    const before = Date.now();
    await c.resetUserPassword('p1', 'u1', { newPassword: 'NewPassw0rd!' });
    expect(keycloak.resetRealmUserPassword).toHaveBeenCalledWith('bf-p1', 'u1', 'NewPassw0rd!');
    expect(keycloak.logoutAllUserSessions).toHaveBeenCalledWith('bf-p1', 'u1');
    expect(store.set).toHaveBeenCalledTimes(1);
    const [key, cutoff] = store.set.mock.calls[0];
    expect(key).toContain('bf-p1');
    expect(key).toContain('u1');
    // Tokens issued before this second are refused; one minted afterwards is not.
    expect(Number(cutoff)).toBeLessThan(before);
    expect(Number(cutoff)).toBeGreaterThan(before - 1001);
  });

  it('a Keycloak failure while ending sessions is logged, the reset still answers and the record is written', async () => {
    const { c, keycloak, store } = controller();
    keycloak.logoutAllUserSessions.mockRejectedValueOnce(new Error('down'));
    await expect(c.resetUserPassword('p1', 'u1', { newPassword: 'NewPassw0rd!' })).resolves.toMatchObject({
      message: 'Password reset successfully',
    });
    expect(store.set).toHaveBeenCalled();
  });

  it('SESSION_REVOKE_ON_CREDENTIAL_CHANGE=off keeps the sessions', async () => {
    const { c, keycloak, store } = controller({ SESSION_REVOKE_ON_CREDENTIAL_CHANGE: 'off' });
    await c.resetUserPassword('p1', 'u1', { newPassword: 'NewPassw0rd!' });
    expect(keycloak.resetRealmUserPassword).toHaveBeenCalled();
    expect(keycloak.logoutAllUserSessions).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });
});

describe('#585 dashboard PATCH users/:id with a password', () => {
  it('sets the password (it used to be dropped) and ends every session', async () => {
    const { c, keycloak } = controller();
    await c.updateUser('p1', 'u1', { firstName: 'Ada', password: 'NewPassw0rd!' });
    const fields = keycloak.updateRealmUser.mock.calls[0][2];
    expect(fields).toEqual({ firstName: 'Ada' });
    expect(keycloak.resetRealmUserPassword).toHaveBeenCalledWith('bf-p1', 'u1', 'NewPassw0rd!');
    expect(keycloak.logoutAllUserSessions).toHaveBeenCalledWith('bf-p1', 'u1');
  });

  it('a short password is a 400 before anything changes', async () => {
    const { c, keycloak } = controller();
    await expect(c.updateUser('p1', 'u1', { firstName: 'Ada', password: 'short' })).rejects.toBeInstanceOf(BadRequestException);
    expect(keycloak.updateRealmUser).not.toHaveBeenCalled();
    expect(keycloak.resetRealmUserPassword).not.toHaveBeenCalled();
  });

  it('without a password nothing about sessions changes', async () => {
    const { c, keycloak } = controller();
    await c.updateUser('p1', 'u1', { firstName: 'Ada' });
    expect(keycloak.resetRealmUserPassword).not.toHaveBeenCalled();
    expect(keycloak.logoutAllUserSessions).not.toHaveBeenCalled();
  });
});

describe('#585 service-key admin update (PUT /auth/v1/admin/users/:id)', () => {
  function facade() {
    const svc: any = Object.create(SupabaseAuthCompatService.prototype);
    svc.keycloak = {
      getRealmUserRepresentation: jest.fn().mockResolvedValue({ id: 'u1', email: 'a@example.com' }),
      updateRealmUser: jest.fn().mockResolvedValue(undefined),
      resetRealmUserPassword: jest.fn().mockResolvedValue(undefined),
    };
    svc.sdkAuth = { endSessionsAfterCredentialChange: jest.fn().mockResolvedValue(undefined) };
    svc.getProject = jest.fn().mockResolvedValue({ id: 'p1', keycloakRealm: 'bf-p1' });
    svc.userById = jest.fn().mockResolvedValue({ id: 'u1' });
    return svc;
  }

  it('a new password ends every session of the user, none kept', async () => {
    const svc = facade();
    await svc.adminUpdateUser('p1', 'u1', { password: 'NewPassw0rd!' });
    expect(svc.keycloak.resetRealmUserPassword).toHaveBeenCalledWith('bf-p1', 'u1', 'NewPassw0rd!');
    expect(svc.sdkAuth.endSessionsAfterCredentialChange).toHaveBeenCalledWith('bf-p1', 'u1');
  });

  it('an update without a password leaves the sessions alone', async () => {
    const svc = facade();
    await svc.adminUpdateUser('p1', 'u1', { phone: '+905551112233' });
    expect(svc.sdkAuth.endSessionsAfterCredentialChange).not.toHaveBeenCalled();
  });
});
