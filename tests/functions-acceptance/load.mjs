#!/usr/bin/env node
// Load / burst / soak scripts (roadmap 6.4). WRITTEN FOR STAGING OR "after node 2". Against production
// (api.basefyio.com) the script refuses anything above SAFE_MAX_CALLS and only runs the small form, because a load test
// must never be pointed at the live product.
//   node load.mjs --mode load  --rps 3 --seconds 10     (small, production-safe form: at most 30 calls)
//   ACC_API_URL=<staging> node load.mjs --mode load --rps 200 --seconds 1800 --projects 20      (6.4 "Load")
//   ACC_API_URL=<staging> node load.mjs --mode burst --projects 30                              (6.4 "Burst")
//   ACC_API_URL=<staging> node load.mjs --mode soak  --rps 5 --seconds 604800                   (6.4 "Soak", 7 days)
// Mixed traffic: ping (hello), echo POST (body), stream (short SSE). A database variant needs a function with a table.
// Pass criteria printed at the end: refusals are 429 (never 5xx), relay-caused 5xx rate under 0.1%.
import { Ctx, IS_PROD, percentiles, sleep, API } from './lib/client.mjs';

const args = process.argv.slice(2); const val = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const SAFE_MAX_CALLS = 30;
const mode = val('--mode', 'load'); let rps = Number(val('--rps', 3)); let seconds = Number(val('--seconds', 10));
const projects = Number(val('--projects', 1));
if (IS_PROD && (rps * seconds > SAFE_MAX_CALLS || projects > 1 || mode !== 'load')) {
  console.error(`refused: ${API} is production. The production-safe form is --mode load, one project, at most ${SAFE_MAX_CALLS} calls (rps x seconds). Heavy runs: run on staging / after node 2.`); process.exit(2);
}
if (projects > 1) { console.error('multi-project load needs one token per project: set ACC_PROJECTS="id1,id2,..." and run against staging (not implemented for a single E2E account on purpose).'); process.exit(2); }

const c = await new Ctx().init(); c.register({ ping: 'key', echo: 'key', stream: 'key' });
await c.deploy('ping', 'ping'); await c.deploy('echo', 'echo'); await c.deploy('stream', 'stream'); await c.call('acc-ping');
const picks = [() => c.call('acc-ping'), () => c.call('acc-echo', { method: 'POST', body: { x: 1 } }), () => c.call('acc-stream', { query: 'n=2&gap=100' })];
const results = []; const inflight = new Set(); const t0 = Date.now(); const total = rps * seconds; let sent = 0;
while (sent < total) {
  const target = t0 + (sent / rps) * 1000; if (target > Date.now()) await sleep(target - Date.now());
  const p = picks[sent % picks.length]().then((r) => results.push({ status: r.status, ms: r.ms, code: r.code, relay: r.relay })).catch((e) => results.push({ status: 0, ms: 0, err: String(e) })).finally(() => inflight.delete(p));
  inflight.add(p); sent++;
}
await Promise.all(inflight);
const by = {}; for (const r of results) by[r.status] = (by[r.status] ?? 0) + 1;
const p = percentiles(results.filter((r) => r.status === 200).map((r) => r.ms));
const relay5xx = results.filter((r) => r.relay && r.status >= 500).length; const own5xx = results.filter((r) => r.status >= 500 && !r.relay).length;
console.log(`sent ${sent} in ${((Date.now() - t0) / 1000).toFixed(1)} s; statuses`, by, `; 200s: n=${p.n} p50 ${p.p50?.toFixed(0)} p95 ${p.p95?.toFixed(0)} max ${p.max?.toFixed(0)} ms`);
console.log(`relay-caused 5xx ${relay5xx} (${((relay5xx / sent) * 100).toFixed(2)}%), other 5xx ${own5xx}, 429s ${by[429] ?? 0}`);
await c.cleanup();
const ok = relay5xx === 0 && own5xx === 0 && !by[0]; console.log(ok ? 'PASS' : 'FAIL'); process.exit(ok ? 0 : 1);
