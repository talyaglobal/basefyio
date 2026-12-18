/**
 * SEC-1218-22, the Keycloak side: `<realm>-anon-aal2` takes no password grant and marks the
 * sessions the API mints (`bf_mint`, from the IMPERSONATOR_ID session note). New realms get the
 * client that way; an existing realm is hardened by the ensure path (first aal2 mint or refresh)
 * and by the repair route, never by a sweep. AAL2_CLIENT_HARDENING=off leaves realms alone.
 *
 * The admin client is a double.
 */
jest.mock('axios');

import { KeycloakAdminService } from './keycloak-admin.service';
import { AAL2_MINT_MAPPER } from '../../common/auth/project-token-client';

function service(client: Record<string, any>, env: Record<string, string> = {}) {
  const values: Record<string, string> = { 'keycloak.url': 'http://kc:8080', ...env };
  const svc = new KeycloakAdminService({ get: (k: string) => values[k] } as any);
  (svc as any).client = client;
  jest.spyOn(svc as any, 'ensureAuth').mockResolvedValue(undefined);
  jest.spyOn(svc as any, 'ensureUnmanagedAttributes').mockResolvedValue(undefined);
  return svc;
}

/** A legacy aal2 client: password grant on, GoTrue mappers present, no marker mapper. */
function legacyAal2Client(over: Record<string, unknown> = {}) {
  const state: any = { id: 'aal2-id', clientId: 'r1-anon-aal2', directAccessGrantsEnabled: true, standardFlowEnabled: true, ...over };
  const mappers = new Set(['auth_time', 'app_metadata', 'user_metadata', 'role', 'aal', 'amr', 'aud-authenticated', 'phone']);
  const clients = {
    find: jest.fn(async ({ clientId }: { clientId: string }) =>
      clientId === state.clientId ? [{ ...state }] : clientId === 'r1-anon' ? [{ id: 'anon-id', clientId }] : [],
    ),
    listProtocolMappers: jest.fn(async () => [...mappers].map((name) => ({ name }))),
    addProtocolMapper: jest.fn(async (_where: unknown, m: { name: string }) => void mappers.add(m.name)),
    update: jest.fn(async (_where: unknown, rep: Record<string, unknown>) => void Object.assign(state, rep)),
    create: jest.fn().mockResolvedValue({ id: 'new' }),
  };
  return { clients, state, mappers };
}

describe('createClients (new realm)', () => {
  it('creates the aal2 client without the password grant and with the mint marker; the anon client is unchanged', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'c' });
    await service({ clients: { create } }).createClients('r1');
    const byId = Object.fromEntries(create.mock.calls.map((c) => [c[0].clientId, c[0]]));
    expect(byId['r1-anon-aal2']).toMatchObject({ publicClient: true, standardFlowEnabled: true, directAccessGrantsEnabled: false });
    expect(byId['r1-anon-aal2'].protocolMappers).toContainEqual(AAL2_MINT_MAPPER);
    // The aal1 client keeps the password grant: native SDK and facade sign-in use it.
    expect(byId['r1-anon']).toMatchObject({ publicClient: true, directAccessGrantsEnabled: true, standardFlowEnabled: true });
    expect(byId['r1-anon'].protocolMappers.map((m: any) => m.name)).not.toContain('bf_mint');
  });

  it('AAL2_CLIENT_HARDENING=off creates it as before', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'c' });
    await service({ clients: { create } }, { AAL2_CLIENT_HARDENING: 'off' }).createClients('r1');
    const aal2 = create.mock.calls.map((c) => c[0]).find((c) => c.clientId === 'r1-anon-aal2');
    expect(aal2.directAccessGrantsEnabled).toBe(true);
    expect(aal2.protocolMappers.map((m: any) => m.name)).not.toContain('bf_mint');
  });
});

describe('hardenAal2Client (existing realm)', () => {
  it('adds the marker mapper first, then turns the password grant off with a partial update', async () => {
    const { clients, state, mappers } = legacyAal2Client();
    const svc = service({ clients });
    await expect(svc.hardenAal2Client('r1')).resolves.toBe(true);
    expect(clients.addProtocolMapper).toHaveBeenCalledWith({ realm: 'r1', id: 'aal2-id' }, AAL2_MINT_MAPPER);
    expect(clients.update).toHaveBeenCalledWith({ realm: 'r1', id: 'aal2-id' }, { directAccessGrantsEnabled: false });
    expect(clients.addProtocolMapper.mock.invocationCallOrder[0]).toBeLessThan(clients.update.mock.invocationCallOrder[0]);
    expect(state).toMatchObject({ directAccessGrantsEnabled: false, standardFlowEnabled: true });
    expect(mappers.has('bf_mint')).toBe(true);
  });

  it('is idempotent: an already hardened client is not written, and a second call in the process costs nothing', async () => {
    const { clients, mappers } = legacyAal2Client({ directAccessGrantsEnabled: false });
    mappers.add('bf_mint');
    const svc = service({ clients });
    await svc.hardenAal2Client('r1');
    expect(clients.addProtocolMapper).not.toHaveBeenCalled();
    expect(clients.update).not.toHaveBeenCalled();
    clients.find.mockClear();
    await svc.hardenAal2Client('r1');
    expect(clients.find).not.toHaveBeenCalled();
  });

  it('leaves a realm without an aal2 client alone', async () => {
    const { clients } = legacyAal2Client({ clientId: 'something-else' });
    await expect(service({ clients }).hardenAal2Client('r1')).resolves.toBe(false);
    expect(clients.update).not.toHaveBeenCalled();
    expect(clients.create).not.toHaveBeenCalled();
  });

  it('AAL2_CLIENT_HARDENING=off: no call to Keycloak at all', async () => {
    const { clients } = legacyAal2Client();
    await expect(service({ clients }, { AAL2_CLIENT_HARDENING: 'off' }).hardenAal2Client('r1')).resolves.toBe(false);
    expect(clients.find).not.toHaveBeenCalled();
  });

  it('AAL2_CLIENT_HARDENING=log still hardens the realm (log only relaxes the token check)', async () => {
    const { clients, state } = legacyAal2Client();
    await service({ clients }, { AAL2_CLIENT_HARDENING: 'log' }).hardenAal2Client('r1');
    expect(state.directAccessGrantsEnabled).toBe(false);
  });
});

describe('the ensure and repair paths harden the aal2 client', () => {
  it('ensureRealmClientGoTrueMappers on the aal2 client (every mint and aal2 refresh) hardens it', async () => {
    const { clients, state } = legacyAal2Client();
    await service({ clients }).ensureRealmClientGoTrueMappers('r1', 'r1-anon-aal2');
    expect(state.directAccessGrantsEnabled).toBe(false);
  });

  it('ensureRealmClientGoTrueMappers on the aal1 client does not touch the aal2 client', async () => {
    const { clients } = legacyAal2Client();
    clients.find.mockImplementation(async ({ clientId }: { clientId: string }) =>
      clientId === 'r1-anon' ? [{ id: 'anon-id', clientId }] : [{ id: 'aal2-id', clientId }],
    );
    await service({ clients }).ensureRealmClientGoTrueMappers('r1', 'r1-anon');
    expect(clients.update).not.toHaveBeenCalled();
  });

  it('a failed hardening never fails the mint path', async () => {
    const { clients } = legacyAal2Client();
    clients.update.mockRejectedValue(new Error('403 Forbidden'));
    await expect(service({ clients }).ensureRealmClientGoTrueMappers('r1', 'r1-anon-aal2')).resolves.toBeUndefined();
  });

  it('the repair route (ensureRealmGoTrueCompat) hardens and reports a failure', async () => {
    const { clients, state } = legacyAal2Client();
    await expect(service({ clients }).ensureRealmGoTrueCompat('r1')).resolves.toEqual([]);
    expect(state.directAccessGrantsEnabled).toBe(false);

    const broken = legacyAal2Client();
    broken.clients.update.mockRejectedValue(new Error('403 Forbidden'));
    const problems = await service({ clients: broken.clients }).ensureRealmGoTrueCompat('r1');
    expect(problems.join('\n')).toMatch(/r1-anon-aal2 hardening: 403 Forbidden/);
  });

  it('the sign-in self-heal never re-enables the password grant on the aal2 client', async () => {
    const { clients, state } = legacyAal2Client({ directAccessGrantsEnabled: false });
    const svc = service({ clients });
    await expect(svc.ensureRealmClientDirectGrant('r1', 'r1-anon-aal2')).resolves.toBe(false);
    expect(state.directAccessGrantsEnabled).toBe(false);
    expect(clients.update).not.toHaveBeenCalled();
  });

  it('the self-heal still works for the aal1 client', async () => {
    const update = jest.fn().mockResolvedValue(undefined);
    const svc = service({
      clients: { find: jest.fn().mockResolvedValue([{ id: 'anon-id', clientId: 'r1-anon', directAccessGrantsEnabled: false }]), update },
    });
    await expect(svc.ensureRealmClientDirectGrant('r1', 'r1-anon')).resolves.toBe(true);
    expect(update).toHaveBeenCalledWith({ realm: 'r1', id: 'anon-id' }, { directAccessGrantsEnabled: true });
  });
});
