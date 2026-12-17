// The function templates (templates/<id>/index.ts) that the dashboard picker, the website docs and `basefyio functions new
// --template` hand out. Each one is deployed exactly as shipped and called here, so no sample reaches a customer unrun.
// Upstream providers are stood in for with public echo endpoints or reached with throw-away keys built at run time
// (never stored in the repo); real delivery with real provider credentials stays unproven and says so in the note.
// Templates whose access mode is `user` are deployed with `key` here: the code is the same, and the user mode itself is
// covered by the auth suite. The secrets are project-wide, so the suite refuses to run when one of the names already
// exists in the project (it never overwrites secrets it did not create) and removes its own at the end.
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { eq, ok, skip } from '../lib/t.mjs';

const IDS = ['hello', 'payment-webhook', 'push-fcm', 'push-apns', 'ai-stream', 'oauth-exchange', 'image-thumbnail', 'scheduled-cleanup', 'account-deletion', 'receipt-validation', 'send-mail'];
export const fns = Object.fromEntries(IDS.map((id) => [`tpl-${id}`, { dir: `../templates/${id}`, authMode: id === 'payment-webhook' ? 'public' : 'key' }]));

const rsaPem = () => generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
const ecPem = () => generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
const fakeServiceAccount = (scope) => JSON.stringify({ type: 'service_account', project_id: `acc-${scope}`, client_email: `acc-${scope}@acc-${scope}.iam.gserviceaccount.com`, private_key: rsaPem(), token_uri: 'https://oauth2.googleapis.com/token' });

const WEBHOOK_SECRET = 'whsec_' + randomBytes(24).toString('hex');
const SECRETS = {
  WEBHOOK_SIGNING_SECRET: WEBHOOK_SECRET,
  FCM_SERVICE_ACCOUNT: fakeServiceAccount('fcm'),
  APNS_KEY_P8: ecPem(), APNS_KEY_ID: 'ACC0000001', APNS_TEAM_ID: 'ACCTEAM001', APNS_TOPIC: 'com.example.acc',
  AI_API_URL: 'https://httpbin.org/anything/ai', AI_API_KEY: 'acc-ai-' + randomBytes(8).toString('hex'), AI_MODEL: 'acc-model',
  OAUTH_TOKEN_URL: 'https://httpbin.org/response-headers?access_token=acc-access&expires_in=3600&scope=profile',
  OAUTH_CLIENT_ID: 'acc-client', OAUTH_CLIENT_SECRET: 'acc-cs-' + randomBytes(8).toString('hex'),
  APPSTORE_KEY_P8: ecPem(), APPSTORE_KEY_ID: 'ACC0000002', APPSTORE_ISSUER_ID: '00000000-0000-4000-8000-000000000acc', APPSTORE_BUNDLE_ID: 'com.example.acc',
  PLAY_SERVICE_ACCOUNT: fakeServiceAccount('play'),
  MAIL_API_URL: 'https://httpbin.org/anything/mail', MAIL_API_KEY: 'acc-mail-' + randomBytes(8).toString('hex'), MAIL_FROM: 'acc@example.com',
};
let secretsSet = false;
const sign = (body, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex')}`;
const need = () => { if (!secretsSet) skip('template secrets not set (see T0)'); };

export const tests = [
  { id: 'T0', area: 'templates', name: 'template secrets set before the first deploy (only names the project does not hold)', run: async (c) => {
    const l = await c.cp('GET', `/projects/${c.projectId}/function-secrets`); eq(l.status, 200, 'list secrets');
    const held = (Array.isArray(l.json) ? l.json : l.json?.secrets ?? l.json?.items ?? []).map((s) => s.name ?? s);
    const clash = Object.keys(SECRETS).filter((n) => held.includes(n));
    if (clash.length) skip(`the project already holds ${clash.join(', ')}; the suite never overwrites secrets it did not create`);
    const r = await c.cp('PUT', `/projects/${c.projectId}/function-secrets`, { secrets: Object.entries(SECRETS).map(([name, value]) => ({ name, value })) });
    ok(r.status < 300, 'put ' + r.status + ' ' + r.text.slice(0, 160)); secretsSet = true;
    await new Promise((res) => setTimeout(res, 6000)); // the gateway caches a project's secrets for 5 s (see E3)
  } },
  { id: 'T1', area: 'templates', name: 'hello: greets with the name from the body and its own function name', run: async (c) => {
    const r = await c.call('acc-tpl-hello', { method: 'POST', body: { name: 'acc' } }); eq(r.status, 200, r.text.slice(0, 120)); eq(r.json.message, 'Hello, acc!'); eq(r.json.function, 'acc-tpl-hello');
  } },
  { id: 'T2', area: 'templates', name: 'payment-webhook (public): signed event accepted with no key; altered, stale, unsigned and GET refused', run: async (c) => {
    need(); const fn = 'acc-tpl-payment-webhook'; const body = JSON.stringify({ id: 'evt_acc', type: 'payment.succeeded' });
    const good = await c.call(fn, { method: 'POST', body, auth: 'none', scoped: true, headers: { 'content-type': 'application/json', 'x-signature': sign(body) } }); eq(good.status, 200, good.text.slice(0, 160)); eq(good.json.received, true); eq(good.json.id, 'evt_acc');
    const rotated = await c.call(fn, { method: 'POST', body, auth: 'none', scoped: true, headers: { 'x-signature': `${sign(body)},v1=${'0'.repeat(64)}` } }); eq(rotated.status, 200, 'several v1 values (secret rotation)');
    const altered = await c.call(fn, { method: 'POST', body: body.replace('evt_acc', 'evt_acd'), auth: 'none', scoped: true, headers: { 'x-signature': sign(body) } }); eq(altered.json?.error, 'signature_mismatch');
    eq((await c.call(fn, { method: 'POST', body, auth: 'none', scoped: true, headers: { 'x-signature': sign(body, 1600000000) } })).json?.error, 'stale');
    eq((await c.call(fn, { method: 'POST', body, auth: 'none', scoped: true })).json?.error, 'missing_signature');
    eq((await c.call(fn, { auth: 'none', scoped: true })).status, 405);
  } },
  { id: 'T3', area: 'templates', name: 'push-fcm: RS256 assertion signed in the function and sent to the token endpoint; bad input refused', run: async (c) => {
    need(); const fn = 'acc-tpl-push-fcm';
    eq((await c.call(fn, { method: 'POST', body: {} })).json?.error, 'token_required');
    const r = await c.call(fn, { method: 'POST', body: { token: 'acc-device', title: 't', body: 'b' } }); eq(r.status, 502, r.text.slice(0, 200)); eq(r.json?.error, 'token_exchange_failed');
    ok([400, 401].includes(r.json.status), 'token endpoint status ' + r.json.status); c.note = `token endpoint refused the throw-away service account (${r.json.status} ${r.json.detail}); real delivery needs a Firebase service account (unproven)`;
  } },
  { id: 'T4', area: 'templates', name: 'push-apns: ES256 provider token signed and APNs reached over fetch on 443', run: async (c) => {
    need(); const fn = 'acc-tpl-push-apns';
    eq((await c.call(fn, { method: 'POST', body: { token: 'not-hex' } })).json?.error, 'token_required');
    const r = await c.call(fn, { method: 'POST', body: { token: 'ab'.repeat(32), title: 't', body: 'b' } }); eq(r.status, 502, r.text.slice(0, 200));
    if (r.json?.error === 'apns_unreachable') throw new Error('APNs not reachable from the function: ' + String(r.json.detail).slice(0, 160));
    eq(r.json?.error, 'apns_rejected'); ok([400, 403].includes(r.json.status), 'apns status ' + r.json.status); c.note = `APNs answered ${r.json.status} ${r.json.reason}; a real send needs an Apple key (unproven)`;
  } },
  { id: 'T5', area: 'templates', name: 'ai-stream: prompt forwarded with the secret key, upstream body piped back; empty prompt refused', run: async (c) => {
    need(); const fn = 'acc-tpl-ai-stream';
    eq((await c.call(fn, { method: 'POST', body: { prompt: ' ' } })).json?.error, 'prompt_required');
    const r = await c.call(fn, { method: 'POST', body: { prompt: 'say acc' } }); eq(r.status, 200, r.text.slice(0, 200));
    eq(r.json?.headers?.Authorization, `Bearer ${SECRETS.AI_API_KEY}`, 'bearer key added on the server'); eq(r.json?.json?.stream, true); eq(r.json?.json?.model, 'acc-model'); eq(r.json?.json?.messages?.[0]?.content, 'say acc');
    c.note = 'stand-in upstream (echo); chunk timing is proven by M5';
  } },
  { id: 'T6', area: 'templates', name: 'oauth-exchange: code exchanged at the token endpoint, access token returned; missing redirect refused', run: async (c) => {
    need(); const fn = 'acc-tpl-oauth-exchange';
    eq((await c.call(fn, { method: 'POST', body: { code: 'x' } })).json?.error, 'code_and_redirect_uri_required');
    const r = await c.call(fn, { method: 'POST', body: { code: 'acc-code', redirectUri: 'myapp://callback', codeVerifier: 'v'.repeat(43) } }); eq(r.status, 200, r.text.slice(0, 200));
    eq(r.json.accessToken, 'acc-access'); eq(String(r.json.expiresIn), '3600'); eq(r.json.scope, 'profile'); ok(!('refreshToken' in r.json), 'refresh token must not reach the app');
  } },
  { id: 'T7', area: 'templates', name: 'image-thumbnail: JPEG resized with npm:jpeg-js; width and type checked', run: async (c) => {
    let jpg; try { const f = await fetch('https://httpbin.org/image/jpeg', { headers: { accept: 'image/jpeg' }, signal: AbortSignal.timeout(15_000) }); jpg = Buffer.from(await f.arrayBuffer()); } catch { /* below */ }
    if (!jpg || jpg[0] !== 0xff || jpg[1] !== 0xd8) skip('could not fetch a sample JPEG for the test');
    const fn = 'acc-tpl-image-thumbnail';
    const r = await c.call(fn, { method: 'POST', query: 'width=64', body: jpg, headers: { 'content-type': 'image/jpeg' }, timeoutMs: 30_000 }); eq(r.status, 200, r.text.slice(0, 200));
    eq(r.headers.get('content-type'), 'image/jpeg'); ok(/^64x\d+$/.test(r.headers.get('x-thumb-size') ?? ''), 'x-thumb-size ' + r.headers.get('x-thumb-size')); ok(r.buf[0] === 0xff && r.buf[1] === 0xd8, 'thumbnail is a JPEG');
    eq((await c.call(fn, { method: 'POST', query: 'width=5', body: jpg })).json?.error, 'width_out_of_range');
    const notJpeg = await c.call(fn, { method: 'POST', body: Buffer.from('not a jpeg') }); eq(notJpeg.status, 415);
    c.note = `${jpg.length} B in, ${r.buf.length} B out (${r.headers.get('x-thumb-size')}) in ${Math.round(r.ms)} ms; storing in a bucket not exercised (no bucket in the fixture project)`;
  } },
  { id: 'T8', area: 'templates', name: 'scheduled-cleanup: refused for a project key; run now from a schedule reaches it tagged cron', run: async (c) => {
    const fn = 'acc-tpl-scheduled-cleanup';
    eq((await c.call(fn, { method: 'POST', body: { table: 'acc_none' } })).json?.error, 'schedule_only', 'a project key alone must not start a clean-up');
    eq((await c.call(fn, { method: 'POST', body: { table: 'acc_none' }, headers: { 'x-bf-trigger': 'cron' } })).json?.error, 'schedule_only', 'a caller-sent x-bf-trigger must not pass');
    const s = await c.cp('POST', c.fp('/acc-tpl-scheduled-cleanup/schedules'), { cron: '15 3 * * *', timezone: 'Europe/Istanbul', maxRetries: 0, payload: { table: 'acc_no_such_table', column: 'created_at', olderThanDays: 30 } });
    ok(s.status < 300, 'create schedule ' + s.status + ' ' + s.text.slice(0, 160)); const id = s.json?.id ?? s.json?.schedule?.id; ok(id, 'schedule id');
    try {
      eq(s.json?.timezone ?? s.json?.schedule?.timezone, 'Europe/Istanbul', 'time zone stored');
      const run = await c.cp('POST', c.fp(`/acc-tpl-scheduled-cleanup/schedules/${id}/run`));
      if (run.status === 404) skip('run now is not on this target yet');
      eq(run.status, 202, 'run now ' + run.text.slice(0, 120));
      let hit = null; for (let i = 0; i < 10 && !hit; i++) { await new Promise((r) => setTimeout(r, 2000)); const inv = await c.cp('GET', c.fp('/acc-tpl-scheduled-cleanup/invocations?limit=5')); hit = (inv.json?.items ?? []).find((x) => x.trigger === 'cron'); }
      ok(hit, 'no cron invocation within 20 s of run now');
      // the fixture project has no such table: the function answers 502 delete_failed, which the schedule records
      ok(hit.httpStatus === 502 || hit.status !== 'ok', 'expected the missing table to fail the run, got ' + JSON.stringify(hit));
      c.note = `run now: invocation ${hit.status} ${hit.httpStatus}; the real row delete needs a table in the project`;
    } finally { await c.cp('DELETE', c.fp(`/acc-tpl-scheduled-cleanup/schedules/${id}`)); }
  } },
  { id: 'T9', area: 'templates', name: 'account-deletion: a caller without a user token is refused before anything is deleted', run: async (c) => {
    const r = await c.call('acc-tpl-account-deletion', { method: 'POST' }); eq(r.status, 401, r.text.slice(0, 160)); eq(r.json?.error, 'not_signed_in');
    eq((await c.call('acc-tpl-account-deletion')).status, 405);
    c.note = 'the delete path removes a real user; run it by hand with a throw-away user (not automated)';
  } },
  { id: 'T10', area: 'templates', name: 'receipt-validation: App Store and Play requests signed (ES256, RS256) and sent; bad body refused', run: async (c) => {
    need(); const fn = 'acc-tpl-receipt-validation';
    eq((await c.call(fn, { method: 'POST', body: { platform: 'ios', transactionId: 'abc' } })).json?.error, 'bad_request');
    const ios = await c.call(fn, { method: 'POST', body: { platform: 'ios', transactionId: '2000000000000001' } }); eq(ios.status, 502, ios.text.slice(0, 200)); eq(ios.json?.error, 'store_rejected'); ok([401, 403].includes(ios.json.status), 'App Store status ' + ios.json.status);
    const play = await c.call(fn, { method: 'POST', body: { platform: 'android', packageName: 'com.example.acc', purchaseToken: 'acc-token' } }); eq(play.status, 502, play.text.slice(0, 200)); eq(play.json?.error, 'token_exchange_failed');
    c.note = `App Store ${ios.json.status}, Play token endpoint ${play.json.status}; real purchases need store keys and a sandbox purchase (unproven)`;
  } },
  { id: 'T11', area: 'templates', name: 'send-mail: message posted to the mail API with the key; bad recipient refused', run: async (c) => {
    need(); const fn = 'acc-tpl-send-mail';
    eq((await c.call(fn, { method: 'POST', body: { to: 'nope', subject: 's', text: 't' } })).json?.error, 'bad_recipient');
    const r = await c.call(fn, { method: 'POST', body: { to: 'someone@example.com', subject: 'acc', text: 'hello' } }); eq(r.status, 200, r.text.slice(0, 200)); eq(r.json.sent, true);
    c.note = 'stand-in mail API (echo); delivery through a real provider needs its key (unproven)';
  } },
  { id: 'T99', area: 'templates', name: 'template secrets removed', run: async (c) => {
    if (!secretsSet) skip('nothing to remove');
    const bad = []; for (const n of Object.keys(SECRETS)) { const d = await c.cp('DELETE', `/projects/${c.projectId}/function-secrets/${n}`); if (d.status >= 300) bad.push(`${n} ${d.status}`); }
    ok(!bad.length, 'not removed: ' + bad.join(', ')); secretsSet = false;
  } },
];
