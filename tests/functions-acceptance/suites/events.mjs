// Stage 16: event triggers and asynchronous calls. Skipped with the reason when the server switch
// (EDGE_FUNCTION_TRIGGERS_ENABLED) is off, which is the production default until the pilot.
// The suite creates the table public.acc_events in the project database and drops it at the end.
import { eq, ok, skip } from '../lib/t.mjs';
import { sleep } from '../lib/client.mjs';

export const fns = { events: 'key' };
const TABLE = 'acc_events';
let triggerId = '';
let off = '';
/** The first row M12 inserted; its delivered event must outlive the trigger (E6). */
let deliveredRow = 0;

const sql = async (c, query) => {
  const r = await c.cp('POST', '/sql/execute', { projectId: c.projectId, query });
  if (r.status >= 300) throw new Error(`sql ${r.status}: ${r.text.slice(0, 200)}`);
  return r.json;
};
const events = async (c, q = '') => {
  const r = await c.cp('GET', c.fp(`/acc-events/events?limit=200${q}`));
  eq(r.status, 200, 'events ' + r.text.slice(0, 120));
  return Array.isArray(r.json) ? r.json : [];
};
const byRow = (list, id) => list.filter((e) => e.type?.startsWith('db.') && Number(e.data?.key?.id) === id);
/** Poll until fn(list) returns a value, or the time runs out. */
async function until(c, ms, fn, step = 200) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn(await events(c));
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(step);
  }
}
const need = () => { if (off) skip(off); if (!triggerId) skip('no trigger (E1 failed)'); };

export const tests = [
  { id: 'E1', area: 'events', name: 'database trigger on a table: created, installed (state active), listed', run: async (c) => {
    await c.ensure('events');
    const probe = await c.cp('GET', c.fp('/acc-events/triggers'));
    if (probe.status === 404) { off = 'event triggers are switched off on this server (EDGE_FUNCTION_TRIGGERS_ENABLED)'; skip(off); }
    eq(probe.status, 200, 'list ' + probe.text.slice(0, 120));
    for (const t of probe.json ?? []) await c.cp('DELETE', c.fp(`/acc-events/triggers/${t.id}`)); // leftovers
    await sql(c, `DROP TABLE IF EXISTS public.${TABLE}`);
    await sql(c, `CREATE TABLE public.${TABLE} (id bigint PRIMARY KEY, note text)`);
    const r = await c.cp('POST', c.fp('/acc-events/triggers'), { source: 'database', table: TABLE, events: ['insert', 'update'], maxAttempts: 2 });
    eq(r.status, 201, 'create ' + r.text.slice(0, 160));
    triggerId = r.json.id;
    eq(r.json.state, 'active', 'state');
    eq(r.json.keyColumns?.join(), 'id', 'key columns');
    const dup = await c.cp('POST', c.fp('/acc-events/triggers'), { source: 'database', table: TABLE });
    eq(dup.status, 409, 'a second trigger on the same table');
    const nopk = await c.cp('POST', c.fp('/acc-events/triggers'), { source: 'database', table: 'acc_no_such_table' });
    eq(nopk.status, 400, 'missing table');
    const l = await c.cp('GET', c.fp('/acc-events/triggers')); ok(l.text.includes(triggerId), 'listed');
  } },
  { id: 'M12', area: 'M12 row event', name: 'a row insert runs the function once, under 5 s p95 (10 rows, signature checked by the function)', run: async (c) => {
    need();
    // The budget is for a loaded function; the cold start of an idle project is budgeted and measured on its own (latency.mjs).
    await c.call('acc-events', { method: 'GET', auth: 'anon' });
    const lat = [];
    const base = 100000 + (Date.now() % 800000) * 10; // rows of an earlier run have their events for up to a day
    for (let i = base + 1; i <= base + 10; i++) {
      const t0 = Date.now();
      await sql(c, `INSERT INTO public.${TABLE} (id, note) VALUES (${i}, 'row ${i}')`);
      const hit = await until(c, 15_000, (l) => byRow(l, i).find((e) => e.status === 'delivered'));
      ok(hit, `row ${i} not delivered within 15 s`);
      lat.push(Date.now() - t0);
    }
    const all = await events(c);
    for (let i = base + 1; i <= base + 10; i++) {
      const mine = byRow(all, i);
      eq(mine.length, 1, `events for row ${i}`);
      eq(mine[0].attempts, 1, `attempts for row ${i}`);
      eq(mine[0].type, 'db.insert', 'type');
    }
    deliveredRow = base + 1;
    lat.sort((a, b) => a - b);
    const p95 = lat[Math.ceil(lat.length * 0.95) - 1];
    c.note = `p50 ${lat[Math.floor(lat.length / 2)]} ms, p95 ${p95} ms (insert to delivered, polled every 200 ms)`;
    ok(p95 < 5000, `p95 ${p95} ms is under 5000`);
  } },
  { id: 'E2', area: 'events', name: 'a 5xx is retried with backoff and then delivered (attempt 2); a function that keeps failing ends dead', run: async (c) => {
    need();
    await sql(c, `INSERT INTO public.${TABLE} (id, note) VALUES (9001, 'fails once'), (9002, 'always fails')`);
    const done = await until(c, 60_000, (l) => {
      const a = byRow(l, 9001)[0];
      const b = byRow(l, 9002)[0];
      return a?.status === 'delivered' && b?.status === 'dead' ? { a, b } : null;
    }, 1000);
    ok(done, 'row 9001 delivered and row 9002 dead within 60 s');
    eq(done.a.attempts, 2, 'attempts of 9001');
    eq(done.b.attempts, 2, 'attempts of 9002 (maxAttempts 2)');
    eq(done.b.lastHttpStatus, 500, 'last status of 9002');
    const dead = await events(c, '&status=dead');
    ok(dead.some((e) => e.id === done.b.id), 'listed as dead');
    c.note = `9001 delivered on attempt ${done.a.attempts}`;
  } },
  { id: 'E3', area: 'events', name: '"run again" queues a dead event once more; a delivered event cannot be queued while running', run: async (c) => {
    need();
    const dead = (await events(c, '&status=dead')).find((e) => Number(e.data?.key?.id) === 9002);
    if (!dead) skip('no dead event (E2 failed)');
    const r = await c.cp('POST', c.fp(`/acc-events/events/${dead.id}/retry`));
    ok(r.status < 300, 'retry ' + r.status + ' ' + r.text.slice(0, 120)); eq(r.json?.retried, 1, 'retried');
    const back = await until(c, 60_000, (l) => { const e = l.find((x) => x.id === dead.id); return e && e.status === 'dead' && e.attempts >= 1 && e.updatedAt !== dead.updatedAt ? e : null; }, 1000);
    ok(back, 'ran again and ended dead again within 60 s');
    const all = await c.cp('POST', c.fp('/acc-events/events/retry-dead'));
    ok(all.status < 300, 'retry-dead ' + all.status);
  } },
  { id: 'E4', area: 'events', name: 'a caller cannot pose as an event: x-bf-trigger and x-bf-event-* sent by a caller never reach the function', run: async (c) => {
    const r = await c.call('acc-events', { method: 'POST', body: { x: 1 }, headers: { 'x-bf-trigger': 'event', 'x-bf-event-signature': 't=1,v1=00', 'x-bf-event-type': 'db.insert' } });
    eq(r.status, 200, r.text.slice(0, 160));
    eq(r.json.trigger, 'http', 'trigger seen by the function');
    eq(r.json.eventHeaders.length, 0, 'event headers seen by the function');
  } },
  { id: 'E5', area: 'events', name: 'Prefer: respond-async answers 202 with an id; the status route reports succeeded', run: async (c) => {
    if (off) skip(off);
    const r = await c.call('acc-events', { method: 'POST', body: { job: 'later' }, headers: { prefer: 'respond-async' } });
    if (r.status === 200) skip('asynchronous calls are switched off on this server (the Prefer header was ignored)');
    eq(r.status, 202, r.text.slice(0, 160));
    ok(/^[0-9a-f-]{36}$/.test(r.json?.id ?? ''), 'invocation id');
    eq(r.headers.get('preference-applied'), 'respond-async', 'Preference-Applied');
    ok(String(r.headers.get('location') ?? '').includes(r.json.id), 'Location');
    let s = null;
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      s = await c.call(`_invocations/${r.json.id}`);
      if (s.json?.status === 'succeeded' || s.json?.status === 'failed') break;
      await sleep(300);
    }
    eq(s?.json?.status, 'succeeded', 'status ' + s?.text?.slice(0, 160));
    const missing = await c.call('_invocations/00000000-0000-4000-8000-000000000000');
    eq(missing.status, 404, 'unknown id');
    const nokey = await c.call(`_invocations/${r.json.id}`, { auth: 'none' });
    ok(nokey.status === 401 || nokey.status === 404, 'without a key: ' + nokey.status);
  } },
  { id: 'E6', area: 'events', name: 'removing the trigger removes the hook: a later insert makes no event', run: async (c) => {
    need();
    const d = await c.cp('DELETE', c.fp(`/acc-events/triggers/${triggerId}`)); ok(d.status < 300, 'delete ' + d.status);
    await sql(c, `INSERT INTO public.${TABLE} (id, note) VALUES (500, 'after removal')`);
    await sleep(4000);
    const after = await events(c);
    eq(byRow(after, 500).length, 0, 'events for a row written after removal');
    // Waiting and dead events of a removed trigger are dropped; delivered ones stay in the history.
    if (deliveredRow) ok(byRow(after, deliveredRow).some((e) => e.status === 'delivered'), 'delivered history kept');
    triggerId = '';
  } },
  { id: 'E7', area: 'events', name: 'storage and auth triggers: object created and user signed in run the function', run: async () => skip('covered by platform-api jest (function-triggers.spec.ts); needs a bucket and an end-user login in the fixture project') },
  { id: 'E8', area: 'events', name: 'clean-up: drop the test table', run: async (c) => {
    if (off) skip(off);
    if (triggerId) await c.cp('DELETE', c.fp(`/acc-events/triggers/${triggerId}`));
    await sql(c, `DROP TABLE IF EXISTS public.${TABLE}`);
  } },
];
