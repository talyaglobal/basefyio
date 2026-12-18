import { SupabaseAuthCompatService } from './supabase-auth-compat.service';
import { GoTrueError } from './supabase-auth-compat.filter';

/**
 * SEC-1218-7 on the facade's own verifier: `auth.getUser(jwt)` / `admin.signOut(jwt)` from a
 * server (service key + the user's token) must not vouch for an address the holder never
 * confirmed, when the project requires confirmation.
 */
function build(claims: Record<string, unknown> | null, requireEmailVerify: boolean, env: Record<string, string> = {}) {
  const svc: any = Object.create(SupabaseAuthCompatService.prototype);
  Object.assign(svc, {
    logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    config: { get: (k: string) => env[k] },
    verifier: { verify: jest.fn(async () => claims) },
    authConfig: { getOrCreate: jest.fn(async () => ({ requireEmailVerify })) },
  });
  svc.getProject = jest.fn(async () => ({ id: 'p1', keycloakRealm: 'r1' }));
  return svc;
}

const TOKEN = 'Bearer a.b.c';

describe('SupabaseAuthCompatService.userFromBearer: unconfirmed address', () => {
  it('a confirmed user is returned without reading the project settings', async () => {
    const svc = build({ sub: 'u1', email: 'ada@example.com', email_verified: true }, true);
    await expect(svc.userFromBearer('p1', TOKEN)).resolves.toMatchObject({ sub: 'u1' });
    expect(svc.authConfig.getOrCreate).not.toHaveBeenCalled();
  });

  it('an unconfirmed address is refused with email_not_confirmed when the project requires it', async () => {
    const svc = build({ sub: 'u1', email: 'victim@example.com', email_verified: false }, true);
    const err = await svc.userFromBearer('p1', TOKEN).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoTrueError);
    expect(err).toMatchObject({ status: 403 });
    expect(JSON.stringify((err as GoTrueError).getResponse())).toContain('email_not_confirmed');
  });

  it('is returned when the project does not require confirmation, or with the log-only opt-out', async () => {
    const claims = { sub: 'u1', email: 'victim@example.com', email_verified: false };
    await expect(build(claims, false).userFromBearer('p1', TOKEN)).resolves.toMatchObject({ sub: 'u1' });
    await expect(build(claims, true, { EMAIL_VERIFIED_TOKEN_CHECK: 'log' }).userFromBearer('p1', TOKEN)).resolves.toMatchObject({
      sub: 'u1',
    });
  });

  it('anonymous users and invalid tokens behave as before', async () => {
    const anon = { sub: 'u2', email: 'anon_x@anonymous.invalid', email_verified: false, is_anonymous: true };
    await expect(build(anon, true).userFromBearer('p1', TOKEN)).resolves.toMatchObject({ sub: 'u2' });
    await expect(build(null, true).userFromBearer('p1', TOKEN)).resolves.toBeNull();
  });
});
