import { KeycloakAdminService } from './keycloak-admin.service';

function realmWith(existing: Record<string, unknown>) {
  const update = jest.fn().mockResolvedValue(undefined);
  const svc = new KeycloakAdminService({ get: () => undefined } as any);
  (svc as any).client = { users: { findOne: jest.fn().mockResolvedValue(existing), update } };
  jest.spyOn(svc as any, 'ensureAuth').mockResolvedValue(undefined);
  jest.spyOn(svc as any, 'ensureEditUsername').mockResolvedValue(undefined);
  return { svc, update };
}

describe('KeycloakAdminService.updateRealmUser email verification', () => {
  const unconfirmed = { username: 'a@x.io', email: 'a@x.io', emailVerified: false, enabled: true };

  it('keeps an unconfirmed user unconfirmed when the same email is sent back', async () => {
    const { svc, update } = realmWith(unconfirmed);
    await svc.updateRealmUser('r', 'u', { email: 'A@x.io', enabled: false });
    expect(update.mock.calls[0][1]).toMatchObject({ emailVerified: false, enabled: false });
  });

  it('keeps an anonymous user (no email) unconfirmed when an empty email is sent', async () => {
    const { svc, update } = realmWith({ username: 'anon', emailVerified: false, enabled: true });
    await svc.updateRealmUser('r', 'u', { email: '', firstName: 'x' });
    expect(update.mock.calls[0][1].emailVerified).toBe(false);
  });

  it('still confirms a genuinely new address by default', async () => {
    const { svc, update } = realmWith(unconfirmed);
    await svc.updateRealmUser('r', 'u', { email: 'b@x.io' });
    expect(update.mock.calls[0][1]).toMatchObject({ email: 'b@x.io', username: 'b@x.io', emailVerified: true });
  });
});

describe('KeycloakAdminService updates carry only what they mean to change', () => {
  // What Keycloak answers for a user locked for a moment after wrong passwords: enabled is false.
  const locked = {
    id: 'u', username: 'a@x.io', email: 'a@x.io', firstName: 'Ada', lastName: 'L', emailVerified: true, enabled: false,
    attributes: { banned_until: ['2030-01-01T00:00:00.000Z'], plan: ['pro'] }, requiredActions: ['CONFIGURE_TOTP'],
  };
  const full = { username: 'a@x.io', email: 'a@x.io', firstName: 'Ada', lastName: 'L', emailVerified: true };

  function platform() {
    const built = realmWith(locked);
    const svc = built.svc as any;
    svc.client.users.resetPassword = jest.fn(async () => undefined);
    svc.client.attackDetection = { del: jest.fn(async () => undefined) };
    svc.ensureUnmanagedAttributes = jest.fn(async () => undefined);
    svc.resolvePlatformUserId = jest.fn(async (id: string) => id);
    return { svc, update: built.update };
  }

  it.each([
    ['a password reset by an admin', (s: any) => s.resetPlatformUserPasswordWithPolicy('u', 'pw', true)],
    ['a finished forced password change', (s: any) => s.clearPlatformUserForcePasswordChange('u')],
    ['a sign-in method choice', (s: any) => s.setPlatformUserAuthProviderOverrideById('u', undefined, 'google')],
    ['custom attributes', (s: any) => s.setRealmUserAttributes('r', 'u', { plan: ['free'] })],
    ['metadata', (s: any) => s.setRealmUserMetadata('r', 'u', { user_metadata: { a: 1 } })],
  ])('%s keeps the email and names, and never writes a lock back as disabled', async (_what, act) => {
    const { svc, update } = platform();
    await act(svc);
    const sent = update.mock.calls[0][1];
    expect(sent).toMatchObject({ ...full, attributes: expect.any(Object) });
    expect(sent).not.toHaveProperty('enabled');
  });

  it('enabling or disabling by hand ends a timed ban, other edits leave it', async () => {
    const { svc, update } = platform();
    await svc.updateRealmUser('r', 'u', { enabled: false });
    expect(update.mock.calls[0][1]).toMatchObject({ enabled: false, email: 'a@x.io', attributes: { plan: ['pro'] } });
    expect(update.mock.calls[0][1].attributes).not.toHaveProperty('banned_until');
    await svc.updateRealmUser('r', 'u', { firstName: 'Eve' });
    expect(update.mock.calls[1][1]).not.toHaveProperty('attributes');
    expect(update.mock.calls[1][1]).not.toHaveProperty('enabled');
  });
});
