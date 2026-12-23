import { KeycloakAdminService } from './keycloak-admin.service';

/**
 * SEC-61: a dashboard account's sessions end after a password change, the CLI's offline
 * session included; the session that asked may stay.
 */
function build(opts: {
  online?: string[];
  offlineByClient?: Record<string, string[]>;
  consents?: Array<{ clientId: string }>;
  realmLifespan?: number;
  clientLifespan?: Record<string, string>;
  withRedis?: boolean;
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
      clientUuid[clientId]
        ? [
            {
              id: clientUuid[clientId],
              clientId,
              attributes: opts.clientLifespan?.[clientId] ? { 'access.token.lifespan': opts.clientLifespan[clientId] } : {},
            },
          ]
        : [],
    ),
  };
  const realms = {
    deleteSession: jest.fn(async (_p: any, _o?: any): Promise<void> => undefined),
    findOne: jest.fn(async () => ({ realm: 'master', accessTokenLifespan: opts.realmLifespan ?? 1800 })),
  };
  const written = new Map<string, { value: string; ttl: number }>();
  const durable = {
    set: jest.fn(async (key: string, value: string, ttl: number) => {
      written.set(key, { value, ttl });
    }),
  };
  const redis = opts.withRedis ? ({ durable: () => durable } as any) : undefined;
  const values: Record<string, string> = {
    platformKeycloakClientId: 'basefyio-platform',
    'keycloak.adminClientId': 'admin-cli',
    'keycloak.adminUser': 'admin',
  };
  const svc = new KeycloakAdminService({ get: (k: string) => values[k] } as any, redis);
  (svc as any).client = { users, clients, realms };
  (svc as any).adminClientValidUntil = Number.MAX_SAFE_INTEGER;
  const logError = jest.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
  return { svc, users, realms, clients, durable, written, logError };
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
    // users.logout ends the online sessions; none is deleted one by one.
    expect(realms.deleteSession).not.toHaveBeenCalledWith(expect.objectContaining({ isOffline: false }), expect.anything());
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

describe('endPlatformUserSessions records what it ended (SEC-61 access tokens)', () => {
  const sidKey = (sid: string) => `bf:revoked:platform:sid:${sid}`;

  it('keep mode: the other online and every offline session are recorded, the kept one is not, nothing per user', async () => {
    const { svc, written } = build({
      withRedis: true,
      online: ['current', 'other'],
      offlineByClient: { 'uuid-admin-cli': ['cli'] },
    });
    await svc.endPlatformUserSessions('kc-1', { keepSessionId: 'current' });
    expect([...written.keys()].sort()).toEqual([sidKey('cli'), sidKey('other')]);
    // TTL: the realm's access-token lifespan plus the 5-minute margin.
    expect(written.get(sidKey('other'))).toEqual({ value: '1', ttl: 1800 + 300 });
  });

  it('end-all mode: online sessions listed before users.logout, offline ones, and a per-user record', async () => {
    const { svc, users, written } = build({
      withRedis: true,
      online: ['a', 'b'],
      offlineByClient: { 'uuid-platform': ['a'] },
    });
    await svc.endPlatformUserSessions('kc-1');
    expect(users.listSessions.mock.invocationCallOrder[0]).toBeLessThan(users.logout.mock.invocationCallOrder[0]);
    expect(written.has(sidKey('a'))).toBe(true);
    expect(written.has(sidKey('b'))).toBe(true);
    const perUser = written.get('bf:revoked:platform:sub:kc-1');
    expect(Number(perUser?.value)).toBeGreaterThan(0);
  });

  it('the longest lifespan wins: a client override longer than the realm', async () => {
    const { svc, written } = build({ withRedis: true, online: ['x'], clientLifespan: { 'admin-cli': '7200' } });
    await svc.endPlatformUserSessions('kc-1');
    expect(written.get(sidKey('x'))?.ttl).toBe(7200 + 300);
  });

  it('an unreadable lifespan falls back to a day', async () => {
    const { svc, realms, written } = build({ withRedis: true, online: ['x'] });
    realms.findOne.mockRejectedValueOnce(new Error('kc'));
    await svc.endPlatformUserSessions('kc-1');
    expect(written.get(sidKey('x'))?.ttl).toBe(24 * 60 * 60);
  });

  it('a partial failure still records what was ended, and the error reaches the caller', async () => {
    const { svc, realms, written } = build({
      withRedis: true,
      online: ['current', 'ended-first'],
      offlineByClient: { 'uuid-admin-cli': ['cli'] },
    });
    realms.deleteSession.mockImplementation(async (p: any) => {
      if (p.isOffline) throw Object.assign(new Error('boom'), { response: { status: 500 } });
    });
    await expect(svc.endPlatformUserSessions('kc-1', { keepSessionId: 'current' })).rejects.toThrow('boom');
    expect([...written.keys()]).toEqual([sidKey('ended-first')]);
  });

  it('a failing record write changes nothing for the caller and logs no session id', async () => {
    const { svc, durable, logError } = build({ withRedis: true, online: ['secret-sid'] });
    durable.set.mockRejectedValue(new Error('redis down secret-sid'));
    await expect(svc.endPlatformUserSessions('kc-1')).resolves.toEqual({ keptCurrent: false });
    expect(logError).toHaveBeenCalledTimes(1);
    expect(String(logError.mock.calls[0][0])).not.toContain('secret-sid');
  });

  it('without Redis nothing is recorded and nothing fails', async () => {
    const { svc, realms } = build({ online: ['x'] });
    await expect(svc.endPlatformUserSessions('kc-1')).resolves.toEqual({ keptCurrent: false });
    expect(realms.findOne).not.toHaveBeenCalled();
  });
});

describe('KeycloakAdminService.endPlatformOfflineSession', () => {
  const offlineByClient = { 'uuid-platform': ['phone', 'shared-with-browser'] };

  it('ends that one offline session and refuses its access tokens', async () => {
    const { svc, users, realms, written } = build({ online: ['browser'], offlineByClient, withRedis: true });
    await svc.endPlatformOfflineSession('kc-1', 'phone');
    expect(realms.deleteSession.mock.calls.map(([p]: any[]) => p)).toEqual([{ realm: 'master', session: 'phone', isOffline: true }]);
    expect(users.logout).not.toHaveBeenCalled();
    expect([...written.keys()].filter((k) => k.includes('phone'))).toHaveLength(1);
    expect(written.size).toBe(1);
  });

  it('does not record the id while a browser session with the same id is open', async () => {
    const { svc, realms, written } = build({ online: ['shared-with-browser'], offlineByClient, withRedis: true });
    await svc.endPlatformOfflineSession('kc-1', 'shared-with-browser');
    expect(realms.deleteSession).toHaveBeenCalledTimes(1);
    expect(written.size).toBe(0);
  });

  it("leaves a session alone that is not one of the user's offline sessions", async () => {
    const { svc, realms, written } = build({ online: ['browser'], offlineByClient, withRedis: true });
    await svc.endPlatformOfflineSession('kc-1', 'browser');
    await svc.endPlatformOfflineSession('kc-1', 'someone-elses');
    expect(realms.deleteSession).not.toHaveBeenCalled();
    expect(written.size).toBe(0);
  });
});
