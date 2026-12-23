jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
import axios from 'axios';
import { KeycloakAdminService, platformSignInMethods } from './keycloak-admin.service';
import {
  guardedKeycloakCall,
  KeycloakUnavailableError,
  keycloakBreaker,
  MASTER_REALM,
  resetKeycloakResilienceForTests,
} from '../../common/auth/keycloak-resilience';

/**
 * #383: the management user list. Counts every Keycloak request a page makes (admin client reads,
 * raw axios calls, token grants), so a regression back to several reads per row fails here.
 */
function service(opts: { providers?: string[]; findOne?: (id: string) => Promise<any> } = {}) {
  const svc = Object.create(KeycloakAdminService.prototype) as any;
  svc.logger = { warn: jest.fn(), log: jest.fn() };
  svc.userSnapshotCache = new Map();
  svc.ensureAuth = jest.fn().mockResolvedValue(undefined);
  svc.getAdminAccessToken = jest.fn().mockResolvedValue('token');
  svc.getEnabledPlatformProviders = () => opts.providers ?? ['google', 'github'];
  svc.findPlatformUserByEmail = jest.fn().mockResolvedValue(undefined);
  let inFlight = 0;
  const stats = { peak: 0 };
  const findOne = jest.fn(async ({ id }: { id: string }) => {
    stats.peak = Math.max(stats.peak, ++inFlight);
    try {
      await new Promise((r) => setImmediate(r));
      if (opts.findOne) return await opts.findOne(id);
      return {
        id,
        enabled: id !== 'u2',
        attributes: {},
        federatedIdentities: id === 'u1' ? [{ identityProvider: 'google' }] : [],
      };
    } finally {
      inFlight--;
    }
  });
  svc.client = {
    users: { findOne, listFederatedIdentities: jest.fn().mockResolvedValue([]), update: jest.fn() },
    attackDetection: { del: jest.fn() },
  };
  const keycloakCalls = () =>
    findOne.mock.calls.length +
    svc.client.users.listFederatedIdentities.mock.calls.length +
    svc.getAdminAccessToken.mock.calls.length +
    svc.findPlatformUserByEmail.mock.calls.length +
    (axios.get as jest.Mock).mock.calls.length +
    (axios.post as jest.Mock).mock.calls.length;
  return { svc, findOne, stats, keycloakCalls };
}

const page = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `u${i}`, email: `u${i}@x.co` }));

beforeEach(() => {
  jest.clearAllMocks();
  resetKeycloakResilienceForTests();
});

afterAll(() => resetKeycloakResilienceForTests());

describe('getPlatformUserManagementSnapshots (#383)', () => {
  it('reads a page of 50 with one request per row, at most 4 at a time, no token grant', async () => {
    const { svc, stats, keycloakCalls } = service();

    const { snapshots, unavailable } = await svc.getPlatformUserManagementSnapshots(page(50));

    expect(keycloakCalls()).toBe(50); // was 150: user + federated identities + credentials per row
    expect(svc.getAdminAccessToken).not.toHaveBeenCalled();
    expect(svc.ensureAuth).toHaveBeenCalledTimes(1);
    expect(stats.peak).toBeLessThanOrEqual(4);
    expect(unavailable).toBe(0);
    expect(snapshots[1]).toEqual({ isActive: true, authProvider: 'google', signOnMethod: 'google', linkedProviders: ['google'] });
    expect(snapshots[2]).toMatchObject({ isActive: false, signOnMethod: 'local' });
  });

  it('serves a repeated page from the cache and reads a user again after a change', async () => {
    const { svc, findOne, keycloakCalls } = service();
    await svc.getPlatformUserManagementSnapshots(page(20));
    expect(keycloakCalls()).toBe(20);

    const again = await svc.getPlatformUserManagementSnapshots(page(20));
    expect(keycloakCalls()).toBe(20);
    expect(again.unavailable).toBe(0);

    await svc.setPlatformUserEnabledById('u3', false);
    await svc.getPlatformUserManagementSnapshots(page(20));
    expect(findOne).toHaveBeenCalledTimes(21);
    expect(findOne.mock.calls[20][0]).toEqual({ realm: 'master', id: 'u3' });
  });

  it('drops the cached state after a sign-in method change or an unlock', async () => {
    const { svc, findOne } = service();
    svc.resolvePlatformUserId = jest.fn(async (id: string) => id);
    await svc.getPlatformUserManagementSnapshots(page(3));
    await svc.setPlatformUserAuthProviderOverrideById('u0', 'u0@x.co', 'github');
    await svc.clearBruteForceLock('u1');
    const before = findOne.mock.calls.length;
    await svc.getPlatformUserManagementSnapshots(page(3));
    expect(findOne.mock.calls.slice(before).map((c) => c[0].id).sort()).toEqual(['u0', 'u1']);
  });

  it('forgets cached rows after the TTL', async () => {
    const { svc, findOne } = service();
    const now = jest.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000_000);
      await svc.getPlatformUserManagementSnapshots(page(2));
      now.mockReturnValue(1_000_000 + KeycloakAdminService.USER_SNAPSHOT_TTL_MS);
      await svc.getPlatformUserManagementSnapshots(page(2));
      expect(findOne).toHaveBeenCalledTimes(4);
    } finally {
      now.mockRestore();
    }
  });

  it('returns the rows it has and counts the rest when Keycloak times out', async () => {
    const { svc, findOne } = service({
      findOne: async (id) => {
        if (id === 'u1' || id === 'u4') throw new KeycloakUnavailableError('keycloak-admin', 'timeout', 1, MASTER_REALM);
        return { id, enabled: true, federatedIdentities: [] };
      },
    });

    const { snapshots, unavailable } = await svc.getPlatformUserManagementSnapshots(page(6));

    expect(unavailable).toBe(2);
    expect(snapshots.map((s: unknown) => s !== null)).toEqual([true, false, true, true, false, true]);
    // A failed row is not cached: the next load asks for it again, the others come from the cache.
    const before = findOne.mock.calls.length;
    await svc.getPlatformUserManagementSnapshots(page(6));
    expect(findOne.mock.calls.length - before).toBe(2);
  });

  it('starts no further reads once the page budget is spent', async () => {
    const { svc, findOne } = service();
    const now = jest.spyOn(Date, 'now');
    try {
      let t = 5_000_000;
      now.mockImplementation(() => t);
      findOne.mockImplementation(async ({ id }: { id: string }) => {
        t += 1_000; // every read "takes" a second of the 4 s budget
        return { id, enabled: true, federatedIdentities: [] };
      });

      const { unavailable } = await svc.getPlatformUserManagementSnapshots(page(40));

      expect(findOne.mock.calls.length).toBeLessThanOrEqual(8);
      expect(unavailable).toBe(40 - findOne.mock.calls.length);
    } finally {
      now.mockRestore();
    }
  });

  it('cuts a read Keycloak does not answer with the per-call timeout of the list', async () => {
    const { svc, findOne } = service();
    // The real guard, as the admin client uses it: a read that never answers.
    findOne.mockImplementation(({ id }: { id: string }) =>
      id === 'u1'
        ? guardedKeycloakCall('admin', () => new Promise<never>(() => undefined), { realm: MASTER_REALM })
        : Promise.resolve({ id, enabled: true, federatedIdentities: [] }),
    );

    const { snapshots, unavailable } = await svc.getPlatformUserManagementSnapshots(page(3), { callTimeoutMs: 20 });

    expect(unavailable).toBe(1);
    expect(snapshots[1]).toBeNull();
    expect(snapshots[2]).not.toBeNull();
    // A cut that short does not count against the circuit (only full class timeouts do).
    expect(keycloakBreaker('admin', MASTER_REALM).state).toBe('closed');
  });

  it('makes no Keycloak request while the master admin circuit is open', async () => {
    const { svc, keycloakCalls } = service();
    for (let i = 0; i < 5; i++) keycloakBreaker('admin', MASTER_REALM).acquire().failure();
    expect(keycloakBreaker('admin', MASTER_REALM).state).toBe('open');

    const { unavailable } = await svc.getPlatformUserManagementSnapshots(page(10));

    expect(unavailable).toBe(10);
    expect(keycloakCalls()).toBe(0);
    expect(svc.ensureAuth).not.toHaveBeenCalled();
  });

  it('returns rows without sign-in state when the admin sign-in fails', async () => {
    const { svc, findOne } = service();
    svc.ensureAuth.mockRejectedValue(new KeycloakUnavailableError('keycloak-admin', 'timeout', 1, MASTER_REALM));
    const { unavailable } = await svc.getPlatformUserManagementSnapshots(page(5));
    expect(unavailable).toBe(5);
    expect(findOne).not.toHaveBeenCalled();
  });

  it('does not touch Keycloak for an empty page', async () => {
    const { svc, keycloakCalls } = service();
    await expect(svc.getPlatformUserManagementSnapshots([])).resolves.toEqual({ snapshots: [], unavailable: 0 });
    expect(keycloakCalls()).toBe(0);
    expect(svc.ensureAuth).not.toHaveBeenCalled();
  });

  it('asks for the links separately only when the representation lacks them', async () => {
    const { svc } = service({ findOne: async (id) => ({ id, enabled: true }) });
    svc.client.users.listFederatedIdentities.mockResolvedValue([{ identityProvider: 'github' }]);
    const { snapshots } = await svc.getPlatformUserManagementSnapshots(page(1));
    expect(svc.client.users.listFederatedIdentities).toHaveBeenCalledTimes(1);
    expect(snapshots[0]).toMatchObject({ signOnMethod: 'github', linkedProviders: ['github'] });

    const noProviders = service({ providers: [], findOne: async (id) => ({ id, enabled: true }) });
    await noProviders.svc.getPlatformUserManagementSnapshots(page(1));
    expect(noProviders.svc.client.users.listFederatedIdentities).not.toHaveBeenCalled();
  });

  it('finds an older account by email when its ids differ', async () => {
    const { svc } = service({
      findOne: async (id) => (id === 'kc-1' ? { id, enabled: false, federatedIdentities: [] } : undefined),
    });
    svc.findPlatformUserByEmail.mockResolvedValue({ id: 'kc-1' });
    const { snapshots, unavailable } = await svc.getPlatformUserManagementSnapshots([{ id: 'p-1', email: 'old@x.co' }]);
    expect(unavailable).toBe(0);
    expect(snapshots[0]).toMatchObject({ isActive: false });
  });
});

describe('platformSignInMethods', () => {
  it('prefers Google, then GitHub, and lets the override set the provider only', () => {
    expect(platformSignInMethods(['github', 'google'], undefined)).toEqual({
      authProvider: 'google',
      signOnMethod: 'google',
      linkedProviders: ['google', 'github'],
    });
    expect(platformSignInMethods(['github'], { kb_auth_provider_override: ['local'] })).toEqual({
      authProvider: 'local',
      signOnMethod: 'github',
      linkedProviders: ['github'],
    });
    expect(platformSignInMethods([], {})).toEqual({ authProvider: 'local', signOnMethod: 'local', linkedProviders: [] });
  });
});
