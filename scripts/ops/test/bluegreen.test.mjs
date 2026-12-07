// node --test scripts/ops/test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { colorOfSelector, hpaPatch, otherColor, prewarmReplicas, selectorPatch, validateSha } from '../bluegreen.mjs';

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

test('prewarmReplicas: live count when it fits, the floor otherwise, 0 when not even the floor fits', () => {
  assert.equal(prewarmReplicas(3, 2, 1750, 550).replicas, 3);
  assert.equal(prewarmReplicas(3, 2, 1200, 550).replicas, 2);
  assert.equal(prewarmReplicas(1, 2, 5000, 550).replicas, 2);
  assert.equal(prewarmReplicas(3, 2, 1000, 550).replicas, 0);
  assert.equal(prewarmReplicas('2', '2', '400', '200').replicas, 2);
  assert.throws(() => prewarmReplicas(2, 0, 1000, 100));
  assert.throws(() => prewarmReplicas('x', 2, 1000, 100));
});
