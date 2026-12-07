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
 *   node scripts/ops/bluegreen.mjs replicas <live> <min> <cpuFreeMilli> <cpuPerPodMilli>
 *                                                              pre-warm size that fits the CPU quota headroom
 *
 * Model (docs/ops/blue-green-deploys.md): per app two Deployments `<app>-blue`
 * and `<app>-green` whose pods carry `app: <app>` and `color: <color>`; the live
 * Service `<app>` selects `{app, color}`; preview Services `<app>-blue` and
 * `<app>-green` select one color each; shared Services (the database pooler)
 * select only `app` and therefore both colors at all times.
 */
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
 * HPA minimum, and never more than the namespace CPU-request headroom allows.
 * Returns { replicas, reason } or { replicas: 0, reason } when even the minimum
 * does not fit (the deploy must stop: no switch onto fewer pods than the floor).
 */
export function prewarmReplicas(live, min, cpuFreeMilli, cpuPerPodMilli) {
  const [l, m, free, per] = [live, min, cpuFreeMilli, cpuPerPodMilli].map(Number);
  if (![l, m, free, per].every(Number.isFinite) || m < 1 || per <= 0) throw new Error('replicas: numeric arguments required, min >= 1, per-pod CPU > 0');
  const want = Math.max(l, m);
  const fit = Math.floor(free / per);
  if (fit >= want) return { replicas: want, reason: `live ${l}, floor ${m}: ${want} fit (${free}m free / ${per}m each)` };
  if (fit >= m) return { replicas: fit, reason: `only ${fit} of ${want} fit the CPU quota headroom (${free}m free / ${per}m each); the HPA scales up after the switch` };
  return { replicas: 0, reason: `not even the floor of ${m} fits (${free}m free / ${per}m each): free capacity first` };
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
      case 'replicas': {
        const r = prewarmReplicas(a[0], a[1], a[2], a[3]);
        console.log(`${r.replicas} ${r.reason}`);
        return r.replicas > 0 ? 0 : 1;
      }
      default:
        console.error('usage: bluegreen.mjs validate-sha|other-color|selector-patch|hpa-patch|color-of-selector|replicas ...');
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
