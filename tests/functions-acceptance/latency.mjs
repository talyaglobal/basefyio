#!/usr/bin/env node
// Latency harness (roadmap 6.3): warm-call percentiles through the full path, a gateway-only baseline, cold start of
// a new function in a live pod, and deploy duration. On production the number of calls is capped (SAFE_MAX_CALLS) because
// this is an acceptance probe, not a load test; percentiles from a small n are coarse and are labelled with n.
//   node latency.mjs [--n 30] [--cold-samples 3] [--cold-idle] [--json file]
// --cold-idle waits ACC_IDLE_MINUTES (default 11) with no traffic, then measures the first call; it only means something
// on a project that has no canary or schedule keeping the sandbox awake.
import { writeFileSync } from 'node:fs';
import { Ctx, IS_PROD, percentiles, sleep, API } from './lib/client.mjs';
import { targz } from './lib/tar.mjs';

const args = process.argv.slice(2);
const val = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const SAFE_MAX_CALLS = 60;
let n = Number(val('--n', 30)); const coldSamples = Number(val('--cold-samples', 3));
if (IS_PROD && n + coldSamples + n > SAFE_MAX_CALLS * 2) { n = Math.min(n, 30); console.log(`production target: n capped at ${n}; larger runs belong on staging`); }
const fmt = (p) => `n=${p.n} min ${p.min.toFixed(0)} p50 ${p.p50.toFixed(0)} p90 ${p.p90.toFixed(0)} p95 ${p.p95.toFixed(0)} p99 ${p.p99.toFixed(0)} max ${p.max.toFixed(0)} ms`;

const c = await new Ctx().init(); c.register({ ping: 'key' });
const out = { at: new Date().toISOString(), target: API, n };
try {
  const dep = []; // deploy duration, hello-size
  const d0 = await c.deploy('ping', 'ping'); dep.push(d0.ms); if (d0.version?.status !== 'READY') throw new Error('deploy failed ' + d0.text.slice(0, 200));
  await c.call('acc-ping'); await c.call('acc-ping'); // warm up
  const warm = []; for (let i = 0; i < n; i++) { const r = await c.call('acc-ping'); if (r.status === 200) warm.push(r.ms); await sleep(150); }
  out.warm = percentiles(warm); console.log('warm call, full path (client -> ingress -> gateway -> router -> sandbox):', fmt(out.warm));
  const base = []; for (let i = 0; i < Math.min(n, 20); i++) { const r = await c.call('acc-nope-baseline'); base.push(r.ms); await sleep(150); }
  out.gatewayOnly = percentiles(base); console.log('gateway-only baseline (function_not_found, never reaches a sandbox):', fmt(out.gatewayOnly));
  out.warmOverheadEstimateMs = { p50: +(out.warm.p50 - 0).toFixed(0), note: 'client RTT to the ingress is included; run from the same region for the 6.3 budget' };

  // cold start of a NEW function while the project's sandbox is awake: deploy, then time the first call
  const cold = [];
  for (let i = 0; i < coldSamples; i++) {
    const slug = 'cold' + i; const src = [{ path: 'index.ts', data: `export default { fetch: () => new Response('cold${i}-${Date.now()}') };` }];
    await c.call('acc-ping'); // keep the pod awake
    const d = await c.deploy(slug, src); dep.push(d.ms); const r = await c.call('acc-' + slug); if (r.status === 200) cold.push(r.ms); await c.remove(slug);
  }
  out.coldInLivePod = percentiles(cold); console.log('first call of a freshly deployed function, sandbox awake:', fmt(out.coldInLivePod));

  // deploy duration (hello / with a dependency)
  const dd = await c.deploy('deps', [{ path: 'index.ts', data: "import jpeg from 'npm:jpeg-js@0.4.4';\nexport default { fetch: () => new Response(String(typeof jpeg.encode)) };" }]); out.deployMs = { hello: percentiles(dep), withDependency: dd.ms, dependencyStatus: dd.version?.status };
  console.log('deploy CLI-free API to active: hello', fmt(out.deployMs.hello), '; with npm dependency', dd.ms, 'ms', dd.version?.status);

  if (args.includes('--cold-idle')) {
    const mins = Number(process.env.ACC_IDLE_MINUTES || 11); console.log(`idle for ${mins} minutes, no traffic...`); await sleep(mins * 60_000);
    const r = await c.call('acc-ping'); out.coldIdleProject = { ms: Math.round(r.ms), status: r.status }; console.log('first call after idle:', out.coldIdleProject);
  }
} finally { await c.cleanup(); }
if (val('--json')) writeFileSync(val('--json'), JSON.stringify(out, null, 2));
