import axios from 'axios';
import { KeycloakAdminService } from './keycloak-admin.service';

/**
 * Passkeys on a project realm: the exact admin REST calls enable and disable make, against an
 * in-memory Keycloak that answers the way Keycloak 24 does (flattened executions with level and
 * index, raise-priority swapping top-level siblings, copy giving fresh ids).
 */

const BASE = 'http://kc:8080';
const REALM = 'kb-demo';
const R = `${BASE}/admin/realms/${REALM}`;

interface Exec {
  id: string;
  providerId?: string;
  displayName?: string;
  authenticationFlow?: boolean;
  requirement: string;
  children?: Exec[];
}

function builtInBrowser(prefix: string): Exec[] {
  return [
    { id: `${prefix}1`, providerId: 'auth-cookie', requirement: 'ALTERNATIVE' },
    { id: `${prefix}2`, providerId: 'auth-spnego', requirement: 'DISABLED' },
    { id: `${prefix}3`, providerId: 'identity-provider-redirector', requirement: 'ALTERNATIVE' },
    {
      id: `${prefix}4`,
      displayName: 'forms',
      authenticationFlow: true,
      requirement: 'ALTERNATIVE',
      children: [{ id: `${prefix}5`, providerId: 'auth-username-password-form', requirement: 'REQUIRED' }],
    },
  ];
}

function fakeKeycloak(opts: { actionEnabled?: boolean; actionRegistered?: boolean; browserFlow?: string } = {}) {
  let seq = 0;
  const state = {
    realm: { realm: REALM, browserFlow: opts.browserFlow ?? 'browser', attributes: { frontendUrl: '' } as Record<string, string> } as Record<string, any>,
    flows: new Map<string, Exec[]>([['browser', builtInBrowser('b')], ['custom', builtInBrowser('c')]]),
    action: opts.actionRegistered === false ? null : ({ alias: 'webauthn-register-passwordless', name: 'Webauthn Register Passwordless', providerId: 'webauthn-register-passwordless', enabled: opts.actionEnabled ?? false, defaultAction: false, priority: 80 } as any),
  };
  const calls: string[] = [];
  const notFound = () => Object.assign(new Error('404'), { response: { status: 404, data: {} } });
  const path = (url: string) => decodeURIComponent(url.replace(R, ''));
  const flatten = (execs: Exec[]) => {
    const out: any[] = [];
    execs.forEach((e, i) => {
      const { children, ...rest } = e;
      out.push({ ...rest, level: 0, index: i });
      (children ?? []).forEach((c, j) => out.push({ ...c, level: 1, index: j }));
    });
    return out;
  };

  jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    const p = path(url);
    calls.push(`GET ${p}`);
    if (p === '') return { data: JSON.parse(JSON.stringify(state.realm)) };
    if (p === '/authentication/flows') return { data: [...state.flows.keys()].map((alias) => ({ alias, id: `id-${alias}` })) };
    const m = /^\/authentication\/flows\/(.+)\/executions$/.exec(p);
    if (m) return { data: flatten(state.flows.get(m[1]) ?? []) };
    if (p === '/authentication/required-actions/webauthn-register-passwordless') {
      if (!state.action) throw notFound();
      return { data: { ...state.action } };
    }
    throw new Error(`unexpected GET ${p}`);
  });
  jest.spyOn(axios, 'put').mockImplementation(async (url: string, body: any) => {
    const p = path(url);
    calls.push(`PUT ${p} ${JSON.stringify(body)}`);
    if (p === '') {
      const { attributes, ...rest } = body;
      Object.assign(state.realm, rest);
      if (attributes) state.realm.attributes = { ...state.realm.attributes, ...attributes };
      return { data: undefined };
    }
    if (p === '/authentication/required-actions/webauthn-register-passwordless') {
      state.action = { ...body };
      return { data: undefined };
    }
    const m = /^\/authentication\/flows\/(.+)\/executions$/.exec(p);
    if (m) {
      const e = state.flows.get(m[1])!.find((x) => x.id === body.id)!;
      e.requirement = body.requirement;
      return { data: undefined };
    }
    throw new Error(`unexpected PUT ${p}`);
  });
  jest.spyOn(axios, 'post').mockImplementation(async (url: string, body: any) => {
    if (url.endsWith('/protocol/openid-connect/token')) return { data: { access_token: 'adm' } };
    const p = path(url);
    calls.push(`POST ${p} ${JSON.stringify(body)}`);
    let m = /^\/authentication\/flows\/(.+)\/copy$/.exec(p);
    if (m) {
      if (state.flows.has(body.newName)) throw Object.assign(new Error('409'), { response: { status: 409 } });
      state.flows.set(body.newName, builtInBrowser(`n${++seq}-`));
      return { data: undefined };
    }
    m = /^\/authentication\/flows\/(.+)\/executions\/execution$/.exec(p);
    if (m) {
      state.flows.get(m[1])!.push({ id: `x${++seq}`, providerId: body.provider, requirement: 'DISABLED' });
      return { data: undefined };
    }
    m = /^\/authentication\/executions\/(.+)\/raise-priority$/.exec(p);
    if (m) {
      for (const execs of state.flows.values()) {
        const i = execs.findIndex((e) => e.id === m![1]);
        if (i > 0) [execs[i - 1], execs[i]] = [execs[i], execs[i - 1]];
      }
      return { data: undefined };
    }
    if (p === '/authentication/register-required-action') {
      state.action = { alias: body.providerId, name: body.name, providerId: body.providerId, enabled: false };
      return { data: undefined };
    }
    throw new Error(`unexpected POST ${p}`);
  });
  jest.spyOn(axios, 'delete').mockImplementation(async (url: string) => {
    calls.push(`DELETE ${path(url)}`);
    throw new Error('nothing is deleted');
  });

  const svc = new KeycloakAdminService({ get: (k: string) => (k === 'keycloak.url' ? BASE : 'x') } as any);
  (svc as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { svc, state, calls };
}

const writes = (calls: string[]) => calls.filter((c) => !c.startsWith('GET '));
const topLevel = (execs: Exec[]) => execs.map((e) => e.providerId ?? e.displayName);

afterEach(() => jest.restoreAllMocks());

describe('KeycloakAdminService.enablePasskeys', () => {
  it('sets the policy, enables the required action, copies and binds the flow, in that order', async () => {
    const { svc, state, calls } = fakeKeycloak();
    const r = await svc.enablePasskeys(REALM, 'Acme App');

    expect(writes(calls)).toEqual([
      `PUT  ${JSON.stringify({
        webAuthnPolicyPasswordlessRpEntityName: 'Acme App',
        webAuthnPolicyPasswordlessSignatureAlgorithms: ['ES256', 'RS256'],
        webAuthnPolicyPasswordlessUserVerificationRequirement: 'required',
        webAuthnPolicyPasswordlessRequireResidentKey: 'Yes',
      })}`,
      expect.stringMatching(/^PUT \/authentication\/required-actions\/webauthn-register-passwordless .*"enabled":true/),
      'POST /authentication/flows/browser/copy {"newName":"basefyio-passkey-browser"}',
      'POST /authentication/flows/basefyio-passkey-browser/executions/execution {"provider":"webauthn-authenticator-passwordless"}',
      expect.stringMatching(/^PUT \/authentication\/flows\/basefyio-passkey-browser\/executions .*"requirement":"ALTERNATIVE"/),
      expect.stringMatching(/^POST \/authentication\/executions\/x\d+\/raise-priority/),
      expect.stringMatching(/^PUT  \{"browserFlow":"basefyio-passkey-browser","attributes":\{"frontendUrl":"","basefyio.passkey.previousBrowserFlow":"browser","basefyio.passkey.enabledRequiredAction":"true"\}\}$/),
    ]);
    expect(topLevel(state.flows.get('basefyio-passkey-browser')!)).toEqual([
      'auth-cookie',
      'auth-spnego',
      'identity-provider-redirector',
      'webauthn-authenticator-passwordless',
      'forms',
    ]);
    expect(state.flows.get('basefyio-passkey-browser')![3].requirement).toBe('ALTERNATIVE');
    expect(state.realm.browserFlow).toBe('basefyio-passkey-browser');
    expect(state.flows.get('browser')!.map((e) => e.id)).toEqual(['b1', 'b2', 'b3', 'b4']);
    expect(r).toMatchObject({ flowAlias: 'basefyio-passkey-browser', previousBrowserFlow: 'browser' });
  });

  it('a second enable reads only: no second flow, no writes', async () => {
    const { svc, state, calls } = fakeKeycloak();
    await svc.enablePasskeys(REALM, 'Acme App');
    calls.length = 0;
    const r = await svc.enablePasskeys(REALM, 'Acme App');
    expect(writes(calls)).toEqual([]);
    expect(r.changed).toEqual([]);
    expect(r.previousBrowserFlow).toBe('browser');
    expect([...state.flows.keys()].filter((k) => k === 'basefyio-passkey-browser')).toHaveLength(1);
    expect(state.flows.get('basefyio-passkey-browser')!.filter((e) => e.providerId === 'webauthn-authenticator-passwordless')).toHaveLength(1);
  });

  it('registers the required action when the realm does not have it, and does not re-enable one already on', async () => {
    const missing = fakeKeycloak({ actionRegistered: false });
    await missing.svc.enablePasskeys(REALM, 'A');
    expect(writes(missing.calls)).toContainEqual(
      'POST /authentication/register-required-action {"providerId":"webauthn-register-passwordless","name":"Webauthn Register Passwordless"}',
    );
    expect(missing.state.action.enabled).toBe(true);

    const on = fakeKeycloak({ actionEnabled: true });
    await on.svc.enablePasskeys(REALM, 'A');
    expect(writes(on.calls).some((c) => c.includes('required-actions'))).toBe(false);
    expect(on.state.realm.attributes['basefyio.passkey.enabledRequiredAction']).toBe('false');
  });

  it('copies the flow that is bound now, not the built-in one', async () => {
    const { svc, calls, state } = fakeKeycloak({ browserFlow: 'custom' });
    await svc.enablePasskeys(REALM, 'A');
    expect(writes(calls)).toContainEqual('POST /authentication/flows/custom/copy {"newName":"basefyio-passkey-browser"}');
    expect(state.realm.attributes['basefyio.passkey.previousBrowserFlow']).toBe('custom');
  });

  it('a failure before the bind leaves the realm on its old browser flow', async () => {
    const { svc, state } = fakeKeycloak();
    const post = axios.post as jest.Mock;
    const real = post.getMockImplementation()!;
    post.mockImplementation(async (url: string, body: any) => {
      if (url.includes('/raise-priority')) throw Object.assign(new Error('boom'), { response: { status: 500 } });
      return real(url, body);
    });
    await expect(svc.enablePasskeys(REALM, 'A')).rejects.toThrow('boom');
    expect(state.realm.browserFlow).toBe('browser');
    post.mockImplementation(real);
    await svc.enablePasskeys(REALM, 'A'); // the retry completes it
    expect(state.realm.browserFlow).toBe('basefyio-passkey-browser');
    expect(state.flows.get('basefyio-passkey-browser')!.filter((e) => e.providerId === 'webauthn-authenticator-passwordless')).toHaveLength(1);
  });
});

describe('KeycloakAdminService.disablePasskeys', () => {
  it('restores the previous browser flow and switches off only the action it switched on', async () => {
    const { svc, state, calls } = fakeKeycloak({ browserFlow: 'custom' });
    await svc.enablePasskeys(REALM, 'A');
    calls.length = 0;
    const r = await svc.disablePasskeys(REALM);
    expect(writes(calls)).toEqual([
      'PUT  {"browserFlow":"custom","attributes":{"frontendUrl":"","basefyio.passkey.previousBrowserFlow":"","basefyio.passkey.enabledRequiredAction":""}}',
      expect.stringMatching(/^PUT \/authentication\/required-actions\/webauthn-register-passwordless .*"enabled":false/),
    ]);
    expect(r.restoredBrowserFlow).toBe('custom');
    expect(state.realm.browserFlow).toBe('custom');
    expect(state.action.enabled).toBe(false);
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('leaves an action that was on before enabling alone', async () => {
    const { svc, state } = fakeKeycloak({ actionEnabled: true });
    await svc.enablePasskeys(REALM, 'A');
    await svc.disablePasskeys(REALM);
    expect(state.action.enabled).toBe(true);
    expect(state.realm.browserFlow).toBe('browser');
  });

  it('writes nothing to a realm that never had passkeys on', async () => {
    const { svc, calls } = fakeKeycloak();
    expect(await svc.disablePasskeys(REALM)).toEqual({ restoredBrowserFlow: null, changed: [] });
    expect(writes(calls)).toEqual([]);
  });

  it('falls back to the built-in browser flow when the remembered one is gone', async () => {
    const { svc, state } = fakeKeycloak({ browserFlow: 'custom' });
    await svc.enablePasskeys(REALM, 'A');
    state.flows.delete('custom');
    expect((await svc.disablePasskeys(REALM)).restoredBrowserFlow).toBe('browser');
  });

  it('enable after disable reuses the flow and binds it again', async () => {
    const { svc, state, calls } = fakeKeycloak();
    await svc.enablePasskeys(REALM, 'A');
    await svc.disablePasskeys(REALM);
    calls.length = 0;
    await svc.enablePasskeys(REALM, 'A');
    expect(writes(calls).some((c) => c.includes('/copy'))).toBe(false);
    expect(state.realm.browserFlow).toBe('basefyio-passkey-browser');
    expect(state.realm.attributes['basefyio.passkey.previousBrowserFlow']).toBe('browser');
  });
});
