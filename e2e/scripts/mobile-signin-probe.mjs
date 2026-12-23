#!/usr/bin/env node
/**
 * Plays the mobile app against a running installation: sign-in through the dashboard in a headless browser, code
 * exchange, every read route of /api/mobile/v1, a refresh, and the sign-out of the device. It needs
 * MOBILE_API_ENABLED=true on the API and an account that signs in with a password and has no authenticator app.
 *
 *   APP_URL=http://localhost:3000 API_URL=http://localhost:4000/api E2E_EMAIL=… E2E_PASSWORD=… \
 *     node scripts/mobile-signin-probe.mjs
 *
 *   APP_URL       the dashboard, required
 *   API_URL       the API with /api, required
 *   PLATFORM      ios (default) or android; APP_VERSION (default 1.0.0) must not be below the supported minimum
 *   EXPECT_OFF=1  only checks that the switch is off: every mobile route answers 404
 *   HEADED=1      shows the browser
 *
 * Exit code 0: everything passed. It prints statuses and session ids, never a token, code or password. The device
 * and the browser session it creates are signed out again, also after a failure.
 */
import { chromium } from '@playwright/test';
import { MobileApp, answerInBrowser, claimsOf, signOutBrowser } from '../support/mobile-app.mjs';

const { APP_URL, API_URL, E2E_EMAIL: email, E2E_PASSWORD: password, EXPECT_OFF } = process.env;
if (!APP_URL || !API_URL || (!EXPECT_OFF && (!email || !password))) {
  console.error('usage: APP_URL=… API_URL=… E2E_EMAIL=… E2E_PASSWORD=… node scripts/mobile-signin-probe.mjs');
  process.exit(64);
}

let failures = 0;
function check(ok, what, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ` (${detail})` : ''}`);
  return ok;
}
const answer = (r) => `${r.status}${r.code ? ` ${r.code}` : ''}`;

const app = new MobileApp({
  apiUrl: API_URL,
  appUrl: APP_URL,
  platform: process.env.PLATFORM === 'android' ? 'android' : 'ios',
  version: process.env.APP_VERSION || '1.0.0',
});
const READS = ['/mobile/v1/bootstrap', '/mobile/v1/home', '/mobile/v1/projects', '/mobile/v1/devices'];

/** Every read route, as the app's first screens call them. Returns the device list. */
async function readAll(label) {
  let last;
  let teamId;
  for (const path of READS) {
    last = await app.call('GET', path.endsWith('/home') ? `${path}?teamId=${encodeURIComponent(teamId ?? '')}` : path);
    if (path.endsWith('/bootstrap')) teamId = last.body?.teams?.[0]?.id;
    check(last.status === 200, `${label}: GET ${path}`, answer(last));
  }
  return last;
}

async function expectOff() {
  const start = await app.start();
  check(start.status === 404, 'switch off: POST /auth/mobile/start', answer(start));
  const exchange = await app.exchange('0'.repeat(64));
  check(exchange.status === 404 && exchange.code === 'not_found', 'switch off: POST /auth/mobile/exchange', answer(exchange));
  for (const path of READS) {
    const r = await app.call('GET', path);
    check(r.status === 404, `switch off: GET ${path}`, answer(r));
  }
}

async function signInAndOut() {
  const browser = await chromium.launch({ headless: !process.env.HEADED });
  let context;
  try {
    context = await browser.newContext({ locale: 'en-US' });
    await context.addCookies([{ name: 'bf_locale', value: 'en', url: APP_URL }]);

    const start = await app.start();
    if (!check(start.status === 200, 'POST /auth/mobile/start', answer(start))) return;
    check(new URL(start.body.authorizeUrl).origin === new URL(APP_URL).origin, 'the page to open is on the dashboard');

    const back = await answerInBrowser(context, { authorizeUrl: start.body.authorizeUrl, appUrl: APP_URL, email, password });
    if (!check(!!back.code, 'the browser came back with a code', `way: ${back.way}${back.error ? `, error: ${back.error}` : ''}`)) return;
    check(back.params.join() === 'code', 'nothing but the code is in the callback address');

    const exchange = await app.exchange(back.code, { device: { model: 'probe', osVersion: '0' } });
    if (!check(exchange.status === 200, 'POST /auth/mobile/exchange', answer(exchange))) return;
    const session = claimsOf(app.tokens.refreshToken);
    check(session.typ === 'Offline', 'the device has a session of its own', `client ${session.azp}, session ${String(session.sid).slice(0, 8)}`);
    const again = await app.exchange(back.code);
    check(again.status === 404 && again.code === 'login_code_invalid', 'the code works once', answer(again));

    const devices = await readAll('signed in');
    check(!!devices.body?.devices?.some((d) => d.id === app.deviceId), 'the device is in the list');

    const refreshed = await app.refresh();
    check(refreshed.status < 300, 'POST /auth/refresh', answer(refreshed));
    await readAll('after a refresh');
  } finally {
    if (app.tokens) {
      const out = await app.signOut();
      check(out.status === 200 && out.body?.sessionEnded === true, 'DELETE the device', `${answer(out)}, sessionEnded ${out.body?.sessionEnded}`);
      const refused = await app.refresh();
      check(refused.status === 401, 'its refresh token is refused', answer(refused));
      const late = await app.call('GET', '/mobile/v1/bootstrap');
      check(late.status === 401, 'its access token is refused', answer(late));
    }
    if (context) {
      const status = await signOutBrowser(context, APP_URL).catch(() => 0);
      check(status >= 200 && status < 300, 'the browser signed out', String(status));
    }
    await browser.close();
  }
}

try {
  await (EXPECT_OFF ? expectOff() : signInAndOut());
} catch (err) {
  check(false, 'the probe ran to its end', String(err?.message ?? err).split('\n')[0]);
}
console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
