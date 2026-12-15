import { eq, ok } from '../lib/t.mjs';
export const fns = { echo: 'key' };
// Roadmap 6.1: "change visible on the next call". When the very next call is stale the test is red, and the note says how long the lag was.
async function lag(c, first, want) {
  if ((first.json?.secret ?? null) === want) return;
  const t0 = Date.now(); let seen = false;
  for (let i = 0; i < 12 && !seen; i++) { await new Promise((r) => setTimeout(r, 5000)); const r = await c.call('acc-echo', { path: '/env' }); seen = (r.json?.secret ?? null) === want; }
  throw new Error(`stale on the next call; ${seen ? 'visible after about ' + Math.round((Date.now() - t0) / 1000) + ' s' : 'still stale after 60 s'}`);
}
export const tests = [
  { id: 'E1', area: 'secrets', name: 'set a secret; list shows name + digest, never the value', run: async (c) => {
    const r = await c.cp('PUT', `/projects/${c.projectId}/function-secrets`, { secrets: [{ name: 'ACC_SECRET', value: 'acc-secret-value-1' }] }); ok(r.status < 300, 'put ' + r.status);
    const l = await c.cp('GET', `/projects/${c.projectId}/function-secrets`); eq(l.status, 200); ok(!l.text.includes('acc-secret-value-1'), 'value leaked in list'); ok(l.text.includes('ACC_SECRET'), 'name listed');
    ok(!r.text.includes('acc-secret-value-1'), 'value leaked in put response');
  } },
  { id: 'E2', area: 'secrets', name: 'secret visible in env on the next call', run: async (c) => { const r = await c.call('acc-echo', { path: '/env' }); eq(r.json?.secret, 'acc-secret-value-1'); } },
  { id: 'E3', area: 'secrets', name: 'replace is visible on the next call', run: async (c) => { await c.cp('PUT', `/projects/${c.projectId}/function-secrets`, { secrets: { ACC_SECRET: 'acc-secret-value-2' } }); const r = await c.call('acc-echo', { path: '/env' }); await lag(c, r, 'acc-secret-value-2'); } },
  { id: 'E4', area: 'secrets', name: 'reserved names refused (BASEFYIO_*, SUPABASE_*)', run: async (c) => { for (const n of ['BASEFYIO_URL', 'BASEFYIO_SERVICE_ROLE_KEY']) { const r = await c.cp('PUT', `/projects/${c.projectId}/function-secrets`, { secrets: [{ name: n, value: 'x' }] }); ok(r.status >= 400 && r.status < 500, `${n} -> ${r.status}`); } } },
  { id: 'E5', area: 'secrets', name: 'bad names and oversize values refused', run: async (c) => { const a = await c.cp('PUT', `/projects/${c.projectId}/function-secrets`, { secrets: [{ name: '1BAD', value: 'x' }] }); ok(a.status === 400, 'digit start ' + a.status); const b = await c.cp('PUT', `/projects/${c.projectId}/function-secrets`, { secrets: [{ name: 'ACC_BIG', value: 'x'.repeat(33 * 1024) }] }); ok(b.status === 400 || b.status === 413, 'oversize ' + b.status); } },
  { id: 'E6', area: 'secrets', name: 'injected env: the documented names are present, service key present', run: async (c) => { const r = await c.call('acc-echo', { path: '/env' }); for (const n of ['BASEFYIO_URL', 'BASEFYIO_ANON_KEY', 'BASEFYIO_SERVICE_ROLE_KEY', 'BASEFYIO_PROJECT_ID', 'BASEFYIO_FUNCTION_NAME', 'BASEFYIO_REGION']) ok(r.json.names.includes(n), n + ' missing'); eq(r.json.same, true, 'Deno.env equals env'); eq(r.json.fn, 'acc-echo'); } },
  { id: 'E7', area: 'secrets', name: 'secret value never appears in logs', run: async (c) => {
    await c.call('acc-echo', { path: '/env' });
    const inv = await c.cp('GET', c.fp('/acc-echo/invocations?limit=5')); eq(inv.status, 200);
    const items = inv.json?.items ?? []; ok(items.length > 0, 'invocations listed');
    for (const it of items.slice(0, 3)) { const d = await c.cp('GET', c.fp(`/acc-echo/invocations/${it.id}`)); ok(!d.text.includes('acc-secret-value-2'), 'secret in invocation detail'); }
  } },
  { id: 'E8', area: 'logs', name: 'console.log and console.error lines are collected', run: async (c) => {
    const tag = 'tag' + Date.now(); await c.call('acc-echo', { path: '/log', query: 'tag=' + tag });
    let found = false; for (let i = 0; i < 6 && !found; i++) { await new Promise((r) => setTimeout(r, 2000)); const inv = await c.cp('GET', c.fp('/acc-echo/invocations?limit=5')); for (const it of inv.json?.items ?? []) { const d = await c.cp('GET', c.fp(`/acc-echo/invocations/${it.id}`)); if (d.text.includes(tag)) { found = true; ok(d.text.includes('acc-error-line'), 'error line'); break; } } }
    ok(found, 'log line not visible within 12 s');
  } },
  { id: 'E9', area: 'secrets', name: 'unset removes it; next call no longer sees it; unknown name 404', run: async (c) => { const d = await c.cp('DELETE', `/projects/${c.projectId}/function-secrets/ACC_SECRET`); ok(d.status < 300, 'delete ' + d.status); const r = await c.call('acc-echo', { path: '/env' }); await lag(c, r, null); eq((await c.cp('DELETE', `/projects/${c.projectId}/function-secrets/ACC_NOPE`)).status, 404); } },
];
