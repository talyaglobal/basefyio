/**
 * The Keycloak upgrade 24.0.5 -> 26.8.x under a running API, with synthetic data.
 *
 * One process plays the API: the real services from dist/ are booted against Keycloak 24 in production mode,
 * realms, users and sessions are made through them, Keycloak is stopped, two nodes of the image from
 * docker/keycloak take over the same database, and the same service objects go on. Then both nodes restart. Tokens
 * stay in this process: they are never written to a file and never printed.
 *
 *   npm run build
 *   KEYCLOAK_SERVERS=<script> KEYCLOAK_DB_URL=postgresql://... npm run test:keycloak-upgrade
 *
 * KEYCLOAK_SERVERS starts and stops the servers (scripts/ci/keycloak-upgrade-servers.sh, containers). The database
 * must be empty. Needs Node 22 or newer (see keycloak-compat.test.mjs).
 *
 * Not covered: the size of a real installation (time of the migration, first admin call), the pages in a
 * browser, a node that dies without shutting down, identity providers.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const axios = require('axios');
const pg = require('pg');
const { HttpService } = require('@nestjs/axios');
const { KeycloakAdminService } = require('../dist/modules/auth/keycloak-admin.service.js');
const { AuthService } = require('../dist/modules/auth/auth.service.js');
const { HealthService } = require('../dist/modules/health/health.service.js');
const { ProjectSdkAuthService } = require('../dist/modules/projects/project-sdk-auth.service.js');
const { jwtClaimSettings } = require('../dist/modules/projects/jwt-claim-settings.js');
const { ProjectJwtVerifier } = require('../dist/common/auth/project-jwt-verifier.js');
const { ApiKeyGuard } = require('../dist/common/guards/api-key.guard.js');

const A = 'http://localhost:8080';
const B = 'http://localhost:8081';
const MANAGEMENT = { [A]: 'http://localhost:9000', [B]: 'http://localhost:9001' };
const PUBLIC = 'https://auth.example.test';
const LIGHTWEIGHT = 'client.use.lightweight.access.token.enabled';

const servers = async (...args) => {
  const { stdout, stderr } = await promisify(execFile)(process.env.KEYCLOAK_SERVERS, args, { maxBuffer: 1e8 });
  if (args[0] === 'stop-old') console.log(stdout + stderr);
};

const settings = (url) => ({
  'keycloak.url': url,
  'keycloak.publicUrl': PUBLIC,
  'keycloak.adminUser': 'admin',
  'keycloak.adminPassword': 'admin',
  'keycloak.adminClientId': 'admin-cli',
  'keycloak.realmSmtp': false,
  appUrl: 'https://app.example.test',
  publicApiUrl: 'https://api.example.test',
  platformKeycloakClientId: 'basefyio-platform',
});
const configFor = (url) => ({ get: (k) => settings(url)[k] });
const config = configFor(A);

// ── The API under test: these objects live through the whole upgrade ──
const http = new HttpService(axios.create());
const kc = new KeycloakAdminService(config);
/** Another replica of the API with admin tokens of its own; after the upgrade its first admin call is a minted session. */
const replica = new KeycloakAdminService(config);
const health = new HealthService(null, null, config);
const guard = new ApiKeyGuard(null, config, null);
const verifier = new ProjectJwtVerifier(config, http);
/** The dashboard's sign-in service. The platform database is not part of this test: an account without a second factor or failed attempts. */
const auth = new AuthService(
  config,
  http,
  kc,
  {
    user: { findUnique: async () => null, update: async () => ({}), updateMany: async () => ({}) },
    loginSecurityState: {
      upsert: async () => ({ consecutiveFailed: 0, lockedUntil: null }),
      findUnique: async () => ({ consecutiveFailed: 0, lockedUntil: null }),
      update: async () => ({}),
    },
  },
  null,
  null,
  null,
  null,
);
const userFromToken = (realm, token) => ProjectSdkAuthService.prototype.getUserFromToken.call({ config, http }, { keycloakRealm: realm }, token);

// ── Plain requests (not counted as the API's own) ──
const plainFetch = globalThis.fetch;
const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
const sidOf = (jwt) => claims(jwt).sid ?? claims(jwt).session_state;
const tokenPath = (realm) => `/realms/${realm}/protocol/openid-connect/token`;

async function grant(base, realm, fields, headers = {}) {
  const res = await plainFetch(`${base}${tokenPath(realm)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
/** Fails with Keycloak's error text only: a body with tokens in it is never part of a message. */
function granted(what, { status, body }) {
  assert.equal(status, 200, `${what}: ${status} ${body.error ?? ''} ${body.error_description ?? ''}`);
  return body;
}
const signIn = async (base, realm, clientId, username, password, scope = 'openid', headers) =>
  granted(`password sign-in in ${realm}`, await grant(base, realm, { grant_type: 'password', client_id: clientId, username, password, scope }, headers));
const refresh = (base, realm, clientId, refreshToken) =>
  grant(base, realm, { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken });
const refreshed = async (base, realm, clientId, refreshToken) => granted(`refresh in ${realm}`, await refresh(base, realm, clientId, refreshToken));

const adminToken = async (base = A) => (await signIn(base, 'master', 'admin-cli', 'admin', 'admin')).access_token;
async function admin(path, { base = A, method = 'GET', body } = {}) {
  const res = await plainFetch(`${base}/admin/realms${path}`, {
    method,
    headers: { Authorization: `Bearer ${await adminToken(base)}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.ok(res.ok, `${method} ${path}: ${res.status}`);
  return method === 'GET' ? res.json() : undefined;
}
const clientOf = async (realm, clientId, base = A) => (await admin(`/${realm}/clients?clientId=${clientId}`, { base }))[0];
const lightweight = async () => (await clientOf('master', 'admin-cli')).attributes?.[LIGHTWEIGHT];
async function setLightweight(value) {
  const c = await clientOf('master', 'admin-cli');
  await admin(`/master/clients/${c.id}`, { method: 'PUT', body: { ...c, attributes: { ...c.attributes, [LIGHTWEIGHT]: value } } });
}

const status = (url) => plainFetch(url, { signal: AbortSignal.timeout(5_000) }).then((r) => r.status, () => 0);
async function until(what, seconds, check) {
  const start = Date.now();
  let last;
  while (Date.now() - start < seconds * 1000) {
    last = await check().catch((err) => err?.message);
    if (last === true) return Math.round((Date.now() - start) / 100) / 10;
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.fail(`${what}: not within ${seconds} s (last: ${last})`);
}
const ready = (base) => until(`${base} ready on the management port`, 240, async () => (await status(`${MANAGEMENT[base]}/health/ready`)) === 200);
const clusterSize = async (base) => {
  const text = await (await plainFetch(`${MANAGEMENT[base]}/metrics`)).text();
  return Number(/^vendor_cluster_size(?:\{[^}]*\})? ([\d.]+)/m.exec(text)?.[1] ?? NaN);
};
const oneCluster = () =>
  until('the two nodes form one cluster', 60, async () => {
    const sizes = [await clusterSize(A), await clusterSize(B)];
    return sizes.every((n) => n === 2) || `cluster sizes ${sizes}`;
  });

async function sql(text) {
  const db = new pg.Client({ connectionString: process.env.KEYCLOAK_DB_URL });
  await db.connect();
  try {
    return (await db.query(text)).rows;
  } finally {
    await db.end();
  }
}
const modelVersion = async () => (await sql('select version from migration_model order by update_time desc limit 1'))[0]?.version;
const counts = async () =>
  (await sql(`select (select count(*) from realm)::int realms, (select count(*) from user_entity)::int users,
    (select count(*) from credential)::int credentials, (select count(*) from offline_user_session where offline_flag = '1')::int offline`))[0];
const hashes = async () =>
  (await sql(`select credential_data::json->>'algorithm' a, count(*)::int n from credential where type = 'password' group by 1 order by 1`))
    .map((r) => `${r.a}: ${r.n}`).join(', ');

/** The API's own admin sign-ins, by the way they are made: the admin client package (fetch) and axios. */
const adminSignIns = { package: 0, axios: 0 };
const isAdminSignIn = (url, body) =>
  String(url).startsWith(A + tokenPath('master')) && /(^|&)username=admin(&|$)/.test(String(body)) && /grant_type=password/.test(String(body));
globalThis.fetch = (url, init) => {
  if (isAdminSignIn(url, init?.body)) adminSignIns.package += 1;
  return plainFetch(url, init);
};
axios.interceptors.request.use((c) => {
  if (isAdminSignIn(c.url, c.data)) adminSignIns.axios += 1;
  return c;
});

// ── Steps: each needs the ones before it, so the first failure of a `must` step skips the rest ──
let stoppedBy = null;
const step = (name, fn, { must = false } = {}) =>
  test(name, { timeout: 300_000 }, async (t) => {
    if (stoppedBy) return t.skip(`not run: "${stoppedBy}" failed`);
    try {
      await fn(t);
    } catch (err) {
      if (must) stoppedBy = name;
      throw err;
    }
  });
after(() => [kc, replica].forEach((service) => service.onModuleDestroy()));

const PASSWORD = 'Upgrade-pass-1!';
const DASHBOARD_EMAIL = 'dashboard@example.test';
const CALLBACK = 'https://api.example.test/api/rest/v1/auth/callback/upgrade';
/** A realm of a new project (single-use refresh tokens) and one with the defaults older projects have. */
const REALMS = [
  { realm: 'proj_new', email: 'new-user@example.test', opts: { newProject: true, deferSetup: false } },
  { realm: 'proj_old', email: 'old-user@example.test', opts: {} },
];
const OFFLINE = 'openid email profile offline_access';
/** Everything made on 24 that has to be recognised on 26. */
const seeded = { projects: {} };
/** The claims the API key guard, the project token verifier and the row-level security settings read. */
const READ_CLAIMS = ['iss', 'sub', 'email', 'email_verified', 'role', 'aud', 'azp', 'typ', 'aal', 'phone', 'app_metadata', 'user_metadata', 'preferred_username'];
const pick = (c) => Object.fromEntries(READ_CLAIMS.map((k) => [k, c[k]]));

async function assertProjectToken(token, { realm, email, userId }) {
  const c = claims(token);
  assert.equal(c.iss, `${PUBLIC}/realms/${realm}`, 'the issuer is the public address');
  assert.equal(c.sub, userId);
  assert.equal(c.email, email);
  assert.equal(c.email_verified, true);
  assert.equal(c.role, 'authenticated');
  assert.ok([].concat(c.aud).includes('authenticated'), 'audience');
  assert.ok(sidOf(token), 'names its session');
  assert.equal((await guard.verifyProjectJwt(token, realm))?.sub, userId, 'the API key guard admits it');
  const verified = await verifier.verify(token, realm);
  assert.equal(verified?.sub, userId, 'the project token verifier admits it');
  assert.deepEqual(jwtClaimSettings('authenticated', verified), [
    ['request.jwt.claim.sub', userId],
    ['request.jwt.claim.role', 'authenticated'],
    ['request.jwt.claim.email', email],
  ]);
}

// ── Keycloak 24 ──

step('24: starts in production mode, the API boots and finds it healthy', async (t) => {
  await servers('start-old');
  t.diagnostic(`24.0.5 ready after ${await until('Keycloak 24 ready', 240, async () => (await status(`${A}/health/ready`)) === 200)} s`);
  for (const service of [kc, replica]) {
    await service.onModuleInit();
    await service.whenReady();
    assert.equal(service.isReady(), true);
    // The five-minute check of the sign-in client would make the steps below depend on the clock.
    clearInterval(service.signInTokenTimer);
    // The first tokens on an empty server live 60 s, because the boot raises the lifetime after signing in. An
    // API that has been running holds 30-minute tokens: take those.
    service.adminToken = null;
    service.adminClientValidUntil = 0;
  }
  assert.notEqual(await lightweight(), 'true', 'full access tokens on 24');
  assert.equal((await health.keycloak()).state, 'ok', 'readiness check without KEYCLOAK_HEALTH_URL');
}, { must: true });

step('24: realms, users and sessions, made the way the API makes them', async (t) => {
  seeded.dashboardUser = await kc.createPlatformUser({ email: DASHBOARD_EMAIL, password: PASSWORD, firstName: 'Dash', lastName: 'Board' });
  const login = await auth.login(DASHBOARD_EMAIL, PASSWORD);
  assert.equal(claims(login.accessToken).sub, seeded.dashboardUser);
  assert.equal(claims(login.accessToken).iss, `${PUBLIC}/realms/master`);
  seeded.dashboardOnline = login.refreshToken;
  seeded.dashboardOffline = (await signIn(A, 'master', 'admin-cli', DASHBOARD_EMAIL, PASSWORD, OFFLINE)).refresh_token;
  assert.equal(claims(seeded.dashboardOffline).typ, 'Offline');

  for (const p of REALMS) {
    const { realm, email } = p;
    const anon = `${realm}-anon`;
    await kc.createRealm(realm, p.opts);
    await kc.createClients(realm);
    for (const c of [anon, `${anon}-aal2`]) await kc.ensureAnonClientRedirectUri(realm, `${CALLBACK}/*`, c);
    p.userId = await kc.createProjectUser(
      realm,
      { email, password: PASSWORD, firstName: 'Project', lastName: 'User' },
      true,
      { app_metadata: { organization_id: `org-${realm}` }, user_metadata: { full_name: 'Project User' }, phone: '+15555550100' },
    );
    const online = await signIn(A, realm, anon, email, PASSWORD);
    await assertProjectToken(online.access_token, p);
    const offline = await signIn(A, realm, anon, email, PASSWORD, OFFLINE);
    const minted = await kc.mintSessionForUser(realm, p.userId, `${anon}-aal2`, `${CALLBACK}/_mint`);
    assert.equal((await guard.verifyProjectJwt(minted.accessToken, realm))?.aal, 'aal2');
    assert.equal((await userFromToken(realm, online.access_token)).id, p.userId);
    seeded.projects[realm] = {
      claims: claims(online.access_token),
      online: online.refresh_token,
      offline: offline.refresh_token,
      minted: minted.refreshToken,
    };
  }
  // Both replicas hold an admin token for axios and one for the admin client package now; another one is kept here.
  await replica.finishRealmSetup('proj_new');
  assert.ok(await replica.realmExists('proj_new'));
  for (const service of [kc, replica]) {
    for (const until of [service.adminToken.expiresAt, service.adminClientValidUntil]) assert.ok(until - Date.now() > 20 * 60_000, 'a 30-minute admin token');
  }
  seeded.adminToken = await adminToken();
  seeded.counts = await counts();
  t.diagnostic(`model ${await modelVersion()}; ${JSON.stringify(seeded.counts)}; password hashes: ${await hashes()}`);
}, { must: true });

// ── The upgrade ──

step('24 stops: the API answers "unavailable", not an error about the account', async () => {
  await servers('stop-old');
  await until('Keycloak 24 gone', 60, async () => (await status(`${A}/health/ready`)) === 0);
  await assert.rejects(auth.refresh(seeded.dashboardOnline), (err) => err.getStatus?.() === 503, 'a refresh is a 503, which signs nobody out');
  assert.equal((await health.keycloak()).state, 'failing');
}, { must: true });

step('26: the first node migrates the database, the second joins, one cluster', async (t) => {
  await servers('start-new', 'a');
  t.diagnostic(`node A ready after ${await ready(A)} s, migration included`);
  await servers('start-new', 'b');
  t.diagnostic(`node B ready after ${await ready(B)} s; one cluster after another ${await oneCluster()} s`);
  const version = await modelVersion();
  assert.match(version, /^26\./, 'the database is migrated');
  assert.deepEqual(await counts(), seeded.counts, 'no realm, user, password or offline session is lost');
  t.diagnostic(`model ${version}`);
}, { must: true });

step('26: health and metrics are on port 9000 only, and the API finds Keycloak healthy', async () => {
  for (const base of [A, B]) {
    for (const path of ['/health', '/health/ready', '/health/live', '/metrics']) {
      assert.equal(await status(`${MANAGEMENT[base]}${path}`), 200, `${path} on the management port`);
      assert.equal(await status(`${base}${path}`), 404, `${path} beside the sign-in pages`);
    }
  }
  assert.equal((await health.keycloak()).state, 'ok', 'readiness check without KEYCLOAK_HEALTH_URL');
});

step('26: admin tokens from before the stop are refused; the running API signs in once per path and goes on', async (t) => {
  const old = await plainFetch(`${A}/admin/realms/proj_new`, { headers: { Authorization: `Bearer ${seeded.adminToken}` } });
  assert.equal(old.status, 401, 'an admin token of a lost session');

  // The cached tokens are far from their expiry: nothing but the 401 makes the service renew them.
  const before = { ...adminSignIns };
  const signIns = () => ({ package: adminSignIns.package - before.package, axios: adminSignIns.axios - before.axios });

  const [a, b, c] = await Promise.all([
    kc.findUserInRealm('proj_new', REALMS[0].email),
    kc.findUserInRealm('proj_old', REALMS[1].email),
    kc.getRealmInfo('proj_old'),
  ]);
  assert.deepEqual([a?.id, b?.id], [REALMS[0].userId, REALMS[1].userId]);
  assert.ok(c);
  assert.deepEqual(signIns(), { package: 1, axios: 0 }, 'admin client package: three calls at once, one new sign-in');

  // finishRealmSetup reads the realm through axios with the cached token and only logs a failure, so the answer is checked here.
  const seen = [];
  const watch = axios.interceptors.response.use(
    (r) => (seen.push(r.status), r),
    (err) => (seen.push(err.response?.status ?? 0), Promise.reject(err)),
  );
  try {
    await kc.finishRealmSetup('proj_new');
  } finally {
    axios.interceptors.response.eject(watch);
  }
  t.diagnostic(`axios answers: ${seen.join(', ')}`);
  assert.ok(seen.length && seen.every((s) => s >= 200 && s < 300), 'every axios call ends in success');
  assert.deepEqual(signIns(), { package: 1, axios: 1 }, 'axios: one new sign-in, and no further one of the package');
});

step('26: the first admin call of a running replica is a minted session (mailed link, second factor)', async () => {
  // mintSessionForUser takes every status as an answer, so a 401 does not reject like in the calls above.
  const before = adminSignIns.axios;
  const { realm, userId } = REALMS[0];
  const minted = await replica.mintSessionForUser(realm, userId, `${realm}-anon-aal2`, `${CALLBACK}/_mint`);
  assert.equal(claims(minted.accessToken).sub, userId);
  assert.equal(adminSignIns.axios - before, 1, 'one new sign-in');
});

// ── Dashboard sign-in ──

step('26: the migration switches admin-cli to lightweight tokens; the running API repairs the first sign-in', async (t) => {
  assert.equal(await lightweight(), 'true', 'the migration switched lightweight tokens on');
  const broken = claims((await signIn(A, 'master', 'admin-cli', DASHBOARD_EMAIL, PASSWORD)).access_token);
  assert.equal(broken.sub, undefined, 'such a token has no sub');
  assert.equal(broken.email, undefined, 'and no email');
  t.diagnostic(`claims of a lightweight token: ${Object.keys(broken).join(', ')}`);

  const login = await auth.login(DASHBOARD_EMAIL, PASSWORD);
  const c = claims(login.accessToken);
  assert.equal(c.sub, seeded.dashboardUser, 'sub');
  assert.equal(c.email, DASHBOARD_EMAIL, 'email');
  assert.equal(c.iss, `${PUBLIC}/realms/master`);
  assert.equal(await lightweight(), 'false', 'switched back');
  seeded.dashboard26 = login.refreshToken;
});

step('26: after the repair no token of the sign-in client lists the roles of the realms', async (t) => {
  // The migration also gave the client its full scope. With the "roles" scope still attached, the admin token then
  // grows with every realm; with some hundred of them it no longer fits into a request header (431).
  const c = await clientOf('master', 'admin-cli');
  assert.equal(c.fullScopeAllowed, true, 'the migration switched the full scope on');
  assert.equal(c.defaultClientScopes.includes('roles'), false, 'the "roles" scope is detached');
  const token = await adminToken();
  t.diagnostic(`admin token: ${token.length} bytes`);
  assert.ok(claims(token).sub, 'a full token');
  assert.equal(claims(token).realm_access, undefined, 'no roles of the master realm');
  assert.equal(claims(token).resource_access, undefined, 'no roles in the other realms');

  // The other replica signed in before the repair; it keeps its token, and the token keeps its rights.
  const before = { ...adminSignIns };
  const { realm, userId } = REALMS[0];
  const minted = await replica.mintSessionForUser(realm, userId, `${realm}-anon-aal2`, `${CALLBACK}/_mint`);
  assert.equal(claims(minted.accessToken).sub, userId);
  assert.deepEqual(adminSignIns, before, 'no new admin sign-in');
});

step('26: a refresh is repaired the same way, with the CLI session made on 24', async () => {
  await setLightweight('true'); // The step above switched it off.
  const sid = sidOf(seeded.dashboardOffline);
  const cli = await auth.refresh(seeded.dashboardOffline);
  assert.equal(claims(cli.accessToken).sub, seeded.dashboardUser, 'sub');
  assert.equal(claims(cli.accessToken).email, DASHBOARD_EMAIL, 'email');
  assert.equal(sidOf(cli.accessToken), sid, 'still the same session');
  assert.equal(await lightweight(), 'false');
  seeded.dashboardOffline = cli.refreshToken;

  assert.equal((await refresh(A, 'master', 'admin-cli', seeded.dashboardOnline)).status, 400, 'the online session of 24 is gone');
  await assert.rejects(auth.refresh(seeded.dashboardOnline), (err) => err.getStatus?.() === 401, 'which signs the dashboard out');
});

step('26: an API that boots after the upgrade switches full tokens on before anyone signs in', async () => {
  await setLightweight('true');
  const booted = new KeycloakAdminService(configFor(B));
  try {
    await booted.onModuleInit();
    await booted.whenReady();
    assert.equal(await lightweight(), 'false');
    const c = claims((await signIn(A, 'master', 'admin-cli', DASHBOARD_EMAIL, PASSWORD)).access_token);
    assert.equal(c.sub, seeded.dashboardUser);
    assert.equal(c.email, DASHBOARD_EMAIL);
  } finally {
    booted.onModuleDestroy();
  }
});

// ── Project realms ──

for (const p of REALMS) {
  const { realm, email } = p;
  const anon = `${realm}-anon`;

  step(`26, ${realm}: a user of 24 signs in and the token says what it said on 24`, async (t) => {
    for (const base of [A, B]) {
      const tokens = await signIn(base, realm, anon, email, PASSWORD);
      await assertProjectToken(tokens.access_token, p);
      const now = claims(tokens.access_token);
      const was = seeded.projects[realm].claims;
      assert.deepEqual(pick(now), pick(was), 'every claim the API reads is unchanged');
      const diff = (x, y) => Object.keys(x).filter((k) => !(k in y)).join(', ') || 'none';
      if (base === A) t.diagnostic(`claims no longer sent: ${diff(was, now)}; new: ${diff(now, was)}`);
    }
    for (const clientId of [anon, `${anon}-aal2`, `${realm}-service`]) {
      assert.ok((await clientOf(realm, clientId)).defaultClientScopes.includes('basic'), `${clientId} has the "basic" scope (it carries sub)`);
    }
  });

  step(`26, ${realm}: offline sessions of 24 go on, online ones are refused with 400`, async () => {
    const s = seeded.projects[realm];
    const offline = await refreshed(A, realm, anon, s.offline);
    assert.equal(sidOf(offline.access_token), sidOf(s.offline), 'the same session');
    await assertProjectToken(offline.access_token, p);
    s.offline = offline.refresh_token;
    for (const [what, clientId, token] of [['password', anon, s.online], ['minted', `${anon}-aal2`, s.minted]]) {
      const { status: code, body } = await refresh(A, realm, clientId, token);
      assert.equal(code, 400, `the ${what} session is refused`);
      assert.equal(body.error, 'invalid_grant');
    }
  });

  step(`26, ${realm}: a session is the same on both nodes, from sign-in to sign-out`, async () => {
    const first = await signIn(A, realm, anon, email, PASSWORD);
    const onB = await refreshed(B, realm, anon, first.refresh_token);
    const onA = await refreshed(A, realm, anon, onB.refresh_token);
    assert.equal(sidOf(onA.access_token), sidOf(first.access_token));
    await assertProjectToken(onB.access_token, p);

    assert.equal((await userFromToken(realm, onB.access_token)).id, p.userId, 'UserInfo on node A, as the API asks it');
    const userInfo = (base) =>
      plainFetch(`${base}/realms/${realm}/protocol/openid-connect/userinfo`, { headers: { Authorization: `Bearer ${onA.access_token}` } });
    for (const base of [A, B]) {
      const res = await userInfo(base);
      assert.equal(res.status, 200, 'UserInfo of a live session');
      assert.equal((await res.json()).email, email);
    }

    await plainFetch(`${B}/realms/${realm}/protocol/openid-connect/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: anon, refresh_token: onA.refresh_token }),
    });
    for (const base of [A, B]) {
      assert.equal((await userInfo(base)).status, 401, 'signed out on B, refused on both');
      assert.equal((await refresh(base, realm, anon, onA.refresh_token)).status, 400);
    }
  });

  step(`26, ${realm}: a second-factor session is minted and counts as aal2`, async () => {
    const minted = await kc.mintSessionForUser(realm, p.userId, `${anon}-aal2`, `${CALLBACK}/_mint`);
    const c = await guard.verifyProjectJwt(minted.accessToken, realm);
    assert.equal(c?.aal, 'aal2');
    assert.equal(c?.sub, p.userId);
    const onB = await refreshed(B, realm, `${anon}-aal2`, minted.refreshToken);
    assert.equal((await guard.verifyProjectJwt(onB.access_token, realm))?.aal, 'aal2', 'also after a refresh on the other node');
  });
}

step('26: a change written on one node is seen on the other', async (t) => {
  const lifespan = async (base) => (await admin('/proj_old', { base })).accessTokenLifespan;
  assert.equal(await lifespan(B), 1800); // Now in the cache of node B.
  await kc.setRealmAccessTokenLifespan('proj_old', 3600);
  t.diagnostic(`seen on node B after ${await until('node B sees the change', 10, async () => (await lifespan(B)) === 3600)} s`);
  const tokens = await signIn(B, 'proj_old', 'proj_old-anon', REALMS[1].email, PASSWORD);
  assert.equal(tokens.expires_in, 3600, 'and node B issues tokens by it');
});

step('26: sessions survive a restart of both nodes, and the API needs no new admin sign-in', async (t) => {
  t.diagnostic(`password hashes after the sign-ins: ${await hashes()}`);
  const live = [];
  for (const { realm, email } of REALMS) {
    live.push({ realm, clientId: `${realm}-anon`, tokens: await signIn(A, realm, `${realm}-anon`, email, PASSWORD) });
    live.push({ realm, clientId: `${realm}-anon`, tokens: { refresh_token: seeded.projects[realm].offline } });
  }
  live.push({ realm: 'master', clientId: 'admin-cli', tokens: { refresh_token: seeded.dashboard26 } });
  live.push({ realm: 'master', clientId: 'admin-cli', tokens: { refresh_token: seeded.dashboardOffline } });
  await kc.assertHealthy();
  const before = { ...adminSignIns };

  await servers('stop-new');
  await until('both nodes gone', 60, async () => (await status(`${MANAGEMENT[A]}/health/live`)) + (await status(`${MANAGEMENT[B]}/health/live`)) === 0);
  await servers('resume-new');
  t.diagnostic(`node A ready after ${await ready(A)} s, node B after another ${await ready(B)} s`);
  await oneCluster();

  for (const { realm, clientId, tokens } of live) {
    const sid = sidOf(tokens.refresh_token);
    const onB = await refreshed(B, realm, clientId, tokens.refresh_token);
    const onA = await refreshed(A, realm, clientId, onB.refresh_token);
    assert.equal(sidOf(onA.access_token), sid, 'the same session');
    assert.ok(claims(onA.access_token).sub && claims(onA.access_token).email);
    if (realm === 'proj_old') seeded.lastRefresh = onA.refresh_token;
    if (tokens.access_token) assert.equal((await userFromToken(realm, tokens.access_token)).email, claims(tokens.access_token).email, 'an access token from before the restart');
  }
  assert.equal((await kc.findUserInRealm('proj_new', REALMS[0].email))?.id, REALMS[0].userId);
  assert.deepEqual(adminSignIns, before, 'the admin session survived too');
  assert.equal(await lightweight(), 'false', 'full tokens stay on');
});

// ── Why the host name must be a full URL ──

step('26 with a bare host name: a token fetched over the internal address names an http issuer and is refused', async (t) => {
  await servers('start-bare');
  await ready(A);
  const { realm, email } = REALMS[0];
  const internal = await signIn(A, realm, `${realm}-anon`, email, PASSWORD);
  const issuer = claims(internal.access_token).iss;
  t.diagnostic(`issuer over the internal address: ${issuer}`);
  assert.match(issuer, /^http:\/\/auth\.example\.test(:\d+)?\/realms\/proj_new$/);
  assert.equal(await guard.verifyProjectJwt(internal.access_token, realm), null, 'the API refuses it');
  const { status: code, body } = await refresh(A, 'proj_old', 'proj_old-anon', seeded.lastRefresh);
  assert.equal(code, 400, 'sessions made under the https issuer cannot be refreshed over the internal address');
  assert.match(body.error_description, /Invalid token issuer/);
  const proxied = await signIn(A, realm, `${realm}-anon`, email, PASSWORD, 'openid', { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Port': '443' });
  assert.equal(claims(proxied.access_token).iss, `${PUBLIC}/realms/${realm}`, 'through a proxy the same server names the https issuer');
});
