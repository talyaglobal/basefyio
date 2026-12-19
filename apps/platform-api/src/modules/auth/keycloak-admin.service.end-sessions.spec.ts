import { KeycloakAdminService } from './keycloak-admin.service';

/**
 * SEC-61: a dashboard account's sessions end after a password change, the CLI's offline
 * session included; the session that asked may stay.
 */
function build(opts: {
  online?: string[];
  offlineByClient?: Record<string, string[]>;
  consents?: Array<{ clientId: string }>;
}) {
  const clientUuid: Record<string, string> = {
    'basefyio-platform': 'uuid-platform',
    'admin-cli': 'uuid-admin-cli',
    'other-app': 'uuid-other',
  };
  const users = {
    findOne: jest.fn(async ({ id }: { id: string }) => ({ id })),
    listSessions: jest.fn(async () => (opts.online ?? []).map((id) => ({ id }))),
    listConsents: jest.fn(async () => opts.consents ?? []),
    listOfflineSessions: jest.fn(async ({ clientId }: { clientId: string }) =>
      (opts.offlineByClient?.[clientId] ?? []).map((id) => ({ id })),
    ),
    logout: jest.fn(async () => undefined),
  };
  const clients = {
    find: jest.fn(async ({ clientId }: { clientId: string }) =>
      clientUuid[clientId] ? [{ id: clientUuid[clientId], clientId }] : [],
    ),
  };
  const realms = { deleteSession: jest.fn(async () => undefined) };
  const values: Record<string, string> = {
    platformKeycloakClientId: 'basefyio-platform',
    'keycloak.adminClientId': 'admin-cli',
    'keycloak.adminUser': 'admin',
  };
  const svc = new KeycloakAdminService({ get: (k: string) => values[k] } as any);
  (svc as any).client = { users, clients, realms };
  (svc as any).adminClientValidUntil = Number.MAX_SAFE_INTEGER;
  return { svc, users, realms, clients };
}

describe('KeycloakAdminService.endPlatformUserSessions', () => {
  it('keeps the asking session, ends the other online sessions and every offline session', async () => {
    const { svc, users, realms } = build({
      online: ['current', 'other-browser', 'cli-password'],
      offlineByClient: { 'uuid-admin-cli': ['cli-password'], 'uuid-platform': ['cli-silent'] },
    });

    await expect(svc.endPlatformUserSessions('kc-1', { keepSessionId: 'current' })).resolves.toEqual({ keptCurrent: true });

    expect(users.logout).not.toHaveBeenCalled();
    const deleted = realms.deleteSession.mock.calls.map(([p]: any[]) => p);
    expect(deleted).toEqual(
      expect.arrayContaining([
        { realm: 'master', session: 'other-browser', isOffline: false },
        { realm: 'master', session: 'cli-password', isOffline: false },
        { realm: 'master', session: 'cli-password', isOffline: true },
        { realm: 'master', session: 'cli-silent', isOffline: true },
      ]),
    );
    expect(deleted).toHaveLength(4);
    expect(deleted.some((p: any) => p.session === 'current')).toBe(false);
    // A session that is already gone is not an error.
    for (const call of realms.deleteSession.mock.calls as any[]) expect(call[1]).toEqual({ catchNotFound: true });
  });

  it('ends everything when an offline session shares the asking session id', async () => {
    const { svc, users, realms } = build({
      online: ['current'],
      offlineByClient: { 'uuid-platform': ['current'] },
    });

    await expect(svc.endPlatformUserSessions('kc-1', { keepSessionId: 'current' })).resolves.toEqual({ keptCurrent: false });

    expect(users.logout).toHaveBeenCalledWith({ realm: 'master', id: 'kc-1' });
    expect(users.listSessions).not.toHaveBeenCalled();
    expect(realms.deleteSession).toHaveBeenCalledWith(
      { realm: 'master', session: 'current', isOffline: true },
      { catchNotFound: true },
    );
  });

  it('without a session to keep: users.logout plus the offline sessions of every client the user has one with', async () => {
    const { svc, users, realms, clients } = build({
      consents: [{ clientId: 'other-app' }],
      offlineByClient: { 'uuid-other': ['other-offline'], 'uuid-admin-cli': ['cli-password'] },
    });

    await expect(svc.endPlatformUserSessions('kc-1')).resolves.toEqual({ keptCurrent: false });

    expect(users.logout).toHaveBeenCalledWith({ realm: 'master', id: 'kc-1' });
    expect(clients.find).toHaveBeenCalledWith({ realm: 'master', clientId: 'basefyio-platform' });
    expect(clients.find).toHaveBeenCalledWith({ realm: 'master', clientId: 'admin-cli' });
    expect(clients.find).toHaveBeenCalledWith({ realm: 'master', clientId: 'other-app' });
    expect(realms.deleteSession).toHaveBeenCalledTimes(2);
    expect(realms.deleteSession).toHaveBeenCalledWith(
      { realm: 'master', session: 'other-offline', isOffline: true },
      { catchNotFound: true },
    );
    expect(realms.deleteSession).toHaveBeenCalledWith(
      { realm: 'master', session: 'cli-password', isOffline: true },
      { catchNotFound: true },
    );
  });

  it("never touches the API's own Keycloak account (keycloak.adminUser), by username or e-mail", async () => {
    for (const account of [{ username: 'Admin' }, { username: 'ops', email: 'ADMIN' }]) {
      const { svc, users, realms } = build({ online: ['api-pod-1'], offlineByClient: { 'uuid-admin-cli': ['x'] } });
      users.findOne.mockImplementation(async ({ id }: { id: string }) => ({ id, ...account }));
      await expect(svc.endPlatformUserSessions('kc-admin')).rejects.toThrow(/API's own Keycloak account/);
      await expect(svc.endPlatformUserSessions('kc-admin', { keepSessionId: 'api-pod-1' })).rejects.toThrow();
      expect(users.logout).not.toHaveBeenCalled();
      expect(users.listSessions).not.toHaveBeenCalled();
      expect(users.listConsents).not.toHaveBeenCalled();
      expect(realms.deleteSession).not.toHaveBeenCalled();
    }
  });

  it('an ordinary account whose name only contains the admin name is not refused', async () => {
    const { svc, users } = build({});
    users.findOne.mockImplementation(async ({ id }: { id: string }) => ({ id, username: 'admin2', email: 'admin@example.test' }));
    await expect(svc.endPlatformUserSessions('kc-1')).resolves.toEqual({ keptCurrent: false });
    expect(users.logout).toHaveBeenCalled();
  });

  it('a Keycloak error reaches the caller (which retries and reports it)', async () => {
    const { svc, users } = build({});
    users.logout.mockRejectedValueOnce(Object.assign(new Error('boom'), { response: { status: 500 } }));
    await expect(svc.endPlatformUserSessions('kc-1')).rejects.toThrow('boom');
  });
});
