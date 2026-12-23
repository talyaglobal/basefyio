#!/usr/bin/env node
/**
 * The signed-in half of deploy-probe.sh: loads one project of our own test account through the dashboard, as a page
 * does, every 0.7 s, and appends each answer to the probe's log. The public addresses can all answer 200 while
 * signed-in requests fail (v5.19.0: seven failed page loads during the roll, none seen by the probe).
 *
 *   E2E_EMAIL=… E2E_PASSWORD=… node scripts/ops/signed-in-probe.mjs <logfile> [seconds]
 *   APP_URL (default https://app.basefyio.com), PROJECT (name, default e2e-nav-v2)
 */
import { appendFileSync } from 'node:fs';

const [log, seconds = '900'] = process.argv.slice(2);
if (!log || !process.env.E2E_EMAIL || !process.env.E2E_PASSWORD) {
  console.error('usage: E2E_EMAIL=… E2E_PASSWORD=… signed-in-probe.mjs <logfile> [seconds]');
  process.exit(64);
}
const BASE = `${(process.env.APP_URL || 'https://app.basefyio.com').replace(/\/+$/, '')}/api/proxy`;
const PROJECT = process.env.PROJECT || 'e2e-nav-v2';
const SESSION_MS = 4 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let auth = {};
const ask = (path, init = {}) => fetch(`${BASE}/${path}`, { ...init, headers: { ...auth, ...init.headers }, signal: AbortSignal.timeout(10_000) });
const signIn = async () => {
  const r = await ask('auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }),
  });
  if (!r.ok) throw new Error(`sign-in answered ${r.status}`);
  auth = { authorization: `Bearer ${(await r.json()).accessToken}` };
};

await signIn();
let id;
for (const team of await (await ask('teams')).json()) {
  const list = await (await ask(`projects?teamId=${team.id}`)).json();
  id ??= (Array.isArray(list) ? list : (list.projects ?? [])).find((p) => p.name === PROJECT && p.status !== 'DELETED')?.id;
}
if (!id) throw new Error(`project ${PROJECT} not found in this account`);

const end = Date.now() + Number(seconds) * 1000;
let signedInAt = Date.now();
while (Date.now() < end) {
  if (Date.now() - signedInAt > SESSION_MS) {
    // A sign-in that fails keeps the old session, which is still valid, and is tried again.
    await signIn().then(() => (signedInAt = Date.now()), () => undefined);
  }
  const at = Date.now();
  let code = '000';
  let rc = 0;
  try {
    const r = await ask(`projects/${id}`);
    const body = await r.text();
    code = String(r.status);
    // Whose answer it was (the ingress, the dashboard server or the API) tells where the request was lost.
    if (!r.ok) appendFileSync(`${log}.answers`, `${new Date(at).toISOString()} ${code} ${r.headers.get('content-type')} ${body.slice(0, 200).replace(/\s+/g, ' ')}\n`);
  } catch (err) {
    rc = err?.name === 'TimeoutError' ? 28 : 56;
  }
  // The columns of deploy-probe.sh: time, code, name, seconds to connect (not known here), seconds in all, exit code.
  appendFileSync(log, `${Math.floor(at / 1000)} ${code} signed 0.001 ${((Date.now() - at) / 1000).toFixed(3)} ${rc}\n`);
  await sleep(700);
}
