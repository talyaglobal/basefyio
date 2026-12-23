#!/usr/bin/env node
/**
 * Reads every GET route of the API once with a normal account and its own project: nothing may answer 5xx,
 * staff routes must refuse, and without a sign-in or with
 * the project's public key only the listed ones may answer. One call at a time with a pause, reads only, bodies are never printed.
 *
 *   E2E_EMAIL=… E2E_PASSWORD=… node tests/live-read-check/run.mjs [--json <file>]
 *   API_URL (default https://api.basefyio.com/api), PROJECT (name, default e2e-nav-v2)
 *
 * The JSON goes to the console's Tests page with: node tools/testlab/record.mjs --acceptance <file> "<label>"
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { judge, judgeAnonymous, plan } from './routes.mjs';

const API = (process.env.API_URL || 'https://api.basefyio.com/api').replace(/\/+$/, '');
const PROJECT = process.env.PROJECT || 'e2e-nav-v2';
const PAUSE_MS = 300;
const started = Date.now();

const login = await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }),
});
if (!login.ok) throw new Error(`login failed (${login.status})`);
const headers = { authorization: `Bearer ${(await login.json()).accessToken}` };

async function get(path, sent = headers) {
  const t = performance.now();
  try {
    const r = await fetch(`${API}/${path}`, { headers: sent, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    const text = await r.text();
    let json;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, code: json?.code, json, ms: Math.round(performance.now() - t) };
  } catch {
    return { status: 0, ms: Math.round(performance.now() - t) };
  }
}

let own;
for (const team of (await get('teams')).json ?? []) {
  const list = (await get(`projects?teamId=${team.id}`)).json;
  const p = (Array.isArray(list) ? list : (list?.projects ?? [])).find((x) => x.name === PROJECT && x.status !== 'DELETED');
  if (p) { own = { projectId: p.id, teamId: team.id }; break; }
}
if (!own) throw new Error(`project ${PROJECT} not found in this account`);

const anonKey = (await get(`projects/${own.projectId}/api-keys`)).json?.anonKey;
if (!anonKey) throw new Error('could not read the public key of the project');
const version = (await get('health')).json?.release?.version;
const src = fileURLToPath(new URL('../../apps/platform-api/src', import.meta.url));
const rows = [];
for (const call of plan(src, own)) {
  const suite = call.staff ? 'staff routes refuse' : /^(projects|p)\//.test(call.route) ? 'project reads' : 'account reads';
  const row = { suite, id: 'GET', name: call.route, ms: 0 };
  if (call.skip) { rows.push({ ...row, status: 'SKIP', note: call.skip }); continue; }
  const answer = await get(call.path);
  const [status, note] = judge(call, answer);
  rows.push({ ...row, status, note, ms: answer.ms });
  if (status !== 'PASS') console.log(`${status}  ${call.route}  ${note}`);
  await new Promise((r) => setTimeout(r, PAUSE_MS));

  for (const [title, sent] of [['closed without a sign-in', {}], ['closed to the public key', { apikey: anonKey }]]) {
    const open = await get(call.path, sent);
    const [openStatus, openNote] = judgeAnonymous(call, open, 'apikey' in sent);
    rows.push({ suite: title, id: 'GET', name: call.route, ms: open.ms, status: openStatus, note: openNote });
    if (openStatus !== 'PASS') console.log(`${openStatus}  ${title}: ${call.route}  ${openNote}`);
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
}

const n = (s) => rows.filter((r) => r.status === s).length;
const summary = {
  title: 'Live API', kind: 'security', version, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000),
  project: PROJECT, pass: n('PASS'), fail: n('FAIL'), skip: n('SKIP'),
};
console.log(`${summary.pass} passed, ${summary.fail} failed, ${summary.skip} skipped in ${summary.seconds} s`);
const json = process.argv.indexOf('--json');
if (json > 0) writeFileSync(process.argv[json + 1], JSON.stringify({ summary, rows }, null, 2));
process.exit(summary.fail ? 1 : 0);
