jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('./project-mfa.service', () => ({ ProjectMfaService: class {} }));
import { ForbiddenException } from '@nestjs/common';
import { KeycloakUnavailableError } from '../../common/auth/keycloak-resilience';
import { ProjectAuthController } from './project-auth.controller';

const serverError = () => Object.assign(new Error('Network response was not OK'), { response: { status: 500 } });

/** A repair may replace a realm, and its users do not come along: only for a realm that is really gone or broken. */
describe('ProjectAuthController.repairRealm', () => {
  function build(o: { info?: jest.Mock; state?: 'enabled' | 'missing'; serverUp?: boolean; admin?: boolean; stored?: object } = {}) {
    const keycloak = {
      getRealmInfo: o.info ?? jest.fn(async () => ({})),
      getRealmState: jest.fn(async () => o.state ?? 'enabled'),
      assertHealthy: jest.fn(async () => {
        if (o.serverUp === false) throw new KeycloakUnavailableError('keycloak-admin', 'unreachable', 5);
      }),
      createRealm: jest.fn(async () => undefined),
      createClients: jest.fn(async () => ({})),
      ensureRealmGoTrueCompat: jest.fn(async () => []),
      ensureSocialLoginProfile: jest.fn(async () => []),
      setRealmAccessTokenLifespan: jest.fn(async () => undefined),
      setRealmRegistrationAllowed: jest.fn(async () => true),
      getRealmPolicies: jest.fn(async () => ({ passwordPolicy: 'length(8) and digits(1)' })),
      updateRealmPolicies: jest.fn(async () => undefined),
      upsertIdentityProvider: jest.fn(async (..._a: unknown[]): Promise<void> => undefined),
    };
    const passkeys = { applySwitch: jest.fn(async () => undefined) };
    const projectsService = {
      findOne: jest.fn(async () => ({ id: 'p1', teamId: 't1', keycloakRealm: 'r1' })),
      assertOwnerOrAdmin: jest.fn(async () => {
        if (o.admin === false) throw new ForbiddenException();
      }),
      updateKeycloakRealm: jest.fn(async () => undefined),
    };
    const ctrl = Object.create(ProjectAuthController.prototype) as any;
    Object.assign(ctrl, {
      keycloak,
      projectsService,
      authConfigService: {
        getOrCreate: jest.fn(async () => ({ allowSignup: true, tokenExpirySeconds: 1800 })),
        getRaw: jest.fn(async () => o.stored ?? {}),
      },
      configService: { get: () => 'https://api.example.test' },
      passkeys,
      activity: { append: jest.fn(async () => undefined) },
    });
    const run = async (body?: unknown) => {
      const p = ctrl.repairRealm('p1', { sub: 'u1' }, body).then(
        (value: any) => ({ value }),
        (error: any) => ({ error }),
      );
      await jest.advanceTimersByTimeAsync(10_000);
      return p;
    };
    return { run, ctrl, keycloak, projectsService, passkeys };
  }

  beforeEach(() => void jest.useFakeTimers());
  afterEach(() => void jest.useRealTimers());

  it('does nothing to the realm while the sign-in server does not answer', async () => {
    const info = jest.fn().mockRejectedValue(new KeycloakUnavailableError('keycloak-admin', 'circuit_open', 5, 'r1'));
    const { run, keycloak, projectsService } = build({ info });
    const { error } = await run({ resetUsers: true });
    expect(error.getStatus()).toBe(503);
    expect(keycloak.createRealm).not.toHaveBeenCalled();
    expect(projectsService.updateKeycloakRealm).not.toHaveBeenCalled();
  });

  it('nor when the realm fails because the whole server does', async () => {
    const { run, keycloak } = build({ info: jest.fn().mockRejectedValue(serverError()), serverUp: false });
    const { error } = await run({ resetUsers: true });
    expect(error.getStatus()).toBe(503);
    expect(keycloak.createRealm).not.toHaveBeenCalled();
  });

  it('a realm that recovers between two looks is healthy', async () => {
    const info = jest.fn().mockRejectedValueOnce(serverError()).mockResolvedValue({});
    const { run, keycloak } = build({ info });
    const { value } = await run();
    expect(value.realm).toBe('r1');
    expect(keycloak.createRealm).not.toHaveBeenCalled();
  });

  it('a broken realm is replaced only when the caller says that its users may go', async () => {
    const { run, keycloak, projectsService } = build({ info: jest.fn().mockRejectedValue(serverError()) });
    const { error } = await run();
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse().code).toBe('realm_reset_required');
    expect(keycloak.createRealm).not.toHaveBeenCalled();

    const { value } = await run({ resetUsers: true });
    expect(value.previousRealm).toBe('r1');
    expect(projectsService.updateKeycloakRealm).toHaveBeenCalledWith('p1', value.realm);
  });

  it('only an owner or admin may replace it', async () => {
    const { run, keycloak } = build({ info: jest.fn().mockRejectedValue(serverError()), admin: false });
    const { error } = await run({ resetUsers: true });
    expect(error.getStatus()).toBe(403);
    expect(keycloak.createRealm).not.toHaveBeenCalled();
  });

  it('a realm that is gone is made again', async () => {
    const { run, keycloak } = build({ info: jest.fn().mockRejectedValue(new Error('not found')), state: 'missing' });
    const { value } = await run();
    expect(keycloak.createRealm).toHaveBeenCalledTimes(1);
    expect(value.message).toBe('Realm re-provisioned');
  });

  it('a refused lookup of a realm that is there is reported, not repaired', async () => {
    const info = jest.fn().mockRejectedValue(Object.assign(new Error('forbidden'), { response: { status: 403 } }));
    const { run, keycloak } = build({ info });
    const { error } = await run({ resetUsers: true });
    expect(error.message).toBe('forbidden');
    expect(keycloak.createRealm).not.toHaveBeenCalled();
  });

  const stored = {
    minPasswordLength: 12,
    googleEnabled: true, googleClientId: 'g-id', googleClientSecret: 'g-secret',
    githubEnabled: true, githubClientId: 'h-id', githubClientSecret: 'h-secret',
    gitlabEnabled: false, gitlabClientId: 'l-id', gitlabClientSecret: 'l-secret',
    passkeyEnabled: true,
  };
  const gone = () => jest.fn().mockRejectedValue(new Error('not found'));

  it('the new realm gets the settings the project already had, before the project moves to it', async () => {
    const { run, keycloak, projectsService, passkeys } = build({ info: gone(), state: 'missing', stored });
    const { value } = await run();
    expect(keycloak.updateRealmPolicies).toHaveBeenCalledWith(value.realm, { passwordPolicy: 'length(12) and digits(1)' });
    expect(keycloak.upsertIdentityProvider.mock.calls.map((c) => c.slice(0, 4))).toEqual([
      [value.realm, 'google', 'g-id', 'g-secret'],
      [value.realm, 'github', 'h-id', 'h-secret'],
    ]);
    expect(passkeys.applySwitch).toHaveBeenCalledWith(expect.objectContaining({ keycloakRealm: value.realm }), true);
    expect(value.problems).toEqual([]);
    expect(keycloak.upsertIdentityProvider.mock.invocationCallOrder[1]).toBeLessThan(
      projectsService.updateKeycloakRealm.mock.invocationCallOrder[0],
    );
  });

  it('a setting that cannot be applied is named, and the rest still are', async () => {
    const { run, keycloak } = build({ info: gone(), state: 'missing', stored });
    keycloak.upsertIdentityProvider.mockRejectedValueOnce(new Error('refused'));
    const { value } = await run();
    expect(value.problems).toEqual(['google sign-in']);
    expect(value.message).toContain('google sign-in');
    expect(keycloak.upsertIdentityProvider).toHaveBeenCalledTimes(2);
  });

  it('a provider without its secret is refused instead of reading as enabled', async () => {
    const { ctrl, keycloak } = build();
    await expect(ctrl.saveProvider('p1', 'google', { clientId: 'x', enabled: true })).rejects.toMatchObject({ status: 400 });
    expect(keycloak.upsertIdentityProvider).not.toHaveBeenCalled();
  });
});
