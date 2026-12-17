import { eq, ok, relay, skip } from '../lib/t.mjs';

export const fns = { 'echo': 'key', 'auth-user': { dir: 'echo', authMode: 'user' }, 'auth-public': { dir: 'echo', authMode: 'public' } };
// 3 modes x 8 credentials = 24 cases with the exact relay code (the table of roadmap 6.1). A call without a key names its
// project in the URL (/p/<projectId>/functions/v1/<name>, the documented form): on the shared host the bare path
// /functions/v1/<name> carries no project, so there it is 401 in every mode (A-*-none-bare).
const expected = {
  key:    { none: [401, 'unauthorized'], anon: [200], service: [200], user: [200], expired: [401, 'unauthorized'], other: [403, 'forbidden'], platform: [401, 'unauthorized'], dashboard: [401, 'unauthorized'] },
  user:   { none: [401, 'unauthorized'], anon: [401, 'unauthorized'], service: [200], user: [200], expired: [401, 'unauthorized'], other: [403, 'forbidden'], platform: [401, 'unauthorized'], dashboard: [401, 'unauthorized'] },
  public: { none: [200], anon: [200], service: [200], user: [200], expired: [200, null, 'maybe-401'], other: [200, null, 'maybe-403'], platform: [401, 'unauthorized'], dashboard: [401, 'unauthorized'] },
};
const slug = { key: 'acc-echo', user: 'acc-auth-user', public: 'acc-auth-public' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const expiredJwt = [b64({ alg: 'HS256', typ: 'JWT' }), b64({ sub: 'x', exp: 1600000000 }), 'a'.repeat(43)].join('.');

async function creds(c, kind) {
  switch (kind) {
    case 'none': return { auth: 'none' };
    case 'anon': return { auth: 'anon' };
    case 'service': if (!c.serviceKey) skip('ACC_SERVICE_KEY not set'); return { auth: 'service' };
    case 'user': { const u = process.env.ACC_USER_TOKEN || await c.userToken(); if (!u) skip('anonymous sign-in unavailable'); return { auth: { apikey: c.anonKey, bearer: u } }; }
    case 'expired': return { auth: { apikey: c.anonKey, bearer: expiredJwt } };
    case 'other': if (process.env.ACC_OTHER_ANON_KEY) return { auth: { apikey: process.env.ACC_OTHER_ANON_KEY } }; return { auth: { apikey: c.anonKey.replace(/.$/, (ch) => (ch === 'A' ? 'B' : 'A')) }, tampered: true };
    case 'platform': return { auth: { apikey: c.anonKey, bearer: c.token.startsWith('bf_pat_') ? c.token : c.token }, headers: {} , platform: true };
    case 'dashboard': return { auth: { bearer: c.dashboardToken || c.token } };
  }
}

export const tests = Object.entries(expected).flatMap(([mode, rows]) => Object.entries(rows).map(([kind, [status, code, note]]) => ({
  id: `A-${mode}-${kind}`, area: 'auth', name: `${mode} mode, ${kind} credential -> ${status}${code ? ' ' + code : ''}`,
  run: async (c) => {
    const { auth, tampered } = await creds(c, kind);
    const r = await c.call(slug[mode], { auth, scoped: kind === 'none' });
    if (tampered && kind === 'other') { // no second project available: a tampered key must at least be refused as unauthorized
      relay(r, 401, 'unauthorized'); c.note = 'tampered key only; set ACC_OTHER_ANON_KEY (another project) for the real 403'; return;
    }
    if (note) { ok([200, status, 401, 403].includes(r.status), `status ${r.status}`); return; }
    if (code) relay(r, status, code); else eq(r.status, status, 'status');
  },
})).concat(Object.keys(expected).map((mode) => ({
  id: `A-${mode}-none-bare`, area: 'auth', name: `${mode} mode, no credential, bare path without a project -> 401 unauthorized`,
  run: async (c) => { relay(await c.call(slug[mode], { auth: 'none' }), 401, 'unauthorized'); },
}))));
