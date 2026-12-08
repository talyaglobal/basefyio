import { KeycloakAdminService } from './keycloak-admin.service';

/** CLI logins need offline tokens: the platform client's offline_access scope and the user role. */
function build(opts: { scopeOnClient?: 'default' | 'optional' | 'none'; roleInDefaults?: boolean; realmHasScope?: boolean }) {
  const offlineScope = { id: 'scope-offline', name: 'offline_access' };
  const clients = {
    find: jest.fn(async () => [{ id: 'c1', clientId: 'basefyio-platform' }]),
    listDefaultClientScopes: jest.fn(async () =>
      opts.scopeOnClient === 'default' ? [{ name: 'profile' }, offlineScope] : [{ name: 'profile' }],
    ),
    listOptionalClientScopes: jest.fn(async () => (opts.scopeOnClient === 'optional' ? [offlineScope] : [])),
    addOptionalClientScope: jest.fn(async () => undefined),
  };
  const clientScopes = {
    find: jest.fn(async () => (opts.realmHasScope === false ? [{ id: 's2', name: 'email' }] : [offlineScope])),
  };
  const offlineRole = { id: 'role-offline', name: 'offline_access' };
  const roles = {
    getCompositeRolesForRealm: jest.fn(async () =>
      opts.roleInDefaults ? [{ name: 'uma_authorization' }, offlineRole] : [{ name: 'uma_authorization' }],
    ),
    findOneByName: jest.fn(async () => offlineRole),
    createComposite: jest.fn(async () => undefined),
  };
  const realms = { findOne: jest.fn(async () => ({ realm: 'master', defaultRole: { id: 'dr1', name: 'default-roles-master' } })) };
  const svc = new KeycloakAdminService({ get: (k: string) => (k === 'platformKeycloakClientId' ? 'basefyio-platform' : undefined) } as any);
  (svc as any).client = { clients, clientScopes, roles, realms };
  return { svc, clients, roles };
}

describe('ensurePlatformClientOfflineAccess', () => {
  it('writes nothing when the client and the default roles already allow offline tokens', async () => {
    for (const scopeOnClient of ['default', 'optional'] as const) {
      const { svc, clients, roles } = build({ scopeOnClient, roleInDefaults: true });
      await svc.ensurePlatformClientOfflineAccess();
      expect(clients.addOptionalClientScope).not.toHaveBeenCalled();
      expect(roles.createComposite).not.toHaveBeenCalled();
    }
  });

  it('adds the offline_access scope to the platform client as optional when missing', async () => {
    const { svc, clients } = build({ scopeOnClient: 'none', roleInDefaults: true });
    await svc.ensurePlatformClientOfflineAccess();
    expect(clients.addOptionalClientScope).toHaveBeenCalledWith({ realm: 'master', id: 'c1', clientScopeId: 'scope-offline' });
  });

  it('puts the offline_access role back into the realm default roles when missing', async () => {
    const { svc, roles } = build({ scopeOnClient: 'optional', roleInDefaults: false });
    await svc.ensurePlatformClientOfflineAccess();
    expect(roles.createComposite).toHaveBeenCalledWith({ realm: 'master', roleId: 'dr1' }, [
      { id: 'role-offline', name: 'offline_access' },
    ]);
  });

  it('never throws (the boot goes on) when Keycloak refuses', async () => {
    const { svc, clients } = build({ scopeOnClient: 'none' });
    clients.find.mockRejectedValueOnce(new Error('403'));
    await expect(svc.ensurePlatformClientOfflineAccess()).resolves.toBeUndefined();
  });

  it('a realm without the offline_access client scope is left alone', async () => {
    const { svc, clients } = build({ scopeOnClient: 'none', realmHasScope: false, roleInDefaults: true });
    await svc.ensurePlatformClientOfflineAccess();
    expect(clients.addOptionalClientScope).not.toHaveBeenCalled();
  });
});
