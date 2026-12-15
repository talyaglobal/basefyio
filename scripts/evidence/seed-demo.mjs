#!/usr/bin/env node
// Creates the sample project the website screenshots are taken from, once, and fills it with the
// seven sample todos. Safe to run again: an existing project and rows are left alone.
//   SHOTS_EMAIL=... SHOTS_PASSWORD=... [SHOTS_PROJECT=todo-app] node scripts/evidence/seed-demo.mjs
// Run it as the demo account (a person-like name, not the e2e account). It writes to the live
// platform, so it needs the owner's go-ahead; it only ever touches that account's own project.
const env = process.env;
const API = (env.SHOTS_API_URL || 'https://api.basefyio.com/api').replace(/\/$/, '');
const NAME = env.SHOTS_PROJECT || 'todo-app';
if (!env.SHOTS_EMAIL || !env.SHOTS_PASSWORD) {
  console.error('error: SHOTS_EMAIL and SHOTS_PASSWORD must be set');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = { 'content-type': 'application/json' };

const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: env.SHOTS_EMAIL, password: env.SHOTS_PASSWORD }) });
if (!login.ok) { console.error(`error: sign-in failed (${login.status})`); process.exit(2); }
const h = { ...json, authorization: `Bearer ${(await login.json()).accessToken}` };
const get = async (p) => (await fetch(API + p, { headers: h })).json();

const teams = await get('/teams');
const team = teams.find((t) => t.isPersonal) ?? teams[0];
const listed = async () => { const l = await get(`/projects?teamId=${team.id}`); return Array.isArray(l) ? l : (l.projects ?? []); };
let project = (await listed()).find((p) => p.name === NAME && p.status !== 'DELETED');
if (!project) {
  const r = await fetch(`${API}/projects`, { method: 'POST', headers: h, body: JSON.stringify({ name: NAME, teamId: team.id, databaseType: 'RELATIONAL', description: 'A small to-do app' }) });
  if (!r.ok) { console.error(`error: could not create ${NAME} (${r.status}): ${(await r.text()).slice(0, 200)}`); process.exit(2); }
  project = await r.json();
  console.log(`created ${NAME}`);
}
for (let i = 0; i < 60; i++) {
  const p = (await listed()).find((x) => x.id === project.id);
  if (p?.status === 'ACTIVE') break;
  if (i === 59) { console.error('error: the project did not become ACTIVE in time'); process.exit(2); }
  await sleep(5000);
}

const sql = (query) => fetch(`${API}/sql/execute`, { method: 'POST', headers: h, body: JSON.stringify({ projectId: project.id, query }) });
const run = async (query) => { const r = await sql(query); if (!r.ok) { console.error(`error: SQL failed (${r.status}): ${(await r.text()).slice(0, 200)}`); process.exit(2); } };
await run(`create table if not exists public.todos (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  done boolean not null default false,
  created_at timestamptz not null default now()
);`);
await run(`insert into public.todos (title, done, created_at)
select v.title, v.done, v.created_at::timestamptz from (values
  ('Write the welcome e-mail', false, '2026-12-14 09:12+00'),
  ('Add a policy for shared lists', true, '2026-12-14 09:40+00'),
  ('Resize avatars on upload', false, '2026-12-14 10:05+00'),
  ('Invite the design team', true, '2026-12-14 11:31+00'),
  ('Back up before the import', false, '2026-12-14 13:18+00'),
  ('Turn on passkeys', false, '2026-12-14 15:02+00'),
  ('Archive last month''s lists', true, '2026-12-14 16:47+00')
) as v(title, done, created_at)
where not exists (select 1 from public.todos);`);
await run('alter table public.todos enable row level security;');
console.log(`ready: ${NAME} (${project.id}) with the sample todos`);

// Storage: one private bucket with a few small files, so the Storage page is not empty. Only
// creates what is missing; nothing is ever deleted or overwritten.
const BUCKET = 'uploads';
const buckets = await get(`/projects/${project.id}/storage/buckets`);
if (!(Array.isArray(buckets) ? buckets : []).some((b) => b.name === BUCKET)) {
  const r = await fetch(`${API}/projects/${project.id}/storage/buckets`, { method: 'POST', headers: h, body: JSON.stringify({ name: BUCKET, public: false }) });
  if (!r.ok) { console.error(`error: could not create bucket ${BUCKET} (${r.status}): ${(await r.text()).slice(0, 200)}`); process.exit(2); }
  console.log(`created bucket ${BUCKET}`);
}
const existing = await get(`/projects/${project.id}/storage/buckets/${BUCKET}/objects`);
const have = new Set((Array.isArray(existing) ? existing : []).map((o) => o.name ?? o.prefix));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');
const files = [
  ['welcome-email.html', 'text/html', Buffer.from('<h1>Welcome to the list</h1>\n<p>Your first to-do is waiting.</p>\n')],
  ['todos-export.csv', 'text/csv', Buffer.from('title,done\nInvite the design team,true\nTurn on passkeys,false\n')],
  ['avatar-placeholder.png', 'image/png', PNG],
];
for (const [name, type, body] of files) {
  if (have.has(name)) continue;
  const form = new FormData();
  form.append('file', new Blob([body], { type }), name);
  const r = await fetch(`${API}/projects/${project.id}/storage/buckets/${BUCKET}/objects?path=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: h.authorization }, body: form });
  if (!r.ok) { console.error(`error: upload of ${name} failed (${r.status}): ${(await r.text()).slice(0, 200)}`); process.exit(2); }
  console.log(`uploaded ${name}`);
}

// Realtime: broadcast the todos table (idempotent; the same call the dashboard toggle makes).
const rt = await fetch(`${API}/projects/${project.id}/realtime-bindings`, { method: 'PUT', headers: h, body: JSON.stringify({ kind: 'table', entity: 'todos', enabled: true }) });
if (!rt.ok) { console.error(`error: could not enable realtime on todos (${rt.status}): ${(await rt.text()).slice(0, 200)}`); process.exit(2); }
console.log('realtime on todos');
