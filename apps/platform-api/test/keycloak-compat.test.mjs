/**
 * Keycloak compatibility: the real KeycloakAdminService (from dist/) against
 * a real Keycloak server. CI runs it against every supported version
 * (deploy/components.env: KEYCLOAK_SUPPORTED) — 24 today and 26.
 *
 *   npm run build
 *   KEYCLOAK_URL=http://localhost:8080 KEYCLOAK_ADMIN_USER=admin KEYCLOAK_ADMIN_PASSWORD=admin \
 *     node --test test/keycloak-compat.test.mjs
 *
 * Node 22 or newer: the Keycloak admin client is an ES module the compiled
 * service requires.
 *
 * It creates one throwaway project realm and three platform users and removes
 * them at the end; nothing else on the server is changed except the master
 * realm settings the API itself applies at boot.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { KeycloakAdminService } = require('../dist/modules/auth/keycloak-admin.service.js');

const URL_BASE = (process.env.KEYCLOAK_URL || 'http://localhost:8080').replace(/\/+$/, '');
const values = {
  'keycloak.url': URL_BASE,
  'keycloak.publicUrl': URL_BASE,
  'keycloak.adminUser': process.env.KEYCLOAK_ADMIN_USER || 'admin',
  'keycloak.adminPassword': process.env.KEYCLOAK_ADMIN_PASSWORD || 'admin',
  'keycloak.adminClientId': 'admin-cli',
  'keycloak.postLogoutRedirectUrisExtra': '',
  'keycloak.realmSmtp': true,
  appUrl: 'http://localhost:3000',
  publicApiUrl: 'http://localhost:4000',
  platformKeycloakClientId: 'basefyio-platform',
  'oauth.googleClientId': '',
  'oauth.githubClientId': '',
  'mail.transport': 'smtp',
  'mail.from': 'Compat <noreply@example.test>',
  'mail.smtp.host': 'smtp.example.test',
  'mail.smtp.port': 587,
  'mail.smtp.security': 'starttls',
  'resend.replyTo': 'support@example.test',
};
const config = { get: (k) => values[k] };
const kc = new KeycloakAdminService(config);

const RUN = Date.now().toString(36);
const REALM = `compat_${RUN}`;
const USER_EMAIL = `user-${RUN}@example.test`;
const PLATFORM_EMAIL = `platform-${RUN}@example.test`;

async function adminToken() {
  const res = await fetch(`${URL_BASE}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: values['keycloak.adminUser'], password: values['keycloak.adminPassword'] }),
  });
  assert.equal(res.status, 200, 'admin token');
  return (await res.json()).access_token;
}

async function adminGet(path) {
  const res = await fetch(`${URL_BASE}/admin/realms${path}`, { headers: { Authorization: `Bearer ${await adminToken()}` } });
  assert.equal(res.status, 200, `GET ${path}`);
  return res.json();
}

async function passwordGrant(realm, clientId, username, password) {
  const res = await fetch(`${URL_BASE}/realms/${realm}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: clientId, username, password, scope: 'openid' }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, `password grant in ${realm}: ${JSON.stringify(body)}`);
  return body;
}

const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));

const tokenUrl = (realm) => `${URL_BASE}/realms/${realm}/protocol/openid-connect/token`;
const formPost = (url, fields, extra = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...extra }, body: new URLSearchParams(fields), redirect: 'manual' });

/** A password grant whose refusal is an answer, not a failure. */
async function rawPasswordGrant(realm, clientId, username, password) {
  const res = await formPost(tokenUrl(realm), { grant_type: 'password', client_id: clientId, username, password, scope: 'openid' });
  return { status: res.status, body: await res.json() };
}

async function refreshGrant(realm, clientId, refreshToken) {
  const res = await formPost(tokenUrl(realm), { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken });
  const body = await res.json();
  assert.equal(res.status, 200, `refresh in ${realm}: ${JSON.stringify(body)}`);
  return body;
}

/** What anyone with the password can do on a public client: the login page, then the code exchange. */
async function browserSignIn(realm, clientId, redirectUri, username, password) {
  const q = new URLSearchParams({ client_id: clientId, response_type: 'code', scope: 'openid', redirect_uri: redirectUri });
  const page = await fetch(`${URL_BASE}/realms/${realm}/protocol/openid-connect/auth?${q}`, { redirect: 'manual' });
  const action = (await page.text()).match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, '&');
  assert.ok(action, 'login form served');
  const cookie = (page.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  const login = await formPost(action, { username, password }, { Cookie: cookie });
  const code = new URL(login.headers.get('location') ?? '', redirectUri).searchParams.get('code');
  assert.ok(code, 'the login page hands out a code');
  const res = await formPost(tokenUrl(realm), { grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: redirectUri });
  assert.equal(res.status, 200);
  return res.json();
}

/** The data API's verification (ApiKeyGuard.verifyProjectJwt) against the realm's real keys. */
const { ApiKeyGuard } = require('../dist/common/guards/api-key.guard.js');
const guard = new ApiKeyGuard(null, config, null);
const guardVerify = (token, realm) => guard.verifyProjectJwt(token, realm);

test('boot: the API signs in and prepares the master realm', async () => {
  await kc.onModuleInit();
  // Start-up steps run in the background so a stalled Keycloak never blocks API boot.
  await kc.whenReady();
  const master = await adminGet('/master');
  assert.ok(master.accessTokenLifespan >= 1800, 'access token lifespan raised');
  assert.equal(master.loginWithEmailAllowed, true);
  assert.ok(master.ssoSessionIdleTimeout >= 2592000, 'sessions last 30 days');
  assert.equal(master.smtpServer?.host, 'smtp.example.test', 'realm SMTP written at boot');
  const flows = await adminGet('/master/authentication/flows');
  assert.ok(flows.some((f) => f.alias === 'auto-link-broker'), 'auto-link flow exists');
  const clients = await adminGet('/master/clients?clientId=basefyio-platform');
  assert.equal(clients.length, 1, 'platform OAuth client exists');
  const [cli] = await adminGet('/master/clients?clientId=admin-cli');
  assert.notEqual(cli.attributes?.['client.use.lightweight.access.token.enabled'], 'true', 'admin-cli issues full access tokens');
  await kc.assertHealthy();
});

test('project realm: create, clients, users, tokens carry the claims the API reads', async () => {
  await kc.createRealm(REALM);
  assert.equal(await kc.realmExists(REALM), true);
  const realm = await adminGet(`/${REALM}`);
  assert.equal(realm.smtpServer?.host, 'smtp.example.test', 'new realms get the SMTP settings');
  assert.equal(realm.smtpServer?.from, 'noreply@example.test');

  const keys = await kc.createClients(REALM);
  assert.match(keys.anonKey, /^bf_anon_/);
  const anonClient = `${REALM}-anon`;
  await kc.ensureRealmClientDirectGrant(REALM, anonClient);
  await kc.ensureRealmClientAuthTimeMapper(REALM, anonClient);

  const userId = await kc.createProjectUser(REALM, { email: USER_EMAIL, password: 'Compat-pass-1!', firstName: 'Compat', lastName: 'User' }, true);
  assert.ok(userId);
  const found = await kc.findUserInRealm(REALM, USER_EMAIL);
  assert.equal(found?.id, userId);

  // Keycloak 25 moved `sub` into a new default client scope ("basic"); the
  // API verifies end-user tokens and reads sub and email from them.
  const tokens = await passwordGrant(REALM, anonClient, USER_EMAIL, 'Compat-pass-1!');
  const c = claims(tokens.access_token);
  assert.equal(c.sub, userId, 'access token carries sub');
  assert.equal(c.email, USER_EMAIL, 'access token carries email');
  assert.match(c.iss, new RegExp(`/realms/${REALM}$`));
  // The anon client carries the auth_time mapper. Keycloak writes the AUTH_TIME
  // session note only when a browser sign-in completes, so a password grant
  // gets no auth_time from it on any version — the same on 24 and 26.
  const [anon] = await adminGet(`/${REALM}/clients?clientId=${anonClient}`);
  const mappers = await adminGet(`/${REALM}/clients/${anon.id}/protocol-mappers/models`);
  assert.ok(mappers.some((m) => m.name === 'auth_time'), 'auth_time mapper on the anon client');

  await kc.resetRealmUserPassword(REALM, userId, 'Compat-pass-2!');
  await passwordGrant(REALM, anonClient, USER_EMAIL, 'Compat-pass-2!');
  await kc.setUserRequiredAction(REALM, userId, 'UPDATE_PASSWORD', true);
  await kc.setUserRequiredAction(REALM, userId, 'UPDATE_PASSWORD', false);
  await kc.updateRealmUser(REALM, userId, { firstName: 'Renamed', phoneNumber: '+905550000000' });
  const after = await kc.getRealmUserById(REALM, userId);
  assert.equal(after?.firstName, 'Renamed');

  const users = await kc.listUsers(REALM);
  assert.ok(Array.isArray(users) && users.length >= 1);
  const info = await kc.getRealmInfo(REALM);
  assert.ok(info.clientCount >= 2);
});

// SEC-1218-7: the API refuses a user token whose address is not confirmed (on projects that
// require confirmation) by reading `email_verified`; it must be in every anon-client token.
test('project realm: email_verified in tokens, registration page follows allowSignup', async () => {
  const anonClient = `${REALM}-anon`;
  const verified = claims((await passwordGrant(REALM, anonClient, USER_EMAIL, 'Compat-pass-2!')).access_token);
  assert.equal(verified.email_verified, true, 'confirmed user: email_verified true');

  const unconfirmedEmail = `unconfirmed-${RUN}@example.test`;
  await kc.createProjectUser(REALM, { email: unconfirmedEmail, password: 'Compat-pass-3!', firstName: 'Un', lastName: 'Confirmed' }, false);
  // The attack shape: a direct password grant on the public client still answers (the realm
  // does not require verification), and the token says so.
  const unconfirmed = claims((await passwordGrant(REALM, anonClient, unconfirmedEmail, 'Compat-pass-3!')).access_token);
  assert.equal(unconfirmed.email, unconfirmedEmail);
  assert.equal(unconfirmed.email_verified, false, 'unconfirmed user: email_verified false');

  await kc.ensureAnonClientRedirectUri(REALM, 'http://localhost:4000/api/rest/v1/auth/callback/compat/*');
  const registrationPage = async () => {
    const res = await fetch(`${URL_BASE}/realms/${REALM}/protocol/openid-connect/registrations?client_id=${anonClient}&response_type=code&scope=openid&redirect_uri=${encodeURIComponent('http://localhost:4000/api/rest/v1/auth/callback/compat/x')}`);
    return /id="kc-register-form"/.test(await res.text());
  };
  assert.equal(await registrationPage(), true, 'the hosted sign-up form is served while sign-up is on');
  const before = await adminGet(`/${REALM}`);
  assert.equal(before.registrationAllowed, true, 'a realm starts with the page open (allowSignup defaults to true)');
  assert.equal(await kc.setRealmRegistrationAllowed(REALM, false), true);
  const after = await adminGet(`/${REALM}`);
  assert.equal(after.registrationAllowed, false);
  for (const k of ['accessTokenLifespan', 'bruteForceProtected', 'failureFactor', 'loginWithEmailAllowed', 'verifyEmail', 'enabled']) {
    assert.deepEqual(after[k], before[k], `${k} unchanged by the registration write`);
  }
  assert.equal(after.smtpServer?.host, before.smtpServer?.host, 'SMTP settings unchanged');
  assert.equal(await kc.setRealmRegistrationAllowed(REALM, false), false, 'no write when already in line');
  assert.equal(await registrationPage(), false, 'no hosted sign-up form while sign-up is off');
  await kc.setRealmRegistrationAllowed(REALM, true);
  assert.equal((await adminGet(`/${REALM}`)).registrationAllowed, true);
});

test('project realm: GoTrue claims, metadata and a session minted without a password', async () => {
  const anonClient = `${REALM}-anon`;
  const aal2Client = `${REALM}-anon-aal2`;
  // createClients made both clients with the mappers; ensure is a no-op on them and the
  // path a realm from before the facade takes.
  await kc.ensureRealmClientGoTrueMappers(REALM, anonClient);
  await kc.ensureRealmClientGoTrueMappers(REALM, aal2Client);
  for (const [clientId, aal] of [[anonClient, 'aal1'], [aal2Client, 'aal2']]) {
    const [c] = await adminGet(`/${REALM}/clients?clientId=${clientId}`);
    assert.ok(c, `${clientId} exists`);
    const names = (await adminGet(`/${REALM}/clients/${c.id}/protocol-mappers/models`)).map((m) => m.name);
    for (const n of ['app_metadata', 'user_metadata', 'role', 'aal', 'aud-authenticated', 'phone']) {
      assert.ok(names.includes(n), `${clientId} has the ${n} mapper`);
    }
    assert.equal(names.includes('amr'), aal === 'aal2', `amr only on the aal2 client`);
  }

  const user = await kc.findUserInRealm(REALM, USER_EMAIL);
  await kc.setRealmUserMetadata(REALM, user.id, {
    app_metadata: { organization_id: 'org-compat' },
    user_metadata: { full_name: 'Compat User' },
  });
  const tokens = await passwordGrant(REALM, anonClient, USER_EMAIL, 'Compat-pass-2!');
  const c = claims(tokens.access_token);
  assert.equal(c.role, 'authenticated', 'role claim');
  assert.equal(c.aal, 'aal1', 'aal claim');
  assert.ok([].concat(c.aud).includes('authenticated'), 'authenticated audience');
  assert.equal(c.app_metadata?.organization_id, 'org-compat', 'app_metadata is a JSON claim');
  assert.equal(c.app_metadata?.provider, 'email', 'default provider kept');
  assert.equal(c.user_metadata?.full_name, 'Compat User', 'user_metadata is a JSON claim');
  assert.equal(c.phone, '+905550000000', 'phone from the phoneNumber attribute');

  // SEC-1218-22: the aal2 client takes no password grant (a password is not a second factor).
  const refused = await rawPasswordGrant(REALM, aal2Client, USER_EMAIL, 'Compat-pass-2!');
  assert.equal(refused.status, 400, 'password grant on the aal2 client refused');
  assert.equal(refused.body.error, 'unauthorized_client');

  await kc.setRealmAccessTokenLifespan(REALM, 3600);
  assert.equal((await adminGet(`/${REALM}`)).accessTokenLifespan, 3600);

  // Minting: impersonation + prompt=none. Needs the admin account to be allowed to
  // impersonate in the realm, which the master admin is.
  const redirectUri = 'http://localhost:4000/api/rest/v1/auth/callback/compat/_mint';
  await kc.ensureAnonClientRedirectUri(REALM, 'http://localhost:4000/api/rest/v1/auth/callback/compat/*');
  const minted = await kc.mintSessionForUser(REALM, user.id, anonClient, redirectUri);
  const m = claims(minted.accessToken);
  assert.equal(m.sub, user.id, 'minted token names the user');
  assert.equal(m.azp, anonClient, 'minted token belongs to the anon client');
  assert.equal(m.role, 'authenticated');
  assert.ok(minted.refreshToken, 'minted session can be refreshed');
  const problems = await kc.ensureRealmGoTrueCompat(REALM);
  assert.deepEqual(problems, []);

  // SEC-1218-22: an aal2 session the API mints carries bf_mint, also after a refresh, and the
  // data API's verification keeps it at aal2.
  await kc.ensureAnonClientRedirectUri(REALM, 'http://localhost:4000/api/rest/v1/auth/callback/compat/*', aal2Client);
  const mintedAal2 = await kc.mintSessionForUser(REALM, user.id, aal2Client, redirectUri);
  const ma = claims(mintedAal2.accessToken);
  assert.equal(ma.aal, 'aal2');
  assert.deepEqual(ma.amr, [{ method: 'totp' }], 'amr is a JSON claim');
  assert.ok(typeof ma.bf_mint === 'string' && ma.bf_mint.length > 0, 'minted aal2 token carries bf_mint');
  const refreshedAal2 = await refreshGrant(REALM, aal2Client, mintedAal2.refreshToken);
  assert.ok(claims(refreshedAal2.access_token).bf_mint, 'refreshed aal2 token keeps bf_mint');
  assert.equal((await guardVerify(mintedAal2.accessToken, REALM))?.aal, 'aal2', 'guard keeps a minted aal2 token at aal2');
  assert.equal((await guardVerify(refreshedAal2.access_token, REALM))?.aal, 'aal2');
  assert.equal((await guardVerify(minted.accessToken, REALM))?.azp, anonClient, 'guard admits a minted aal1 token');
  assert.equal((await guardVerify(tokens.access_token, REALM))?.aal, 'aal1', 'guard admits a password-grant aal1 token');

  // The residual path the public client leaves open: an interactive sign-in with the password on
  // its login page. Keycloak hands out a token with aal2 claims but no bf_mint; the guard reads
  // it as aal1.
  const viaBrowser = await browserSignIn(REALM, aal2Client, redirectUri, USER_EMAIL, 'Compat-pass-2!');
  const vb = claims(viaBrowser.access_token);
  assert.equal(vb.aal, 'aal2', 'the client mapper still says aal2');
  assert.equal(vb.bf_mint, undefined, 'no bf_mint without an impersonated session');
  const screened = await guardVerify(viaBrowser.access_token, REALM);
  assert.equal(screened?.aal, 'aal1', 'guard demotes the unminted aal2 token');
  assert.equal(screened?.amr, undefined);

  // The realm's own admin-cli still takes a password grant (Keycloak default); its token is
  // genuine but is no project user token.
  const adminCli = await passwordGrant(REALM, 'admin-cli', USER_EMAIL, 'Compat-pass-2!');
  assert.equal(claims(adminCli.access_token).azp, 'admin-cli');
  assert.equal(await guardVerify(adminCli.access_token, REALM), null, 'guard refuses an admin-cli token');
});

test('SEC-1218-22: an existing realm\'s aal2 client is hardened in place by the ensure path', async () => {
  // A realm from before the fix: the aal2 client as createClients used to make it.
  const legacy = `${REALM}_legacy`;
  await kc.createRealm(legacy);
  const token = await adminToken();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const aal2Client = `${legacy}-anon-aal2`;
  const cb = 'http://localhost:4000/api/rest/v1/auth/callback/legacy/*';
  const redirectUri = 'http://localhost:4000/api/rest/v1/auth/callback/legacy/_mint';
  const created = await fetch(`${URL_BASE}/admin/realms/${legacy}/clients`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ clientId: aal2Client, enabled: true, publicClient: true, directAccessGrantsEnabled: true, standardFlowEnabled: true, redirectUris: [cb] }),
  });
  assert.equal(created.status, 201);
  const userId = await kc.createProjectUser(legacy, { email: USER_EMAIL, password: 'Legacy-pass-1!', firstName: 'L', lastName: 'U' }, true);
  try {
    // Before: the attack works (password grant on the aal2 client).
    assert.equal((await rawPasswordGrant(legacy, aal2Client, USER_EMAIL, 'Legacy-pass-1!')).status, 200);
    // A session minted before the hardening (no mapper yet).
    const before = await kc.mintSessionForUser(legacy, userId, aal2Client, redirectUri);
    assert.equal(claims(before.accessToken).bf_mint, undefined);

    // The first aal2 mint or refresh after the deploy runs this.
    await kc.ensureRealmClientGoTrueMappers(legacy, aal2Client);

    const [c] = await adminGet(`/${legacy}/clients?clientId=${aal2Client}`);
    assert.equal(c.directAccessGrantsEnabled, false, 'password grant off');
    assert.equal(c.standardFlowEnabled, true, 'standard flow kept (minting needs it)');
    assert.equal(c.publicClient, true);
    assert.deepEqual(c.redirectUris, [cb], 'the partial update kept the redirect URIs');
    const names = (await adminGet(`/${legacy}/clients/${c.id}/protocol-mappers/models`)).map((m) => m.name);
    for (const n of ['bf_mint', 'aal', 'amr', 'role']) assert.ok(names.includes(n), `${n} mapper present`);

    const after = await rawPasswordGrant(legacy, aal2Client, USER_EMAIL, 'Legacy-pass-1!');
    assert.equal(after.status, 400, 'password grant refused after hardening');
    // The session minted before the hardening gets the marker on its next refresh.
    const refreshed = await refreshGrant(legacy, aal2Client, before.refreshToken);
    assert.ok(claims(refreshed.access_token).bf_mint, 'pre-hardening minted session marked on refresh');
    const fresh = await kc.mintSessionForUser(legacy, userId, aal2Client, redirectUri);
    assert.ok(claims(fresh.accessToken).bf_mint);

    // Idempotent; the sign-in self-heal will not reopen the password grant.
    assert.equal(await kc.hardenAal2Client(legacy), true);
    assert.deepEqual(await kc.ensureRealmGoTrueCompat(legacy).then((p) => p.filter((x) => x.includes('aal2'))), []);
    assert.equal(await kc.ensureRealmClientDirectGrant(legacy, aal2Client), false);
    assert.equal((await adminGet(`/${legacy}/clients/${c.id}`)).directAccessGrantsEnabled, false);
  } finally {
    await fetch(`${URL_BASE}/admin/realms/${legacy}`, { method: 'DELETE', headers });
  }
});

test('project realm: identity providers and anonymous users', async () => {
  await kc.upsertIdentityProvider(REALM, 'google', 'compat-client-id', 'compat-secret', `http://localhost:4000/api/rest/v1/auth/callback/google`);
  const idps = await kc.listIdentityProviders(REALM);
  assert.ok(JSON.stringify(idps).includes('google'), 'google provider listed');

  // SEC-1218-8: Google trusts the address and auto-links; Microsoft does neither and uses the
  // built-in confirm-link flow, even when asked to trust.
  await kc.upsertIdentityProvider(REALM, 'microsoft', 'compat-ms', 'compat-secret', `http://localhost:4000/api/rest/v1/auth/callback/microsoft`, { trustEmail: true });
  const google = await adminGet(`/${REALM}/identity-provider/instances/google`);
  const microsoft = await adminGet(`/${REALM}/identity-provider/instances/microsoft`);
  assert.equal(google.trustEmail, true);
  assert.equal(google.firstBrokerLoginFlowAlias, 'auto-link-broker');
  assert.equal(microsoft.trustEmail, false);
  assert.equal(microsoft.firstBrokerLoginFlowAlias, 'first broker login');
  const autoLink = await adminGet(`/${REALM}/authentication/flows/auto-link-broker/executions`);
  assert.deepEqual(
    autoLink.map((e) => `${e.providerId}=${e.requirement}`),
    ['idp-create-user-if-unique=ALTERNATIVE', 'idp-auto-link=ALTERNATIVE'],
  );
  // The built-in flow links an existing account only after confirmation and proof.
  const confirm = await adminGet(`/${REALM}/authentication/flows/${encodeURIComponent('first broker login')}/executions`);
  const byProvider = Object.fromEntries(confirm.filter((e) => e.providerId).map((e) => [e.providerId, e]));
  assert.ok(byProvider['idp-create-user-if-unique'], 'creates a new account for a new address');
  assert.equal(byProvider['idp-confirm-link']?.requirement, 'REQUIRED', 'asks before linking an existing account');
  assert.ok(byProvider['idp-email-verification'], 'proof by a link mailed to the existing account');
  assert.ok(byProvider['idp-username-password-form'], 'or by the existing account\'s password');
  assert.ok(!byProvider['idp-auto-link'], 'never links silently');
  assert.equal(
    (await adminGet(`/${REALM}/authentication/config/${byProvider['idp-review-profile'].authenticationConfig}`)).config['update.profile.on.first.login'],
    'off',
    'no review page for a new account',
  );
  await kc.deleteIdentityProvider(REALM, 'microsoft');
  await kc.deleteIdentityProvider(REALM, 'google');

  const anonClient = `${REALM}-anon`;
  await kc.ensureRealmClientAnonymousClaimMapper(REALM, anonClient);
  const anonId = await kc.createAnonymousUser(REALM, `anon-${RUN}`, 'Anon-pass-1!');
  assert.ok(anonId);
});

test('project realm: deactivate, activate, delete', async () => {
  await kc.disableRealm(REALM);
  assert.equal((await adminGet(`/${REALM}`)).enabled, false);
  await kc.enableRealm(REALM);
  assert.equal((await adminGet(`/${REALM}`)).enabled, true);
  await kc.deleteRealm(REALM);
  assert.equal(await kc.realmExists(REALM), false);
});

test('platform users: create, sign in, reset, delete', async () => {
  const id = await kc.createPlatformUser({ email: PLATFORM_EMAIL, password: 'Platform-pass-1!', firstName: 'Platform', lastName: 'Compat' });
  assert.ok(id);
  const found = await kc.findPlatformUserByEmail(PLATFORM_EMAIL);
  assert.equal(found?.id, id);
  // Platform sign-in: a password grant on admin-cli, whose token must carry sub
  // and email (Keycloak 25+ makes admin-cli tokens lightweight; boot undoes it).
  const tokens = await passwordGrant('master', 'admin-cli', PLATFORM_EMAIL, 'Platform-pass-1!');
  assert.equal(claims(tokens.access_token).sub, id, 'master-realm token carries sub');
  assert.equal(claims(tokens.access_token).email, PLATFORM_EMAIL, 'master-realm token carries email');
  await kc.resetPlatformUserPassword(id, 'Platform-pass-2!', PLATFORM_EMAIL);
  await passwordGrant('master', 'admin-cli', PLATFORM_EMAIL, 'Platform-pass-2!');
  await kc.deletePlatformUser(id);
  assert.ok(!(await kc.findPlatformUserByEmail(PLATFORM_EMAIL)), 'platform user removed');
});

// ── SEC-61: ending a dashboard account's sessions after a password change ──────────────────────
//
// Dashboard sign-in is a password grant on admin-cli (the platform client `basefyio-platform` is a
// public browser client without direct grants), so the "dashboard" sessions below are admin-cli
// password grants, as in the test above. The CLI's own session comes two ways, both covered:
// the password confirmation (admin-cli password grant with offline_access) and the silent browser
// round trip (prompt=none with offline_access on the platform client, from the browser session).

const SESSIONS_EMAIL = `sessions-${RUN}@example.test`;
const SIGN_IN_CLIENT = values['keycloak.adminClientId'];
const PLATFORM_CLIENT = values.platformKeycloakClientId;
const PLATFORM_REDIRECT = 'http://localhost:3000/login';

const sidOf = (jwt) => {
  const c = claims(jwt);
  return c.sid ?? c.session_state;
};

/** The refresh grant's status: 200 when the session lives, 400 (invalid_grant) when it was ended. */
async function refreshStatus(clientId, refreshToken) {
  const res = await formPost(tokenUrl('master'), { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

/** A dashboard sign-in, optionally with offline_access (the CLI's password confirmation). */
async function platformPasswordGrant(password, offline = false) {
  const res = await formPost(tokenUrl('master'), {
    grant_type: 'password',
    client_id: SIGN_IN_CLIENT,
    username: SESSIONS_EMAIL,
    password,
    scope: offline ? 'openid email profile offline_access' : 'openid',
  });
  const body = await res.json();
  assert.equal(res.status, 200, `platform password grant: ${JSON.stringify(body)}`);
  if (offline) assert.equal(claims(body.refresh_token).typ, 'Offline', 'an offline token');
  return body;
}

/** Merge Set-Cookie headers into one Cookie header (later values win). */
function mergeCookies(jar, res) {
  for (const raw of res.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function codeExchange(clientId, location) {
  const code = new URL(location ?? '', PLATFORM_REDIRECT).searchParams.get('code');
  assert.ok(code, `a code in the redirect (${String(location).replace(/code=[^&]+/, 'code=…')})`);
  const res = await formPost(tokenUrl('master'), { grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: PLATFORM_REDIRECT });
  const body = await res.json();
  assert.equal(res.status, 200, `code exchange: ${JSON.stringify(body)}`);
  return body;
}

/** A browser sign-in on the platform client; returns its tokens and the browser's cookies. */
async function platformBrowserSignIn(password) {
  const jar = new Map();
  const q = new URLSearchParams({ client_id: PLATFORM_CLIENT, response_type: 'code', scope: 'openid', redirect_uri: PLATFORM_REDIRECT });
  const page = await fetch(`${URL_BASE}/realms/master/protocol/openid-connect/auth?${q}`, { redirect: 'manual' });
  let cookie = mergeCookies(jar, page);
  const action = (await page.text()).match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, '&');
  assert.ok(action, 'master login form served');
  const login = await formPost(action, { username: SESSIONS_EMAIL, password }, { Cookie: cookie });
  cookie = mergeCookies(jar, login);
  const tokens = await codeExchange(PLATFORM_CLIENT, login.headers.get('location'));
  return { tokens, cookie };
}

/** What /cli-authorize does: prompt=none with offline_access from the existing browser session. */
async function silentOfflineFromBrowser(cookie) {
  const q = new URLSearchParams({
    client_id: PLATFORM_CLIENT,
    response_type: 'code',
    scope: 'openid email profile offline_access',
    redirect_uri: PLATFORM_REDIRECT,
    prompt: 'none',
  });
  const res = await fetch(`${URL_BASE}/realms/master/protocol/openid-connect/auth?${q}`, { redirect: 'manual', headers: { Cookie: cookie } });
  await res.text().catch(() => undefined);
  const tokens = await codeExchange(PLATFORM_CLIENT, res.headers.get('location'));
  assert.equal(claims(tokens.refresh_token).typ, 'Offline', 'the silent round trip gives an offline token');
  return tokens;
}

test('SEC-61: a password change ends the other sessions (offline ones too); a reset ends all of them', async (t) => {
  const id = await kc.createPlatformUser({ email: SESSIONS_EMAIL, password: 'Sessions-pass-1!', firstName: 'Sessions', lastName: 'Compat' });
  assert.ok(id);
  try {
    // 1. Keep mode: two dashboard sessions and a CLI session of its own; session 1 asks.
    const s1 = await platformPasswordGrant('Sessions-pass-1!');
    const s2 = await platformPasswordGrant('Sessions-pass-1!');
    const cli = await platformPasswordGrant('Sessions-pass-1!', true);
    const sid1 = sidOf(s1.access_token);
    assert.ok(sid1, 'the dashboard token names its session (sid or session_state)');
    assert.notEqual(sidOf(s2.access_token), sid1);

    const kept = await kc.endPlatformUserSessions(id, { keepSessionId: sid1 });
    assert.equal(kept.keptCurrent, true);
    const s1After = await refreshStatus(SIGN_IN_CLIENT, s1.refresh_token);
    assert.equal(s1After.status, 200, `the asking session still refreshes: ${JSON.stringify(s1After.body?.error ?? '')}`);
    assert.equal((await refreshStatus(SIGN_IN_CLIENT, s2.refresh_token)).status, 400, 'the other dashboard session is refused');
    assert.equal((await refreshStatus(SIGN_IN_CLIENT, cli.refresh_token)).status, 400, 'the CLI offline session is refused');

    // 2. Shared id: the CLI's offline session made from the kept browser session itself.
    const browser = await platformBrowserSignIn('Sessions-pass-1!');
    const sidB = sidOf(browser.tokens.access_token);
    const silent = await silentOfflineFromBrowser(browser.cookie);
    const sharesId = sidOf(silent.access_token) === sidB;
    t.diagnostic(`offline session from the browser session shares its id: ${sharesId}`);

    const shared = await kc.endPlatformUserSessions(id, { keepSessionId: sidB });
    assert.equal((await refreshStatus(PLATFORM_CLIENT, silent.refresh_token)).status, 400, 'the silent CLI offline session is refused');
    if (sharesId) {
      assert.equal(shared.keptCurrent, false, 'nothing is kept when the offline session shares the id');
      assert.equal((await refreshStatus(PLATFORM_CLIENT, browser.tokens.refresh_token)).status, 400, 'the asking session ended too');
      assert.equal((await refreshStatus(SIGN_IN_CLIENT, s1After.body.refresh_token)).status, 400, 'and every other session');
    } else {
      // Not the shape this server produces: then the asking session can be kept, the offline one still ends.
      assert.equal(shared.keptCurrent, true);
      assert.equal((await refreshStatus(PLATFORM_CLIENT, browser.tokens.refresh_token)).status, 200, 'the asking session is kept');
    }

    // 3. Reset path: new password, every session ends, then the automatic sign-in right away.
    const s3 = await platformPasswordGrant('Sessions-pass-1!');
    const cli3 = await platformPasswordGrant('Sessions-pass-1!', true);
    await kc.resetPlatformUserPassword(id, 'Sessions-pass-2!', SESSIONS_EMAIL);
    assert.equal((await kc.endPlatformUserSessions(id)).keptCurrent, false);
    const fresh = await platformPasswordGrant('Sessions-pass-2!');
    const notBefore = (await adminGet(`/master/users/${id}`)).notBefore ?? 0;
    const freshIat = claims(fresh.refresh_token).iat;
    t.diagnostic(`fresh sign-in in the same second as the user's not-before: ${freshIat === notBefore}`);
    assert.ok(notBefore > 0, 'users.logout set the not-before (UserRepresentation.notBefore)');
    assert.ok(freshIat >= notBefore, 'the fresh sign-in is not older than the not-before');
    assert.equal((await refreshStatus(SIGN_IN_CLIENT, fresh.refresh_token)).status, 200, 'the sign-in made right after refreshes');
    for (const [name, rt, client] of [
      ['dashboard', s3.refresh_token, SIGN_IN_CLIENT],
      ['CLI offline', cli3.refresh_token, SIGN_IN_CLIENT],
      ['earlier browser', browser.tokens.refresh_token, PLATFORM_CLIENT],
    ]) {
      assert.equal((await refreshStatus(client, rt)).status, 400, `the earlier ${name} session is refused`);
    }
  } finally {
    await kc.deletePlatformUser(id);
  }
  assert.ok(!(await kc.findPlatformUserByEmail(SESSIONS_EMAIL)), 'sessions user removed');
});

test('SEC-61: the API\'s own Keycloak account is never signed out', async () => {
  const adminName = values['keycloak.adminUser'];
  const [admin] = await adminGet(`/master/users?username=${encodeURIComponent(adminName)}&exact=true`);
  assert.ok(admin?.id, 'the admin account exists');
  await assert.rejects(kc.endPlatformUserSessions(admin.id), /API's own Keycloak account/);
  // The service's own admin session, with its cached admin token, still works.
  await kc.assertHealthy();
  assert.ok(!(await kc.findPlatformUserByEmail(SESSIONS_EMAIL)), 'an admin read through the cached token answers');
});

test('SEC-61: the recorded ids are the sid claims of real tokens, so their access tokens are refused', async () => {
  const { isPlatformTokenRevoked } = require('../dist/common/auth/platform-session-revocation.js');
  const data = new Map();
  const memory = {
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => {
      data.set(k, v);
    },
  };
  // The booted service (its admin client is made in onModuleInit), with an in-memory store in
  // place of Redis for this test only; the constructor's optional `redis` is a plain property.
  const recording = kc;
  assert.ok(!('redis' in kc) || kc.redis === undefined, 'the shared service runs without Redis here');
  kc.redis = { durable: () => memory };
  const email = `revoked-${RUN}@example.test`;
  let id;
  try {
    id = await kc.createPlatformUser({ email, password: 'Revoked-pass-1!', firstName: 'Revoked', lastName: 'Compat' });
    const signIn = async (offline) => {
      const res = await formPost(tokenUrl('master'), {
        grant_type: 'password',
        client_id: SIGN_IN_CLIENT,
        username: email,
        password: 'Revoked-pass-1!',
        scope: offline ? 'openid email profile offline_access' : 'openid',
      });
      assert.equal(res.status, 200);
      return res.json();
    };
    const kept = await signIn(false);
    const other = await signIn(false);
    const cli = await signIn(true);
    await recording.endPlatformUserSessions(id, { keepSessionId: sidOf(kept.access_token) });
    assert.equal(await isPlatformTokenRevoked(memory, claims(other.access_token)), true, 'the other session\'s access token');
    assert.equal(await isPlatformTokenRevoked(memory, claims(cli.access_token)), true, 'the CLI offline access token');
    assert.equal(await isPlatformTokenRevoked(memory, claims(kept.access_token)), false, 'the kept session\'s access token');

    await recording.endPlatformUserSessions(id);
    const fresh = await signIn(false);
    assert.equal(await isPlatformTokenRevoked(memory, claims(kept.access_token)), true, 'every earlier session after end-all');
    assert.equal(await isPlatformTokenRevoked(memory, claims(fresh.access_token)), false, 'the sign-in made right after');
    assert.ok(data.size >= 3, 'markers were written through the service');
  } finally {
    kc.redis = undefined;
    if (id) await kc.deletePlatformUser(id);
  }
});

// ── The mobile apps' sessions (modules/auth/mobile-login.service.ts) ──
//
// A phone gets an offline session no browser shares: a new grant whose online twin is ended at once. These are the
// Keycloak facts that rests on.

test('mobile: a device session stands alone, outlives the browser, and ends without touching it', async () => {
  const password = 'Mobile-pass-1!';
  const id = await kc.createPlatformUser({ email: SESSIONS_EMAIL, password, firstName: 'Mobile', lastName: 'Compat' });
  const sessions = () => adminGet(`/master/users/${id}/sessions`);
  const online = async () => (await sessions()).map((s) => s.id);
  try {
    const signInAt = Date.now();
    const { tokens: browser, cookie } = await platformBrowserSignIn(password);
    const signedInAt = Date.now();
    const phone = await platformPasswordGrant(password, true);
    const other = await platformPasswordGrant(password, true);
    const [browserSid, phoneSid, otherSid] = [browser, phone, other].map((t) => sidOf(t.access_token));
    assert.equal(new Set([browserSid, phoneSid, otherSid]).size, 3, 'every grant has a session id of its own');

    assert.equal(await kc.separatePlatformOfflineSession(id, phoneSid), true);
    assert.equal(await kc.separatePlatformOfflineSession(id, otherSid), true);
    assert.deepEqual(await online(), [browserSid], 'only the browser has an online session left');
    for (let i = 0; i < 2; i++) assert.equal((await refreshStatus(SIGN_IN_CLIENT, phone.refresh_token)).status, 200, 'the offline session refreshes without its twin');

    assert.equal(await kc.endPlatformOfflineSession(id, phoneSid), true, 'the session was there');
    assert.equal((await refreshStatus(SIGN_IN_CLIENT, phone.refresh_token)).status, 400, 'the phone is signed out');
    assert.equal(await kc.endPlatformOfflineSession(id, phoneSid), false, 'the second time it is not');
    assert.equal((await refreshStatus(SIGN_IN_CLIENT, other.refresh_token)).status, 200, 'the other phone is not');
    assert.equal((await refreshStatus(PLATFORM_CLIENT, browser.refresh_token)).status, 200, 'the browser is not');

    // The start Keycloak reports is what a provider round trip is judged by (MobileLoginService.earliestStart): the
    // session of a sign-in that just finished passes, the same session seen 30 seconds later does not. Keycloak counts
    // in seconds.
    const { start } = (await sessions()).find((s) => s.id === browserSid);
    assert.ok(start > signInAt - 1_000 && start <= signedInAt, `the start is the time of the sign-in: ${start}, not in ${signInAt}..${signedInAt}`);
    assert.equal(await kc.separatePlatformOfflineSession(id, browserSid, start + 1), false, 'started before the bound: a browser');
    assert.ok((await online()).includes(browserSid), 'and is left alone');

    const fresh = await platformPasswordGrant(password, true);
    const freshSid = sidOf(fresh.access_token);
    const twin = (await sessions()).find((s) => s.id === freshSid);
    console.log(`an offline grant ${twin ? `has an online twin, started ${Date.now() - twin.start} ms ago` : 'has no online twin'}`);
    assert.equal(await kc.separatePlatformOfflineSession(id, freshSid, Date.now() - 30_000), true, 'started within the last 30 seconds, or stands alone already');
    assert.ok(!(await online()).includes(freshSid));
    assert.equal((await refreshStatus(SIGN_IN_CLIENT, fresh.refresh_token)).status, 200, 'and goes on');
    assert.equal(await kc.endPlatformOfflineSession(id, freshSid), true);

    // The silent round trip is not used for phones: it answers from the browser's own session, and is recognised.
    const silent = await silentOfflineFromBrowser(cookie);
    if (sidOf(silent.access_token) === browserSid) {
      assert.equal(await kc.separatePlatformOfflineSession(id, browserSid, Date.now() + 60_000), false, 'an older session is a browser');
      assert.deepEqual(await online(), [browserSid], 'and is left alone');
    }

    // Dashboard sign-out: the refresh-token logout.
    await formPost(`${URL_BASE}/realms/master/protocol/openid-connect/logout`, { client_id: PLATFORM_CLIENT, refresh_token: browser.refresh_token });
    assert.deepEqual(await online(), [], 'the browser is signed out');
    assert.equal((await refreshStatus(SIGN_IN_CLIENT, other.refresh_token)).status, 200, 'the phone goes on');
    const { ended } = await kc.endPlatformUserSessions(id);
    assert.ok(ended.includes(otherSid), 'and names it, so that its device leaves the list');
    assert.equal((await refreshStatus(SIGN_IN_CLIENT, other.refresh_token)).status, 400, 'sign out everywhere ends it');
  } finally {
    await kc.deletePlatformUser(id);
  }
});
