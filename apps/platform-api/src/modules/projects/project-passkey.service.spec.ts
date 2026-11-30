// The real ProjectsService pulls in the data engine, which has an unrelated type error on this branch.
jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ProjectPasskeyService } from './project-passkey.service';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { ProjectSdkAuthController } from './project-sdk-auth.controller';
import { ProjectAuthController } from './project-auth.controller';

const APP = 'https://app.example.com/auth/callback';
const REALM = 'kb-p1';
const query = (url: string) => new URL(url).searchParams;

function build(opts: { passkeyEnabled?: boolean } = {}) {
  const cfg = { passkeyEnabled: opts.passkeyEnabled ?? false, redirectUrls: ['https://app.example.com/auth'] };
  const authConfig = { getRaw: jest.fn(async () => cfg), update: jest.fn(async (_p: string, d: any) => ({ ...cfg, ...d })) };
  const keycloak = {
    ensureAnonClientRedirectUri: jest.fn(async () => undefined),
    setUserRequiredAction: jest.fn(async () => ({})),
    enablePasskeys: jest.fn(async () => ({ flowAlias: 'basefyio-passkey-browser', previousBrowserFlow: 'browser', changed: [] })),
    disablePasskeys: jest.fn(async () => ({ restoredBrowserFlow: 'browser', changed: [] })),
    getUserCredentials: jest.fn(async () => [
      { id: 'c-pw', type: 'password', userLabel: null, createdDate: 1 },
      { id: 'c-pk', type: 'webauthn-passwordless', userLabel: 'MacBook', createdDate: Date.UTC(2026, 10, 1) },
      { id: 'c-2fa', type: 'webauthn', userLabel: 'Key', createdDate: 2 },
    ]),
    removeUserCredential: jest.fn(async () => ({})),
  };
  const conf: Record<string, string> = {
    'keycloak.url': 'http://keycloak:8080',
    'keycloak.publicUrl': 'https://auth.example.com',
    publicApiUrl: 'https://api.example.com',
  };
  const sdkAuth: any = Object.create(ProjectSdkAuthService.prototype);
  Object.assign(sdkAuth, {
    keycloak,
    authConfig,
    logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn() },
    config: { get: (k: string) => conf[k] },
  });
  sdkAuth.getProject = jest.fn(async () => ({ id: 'p1', name: 'Acme', keycloakRealm: REALM, anonKey: 'anon' }));
  const passkeys = new ProjectPasskeyService(keycloak as any, authConfig as any, sdkAuth);
  const controller = new ProjectSdkAuthController(sdkAuth, {} as any, {} as any, {} as any, passkeys);
  return { cfg, authConfig, keycloak, sdkAuth, passkeys, controller };
}

const userReq = { apiKeyPayload: { projectId: 'p1', role: 'anon', jwtClaims: { sub: 'u1', email: 'ada@example.com' } } } as any;
const serviceReq = { apiKeyPayload: { projectId: 'p1', role: 'service', jwtClaims: {} } } as any;
const anonReq = { apiKeyPayload: { projectId: 'p1', role: 'anon' } } as any;

describe('GET signin/passkey', () => {
  it('refuses with 400 while the project has passkeys off', async () => {
    const { controller, keycloak } = build();
    await expect(controller.signinWithPasskey(anonReq, APP)).rejects.toBeInstanceOf(BadRequestException);
    // signin/:provider with "passkey" is refused the same way.
    await expect(controller.signinWithProvider(anonReq, 'passkey', APP)).rejects.toBeInstanceOf(BadRequestException);
    expect(keycloak.ensureAnonClientRedirectUri).not.toHaveBeenCalled();
  });

  it('opens the hosted login without an identity-provider hint and lands on the usual callback', async () => {
    const { controller } = build({ passkeyEnabled: true });
    const { url } = await controller.signinWithPasskey(anonReq, APP, undefined, 'csrf-1');
    const q = query(url);
    expect(url.startsWith(`https://auth.example.com/realms/${REALM}/protocol/openid-connect/auth?`)).toBe(true);
    expect(q.has('kc_idp_hint')).toBe(false);
    expect(q.get('redirect_uri')).toBe('https://api.example.com/api/rest/v1/auth/callback/p1/passkey');
    expect(JSON.parse(Buffer.from(q.get('state')!, 'base64url').toString())).toEqual({ redirectTo: APP, appState: 'csrf-1' });
  });

  it('applies the same redirect allowlist as social sign-in', async () => {
    const { controller } = build({ passkeyEnabled: true });
    await expect(controller.signinWithPasskey(anonReq, 'https://evil.example.net/')).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.signinWithPasskey(anonReq, APP, 'login&x=1')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('POST passkey/register', () => {
  it('needs the user\'s own token: the service key or a bare anon key is refused', async () => {
    const { controller, keycloak } = build({ passkeyEnabled: true });
    await expect(controller.registerPasskey(serviceReq, { redirectTo: APP })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.registerPasskey(anonReq, { redirectTo: APP })).rejects.toBeInstanceOf(ForbiddenException);
    expect(keycloak.setUserRequiredAction).not.toHaveBeenCalled();
  });

  it('refuses while passkeys are off', async () => {
    const { controller, keycloak } = build();
    await expect(controller.registerPasskey(userReq, { redirectTo: APP })).rejects.toBeInstanceOf(BadRequestException);
    expect(keycloak.setUserRequiredAction).not.toHaveBeenCalled();
  });

  it('checks the redirect before touching the user', async () => {
    const { controller, keycloak } = build({ passkeyEnabled: true });
    await expect(controller.registerPasskey(userReq, { redirectTo: 'https://evil.example.net/' })).rejects.toBeInstanceOf(BadRequestException);
    expect(keycloak.setUserRequiredAction).not.toHaveBeenCalled();
  });

  it('marks the required action and returns the hosted-login URL with the address prefilled', async () => {
    const { controller, keycloak } = build({ passkeyEnabled: true });
    const { url } = await controller.registerPasskey(userReq, { redirectTo: APP, state: 's1' });
    expect(keycloak.setUserRequiredAction).toHaveBeenCalledWith(REALM, 'u1', 'webauthn-register-passwordless', true);
    const q = query(url);
    expect(q.get('login_hint')).toBe('ada@example.com');
    expect(q.has('kc_idp_hint')).toBe(false);
  });
});

describe('passkeys list / remove', () => {
  it('lists only passkeys (not passwords or second-factor keys)', async () => {
    const { controller } = build();
    expect(await controller.listPasskeys(userReq)).toEqual([
      { id: 'c-pk', label: 'MacBook', createdAt: '2026-11-01T00:00:00.000Z' },
    ]);
    await expect(controller.listPasskeys(serviceReq)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('removes only the user\'s own passkey', async () => {
    const { controller, keycloak } = build();
    await expect(controller.removePasskey(userReq, 'c-pw')).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.removePasskey(userReq, 'other')).rejects.toBeInstanceOf(NotFoundException);
    expect(keycloak.removeUserCredential).not.toHaveBeenCalled();
    expect(await controller.removePasskey(userReq, 'c-pk')).toEqual({ removed: true, id: 'c-pk' });
    expect(keycloak.removeUserCredential).toHaveBeenCalledWith(REALM, 'u1', 'c-pk');
  });
});

describe('PUT auth/config passkeyEnabled', () => {
  function adminController(passkeys: ProjectPasskeyService, authConfig: any) {
    const projectsService = { findOne: jest.fn(async () => ({ id: 'p1', name: 'Acme', keycloakRealm: REALM })) };
    return new ProjectAuthController(projectsService as any, {} as any, authConfig, {} as any, {} as any, {} as any, passkeys);
  }

  it('changes the realm first, then stores the flag', async () => {
    const { passkeys, authConfig, keycloak } = build();
    const order: string[] = [];
    keycloak.enablePasskeys.mockImplementation(async () => (order.push('realm'), { flowAlias: 'f', previousBrowserFlow: 'browser', changed: [] }));
    authConfig.update.mockImplementation(async (_p: string, d: any) => (order.push('save'), d));
    await adminController(passkeys, authConfig).updateConfig('p1', { passkeyEnabled: true });
    expect(keycloak.enablePasskeys).toHaveBeenCalledWith(REALM, 'Acme');
    expect(order).toEqual(['realm', 'save']);
  });

  it('saves nothing when the realm refuses, and says so', async () => {
    const { passkeys, authConfig, keycloak } = build();
    keycloak.enablePasskeys.mockRejectedValue(Object.assign(new Error('x'), { response: { data: { errorMessage: 'Flow already exists' } } }));
    const err = await adminController(passkeys, authConfig).updateConfig('p1', { passkeyEnabled: true, allowSignup: false }).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.message).toContain('Nothing was saved');
    expect(authConfig.update).not.toHaveBeenCalled();
  });

  it('turning off calls disable; a non-boolean is refused; other fields leave the realm alone', async () => {
    const { passkeys, authConfig, keycloak } = build({ passkeyEnabled: true });
    const c = adminController(passkeys, authConfig);
    await c.updateConfig('p1', { passkeyEnabled: false });
    expect(keycloak.disablePasskeys).toHaveBeenCalledWith(REALM);
    await expect(c.updateConfig('p1', { passkeyEnabled: 'yes' })).rejects.toBeInstanceOf(BadRequestException);
    keycloak.enablePasskeys.mockClear();
    keycloak.disablePasskeys.mockClear();
    await c.updateConfig('p1', { allowSignup: true });
    expect(keycloak.enablePasskeys).not.toHaveBeenCalled();
    expect(keycloak.disablePasskeys).not.toHaveBeenCalled();
  });
});
