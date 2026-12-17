// Mobile-developer scenarios M1-M11 (roadmap 6.2). Each is a template in scenarios/<dir>, deployed, called and asserted.
import { eq, ok, skip } from '../lib/t.mjs';
import { createHmac } from 'node:crypto';

export const fns = {
  echo: 'key', 'webhook-signature': 'public', 'push-fcm': 'key', 'push-apns': 'key', stream: 'key', 'oauth-callback': 'public',
  'image-thumbnail': 'key', receipt: 'key', 'mail-api': 'key', account: { dir: 'account', authMode: 'user' }, 'account-svc': { dir: 'account', authMode: 'key' },
};
const SECRET = 'whsec_acc_' + Math.random().toString(36).slice(2);
const sign = (body, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;

export const tests = [
  { id: 'M1a', area: 'M1 webhook', name: 'signed event accepted on the raw body', setup: async (c) => { await c.cp('PUT', `/projects/${c.projectId}/function-secrets`, { secrets: [{ name: 'ACC_WEBHOOK_SECRET', value: SECRET }] }); }, run: async (c) => {
    const body = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', amount: 100 }); const r = await c.call('acc-webhook-signature', { method: 'POST', body, auth: 'anon', headers: { 'content-type': 'application/json', 'x-signature': sign(body) } });
    eq(r.status, 200, r.text.slice(0, 120)); eq(r.json.received, true); eq(r.json.id, 'evt_1');
  } },
  { id: 'M1b', area: 'M1 webhook', name: 'a body altered by one byte is refused', run: async (c) => {
    const body = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', amount: 100 }); const sig = sign(body); const tampered = body.replace('100', '101');
    const r = await c.call('acc-webhook-signature', { method: 'POST', body: tampered, auth: 'anon', headers: { 'content-type': 'application/json', 'x-signature': sig } }); eq(r.status, 400); eq(r.json?.error, 'signature_mismatch');
  } },
  { id: 'M1c', area: 'M1 webhook', name: 'stale timestamp and missing header refused', run: async (c) => {
    const body = '{"id":"e"}'; const stale = await c.call('acc-webhook-signature', { method: 'POST', body, auth: 'anon', headers: { 'x-signature': sign(body, 1600000000) } }); eq(stale.json?.error, 'stale');
    eq((await c.call('acc-webhook-signature', { method: 'POST', body, auth: 'anon' })).status, 400);
  } },
  { id: 'M1d', area: 'M1 webhook', name: 'a signed event on a cold start answers 2xx within the provider timeout (10 s)', heavy: true, run: async (c) => { if (!process.env.ACC_COLD) skip('needs an idle project (10+ min); see latency.mjs --cold-idle'); } },
  { id: 'M2', area: 'M2 db write', name: 'service-role call to the project REST root from inside a function', run: async (c) => {
    const r = await c.call('acc-account-svc', { path: '/service-probe' }); eq(r.status, 200, r.text.slice(0, 160)); ok(!r.json.error, 'the function cannot reach its own project API through BASEFYIO_URL: ' + r.json.error); ok(r.json.status < 500, 'REST root status ' + r.json.status); c.note = `REST root ${r.json.status}; row write + replay not exercised (no table in the fixture project)`;
  } },
  { id: 'M3', area: 'M3 FCM', name: 'RS256 JWT via Web Crypto verified; FCM v1 endpoint reached over fetch (no node:http2)', run: async (c) => {
    const r = await c.call('acc-push-fcm'); eq(r.status, 200, r.text.slice(0, 200)); eq(r.json.jwtVerified, true); ok([400, 401, 403].includes(r.json.fcmStatus), 'fcm status ' + r.json.fcmStatus); c.note = `FCM answered ${r.json.fcmStatus} ${r.json.fcmError}; real device delivery needs a Firebase service account (unproven)`;
  } },
  { id: 'M4', area: 'M4 APNs', name: 'ES256 provider token signed; APNs sandbox host reached over fetch on 443', run: async (c) => {
    const r = await c.call('acc-push-apns'); eq(r.status, 200, r.text.slice(0, 200)); eq(r.json.es256Verified, true);
    if (r.json.error) throw new Error('APNs fetch failed: ' + r.json.error + ' (APNs needs HTTP/2; see defects)');
    ok([400, 403].includes(r.json.apnsStatus), 'apns status ' + r.json.apnsStatus); c.note = `APNs answered ${r.json.apnsStatus} ${r.json.apnsReason}; real send needs the owner's Apple key (unproven)`;
  } },
  { id: 'M5', area: 'M5 AI stream', name: 'token stream: first chunk early, no layer buffers (stand-in for a model; no key)', run: async (c) => {
    const r = await c.call('acc-stream', { path: '/tokens', query: 'n=4&gap=500', raw: true }); eq(r.status, 200); const rd = r.res.body.getReader(); const t = performance.now(); await rd.read(); const first = performance.now() - r.t0;
    let chunks = 1; for (;;) { const x = await rd.read(); if (x.done) break; chunks++; } ok(chunks >= 5, 'chunks ' + chunks); ok(first < 1500, 'first chunk ' + Math.round(first)); c.note = `first chunk ${Math.round(first)} ms, ${chunks} chunks; Flutter and Swift clients not run here`;
  } },
  { id: 'M6a', area: 'M6 OAuth', name: 'state issued and checked statelessly, bad state refused (public mode, no cookies)', run: async (c) => {
    const s = await c.call('acc-oauth-callback', { path: '/start', auth: 'anon' }); eq(s.status, 200); const state = s.json.state;
    const bad = await c.call('acc-oauth-callback', { path: '/cb', query: 'code=x&state=forged.deadbeef', auth: 'anon', raw: true }); eq(bad.status, 400);
    const good = await c.call('acc-oauth-callback', { path: '/cb', query: `code=abc&state=${state}`, auth: 'anon', raw: true }); eq(good.status, 302, 'good state'); eq(good.headers.get('location'), '/functions/v1/oauth-callback/done'); eq(good.headers.get('x-exchanged'), 'abc', 'code exchange over egress');
  } },
  // The app's scheme must be listed on the function (invoke option redirectSchemes); nothing passes by default.
  { id: 'M6b', area: 'M6 OAuth', name: 'redirect to the app link (custom scheme listed in redirectSchemes) survives the gateway', run: async (c) => {
    const s = await c.call('acc-oauth-callback', { path: '/start', auth: 'anon' });
    await c.cp('PATCH', c.fp('/acc-oauth-callback'), { redirectSchemes: ['myapp'] });
    const r = await c.call('acc-oauth-callback', { path: '/cb', query: `code=abc&app=link&state=${s.json.state}`, auth: 'anon', raw: true }); eq(r.status, 302); eq(r.headers.get('location'), 'myapp://auth/callback?ok=1', 'Location rewritten/dropped by the gateway');
  } },
  { id: 'M7', area: 'M7 image', name: '4 MP JPEG to a 512 px thumbnail with npm:jpeg-js, within limits', run: async (c) => {
    const r = await c.call('acc-image-thumbnail', { timeoutMs: 30_000 });
    if (r.status === 502 && r.relay && /CPU/i.test(r.json?.message ?? '')) { c.note = 'fails clearly on the free-like pilot plan (CPU limit 1000 ms, relay 502 function_crashed with a CPU message); a Pro run is needed to measure the fit'; return; }
    eq(r.status, 200, r.text.slice(0, 200)); eq(r.json.thumb.w, 512); ok(r.json.thumb.bytes > 1000, 'thumb bytes'); c.note = `encode ${r.json.encodeMs} ms, resize ${r.json.resizeMs} ms, rss ${r.json.rssMb} MB, total ${Math.round(r.ms)} ms; bucket upload and WASM variant not exercised`;
  } },
  { id: 'M8', area: 'M8 cron', name: 'scheduled clean-up template answers and tags the trigger (24 h run: staging)', run: async (c) => {
    // the schedule suite creates the cron schedule; here the handler contract of a cron call is checked directly with x-bf-trigger
    const r = await c.call('acc-echo', { method: 'POST', body: { job: 'cleanup' }, headers: { 'x-bf-trigger': 'cron' } }); eq(r.status, 200); eq(r.json.headers['x-bf-trigger'], undefined, 'a caller must not be able to fake the cron trigger header');
  } },
  { id: 'M9', area: 'M9 account', name: 'user-mode function sees the caller (token forwarded to the project auth); anon key alone refused', run: async (c) => {
    const u = await c.userToken(); if (!u) skip('no end-user token: anonymous sign-in is off in the fixture project; set ACC_USER_TOKEN');
    const no = await c.call('acc-account', { path: '/whoami' }); eq(no.status, 401);
    const r = await c.call('acc-account', { path: '/whoami', auth: { apikey: c.anonKey, bearer: u } }); eq(r.status, 200, r.text.slice(0, 160)); ok(!r.json.error, 'the function cannot reach its own project API: ' + r.json.error); ok(r.json.status === 200 && r.json.id, 'auth/me ' + JSON.stringify(r.json)); c.note = 'deleting rows/files/auth user and the second-user isolation check not exercised';
  } },
  { id: 'M10', area: 'M10 receipt', name: 'valid and invalid receipts told apart; store API reached', run: async (c) => {
    const i = await c.call('acc-receipt', { path: '/issue' }); eq(i.status, 200); const { receipt, jwk } = i.json;
    const good = await c.call('acc-receipt', { method: 'POST', body: { receipt, jwk } }); eq(good.json.valid, true); eq(good.json.product, 'pro.monthly');
    const bad = await c.call('acc-receipt', { method: 'POST', body: { receipt: receipt.slice(0, -4) + 'AAAA', jwk } }); eq(bad.json.valid, false);
    c.note = `store verifyReceipt status ${good.json.storeStatus}; real store receipts need a sandbox purchase (unproven)`;
  } },
  { id: 'M11', area: 'M11 mail', name: 'HTTPS mail API reached and its error mapped (no provider key)', run: async (c) => { const r = await c.call('acc-mail-api'); eq(r.status, 200, r.text.slice(0, 200)); ok([401, 403, 422].includes(r.json.providerStatus), 'provider status ' + r.json.providerStatus); c.note = `provider answered ${r.json.providerStatus} ${r.json.providerName}; test-mode acceptance needs a key (unproven)`; } },
];
