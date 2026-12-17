// Stage 17: the direct database path. Skipped where the server does not offer it (EDGE_FUNCTIONS_DB_PATH). The
// project's setting is saved first and put back at the end (B9). Heavy: it creates a database role in the project.
import { eq, ok, skip } from '../lib/t.mjs';

export const fns = { 'db-path': 'key' };
const db = (c, q) => c.call('acc-db-path', { query: `q=${q}`, timeoutMs: 30_000 });
let before = null;

async function state(c) {
  const r = await c.cp('GET', c.fp('/egress/database'));
  if (r.status !== 200) throw new Error(`GET egress/database ${r.status}`);
  if (!r.json?.available) skip('the database path is not available on this server (EDGE_FUNCTIONS_DB_PATH)');
  return r.json;
}
async function set(c, body) {
  const r = await c.cp('PUT', c.fp('/egress/database'), body);
  eq(r.status, 200, `PUT egress/database ${r.text.slice(0, 200)}`);
  return r.json;
}

export const tests = [
  { id: 'B1', area: 'db path', heavy: true, name: 'turning the path on creates a restricted function role', run: async (c) => {
    before = await state(c);
    const s = await set(c, { enabled: true, access: 'rls' });
    eq(s.enabled, true);
    eq(s.access, 'rls');
    ok(/^kb_fn_[0-9a-f]{10}$/.test(s.role ?? ''), 'role ' + s.role);
    c.note = `role ${s.role}, ${s.maxConnections} connections`;
  } },
  { id: 'B2', area: 'db path', heavy: true, name: 'a Postgres driver connects with BASEFYIO_DB_URL and starts as anon (RLS applies), not a superuser', run: async (c) => {
    await state(c);
    const r = await db(c, 'who');
    eq(r.json?.outcome, 'ok', JSON.stringify(r.json));
    ok(/^kb_fn_/.test(r.json.session), 'session ' + r.json.session);
    eq(r.json.role, 'anon', 'current role');
    eq(r.json.super, false, 'superuser');
  } },
  { id: 'B3', area: 'db path', heavy: true, name: 'SET ROLE service_role is refused with access "rls"', run: async (c) => {
    await state(c);
    const r = await db(c, 'escape');
    eq(r.json?.outcome, 'refused', JSON.stringify(r.json));
  } },
  { id: 'B4', area: 'db path', heavy: true, name: "another database with the function's credentials is refused before the pooler", run: async (c) => {
    await state(c);
    const r = await db(c, 'other');
    eq(r.json?.outcome, 'error');
    ok(/own database only/.test(r.json.error), r.json.error);
  } },
  { id: 'B5', area: 'db path', heavy: true, name: 'another user name is refused before the pooler', run: async (c) => {
    await state(c);
    const r = await db(c, 'user');
    eq(r.json?.outcome, 'error');
    ok(/user of BASEFYIO_DB_URL only/.test(r.json.error), r.json.error);
  } },
  { id: 'B6', area: 'db path', heavy: true, name: 'the connection password never reaches the function log', run: async (c) => {
    await state(c);
    eq((await db(c, 'log')).json?.outcome, 'logged');
    let line = '';
    for (let i = 0; i < 10 && !line; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const l = await c.cp('GET', c.fp('/acc-db-path/logs?limit=50'));
      line = (l.text.match(/db-path-marker [^"\\]*/) ?? [''])[0];
    }
    ok(line, 'marker line in the log');
    ok(/postgresql:\/\/kb_fn_[0-9a-f]{10}:\[redacted\]@basefyio-db\.internal:6432\//.test(line), 'redacted: ' + line);
  } },
  { id: 'B7', area: 'db path', heavy: true, name: 'access "service" starts as service_role', run: async (c) => {
    await state(c);
    eq((await set(c, { enabled: true, access: 'service' })).access, 'service');
    const r = await db(c, 'who');
    eq(r.json?.role, 'service_role', JSON.stringify(r.json));
  } },
  { id: 'B8', area: 'db path', heavy: true, name: 'turning the path off removes BASEFYIO_DB_URL from the function', run: async (c) => {
    await state(c);
    eq((await set(c, { enabled: false })).enabled, false);
    eq((await db(c, 'who')).json?.outcome, 'no-url');
  } },
  { id: 'B9', area: 'db path', heavy: true, name: 'the setting is put back as it was', run: async (c) => {
    if (!before) skip('not changed');
    const s = before.enabled ? await set(c, { enabled: true, access: before.access }) : await set(c, { enabled: false });
    eq(s.enabled, before.enabled);
  } },
];
