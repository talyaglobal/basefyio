import { eq, ok } from '../lib/t.mjs';
export const fns = { stream: 'key' };
export const tests = [
  { id: 'ST1', area: 'streaming', name: 'SSE: 8 events at 1 s, all arrive, largest gap under 1.5 s', run: async (c) => {
    const r = await c.call('acc-stream', { query: 'n=8&gap=1000', raw: true }); eq(r.status, 200); ok(/text\/event-stream/.test(r.headers.get('content-type')), 'content-type');
    const reader = r.res.body.getReader(); const dec = new TextDecoder(); const times = []; let buf = '';
    for (;;) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value); const parts = buf.split('\n\n'); buf = parts.pop(); for (const p of parts) if (p.startsWith('data:')) times.push(performance.now()); }
    eq(times.length, 8, 'events received'); const gaps = times.slice(1).map((t, i) => t - times[i]); const max = Math.max(...gaps); ok(max < 1500, `largest gap ${Math.round(max)} ms`); c.note = `events 8/8, max gap ${Math.round(max)} ms`;
  } },
  { id: 'ST2', area: 'streaming', name: 'first 5-byte chunk reaches the client before the second is sent (no layer buffers)', run: async (c) => {
    const r = await c.call('acc-stream', { path: '/tokens', query: 'n=3&gap=1500', raw: true }); eq(r.status, 200);
    const reader = r.res.body.getReader(); const a = await reader.read(); const tFirst = performance.now() - r.t0; eq(new TextDecoder().decode(a.value).startsWith('hello'), true, 'first chunk is the 5 bytes');
    ok(tFirst < 1400, `first chunk after ${Math.round(tFirst)} ms (second chunk is sent at 1500 ms after the first)`);
    let n = 1; for (;;) { const x = await reader.read(); if (x.done) break; n++; } ok(n >= 4, 'chunks ' + n); c.note = `first chunk ${Math.round(tFirst)} ms`;
  } },
  { id: 'ST3', area: 'streaming', name: 'a stream open at the wall clock (10 s) is cut as a transport/body error, not a clean end', heavy: true, run: async (c) => {
    const r = await c.call('acc-stream', { query: 'n=30&gap=1000', raw: true }); eq(r.status, 200); const reader = r.res.body.getReader(); let events = 0, cut = false;
    try { for (;;) { const { done, value } = await reader.read(); if (done) break; events += (new TextDecoder().decode(value).match(/data:/g) || []).length; } } catch { cut = true; }
    ok(events < 30, 'stream was cut early: ' + events + ' events'); c.note = `${events} of 30 events, ${cut ? 'transport error' : 'clean end (no error surfaced)'}`; ok(cut, 'cut surfaced as a clean end instead of a transport error');
  } },
  { id: 'ST4', area: 'streaming', name: '60 s stream, 1 event/s (needs a Pro-or-higher wall clock)', heavy: true, run: async () => { const { skip } = await import('../lib/t.mjs'); skip('E2E project is on the free-like pilot plan (10 s wall clock); run on staging with a pro project'); } },
];
