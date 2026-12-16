import { KeycloakAdminService } from './keycloak-admin.service';

const jwt = (expSec: number) =>
  `h.${Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url')}.s`;

function build(tokenFor: () => string) {
  const auth = jest.fn(async () => undefined);
  const svc = new KeycloakAdminService({ get: () => 'x' } as any);
  const client: any = { accessToken: '', auth, clients: { create: jest.fn(async () => ({ id: 'c' })) } };
  auth.mockImplementation(async () => {
    client.accessToken = tokenFor();
  });
  (svc as any).client = client;
  return { svc, auth, client };
}

describe('KeycloakAdminService.ensureAuth', () => {
  it('signs in once while the token is valid, even for concurrent callers', async () => {
    const { svc, auth } = build(() => jwt(Math.floor(Date.now() / 1000) + 60));
    await Promise.all([(svc as any).ensureAuth(), (svc as any).ensureAuth(), (svc as any).ensureAuth()]);
    await (svc as any).ensureAuth();
    expect(auth).toHaveBeenCalledTimes(1);
  });

  it('signs in again when the token is about to expire', async () => {
    const { svc, auth } = build(() => jwt(Math.floor(Date.now() / 1000) + 5));
    await (svc as any).ensureAuth();
    await (svc as any).ensureAuth();
    expect(auth).toHaveBeenCalledTimes(2);
  });

  it('signs in every time when the token cannot be read', async () => {
    const { svc, auth } = build(() => 'not-a-jwt');
    await (svc as any).ensureAuth();
    await (svc as any).ensureAuth();
    expect(auth).toHaveBeenCalledTimes(2);
  });
});

describe('KeycloakAdminService.createClients', () => {
  it('creates the three clients and throws when one fails', async () => {
    const { svc, client } = build(() => jwt(Math.floor(Date.now() / 1000) + 60));
    const keys = await svc.createClients('r');
    expect(client.clients.create).toHaveBeenCalledTimes(3);
    expect(keys.anonKey).toMatch(/^bf_anon_/);
    client.clients.create.mockRejectedValueOnce({ response: { status: 409 }, message: 'exists' });
    await expect(svc.createClients('r2')).rejects.toMatchObject({ message: 'exists' });
  });
});
