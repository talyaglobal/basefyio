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
 * It creates one throwaway project realm and one platform user and removes
 * both at the end; nothing else on the server is changed except the master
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

  const aal2 = claims((await passwordGrant(REALM, aal2Client, USER_EMAIL, 'Compat-pass-2!')).access_token);
  assert.equal(aal2.aal, 'aal2');
  assert.deepEqual(aal2.amr, [{ method: 'totp' }], 'amr is a JSON claim');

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
