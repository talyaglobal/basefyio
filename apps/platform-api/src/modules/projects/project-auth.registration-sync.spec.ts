jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('./project-mfa.service', () => ({ ProjectMfaService: class {} }));
import { ProjectAuthController } from './project-auth.controller';

/**
 * SEC-1218-7: a project that turned sign-up off must not be joinable through its realm's own
 * registration page. The realm follows allowSignup when the setting is saved and when the realm
 * is repaired; existing realms are not changed in bulk.
 */
describe('ProjectAuthController: realm registration page follows allowSignup', () => {
  function build(opts: { allowSignup?: boolean; syncFails?: boolean } = {}) {
    const keycloak = {
      setRealmRegistrationAllowed: jest.fn(async () => {
        if (opts.syncFails) throw new Error('keycloak down');
        return true;
      }),
      setRealmAccessTokenLifespan: jest.fn(async () => undefined),
      getRealmInfo: jest.fn(async () => ({})),
      ensureRealmGoTrueCompat: jest.fn(async () => [] as string[]),
      ensureSocialLoginProfile: jest.fn(async () => [] as string[]),
    };
    const authConfigService = {
      getOrCreate: jest.fn(async () => ({ allowSignup: opts.allowSignup ?? true, tokenExpirySeconds: 1800 })),
      update: jest.fn(async (_p: string, d: any) => ({ allowSignup: d.allowSignup ?? opts.allowSignup ?? true })),
    };
    const ctrl = Object.create(ProjectAuthController.prototype) as any;
    Object.assign(ctrl, {
      projectsService: { findOne: jest.fn(async () => ({ keycloakRealm: 'r1' })) },
      keycloak,
      authConfigService,
      activity: { append: jest.fn(async () => undefined) },
    });
    return { ctrl, keycloak };
  }

  it('turning sign-up off closes the page, turning it on opens it', async () => {
    const { ctrl, keycloak } = build();
    await ctrl.updateConfig('p1', { allowSignup: false });
    expect(keycloak.setRealmRegistrationAllowed).toHaveBeenLastCalledWith('r1', false);
    await ctrl.updateConfig('p1', { allowSignup: true });
    expect(keycloak.setRealmRegistrationAllowed).toHaveBeenLastCalledWith('r1', true);
  });

  it('a save that does not touch allowSignup leaves the realm alone', async () => {
    const { ctrl, keycloak } = build();
    await ctrl.updateConfig('p1', { senderName: 'X' });
    expect(keycloak.setRealmRegistrationAllowed).not.toHaveBeenCalled();
  });

  it('a Keycloak failure does not fail the save', async () => {
    const { ctrl } = build({ syncFails: true });
    await expect(ctrl.updateConfig('p1', { allowSignup: false })).resolves.toMatchObject({ allowSignup: false });
  });

  it('repair brings a healthy realm in line and reports a failure', async () => {
    const a = build({ allowSignup: false });
    const ok = await a.ctrl.repairRealm('p1');
    expect(a.keycloak.setRealmRegistrationAllowed).toHaveBeenCalledWith('r1', false);
    expect(ok.problems).toEqual([]);

    const b = build({ allowSignup: false, syncFails: true });
    const bad = await b.ctrl.repairRealm('p1');
    expect(bad.problems).toContain('registration page: not brought in line with the sign-up setting');
  });
});
