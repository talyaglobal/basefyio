import { eq, ok, relay, skip } from '../lib/t.mjs';
export const fns = { limits: 'key', echo: 'key' };
// Free-plan row (the pilot plan is a copy of free): wall clock 10 s, CPU 1 s, memory 128 MB, 2 calls in flight.
export const tests = [
  { id: 'L1', area: 'limits', name: 'wall clock: a 14 s sleep ends with function_timeout near 10 s; sibling keeps answering', heavy: true, run: async (c) => {
    const t0 = Date.now(); const [a, b] = await Promise.all([c.call('acc-limits', { path: '/sleep', query: 'ms=14000' }), (async () => { await new Promise((r) => setTimeout(r, 2000)); return c.call('acc-echo'); })()]);
    relay(a, 504, 'function_timeout'); const s = (Date.now() - t0) / 1000; ok(s > 8 && s < 14, `killed after ${s.toFixed(1)} s`); eq(b.status, 200, 'sibling function');
  } },
  { id: 'L2', area: 'limits', name: 'CPU: a 3 s busy loop is cut (502 function_crashed or 504) and the next call recovers', heavy: true, run: async (c) => {
    const r = await c.call('acc-limits', { path: '/cpu', query: 'ms=3000' }); ok(r.relay && [502, 504].includes(r.status), `status ${r.status} ${r.text.slice(0, 100)}`);
    const n = await c.call('acc-limits', { path: '/ok' }); eq(n.status, 200, 'next call');
  } },
  { id: 'L3', area: 'limits', name: 'memory: 400 MB allocation kills the sandbox call (function_crashed); sibling and next call recover', heavy: true, run: async (c) => {
    const r = await c.call('acc-limits', { path: '/memory', query: 'mb=400' }); relay(r, 502, 'function_crashed'); eq((await c.call('acc-echo')).status, 200, 'sibling');
    eq((await c.call('acc-limits', { path: '/ok' })).status, 200, 'next call (cold start)');
  } },
  { id: 'L4', area: 'limits', name: 'process exit mid-call answers function_crashed; next call cold-starts', heavy: true, run: async (c) => { relay(await c.call('acc-limits', { path: '/exit' }), 502, 'function_crashed'); eq((await c.call('acc-limits', { path: '/ok' })).status, 200); } },
  { id: 'L5', area: 'limits', name: 'concurrency: 4 parallel 2 s calls on a 2-in-flight plan produce rate_limited, never 5xx', heavy: true, run: async (c) => {
    await c.call('acc-limits', { path: '/ok' });
    const rs = await Promise.all([1, 2, 3, 4].map(() => c.call('acc-limits', { path: '/sleep', query: 'ms=2000' })));
    const codes = rs.map((r) => r.status); ok(codes.every((s) => s === 200 || s === 429), 'statuses ' + codes.join(','));
    ok(codes.includes(429) || process.env.ACC_PLAN_CONCURRENCY, 'expected a 429 on a 2-call plan, got ' + codes.join(','));
    for (const r of rs.filter((x) => x.status === 429)) eq(r.json?.code, 'rate_limited');
  } },
  { id: 'L6', area: 'limits', name: 'scratch disk limit', heavy: true, run: async () => skip('no disk-bomb route in the production-safe function; covered by the Stage 8 cluster kit (105/105)') },
];
