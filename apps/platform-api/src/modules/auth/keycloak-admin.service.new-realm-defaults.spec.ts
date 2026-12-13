import axios from 'axios';
import { KeycloakAdminService, newRealmPolicyDefaults } from './keycloak-admin.service';

jest.mock('axios');

function build() {
  const create = jest.fn().mockResolvedValue(undefined);
  const svc = new KeycloakAdminService({ get: () => undefined } as any);
  (svc as any).client = { realms: { create, del: jest.fn() } };
  jest.spyOn(svc as any, 'ensureAuth').mockResolvedValue(undefined);
  jest.spyOn(svc as any, 'realmExists').mockResolvedValue(false);
  jest.spyOn(svc as any, 'getAdminAccessToken').mockResolvedValue('t');
  jest.spyOn(svc as any, 'ensureSocialLoginProfile').mockResolvedValue([]);
  (axios.get as jest.Mock).mockResolvedValue({ data: [] });
  return { svc, create };
}

/** #439, #445, #419: stricter auth defaults for new projects only. */
describe('realm defaults of a new project', () => {
  it('a new project starts with single-use refresh tokens, lockout and an 8-character minimum', async () => {
    const { svc, create } = build();
    await svc.createRealm('bf-new', { newProject: true });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        realm: 'bf-new',
        bruteForceProtected: true,
        revokeRefreshToken: true,
        refreshTokenMaxReuse: 0,
        passwordPolicy: 'length(8)',
      }),
    );
  });

  it('a realm rebuilt for an existing project keeps the older defaults', async () => {
    const { svc, create } = build();
    await svc.createRealm('bf-old');
    const body = create.mock.calls[0][0];
    expect(body.passwordPolicy).toBe('length(6)');
    expect(body.bruteForceProtected).toBe(true);
    expect(body).not.toHaveProperty('revokeRefreshToken');
    expect(body).not.toHaveProperty('refreshTokenMaxReuse');
  });

  it('reads back as on through the policies view', () => {
    const d = newRealmPolicyDefaults(true);
    expect(!!d.revokeRefreshToken && (d.refreshTokenMaxReuse ?? 0) === 0).toBe(true);
    expect(newRealmPolicyDefaults(false)).toEqual({ passwordPolicy: 'length(6)' });
  });
});
