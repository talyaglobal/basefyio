import { KeycloakUnavailableError } from '../../common/auth/keycloak-resilience';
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
    claim: jest.fn(async (key: string, value: string, ttl: number) => {
      const isNew = !written.has(key);
      written.set(key, { value, ttl });
      return isNew;
    }),
    release: jest.fn(async (key: string, value: string) => {
      if (written.get(key)?.value === value) written.delete(key);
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

    await expect(svc.endPlatformUserSessions('kc-1', { keepSessionId: 'current' })).resolves.toMatchObject({ keptCurrent: true });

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

  it('says which sessions it ended, each once', async () => {
    const sessions = { online: ['current', 'phone'], offlineByClient: { 'uuid-admin-cli': ['phone'], 'uuid-platform': ['cli'] } };
    const kept = await build(sessions).svc.endPlatformUserSessions('kc-1', { keepSessionId: 'current' });
    expect(kept.ended.sort()).toEqual(['cli', 'phone']);
    const all = await build(sessions).svc.endPlatformUserSessions('kc-1');
    expect(all.ended.sort()).toEqual(['cli', 'current', 'phone']);
  });

  it('ends everything when an offline session shares the asking session id', async () => {
    const { svc, users, realms } = build({
      online: ['current'],
      offlineByClient: { 'uuid-platform': ['current'] },
    });

    await expect(svc.endPlatformUserSessions('kc-1', { keepSessionId: 'current' })).resolves.toMatchObject({ keptCurrent: false });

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

    await expect(svc.endPlatformUserSessions('kc-1')).resolves.toMatchObject({ keptCurrent: false });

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
    await expect(svc.endPlatformUserSessions('kc-1')).resolves.toMatchObject({ keptCurrent: false });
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
    await expect(svc.endPlatformUserSessions('kc-1')).resolves.toMatchObject({ keptCurrent: false });
    expect(logError).toHaveBeenCalledTimes(1);
    expect(String(logError.mock.calls[0][0])).not.toContain('secret-sid');
  });

  it('without Redis nothing is recorded and nothing fails', async () => {
    const { svc, realms } = build({ online: ['x'] });
    await expect(svc.endPlatformUserSessions('kc-1')).resolves.toMatchObject({ keptCurrent: false });
    expect(realms.findOne).not.toHaveBeenCalled();
  });
});

describe('KeycloakAdminService.endPlatformOfflineSession', () => {
  const offlineByClient = { 'uuid-platform': ['phone', 'other-phone'] };

  it('ends that one offline session, refuses its access tokens, and says it was there', async () => {
    const { svc, users, realms, written } = build({ online: ['browser'], offlineByClient, withRedis: true });
    await expect(svc.endPlatformOfflineSession('kc-1', 'phone')).resolves.toBe(true);
    expect(realms.deleteSession.mock.calls.map(([p]: any[]) => p)).toEqual([{ realm: 'master', session: 'phone', isOffline: true }]);
    expect(users.logout).not.toHaveBeenCalled();
    expect([...written.keys()]).toEqual(['bf:revoked:platform:sid:phone']);
  });

  it("deletes nothing that is not one of the user's offline sessions, but refuses tokens with that id", async () => {
    const { svc, realms, written } = build({ online: ['browser'], offlineByClient, withRedis: true });
    await expect(svc.endPlatformOfflineSession('kc-1', 'gone')).resolves.toBe(false);
    expect(realms.deleteSession).not.toHaveBeenCalled();
    expect([...written.keys()]).toEqual(['bf:revoked:platform:sid:gone']);
  });

  it('the refusal of its access tokens cannot be recorded: an error, and the session is not ended', async () => {
    const { svc, realms, durable } = build({ offlineByClient, withRedis: true });
    durable.claim.mockRejectedValue(new Error('redis down'));
    await expect(svc.endPlatformOfflineSession('kc-1', 'phone')).rejects.toThrow('redis down');
    expect(realms.deleteSession).not.toHaveBeenCalled();
  });

  const key = 'bf:revoked:platform:sid:phone';
  /** Keycloak answered: it did not end the session. */
  const refused = () => Object.assign(new Error('Network response was not OK.'), { response: { status: 500 } });
  /** Keycloak did not answer in time and may still be at it. */
  const timedOut = () => new KeycloakUnavailableError('keycloak-admin', 'timeout', 5, 'master');

  it('Keycloak refuses to end it: an error, and its access tokens are accepted again', async () => {
    const { svc, realms, written } = build({ offlineByClient, withRedis: true });
    realms.deleteSession.mockImplementation(async () => {
      // Recorded before the session is ended, so no access token outlives it.
      expect([...written.keys()]).toEqual([key]);
      throw refused();
    });
    await expect(svc.endPlatformOfflineSession('kc-1', 'phone')).rejects.toThrow('not OK');
    expect(written.size).toBe(0);
  });

  it.each([['times out', timedOut], ['fails', refused]])('the call %s but the session is gone: it is ended, and its access tokens stay refused', async (_, error) => {
    const sessions = { 'uuid-platform': ['phone', 'other-phone'] };
    const { svc, realms, written } = build({ offlineByClient: sessions, withRedis: true });
    realms.deleteSession.mockImplementation(async () => {
      sessions['uuid-platform'] = ['other-phone'];
      throw error();
    });
    await expect(svc.endPlatformOfflineSession('kc-1', 'phone')).resolves.toBe(true);
    expect([...written.keys()]).toEqual([key]);
  });

  it('no answer, and the session is still listed: Keycloak may end it yet, so its access tokens stay refused', async () => {
    const { svc, realms, written, logError } = build({ offlineByClient, withRedis: true });
    realms.deleteSession.mockRejectedValue(timedOut());
    await expect(svc.endPlatformOfflineSession('kc-1', 'phone')).rejects.toBeInstanceOf(KeycloakUnavailableError);
    expect([...written.keys()]).toEqual([key]);
    expect(logError).toHaveBeenCalledTimes(1);
    expect(String(logError.mock.calls[0][0])).not.toContain('phone');
  });

  it('the second look fails too: the first error, and its access tokens stay refused', async () => {
    const { svc, users, realms, written } = build({ offlineByClient, withRedis: true });
    realms.deleteSession.mockImplementation(async () => {
      users.listConsents.mockRejectedValue(new Error('second look'));
      throw refused();
    });
    await expect(svc.endPlatformOfflineSession('kc-1', 'phone')).rejects.toThrow('not OK');
    expect([...written.keys()]).toEqual([key]);
  });

  it('a record that was there before, or that a parallel "Sign out of all devices" wrote meanwhile, stays', async () => {
    const before = build({ offlineByClient, withRedis: true });
    before.written.set(key, { value: '1', ttl: 60 });
    before.realms.deleteSession.mockRejectedValue(refused());
    await expect(before.svc.endPlatformOfflineSession('kc-1', 'phone')).rejects.toThrow('not OK');
    expect([...before.written.keys()]).toEqual([key]);

    const meanwhile = build({ offlineByClient, withRedis: true });
    meanwhile.realms.deleteSession.mockImplementation(async () => {
      await meanwhile.durable.set(key, '1', 60);
      throw refused();
    });
    await expect(meanwhile.svc.endPlatformOfflineSession('kc-1', 'phone')).rejects.toThrow('not OK');
    expect([...meanwhile.written.keys()]).toEqual([key]);
  });

  it('an account that Keycloak does not know any more has no session to end', async () => {
    const { svc, users, realms } = build({ offlineByClient, withRedis: true });
    users.findOne.mockResolvedValueOnce(undefined as any);
    await expect(svc.endPlatformOfflineSession('kc-1', 'phone')).resolves.toBe(false);
    expect(realms.deleteSession).not.toHaveBeenCalled();
  });
});

describe('KeycloakAdminService.separatePlatformOfflineSession', () => {
  const online = (id: string, start: number) => {
    const b = build({ withRedis: true });
    b.users.listSessions.mockResolvedValue([{ id, start }, { id: 'browser', start: 1 }] as any);
    return b;
  };

  it('ends only the online session with the same id, and does not refuse its tokens', async () => {
    const { svc, realms, written } = online('phone', 1_000);
    await expect(svc.separatePlatformOfflineSession('kc-1', 'phone')).resolves.toBe(true);
    expect(realms.deleteSession.mock.calls.map(([p]: any[]) => p)).toEqual([{ realm: 'master', session: 'phone', isOffline: false }]);
    expect(written.size).toBe(0);
  });

  it('with no online session of that id there is nothing to do', async () => {
    const { svc, realms } = online('other', 1_000);
    await expect(svc.separatePlatformOfflineSession('kc-1', 'phone', 5_000)).resolves.toBe(true);
    expect(realms.deleteSession).not.toHaveBeenCalled();
  });

  it('a session that is older than the sign-in is a browser: refused, and left alone', async () => {
    const { svc, realms } = online('phone', 4_000);
    await expect(svc.separatePlatformOfflineSession('kc-1', 'phone', 5_000)).resolves.toBe(false);
    expect(realms.deleteSession).not.toHaveBeenCalled();
    await expect(svc.separatePlatformOfflineSession('kc-1', 'phone', 4_000)).resolves.toBe(true);
  });
});
