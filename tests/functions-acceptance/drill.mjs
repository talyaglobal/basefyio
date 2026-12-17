#!/usr/bin/env node
// Failure drills (roadmap 6.4). Two kinds:
//  - HTTP drills, production-safe in their small form (one function call that kills its own sandbox process):
//      node drill.mjs crash          a call that exits mid-way gets function_crashed, the next call cold-starts, a sibling stays up
//  - Cluster drills, STAGING ONLY ("run on staging / after node 2"). They need ACC_KUBECONFIG and ACC_STAGING=1 and
//    are refused on production. They print what they would do when run with --plan.
//      kill-router | kill-egress | kill-sandbox | stop-node | release-during-streams
import { spawnSync } from 'node:child_process';
import { Ctx, IS_PROD, sleep, API } from './lib/client.mjs';
import { relay, eq, ok } from './lib/t.mjs';

const drill = process.argv[2]; const plan = process.argv.includes('--plan');
const kube = (...a) => spawnSync('kubectl', ['--kubeconfig', process.env.ACC_KUBECONFIG, ...a], { encoding: 'utf8' });
const NS_SYS = process.env.ACC_FN_SYSTEM_NS || 'basefyio-fn-system', NS_SB = process.env.ACC_FN_SANDBOX_NS || 'basefyio-fn-sandboxes';

const DRILLS = {
  async crash(c) {
    c.register({ limits: 'key', echo: 'key' });
    await c.call('acc-limits', { path: '/ok' }); await c.call('acc-echo');
    const r = await c.call('acc-limits', { path: '/exit' }); relay(r, 502, 'function_crashed');
    const t0 = Date.now(); const [next, sib] = [await c.call('acc-limits', { path: '/ok' }), await c.call('acc-echo')];
    eq(next.status, 200, 'next call after the crash'); eq(sib.status, 200, 'sibling'); return `crash -> function_crashed; next call ${Math.round(next.ms)} ms (cold start), sibling ${Math.round(sib.ms)} ms`;
  },
  async 'kill-router'(c) { return clusterDrill(c, 'a router replica', () => { const p = kube('get', 'pods', '-n', NS_SYS, '-o', 'name').stdout.split('\n').filter((x) => /fn-router/.test(x))[0]; kube('delete', p, '-n', NS_SYS, '--wait=false'); return p; }, 'only calls in flight on that replica fail; recovery under 10 s'); },
  async 'kill-egress'(c) { return clusterDrill(c, 'an egress replica', () => { const p = kube('get', 'pods', '-n', NS_SYS, '-o', 'name').stdout.split('\n').filter((x) => /egress/.test(x))[0]; kube('delete', p, '-n', NS_SYS, '--wait=false'); return p; }, 'only calls in flight on that replica fail; recovery under 10 s'); },
  async 'kill-sandbox'(c) { return clusterDrill(c, 'the project sandbox pod mid-call', () => { const p = kube('get', 'pods', '-n', NS_SB, '-o', 'name').stdout.split('\n').filter(Boolean)[0]; kube('delete', p, '-n', NS_SB, '--wait=false'); return p; }, 'that call gets function_crashed; the next call cold-starts; other projects unaffected'); },
  async 'stop-node'() { throw new Error('stop-node needs two function nodes and a cordon+drain on staging: kubectl cordon <node>; kubectl drain <node> --ignore-daemonsets; calls must resume on the other node within 60 s while REST, auth and storage stay 200. Not scripted against a real node on purpose.'); },
  async 'release-during-streams'() { throw new Error('after Stage 13: start 100 streams of 60 s (stream?n=60&gap=1000) on a pro project, trigger an API release and a router rollout, count cut streams (target 0). Run on staging.'); },
};

async function clusterDrill(c, what, act, expect) {
  if (IS_PROD) throw new Error('refused: cluster drills never run against production');
  if (!process.env.ACC_STAGING || !process.env.ACC_KUBECONFIG) throw new Error('set ACC_STAGING=1 and ACC_KUBECONFIG (staging cluster) to run this drill');
  c.register({ limits: 'key', echo: 'key' }); await c.call('acc-echo');
  const stop = { v: false }; const results = []; const bg = (async () => { while (!stop.v) { const r = await c.call('acc-echo').catch(() => ({ status: 0 })); results.push({ t: Date.now(), s: r.status }); await sleep(200); } })();
  await sleep(2000); const killedAt = Date.now(); const pod = act(); await sleep(15000); stop.v = true; await bg;
  const bad = results.filter((r) => r.s !== 200 && r.t >= killedAt); const lastBad = bad.length ? bad[bad.length - 1].t - killedAt : 0;
  return `killed ${what} (${pod}); ${bad.length} of ${results.length} calls failed, last failure ${lastBad} ms after the kill; passes when: ${expect}`;
}

if (!DRILLS[drill]) { console.error('usage: node drill.mjs <' + Object.keys(DRILLS).join('|') + '> [--plan]'); process.exit(2); }
if (plan) { console.log(`plan for ${drill}:`, DRILLS[drill].toString().slice(0, 600)); process.exit(0); }
const c = await new Ctx().init();
try { console.log(await DRILLS[drill](c)); } catch (e) { console.error('drill:', e.message); process.exitCode = 1; } finally { await c.cleanup(); }
