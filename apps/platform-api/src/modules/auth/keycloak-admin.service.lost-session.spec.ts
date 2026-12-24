import axios from 'axios';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resetKeycloakResilienceForTests } from '../../common/auth/keycloak-resilience';
import { KeycloakAdminService } from './keycloak-admin.service';

/** The two requests of the admin client these tests need, over real HTTP; the package itself is stubbed in tests. */
jest.mock('@keycloak/keycloak-admin-client', () => ({
  __esModule: true,
  default: class {
    accessToken?: string;
    realmName = 'master';
    constructor(private readonly options: { baseUrl: string }) {}
    async auth() {
      const res = await fetch(`${this.options.baseUrl}/realms/master/protocol/openid-connect/token`, { method: 'POST' });
      this.accessToken = ((await res.json()) as { access_token: string }).access_token;
    }
    users = {
      find: async ({ realm }: { realm: string }) => {
        const res = await fetch(`${this.options.baseUrl}/admin/realms/${realm}/users`, { headers: { authorization: `Bearer ${this.accessToken}` } });
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { response: res });
        return res.json();
      },
    };
  },
}));

/**
 * Keycloak forgets its sessions when it restarts without a session store, and refuses the admin token
 * this service still holds. A small HTTP server plays Keycloak, so both request paths (the admin client
 * and axios) go over real HTTP.
 */
describe('KeycloakAdminService after Keycloak lost its sessions', () => {
  let server: Server;
  let base: string;
  let svc: KeycloakAdminService;
  let valid: Set<string>;
  let signIns: number;
  let acceptNew: boolean;
  let seen: Array<{ method: string; url: string; token: string; status: number; body: string }>;

  beforeEach(async () => {
    resetKeycloakResilienceForTests();
    valid = new Set();
    signIns = 0;
    acceptNew = true;
    seen = [];
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const send = (status: number, value: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(value));
        };
        const url = String(req.url);
        if (url.endsWith('/openid-connect/token')) {
          const claims = { exp: Math.floor(Date.now() / 1000) + 1800, n: ++signIns };
          const token = `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
          if (acceptNew) valid.add(token);
          return send(200, { access_token: token, refresh_token: 'r', expires_in: 1800 });
        }
        const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
        const status = valid.has(token) ? 200 : 401;
        seen.push({ method: String(req.method), url, token, status, body });
        return send(status, status === 200 ? [] : { error: 'HTTP 401 Unauthorized' });
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cfg: Record<string, string> = {
      'keycloak.url': base,
      'keycloak.adminClientId': 'admin-cli',
      'keycloak.adminUser': 'admin',
      'keycloak.adminPassword': 'pw',
    };
    svc = new KeycloakAdminService({ get: (k: string) => cfg[k] } as any);
    (svc as any).bootstrapInBackground = async () => undefined;
    await svc.onModuleInit();
  });

  afterEach(async () => {
    svc.onModuleDestroy();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    resetKeycloakResilienceForTests();
  });

  /** Keycloak restarts well after the current tokens were issued. */
  const loseSessions = () => {
    valid.clear();
    seen.length = 0;
    (svc as any).adminTokenIssuedAt = 0;
    (svc as any).adminClientIssuedAt = 0;
  };
  const viaAxios = async (init: object = {}) =>
    axios.request({ url: `${base}/admin/realms/p1/users`, headers: { Authorization: `Bearer ${await (svc as any).getAdminAccessToken()}` }, ...init });

  it('signs the admin client in again and repeats the refused call once', async () => {
    await (svc as any).ensureAuth();
    loseSessions();
    const before = signIns;
    await expect((svc as any).client.users.find({ realm: 'p1' })).resolves.toEqual([]);
    expect(seen.map((s) => s.status)).toEqual([401, 200]);
    expect(signIns - before).toBe(1);
  });

  it('shares one sign-in between admin client calls refused together', async () => {
    await (svc as any).ensureAuth();
    loseSessions();
    const before = signIns;
    await Promise.all([1, 2, 3, 4, 5].map(() => (svc as any).client.users.find({ realm: 'p1' })));
    expect(signIns - before).toBe(1);
    expect(seen.filter((s) => s.status === 200)).toHaveLength(5);
  });

  it('repeats a refused axios write with a new token and the same body', async () => {
    await viaAxios();
    loseSessions();
    const res = await viaAxios({ method: 'POST', data: { username: 'a' } });
    expect(res.status).toBe(200);
    expect(seen.map((s) => [s.method, s.status, s.body])).toEqual([
      ['POST', 401, '{"username":"a"}'],
      ['POST', 200, '{"username":"a"}'],
    ]);
    expect(seen[0].token).not.toBe(seen[1].token);
  });

  it('shares one sign-in between axios calls refused together', async () => {
    await viaAxios();
    loseSessions();
    const before = signIns;
    await Promise.all([1, 2, 3, 4, 5].map(() => viaAxios()));
    expect(signIns - before).toBe(1);
  });

  it('gives the 401 back when the new token is refused too, without a sign-in per call', async () => {
    await viaAxios();
    await (svc as any).ensureAuth();
    loseSessions();
    acceptNew = false;
    const before = signIns;
    for (let i = 0; i < 4; i++) {
      await expect(viaAxios()).rejects.toMatchObject({ response: { status: 401 } });
      await expect((svc as any).client.users.find({ realm: 'p1' })).rejects.toMatchObject({ response: { status: 401 } });
    }
    expect(signIns - before).toBe(2);
  });

  it('also repeats a call that takes every status as an answer, and gives it the 401 when that is final', async () => {
    const any = { validateStatus: () => true };
    await viaAxios();
    loseSessions();
    expect((await viaAxios(any)).status).toBe(200);
    expect(seen.map((s) => s.status)).toEqual([401, 200]);

    loseSessions();
    acceptNew = false;
    expect((await viaAxios(any)).status).toBe(401);
    expect((await viaAxios(any)).status).toBe(401);
    expect(seen).toHaveLength(3);
  });

  it("leaves a refused request that carries someone else's token alone", async () => {
    await viaAxios();
    loseSessions();
    const before = signIns;
    await expect(axios.get(`${base}/admin/realms/p1/users`, { headers: { Authorization: 'Bearer user-token' } })).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(seen).toHaveLength(1);
    expect(signIns).toBe(before);
  });
});

describe('KeycloakAdminService.ensureFullSignInTokens', () => {
  const build = () => {
    const svc = new KeycloakAdminService({ get: () => 'x' } as any) as any;
    svc.ensureAuth = jest.fn(async () => undefined);
    svc.ensureSignInClientFullTokens = jest.fn(async () => undefined);
    return svc;
  };

  it('runs one check for callers that arrive together, and a new one afterwards', async () => {
    const svc = build();
    await Promise.all([svc.ensureFullSignInTokens(), svc.ensureFullSignInTokens()]);
    expect(svc.ensureSignInClientFullTokens).toHaveBeenCalledTimes(1);
    await svc.ensureFullSignInTokens();
    expect(svc.ensureSignInClientFullTokens).toHaveBeenCalledTimes(2);
  });

  it('never throws', async () => {
    const svc = build();
    svc.ensureAuth.mockRejectedValue(new Error('down'));
    await expect(svc.ensureFullSignInTokens()).resolves.toBeUndefined();
  });
});

describe('KeycloakAdminService sign-in client after the migration to Keycloak 26', () => {
  const build = (client: Record<string, unknown>, scopes = [{ id: 's1', name: 'profile' }, { id: 's2', name: 'roles' }]) => {
    const svc = new KeycloakAdminService({ get: () => 'admin-cli' } as any) as any;
    const calls: string[] = [];
    const clients = {
      find: jest.fn(async () => [{ id: 'c', clientId: 'admin-cli', ...client }]),
      listDefaultClientScopes: jest.fn(async () => scopes),
      delDefaultClientScope: jest.fn(async (a: { clientScopeId: string }) => void calls.push(`detach ${a.clientScopeId}`)),
      update: jest.fn(async (_: unknown, body: any) => void calls.push(`lightweight ${Object.values(body.attributes)[0]}`)),
    };
    svc.client = { clients };
    return { run: () => svc.ensureSignInClientFullTokens(), calls, clients };
  };
  const on = { 'client.use.lightweight.access.token.enabled': 'true' };

  it('takes the role list out before it asks for full tokens', async () => {
    const { run, calls } = build({ fullScopeAllowed: true, attributes: on });
    await run();
    expect(calls).toEqual(['detach s2', 'lightweight false']);
  });

  it('keeps the small tokens when the role list cannot be taken out', async () => {
    const { run, calls, clients } = build({ fullScopeAllowed: true, attributes: on });
    clients.delDefaultClientScope.mockRejectedValue(new Error('down'));
    await run();
    expect(calls).toEqual([]);
  });

  it('takes the role list out of a client whose full tokens are already on', async () => {
    const { run, calls } = build({ fullScopeAllowed: true, attributes: {} });
    await run();
    expect(calls).toEqual(['detach s2']);
  });

  it('asks for full tokens when the role list is already out', async () => {
    const { run, calls } = build({ fullScopeAllowed: true, attributes: on }, [{ id: 's1', name: 'profile' }]);
    await run();
    expect(calls).toEqual(['lightweight false']);
  });

  it('writes nothing on Keycloak 24', async () => {
    const { run, calls, clients } = build({ fullScopeAllowed: false, attributes: {} });
    await run();
    expect(calls).toEqual([]);
    expect(clients.listDefaultClientScopes).not.toHaveBeenCalled();
  });
});
