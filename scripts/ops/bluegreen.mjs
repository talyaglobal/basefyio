#!/usr/bin/env node
/**
 * Pure helpers for blue/green releases on Kubernetes, shared by the deploy and
 * rehearsal scripts so the parts that decide what gets patched are unit-tested
 * (scripts/ops/test/bluegreen.test.mjs) instead of living in shell strings.
 *
 *   node scripts/ops/bluegreen.mjs validate-sha <sha>          exit 0 when it is a full 40-char commit SHA
 *   node scripts/ops/bluegreen.mjs other-color <blue|green>    prints the other color
 *   node scripts/ops/bluegreen.mjs selector-patch <app> <color>  JSON merge patch for the live Service
 *   node scripts/ops/bluegreen.mjs hpa-patch <app> <color>     JSON merge patch moving the HPA to that color
 *   node scripts/ops/bluegreen.mjs color-of-selector '<json>'  prints the color a Service selector names
 *   node scripts/ops/bluegreen.mjs fit '<free-json>' '<per-pod-json>'   extra pods the quota admits (min over lines)
 *   node scripts/ops/bluegreen.mjs quota-fit <quota.json> <deploy.json> [credit]   same, from `kubectl get -o json` files
 *   node scripts/ops/bluegreen.mjs replicas <live> <min> <fit> pre-warm size: live count, >= min, <= fit
 *
 * Model (docs/ops/blue-green-deploys.md): per app two Deployments `<app>-blue`
 * and `<app>-green` whose pods carry `app: <app>` and `color: <color>`; the live
 * Service `<app>` selects `{app, color}`; preview Services `<app>-blue` and
 * `<app>-green` select one color each; shared Services (the database pooler)
 * select only `app` and therefore both colors at all times.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const COLORS = ['blue', 'green'];
const APP_RE = /^[a-z][a-z0-9-]{0,40}$/;

export function validateSha(sha) {
  if (typeof sha !== 'string' || sha.length === 0) return { ok: false, error: 'no SHA given: pass the full 40-character commit SHA' };
  const s = sha.trim();
  if (/^[0-9a-f]{40}$/.test(s)) return { ok: true, sha: s };
  if (/^[0-9a-fA-F]{4,39}$/.test(s)) {
    return {
      ok: false,
      error: `"${s}" is a short SHA (${s.length} chars). Images are tagged with the full 40-character SHA; ` +
        'a short one never matches and the deploy would wait for a build that already exists. ' +
        `Use: git rev-parse ${s}`,
    };
  }
  if (/^[0-9A-F]{40}$/.test(s)) return { ok: false, error: 'SHA must be lowercase hex (image tags are lowercase)' };
  return { ok: false, error: `"${s}" is not a commit SHA (40 lowercase hex characters)` };
}

export function otherColor(color) {
  if (color === 'blue') return 'green';
  if (color === 'green') return 'blue';
  throw new Error(`unknown color "${color}" (blue or green)`);
}

function checkApp(app) {
  if (!APP_RE.test(app || '')) throw new Error(`invalid app name "${app}"`);
}

function checkColor(color) {
  if (!COLORS.includes(color)) throw new Error(`unknown color "${color}" (blue or green)`);
}

/**
 * Merge patch that points the live Service at one color. A merge patch on
 * `spec.selector` replaces exactly the keys given and keeps any other key, so
 * the same patch also turns a pre-blue/green `{app}` selector into `{app, color}`.
 * One PATCH request = one Service object update = one EndpointSlice recompute:
 * the switch is atomic from the API server's point of view.
 */
export function selectorPatch(app, color) {
  checkApp(app);
  checkColor(color);
  return JSON.stringify({ spec: { selector: { app, color } } });
}

/** Merge patch that makes the HorizontalPodAutoscaler scale the live color's Deployment. */
export function hpaPatch(app, color) {
  checkApp(app);
  checkColor(color);
  return JSON.stringify({ spec: { scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: `${app}-${color}` } } });
}

/** The color a Service selector names, or null for a selector without one (before the bootstrap). */
export function colorOfSelector(selector) {
  const sel = typeof selector === 'string' ? JSON.parse(selector || '{}') : selector || {};
  if (sel.color === undefined) return null;
  checkColor(sel.color);
  return sel.color;
}

/**
 * How many pods of the new color to start before the switch.
 * Wants the live count (same capacity after the switch), never fewer than the
 * HPA minimum, and never more than the namespace quota still admits (`fit`: the
 * number of extra pods that fit every quota line: requests and limits of CPU and
 * memory, see podsThatFit). Returns { replicas, reason }, or { replicas: 0, reason }
 * when even the minimum does not fit (the deploy must stop: no switch onto fewer
 * pods than the floor).
 */
export function prewarmReplicas(live, min, fit) {
  const [l, m, f] = [live, min, fit].map(Number);
  if (![l, m, f].every(Number.isFinite) || m < 1) throw new Error('replicas: numeric arguments required, min >= 1');
  const want = Math.max(l, m);
  if (f >= want) return { replicas: want, reason: `live ${l}, floor ${m}: ${want} fit (quota admits ${f} more)` };
  if (f >= m) return { replicas: f, reason: `only ${f} of ${want} fit the quota headroom; the HPA scales up after the switch` };
  return { replicas: 0, reason: `not even the floor of ${m} fits (quota admits ${f} more pod(s)): free capacity first` };
}

/**
 * Extra pods of one shape that the namespace ResourceQuota still admits.
 * `free` and `perPod` map a quota line (requests.cpu, limits.memory, ...) to a
 * number in one unit per line (millicores, MiB). Lines the pod does not use are ignored.
 */
export function podsThatFit(free, perPod) {
  let fit = Infinity;
  for (const [k, per] of Object.entries(perPod)) {
    if (!(per > 0)) continue;
    if (!(k in free)) throw new Error(`no quota headroom given for ${k}`);
    fit = Math.min(fit, Math.floor(Number(free[k]) / per));
  }
  return fit === Infinity ? 0 : Math.max(0, fit);
}

/** Kubernetes quantity -> millicores (cpu) or MiB (memory). */
export function quantity(v, kind) {
  const s = String(v ?? '0').trim();
  if (kind === 'cpu') return s.endsWith('m') ? Number(s.slice(0, -1)) : Number(s) * 1000;
  const units = [['Ki', 1 / 1024], ['Mi', 1], ['Gi', 1024], ['Ti', 1024 * 1024], ['k', 1e3 / 1048576], ['M', 1e6 / 1048576], ['G', 1e9 / 1048576]];
  for (const [suf, f] of units) if (s.endsWith(suf)) return Number(s.slice(0, -suf.length)) * f;
  return Number(s) / 1048576;
}

const QUOTA_LINES = { 'requests.cpu': ['requests', 'cpu'], 'requests.memory': ['requests', 'memory'], 'limits.cpu': ['limits', 'cpu'], 'limits.memory': ['limits', 'memory'] };

/**
 * Extra pods of a Deployment's shape that a ResourceQuota admits, from the two
 * objects as `kubectl get -o json` returns them. `credit` = pods of the same shape
 * that already count in `used` and are about to be replaced (the idle color's warm pods).
 */
export function quotaFit(quota, deployment, credit = 0) {
  const containers = deployment.spec.template.spec.containers;
  const hard = quota.status?.hard ?? quota.spec.hard;
  const used = quota.status?.used ?? {};
  const free = {};
  const per = {};
  for (const [line, [sect, kind]] of Object.entries(QUOTA_LINES)) {
    if (!(line in hard)) continue;
    per[line] = containers.reduce((t, c) => t + quantity(c.resources?.[sect]?.[kind], kind), 0);
    free[line] = quantity(hard[line], kind) - quantity(used[line], kind) + Number(credit) * per[line];
  }
  if ('pods' in hard) {
    per.pods = 1;
    free.pods = Number(hard.pods) - Number(used.pods ?? 0) + Number(credit);
  }
  return podsThatFit(free, per);
}

function main(argv) {
  const [cmd, ...a] = argv;
  try {
    switch (cmd) {
      case 'validate-sha': {
        const r = validateSha(a[0]);
        if (!r.ok) { console.error(`ERROR: ${r.error}`); return 1; }
        console.log(r.sha);
        return 0;
      }
      case 'other-color': console.log(otherColor(a[0])); return 0;
      case 'selector-patch': console.log(selectorPatch(a[0], a[1])); return 0;
      case 'hpa-patch': console.log(hpaPatch(a[0], a[1])); return 0;
      case 'color-of-selector': console.log(colorOfSelector(a[0]) ?? 'none'); return 0;
      case 'fit': console.log(podsThatFit(JSON.parse(a[0]), JSON.parse(a[1]))); return 0;
      case 'quota-fit': {
        const [q, d] = [a[0], a[1]].map((f) => JSON.parse(readFileSync(f, 'utf8')));
        console.log(quotaFit(q, d, a[2] ?? 0));
        return 0;
      }
      case 'replicas': {
        const r = prewarmReplicas(a[0], a[1], a[2]);
        console.log(`${r.replicas} ${r.reason}`);
        return r.replicas > 0 ? 0 : 1;
      }
      default:
        console.error('usage: bluegreen.mjs validate-sha|other-color|selector-patch|hpa-patch|color-of-selector|fit|replicas ...');
        return 2;
    }
  } catch (e) {
    console.error(`ERROR: ${e.message}`);
    return 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}
