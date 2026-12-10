import { KeycloakAdminService } from './keycloak-admin.service';

/** #328: realm user changes reach the listeners (the auth.users copy), after success only. */
function make() {
  const svc = new KeycloakAdminService({ get: () => undefined } as any);
  const users = {
    create: jest.fn().mockResolvedValue({ id: 'new-id' }),
    findOne: jest.fn().mockResolvedValue({ id: 'u1', username: 'a@x.io', email: 'a@x.io', attributes: {} }),
    update: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  };
  (svc as any).client = { users };
  jest.spyOn(svc as any, 'ensureAuth').mockResolvedValue(undefined);
  jest.spyOn(svc as any, 'ensureEditUsername').mockResolvedValue(undefined);
  jest.spyOn(svc as any, 'ensureUnmanagedAttributes').mockResolvedValue(undefined);
  const events: Array<[string, string, string]> = [];
  svc.onRealmUserChanged((r, u, k) => events.push([r, u, k]));
  return { svc, users, events };
}

describe('KeycloakAdminService realm user events (#328)', () => {
  it('announces create, update, metadata, verify and delete', async () => {
    const { svc, events } = make();
    await svc.createProjectUser('r', { email: 'a@x.io' }, false);
    await svc.updateRealmUser('r', 'u1', { firstName: 'A' });
    await svc.setRealmUserMetadata('r', 'u1', { user_metadata: { a: 1 } });
    await svc.setEmailVerified('r', 'u1');
    await svc.deleteUser('r', 'u1');
    expect(events).toEqual([
      ['r', 'new-id', 'upsert'],
      ['r', 'u1', 'upsert'],
      ['r', 'u1', 'upsert'],
      ['r', 'u1', 'upsert'],
      ['r', 'u1', 'delete'],
    ]);
  });

  it('says nothing when the change failed, and a throwing listener does not fail the change', async () => {
    const { svc, users, events } = make();
    users.del.mockRejectedValueOnce(new Error('kc down'));
    await expect(svc.deleteUser('r', 'u1')).rejects.toThrow('kc down');
    expect(events).toEqual([]);

    svc.onRealmUserChanged(() => {
      throw new Error('listener bug');
    });
    await expect(svc.deleteUser('r', 'u1')).resolves.toEqual({ message: 'User deleted' });
    expect(events).toEqual([['r', 'u1', 'delete']]);
  });
});
