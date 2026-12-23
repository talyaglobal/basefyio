// node --test scripts/ops/test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { colorOfSelector, hpaPatch, otherColor, podsThatFit, prewarmReplicas, quantity, quotaFit, selectorPatch, validateSha } from '../bluegreen.mjs';

const FULL = '3964591942fefbb2af3b1303a769916a84d4ec67';

test('validateSha accepts only full lowercase 40-char SHAs', () => {
  assert.deepEqual(validateSha(FULL), { ok: true, sha: FULL });
  assert.deepEqual(validateSha(` ${FULL}\n`), { ok: true, sha: FULL });
  const short = validateSha('39645919');
  assert.equal(short.ok, false);
  assert.match(short.error, /short SHA \(8 chars\)/);
  assert.match(short.error, /git rev-parse 39645919/);
  assert.equal(validateSha(FULL.toUpperCase()).ok, false);
  assert.equal(validateSha('').ok, false);
  assert.equal(validateSha(undefined).ok, false);
  assert.equal(validateSha('origin/production').ok, false);
  assert.equal(validateSha(`${FULL}0`).ok, false);
});

test('otherColor flips and rejects unknown colors', () => {
  assert.equal(otherColor('blue'), 'green');
  assert.equal(otherColor('green'), 'blue');
  assert.throws(() => otherColor('red'));
});

test('selectorPatch names app and color, nothing else', () => {
  assert.deepEqual(JSON.parse(selectorPatch('api', 'green')), { spec: { selector: { app: 'api', color: 'green' } } });
  assert.throws(() => selectorPatch('api', 'purple'));
  assert.throws(() => selectorPatch('Api;rm', 'blue'));
  assert.throws(() => selectorPatch('', 'blue'));
});

test('hpaPatch points the autoscaler at the color Deployment', () => {
  assert.deepEqual(JSON.parse(hpaPatch('ui', 'blue')).spec.scaleTargetRef, { apiVersion: 'apps/v1', kind: 'Deployment', name: 'ui-blue' });
  assert.throws(() => hpaPatch('ui', 'x'));
});

test('colorOfSelector reads the live color', () => {
  assert.equal(colorOfSelector('{"app":"api","color":"blue"}'), 'blue');
  assert.equal(colorOfSelector({ app: 'api', color: 'green' }), 'green');
  assert.equal(colorOfSelector('{"app":"api"}'), null);
  assert.equal(colorOfSelector(''), null);
  assert.throws(() => colorOfSelector('{"color":"red"}'));
});

test('prewarmReplicas: live count when it fits, the fit otherwise, 0 when not even the floor fits', () => {
  assert.equal(prewarmReplicas(3, 2, 3).replicas, 3);
  assert.equal(prewarmReplicas(3, 2, 5).replicas, 3);
  assert.equal(prewarmReplicas(3, 2, 2).replicas, 2);
  assert.equal(prewarmReplicas(1, 2, 5).replicas, 2);
  assert.equal(prewarmReplicas(3, 2, 1).replicas, 0);
  assert.equal(prewarmReplicas('2', '2', '2').replicas, 2);
  assert.throws(() => prewarmReplicas(2, 0, 5));
  assert.throws(() => prewarmReplicas('x', 2, 5));
});

test('podsThatFit takes the tightest quota line', () => {
  const api = { 'requests.cpu': 550, 'requests.memory': 800, 'limits.cpu': 2200, 'limits.memory': 2176 };
  // live cluster 2026-12-07: used 2250m / 3552Mi / 9600m / 9088Mi of 4 / 7Gi / 17 / 16Gi
  const free = { 'requests.cpu': 1750, 'requests.memory': 3616, 'limits.cpu': 7400, 'limits.memory': 7296 };
  assert.equal(podsThatFit(free, api), 3);
  assert.equal(podsThatFit({ ...free, 'limits.cpu': 4000 }, api), 1);
  assert.equal(podsThatFit({ ...free, 'requests.cpu': -50 }, api), 0);
  assert.equal(podsThatFit(free, { 'requests.cpu': 0 }), 0);
  assert.throws(() => podsThatFit({}, api));
});

test('quantity parses cpu and memory units', () => {
  assert.equal(quantity('250m', 'cpu'), 250);
  assert.equal(quantity('4', 'cpu'), 4000);
  assert.equal(quantity('1.5', 'cpu'), 1500);
  assert.equal(quantity('7Gi', 'memory'), 7168);
  assert.equal(quantity('768Mi', 'memory'), 768);
  assert.equal(quantity('9088Mi', 'memory'), 9088);
  assert.equal(quantity(undefined, 'cpu'), 0);
});

test('quotaFit reads kubectl JSON (live namespace numbers of 2026-12-07)', () => {
  const quota = { status: {
    hard: { 'requests.cpu': '4', 'requests.memory': '7Gi', 'limits.cpu': '17', 'limits.memory': '16Gi', pods: '20' },
    used: { 'requests.cpu': '2250m', 'requests.memory': '3552Mi', 'limits.cpu': '9600m', 'limits.memory': '9088Mi', pods: '7' } } };
  const deploy = (containers) => ({ spec: { template: { spec: { containers } } } });
  const api = deploy([
    { name: 'api', resources: { requests: { cpu: '500m', memory: '768Mi' }, limits: { cpu: '2000m', memory: '2Gi' } } },
    { name: 'pgbouncer', resources: { requests: { cpu: '50m', memory: '32Mi' }, limits: { cpu: '200m', memory: '128Mi' } } },
  ]);
  const ui = deploy([{ name: 'ui', resources: { requests: { cpu: '200m', memory: '384Mi' }, limits: { cpu: '1000m', memory: '768Mi' } } }]);
  assert.equal(quotaFit(quota, api), 3);         // 1750m / 550m = 3
  assert.equal(quotaFit(quota, api, 1), 4);      // one warm pod of the idle color is replaced
  assert.equal(quotaFit(quota, ui), 7);          // limits.cpu is tighter: 7400 / 1000 (requests.cpu would allow 8)
});

test('the pod count of the quota limits the pre-warm too', () => {
  const deployment = { spec: { template: { spec: { containers: [{ resources: { requests: { cpu: '100m' } } }] } } } };
  const quota = { status: { hard: { 'requests.cpu': '5500m', pods: '24' }, used: { 'requests.cpu': '1', pods: '21' } } };
  assert.equal(quotaFit(quota, deployment), 3);
  assert.equal(quotaFit(quota, deployment, 1), 4);
});
