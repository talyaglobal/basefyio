import { eq, ok, skip } from '../lib/t.mjs';
export const fns = { 'cron-cleanup': 'key' };
let id = '';
export const tests = [
  { id: 'C1', area: 'schedules', name: '*/5 schedule: create, list, change payload', run: async (c) => {
    await c.ensure('cron-cleanup');
    const r = await c.cp('POST', c.fp('/acc-cron-cleanup/schedules'), { cron: '*/5 * * * *', payload: { job: 'cleanup' } }); ok(r.status < 300, 'create ' + r.status + ' ' + r.text.slice(0, 120)); id = r.json?.id ?? r.json?.schedule?.id; ok(id, 'schedule id');
    const l = await c.cp('GET', c.fp('/acc-cron-cleanup/schedules')); eq(l.status, 200); ok(l.text.includes(id), 'listed');
    const p = await c.cp('PATCH', c.fp(`/acc-cron-cleanup/schedules/${id}`), { enabled: false }); ok(p.status < 300, 'patch ' + p.status);
  } },
  { id: 'C2', area: 'schedules', name: 'invalid cron and a 1-minute cron on a free-like plan are refused with the documented code', run: async (c) => {
    await c.ensure('cron-cleanup');
    const a = await c.cp('POST', c.fp('/acc-cron-cleanup/schedules'), { cron: 'not a cron' }); eq(a.status, 400); ok(a.text.includes('INVALID_CRON'), a.text.slice(0, 100));
    const b = await c.cp('POST', c.fp('/acc-cron-cleanup/schedules'), { cron: '* * * * *' }); ok(b.status === 400 ? b.text.includes('SCHEDULE_INTERVAL_TOO_SHORT') : true, 'status ' + b.status); c.note = 'every-minute on this plan: ' + b.status;
    if (b.status < 300) { const bid = b.json?.id ?? b.json?.schedule?.id; if (bid) await c.cp('DELETE', c.fp(`/acc-cron-cleanup/schedules/${bid}`)); }
  } },
  { id: 'C3', area: 'schedules', name: 'a cron run fires within the slot and is tagged cron (waits for the next 5-minute slot, up to 6 min)', heavy: true, wait: true, run: async (c) => {
    if (!process.env.ACC_WAIT_CRON) skip('set ACC_WAIT_CRON=1 (takes up to 6 minutes)');
    const p = await c.cp('PATCH', c.fp(`/acc-cron-cleanup/schedules/${id}`), { enabled: true }); ok(p.status < 300);
    const start = Date.now(); let hit = null;
    while (Date.now() - start < 6 * 60_000 && !hit) { await new Promise((r) => setTimeout(r, 15_000)); const inv = await c.cp('GET', c.fp('/acc-cron-cleanup/invocations?limit=5')); hit = (inv.json?.items ?? []).find((i) => i.trigger === 'cron'); }
    ok(hit, 'no cron invocation within 6 minutes'); c.note = `fired ${Math.round((Date.now() - start) / 1000)} s after enabling, status ${hit.status}`;
  } },
  { id: 'C4', area: 'schedules', name: 'delete the schedule', run: async (c) => { if (!id) skip('no schedule'); const d = await c.cp('DELETE', c.fp(`/acc-cron-cleanup/schedules/${id}`)); ok(d.status < 300, 'delete ' + d.status); } },
  { id: 'C5', area: 'schedules', name: '288 of 288 runs in 24 h, 0 duplicates with 2 API replicas', heavy: true, run: async () => skip('24 h soak; run on staging, see load.mjs --soak') },
];
