/**
 * SEC-1218-8 end to end against a throwaway local Keycloak (never a shared one): a second realm
 * plays the social provider (OIDC), the project realm is set up by the real KeycloakAdminService
 * from dist/, and a scripted browser signs in through it.
 *
 *   npm run build
 *   KEYCLOAK_URL=http://localhost:18081 node test/broker-link-e2e.local.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { KeycloakAdminService } = require('../dist/modules/auth/keycloak-admin.service.js');
const { ProjectSdkAuthService } = require('../dist/modules/projects/project-sdk-auth.service.js');

const KC = (process.env.KEYCLOAK_URL || 'http://localhost:18081').replace(/\/+$/, '');
if (!/^http:\/\/(localhost|127\.0\.0\.1):/.test(KC)) throw new Error('local Keycloak only');
const values = {
  'keycloak.url': KC,
  'keycloak.publicUrl': KC,
  'keycloak.adminUser': 'admin',
  'keycloak.adminPassword': 'admin',
  'keycloak.adminClientId': 'admin-cli',
};
const kc = new KeycloakAdminService({ get: (k) => values[k] });
const RUN = Date.now().toString(36);
const UP = `up_${RUN}`;
const PROJ = `proj_${RUN}`;
const CALLBACK = 'http://localhost:4000/api/rest/v1/auth/callback/e2e/x';

async function admin(method, path, body) {
  const t = await (await fetch(`${KC}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: 'admin' }),
  })).json();
  const r = await fetch(`${KC}/admin/realms${path}`, {
    method,
    headers: { authorization: `Bearer ${t.access_token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
  try { return text ? JSON.parse(text) : null; } catch { return text; }
}

/** A browser: path-aware cookies, redirects followed by hand. */
function browser() {
  const jar = [];
  const cookieFor = (url) => {
    const p = new URL(url).pathname;
    return jar.filter((c) => p.startsWith(c.path)).map((c) => `${c.name}=${c.value}`).join('; ');
  };
  const store = (res) => {
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const [nv, ...attrs] = raw.split(';');
      const [name, ...v] = nv.split('=');
      const path = (attrs.find((a) => a.trim().toLowerCase().startsWith('path=')) || 'path=/').split('=')[1].trim();
      const i = jar.findIndex((c) => c.name === name.trim() && c.path === path);
      const entry = { name: name.trim(), value: v.join('='), path };
      if (i >= 0) jar[i] = entry; else jar.push(entry);
    }
  };
  async function go(url, init = {}) {
    for (let i = 0; i < 20; i++) {
      const res = await fetch(url, { ...init, redirect: 'manual', headers: { ...(init.headers || {}), cookie: cookieFor(url) } });
      store(res);
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        if (loc.startsWith(CALLBACK)) return { callback: new URL(loc) };
        url = new URL(loc, url).toString();
        init = {};
        continue;
      }
      return { status: res.status, url, html: await res.text() };
    }
    throw new Error('too many redirects');
  }
  return { go };
}

const formAction = (html) => html.match(/<form[^>]*action="([^"]+)"/)[1].replace(/&amp;/g, '&');

async function socialSignIn(alias, username) {
  const b = browser();
  const start = `${KC}/realms/${PROJ}/protocol/openid-connect/auth?` + new URLSearchParams({
    client_id: `${PROJ}-anon`, response_type: 'code', scope: 'openid', redirect_uri: CALLBACK, kc_idp_hint: alias,
  });
  const login = await b.go(start);
  assert.ok(login.html?.includes('kc-form-login'), `upstream login page for ${alias}`);
  return b.go(formAction(login.html), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password: 'Up-pass-1!' }),
  });
}

async function exchange(code) {
  const r = await fetch(`${KC}/realms/${PROJ}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: `${PROJ}-anon`, code, redirect_uri: CALLBACK }),
  });
  const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  return { tokens: body, claims: JSON.parse(Buffer.from(body.access_token.split('.')[1], 'base64url').toString()) };
}

const findUser = async (email) => (await admin('GET', `/${PROJ}/users?email=${encodeURIComponent(email)}&exact=true`))[0];
const links = async (id) => (await admin('GET', `/${PROJ}/users/${id}/federated-identity`)).map((l) => l.identityProvider);

try {
  // The "provider": a realm with a confidential client and three people with confirmed addresses.
  await admin('POST', '', { realm: UP, enabled: true });
  await admin('POST', `/${UP}/clients`, {
    clientId: 'upstream-app', publicClient: false, secret: 'broker-secret', standardFlowEnabled: true,
    redirectUris: [`${KC}/realms/${PROJ}/broker/*`],
  });
  for (const who of ['victim', 'newbie', 'gvictim']) {
    await admin('POST', `/${UP}/users`, {
      username: who, email: `${who}-${RUN}@example.test`, firstName: who, lastName: 'Up', enabled: true, emailVerified: true,
      credentials: [{ type: 'password', value: 'Up-pass-1!', temporary: false }],
    });
  }

  // The project realm as the API builds it.
  await kc.onModuleInit();
  await kc.createRealm(PROJ, { newProject: true });
  await kc.createClients(PROJ);
  await kc.ensureAnonClientRedirectUri(PROJ, 'http://localhost:4000/api/rest/v1/auth/callback/e2e/*');
  const oidc = (alias) => ({
    alias, providerId: 'oidc', enabled: true,
    // As a provider made before SEC-1218-8: trusted, auto-linking. The heal below decides.
    trustEmail: true, firstBrokerLoginFlowAlias: 'auto-link-broker',
    config: {
      authorizationUrl: `${KC}/realms/${UP}/protocol/openid-connect/auth`,
      // Back-channel calls run inside the container, where Keycloak listens on 8080.
      tokenUrl: `http://localhost:8080/realms/${UP}/protocol/openid-connect/token`,
      userInfoUrl: `http://localhost:8080/realms/${UP}/protocol/openid-connect/userinfo`,
      clientId: 'upstream-app', clientSecret: 'broker-secret', clientAuthMethod: 'client_secret_post',
      defaultScope: 'openid email profile', validateSignature: 'false', syncMode: 'LEGACY', disableUserInfo: 'true',
    },
  });
  await kc.ensureAutoLinkFlow(PROJ);
  await admin('POST', `/${PROJ}/identity-provider/instances`, oidc('microsoft'));
  await admin('POST', `/${PROJ}/identity-provider/instances`, oidc('google'));
  assert.deepEqual(await kc.ensureSocialLoginProfile(PROJ), []);
  const ms = await admin('GET', `/${PROJ}/identity-provider/instances/microsoft`);
  const go = await admin('GET', `/${PROJ}/identity-provider/instances/google`);
  assert.equal(ms.trustEmail, false); assert.equal(ms.firstBrokerLoginFlowAlias, 'first broker login');
  assert.equal(go.trustEmail, true); assert.equal(go.firstBrokerLoginFlowAlias, 'auto-link-broker');
  console.log('ok  heal: microsoft trust off + confirm-link flow; google trust on + auto-link');

  // Pre-registered, unconfirmed accounts under the victims' addresses (the attacker's).
  const victimId = await kc.createProjectUser(PROJ, { email: `victim-${RUN}@example.test`, password: 'Attacker-1!' }, false);
  const gvictimId = await kc.createProjectUser(PROJ, { email: `gvictim-${RUN}@example.test`, password: 'Attacker-1!' }, false);

  // 1. Microsoft (does not verify addresses) + existing account: a confirmation page, no link.
  const r1 = await socialSignIn('microsoft', 'victim');
  assert.ok(!r1.callback, 'no code handed out');
  assert.match(r1.html, /already exists|linkAccount|Add to existing account/i, 'Keycloak asks before linking');
  assert.deepEqual(await links(victimId), [], 'nothing linked');
  console.log('ok  microsoft + existing unconfirmed account: confirmation page, not linked');

  // 2. Microsoft + new address: account made without any page, address not trusted.
  const r2 = await socialSignIn('microsoft', 'newbie');
  assert.ok(r2.callback, `new user reaches the app without a page (got ${r2.status} ${r2.url})`);
  const { claims: c2 } = await exchange(r2.callback.searchParams.get('code'));
  assert.equal(c2.email, `newbie-${RUN}@example.test`);
  assert.equal(c2.email_verified, false, 'an untrusted provider does not confirm the address');
  console.log('ok  microsoft + new address: no page, email_verified false');

  // 3. Google (auto-link) + the attacker's unconfirmed account: Keycloak links it (it cannot look
  //    at emailVerified); the API's callback check refuses, unlinks and ends the sessions.
  const r3 = await socialSignIn('google', 'gvictim');
  assert.ok(r3.callback, 'auto-linked and handed out a code');
  const { tokens: t3, claims: c3 } = await exchange(r3.callback.searchParams.get('code'));
  assert.equal(c3.sub, gvictimId, 'Keycloak linked into the pre-registered account');
  assert.equal(c3.email_verified, false);
  assert.deepEqual(await links(gvictimId), ['google']);
  const sdk = Object.create(ProjectSdkAuthService.prototype);
  Object.assign(sdk, {
    keycloak: kc,
    config: { get: () => undefined },
    logger: { warn: () => {}, log: () => {}, error: (m) => console.error(m), debug: () => {} },
  });
  assert.equal(await sdk.settleProviderAddress(PROJ, 'google', c3), 'refused');
  assert.deepEqual(await links(gvictimId), [], 'link removed');
  assert.equal((await findUser(`gvictim-${RUN}@example.test`)).emailVerified, false, 'not marked verified');
  const refresh = await fetch(`${KC}/realms/${PROJ}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: `${PROJ}-anon`, refresh_token: t3.refresh_token }),
  });
  assert.equal(refresh.status, 400, 'the session of that sign-in is gone');
  console.log('ok  google + pre-registered unconfirmed account: refused, unlinked, session ended');

  // 4. Google + new address: created confirmed, no page (unchanged behaviour).
  await admin('POST', `/${UP}/users`, {
    username: 'gnew', email: `gnew-${RUN}@example.test`, firstName: 'G', lastName: 'New', enabled: true, emailVerified: true,
    credentials: [{ type: 'password', value: 'Up-pass-1!', temporary: false }],
  });
  const r4 = await socialSignIn('google', 'gnew');
  assert.ok(r4.callback);
  const { claims: c4 } = await exchange(r4.callback.searchParams.get('code'));
  assert.equal(c4.email_verified, true, 'trusted provider: new account confirmed');
  assert.equal(await sdk.settleProviderAddress(PROJ, 'google', c4), 'unchanged');
  console.log('ok  google + new address: no page, email_verified true');

  // 5. Google + an existing CONFIRMED account: auto-linked silently, as before.
  const okId = await kc.createProjectUser(PROJ, { email: `gok-${RUN}@example.test`, password: 'Own-pass-1!' }, true);
  await admin('POST', `/${UP}/users`, {
    username: 'gok', email: `gok-${RUN}@example.test`, firstName: 'G', lastName: 'Ok', enabled: true, emailVerified: true,
    credentials: [{ type: 'password', value: 'Up-pass-1!', temporary: false }],
  });
  const r5 = await socialSignIn('google', 'gok');
  assert.ok(r5.callback, 'no page');
  const { claims: c5 } = await exchange(r5.callback.searchParams.get('code'));
  assert.equal(c5.sub, okId);
  assert.equal(c5.email_verified, true);
  assert.equal(await sdk.settleProviderAddress(PROJ, 'google', c5), 'unchanged');
  assert.deepEqual(await links(okId), ['google']);
  console.log('ok  google + existing confirmed account: linked silently, signed in');
} finally {
  await admin('DELETE', `/${PROJ}`).catch(() => {});
  await admin('DELETE', `/${UP}`).catch(() => {});
}
