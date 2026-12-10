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
