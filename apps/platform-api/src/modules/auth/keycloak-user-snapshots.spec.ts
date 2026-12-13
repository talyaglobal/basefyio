jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
import axios from 'axios';
import { KeycloakAdminService } from './keycloak-admin.service';

describe('getPlatformUserManagementSnapshots', () => {
  function service() {
    const svc = Object.create(KeycloakAdminService.prototype) as any;
    svc.logger = { warn: jest.fn() };
    svc.ensureAuth = jest.fn().mockResolvedValue(undefined);
    svc.getAdminAccessToken = jest.fn().mockResolvedValue('token');
    return svc;
  }

  it('signs in once for the page, keeps the order and returns null for an unreadable user', async () => {
    const svc = service();
    let running = 0;
    let peak = 0;
    svc.readPlatformUserSnapshot = jest.fn(async (id: string) => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setImmediate(r));
      running--;
      if (id === 'u3') throw new Error('gone');
      return { id };
    });
    const users = Array.from({ length: 12 }, (_, i) => ({ id: `u${i}` }));

    const result = await svc.getPlatformUserManagementSnapshots(users);

    expect(svc.ensureAuth).toHaveBeenCalledTimes(1);
    expect(peak).toBeLessThanOrEqual(5);
    expect(result.map((r: { id: string } | null) => r?.id ?? null)).toEqual(
      users.map((u) => (u.id === 'u3' ? null : u.id)),
    );
  });

  it('does not touch Keycloak for an empty page', async () => {
    const svc = service();
    await expect(svc.getPlatformUserManagementSnapshots([])).resolves.toEqual([]);
    expect(svc.ensureAuth).not.toHaveBeenCalled();
  });
});

describe('readPlatformUserSnapshot (#383)', () => {
  it('reads the user once and asks for identities and credentials together', async () => {
    const svc = Object.create(KeycloakAdminService.prototype) as any;
    svc.config = { get: () => 'http://kc' };
    svc.client = { users: { findOne: jest.fn(async ({ id }: { id: string }) => ({ id, enabled: false, attributes: {} })) } };
    svc.resolvePlatformUserId = jest.fn();
    let inFlight = 0;
    let peak = 0;
    (axios.get as jest.Mock).mockImplementation(async (url: string) => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setImmediate(r));
      inFlight--;
      if (url.endsWith('/federated-identity')) return { data: [{ identityProvider: 'google' }] };
      throw new Error('forbidden');
    });

    const snap = await svc.readPlatformUserSnapshot('u1', 'a@b.co', 'token');

    expect(svc.client.users.findOne).toHaveBeenCalledTimes(1);
    expect(svc.resolvePlatformUserId).not.toHaveBeenCalled();
    expect(peak).toBe(2);
    expect(snap).toMatchObject({ isActive: false, authProvider: 'google', linkedProviders: ['google'], hasPasswordAuth: true });
  });
});
