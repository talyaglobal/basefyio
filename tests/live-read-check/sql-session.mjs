/**
 * On the live API, with the test account's own fixture project: what one SQL editor run leaves behind
 * must not reach the next one. Makes one table with a random name and drops it again.
 *
 *   E2E_EMAIL=… E2E_PASSWORD=… node tests/live-read-check/sql-session.mjs
 */
const BASE = process.env.E2E_API_URL || 'https://api.basefyio.com/api';
const PROJECT = process.env.E2E_PROJECT || 'e2e-nav-v2';

const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }),
});
if (!login.ok) throw new Error(`login failed (${login.status})`);
const headers = { authorization: `Bearer ${(await login.json()).accessToken}`, 'content-type': 'application/json' };
const call = (path, init = {}) => fetch(`${BASE}/${path}`, { ...init, headers, signal: AbortSignal.timeout(30_000) });

let projectId;
for (const team of await (await call('teams')).json()) {
  const list = await (await call(`projects?teamId=${team.id}`)).json();
  projectId ??= (Array.isArray(list) ? list : (list.projects ?? [])).find((p) => p.name === PROJECT && p.status !== 'DELETED')?.id;
}
if (!projectId) throw new Error(`project ${PROJECT} not found in this account`);

const run = async (query) => {
  const r = await call('sql/execute', { method: 'POST', body: JSON.stringify({ projectId, query }) });
  const body = await r.json().catch(() => ({}));
  return { ok: r.ok, message: String(body.message ?? ''), rows: body.rows ?? [] };
};
let failed = 0;
const check = (name, good, got) => {
  if (!good) failed++;
  console.log(`${good ? 'PASS' : 'FAIL'}  ${name}${good ? '' : `  (${JSON.stringify(got)})`}`);
};

const t = `public.live_check_${Math.random().toString(36).slice(2, 10)}`;
const made = await run(`CREATE TABLE ${t} (a int)`);
if (!made.ok) throw new Error(`could not make the table: ${made.message}`);
try {
  const open = await run(`BEGIN; INSERT INTO ${t} VALUES (1);`);
  check('a script without COMMIT is reported', !open.ok && open.message.includes('Add COMMIT'), open);
  // Several rounds, so the connections of every API replica are reached.
  let bad = null;
  for (let i = 0; i < 8; i++) {
    await run(`BEGIN; INSERT INTO ${t} VALUES (2); SELECT no_such_column; COMMIT;`);
    const next = await run('SELECT 1 AS x');
    if (!next.ok) bad ??= next;
  }
  check('the run after a failed transaction works', !bad, bad);
  const kept = await run(`INSERT INTO ${t} VALUES (3)`);
  const rows = await run(`SELECT a FROM ${t} ORDER BY a`);
  check('only the write that was reported as saved is there', kept.ok && JSON.stringify(rows.rows) === '[{"a":3}]', rows);
} finally {
  check('the table is removed', (await run(`DROP TABLE ${t}`)).ok);
}
process.exit(failed ? 1 : 0);
