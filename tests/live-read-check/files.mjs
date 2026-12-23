#!/usr/bin/env node
/**
 * Uploads one small file per content type to a temporary bucket of our own test project, downloads each
 * through the dashboard's proxy and compares the bytes. The bucket is removed at the end, also after a failure.
 *
 *   E2E_EMAIL=… E2E_PASSWORD=… node tests/live-read-check/files.mjs
 *   APP_URL (default https://app.basefyio.com), PROJECT (name, default e2e-nav-v2)
 */
import { randomBytes } from 'node:crypto';

const BASE = `${(process.env.APP_URL || 'https://app.basefyio.com').replace(/\/+$/, '')}/api/proxy`;
const PROJECT = process.env.PROJECT || 'e2e-nav-v2';
const TYPES = [
  'audio/mpeg', 'video/mp4', 'font/woff2', 'application/wasm', 'application/x-7z-compressed',
  'text/plain', 'text/csv', 'application/json', 'image/png', 'application/pdf', 'application/zip', 'application/octet-stream',
];
const bytes = Buffer.concat([Buffer.from([0x00, 0xff, 0x80, 0xc3, 0x28, 0xfe]), randomBytes(2048)]);

const json = { 'content-type': 'application/json' };
const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST',
  headers: json,
  body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }),
});
if (!login.ok) throw new Error(`login failed (${login.status})`);
const auth = { authorization: `Bearer ${(await login.json()).accessToken}` };

const call = async (path, init = {}) => {
  const r = await fetch(`${BASE}/${path}`, { ...init, headers: { ...auth, ...init.headers }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${init.method ?? 'GET'} ${path.replace(/[0-9a-f-]{36}/, ':id')} answered ${r.status}`);
  return r;
};

let projectId;
for (const team of await (await call('teams')).json()) {
  const list = await (await call(`projects?teamId=${team.id}`)).json();
  projectId ??= (Array.isArray(list) ? list : (list.projects ?? [])).find((p) => p.name === PROJECT && p.status !== 'DELETED')?.id;
}
if (!projectId) throw new Error(`project ${PROJECT} not found in this account`);

const bucket = `file-check-${randomBytes(4).toString('hex')}`;
const root = `projects/${projectId}/storage/buckets`;
let failed = 0;
await call(root, { method: 'POST', headers: json, body: JSON.stringify({ name: bucket, public: false }) });
try {
  for (const type of TYPES) {
    const path = `f-${type.replace(/\W/g, '-')}.bin`;
    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), path);
    await call(`${root}/${bucket}/objects?path=${path}`, { method: 'POST', body: form });
    const r = await call(`${root}/${bucket}/objects/download?path=${path}`);
    const same = Buffer.from(await r.arrayBuffer()).equals(bytes);
    if (!same) failed++;
    console.log(`${same ? 'PASS' : 'FAIL'}  ${type}  (answered as ${r.headers.get('content-type')})`);
  }
} finally {
  await call(`${root}/${bucket}?force=true`, { method: 'DELETE' });
  const left = await (await call(root)).json();
  console.log(`temporary bucket removed: ${!JSON.stringify(left).includes(bucket)}`);
}
console.log(`${TYPES.length - failed} same, ${failed} damaged`);
process.exitCode = failed ? 1 : 0;
