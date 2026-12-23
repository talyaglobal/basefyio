import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXCEPTIONS, judge } from './audit-check.mjs';

const adv = (id, severity = 'high') => ({ url: `https://github.com/advisories/${id}`, severity, title: 't', range: '<1' });
const report = (...via) => ({ vulnerabilities: { pkg: { via } } });
const known = { 'GHSA-a': { reason: 'r', until: '2027-01-01' } };

test('a new hole is red, a checked one is not, until its date', () => {
  assert.equal(judge(report(adv('GHSA-b')), '2026-12-23', known).fresh.length, 1);
  assert.deepEqual(judge(report(adv('GHSA-a')), '2026-12-23', known).fresh, []);
  assert.equal(judge(report(adv('GHSA-a')), '2027-01-02', known).expired.length, 1);
});

test('critical counts, moderate does not, and one advisory is named once', () => {
  assert.equal(judge(report(adv('GHSA-c', 'critical'), adv('GHSA-c', 'critical'), adv('GHSA-d', 'moderate'), 'other'), '2026-12-23', {}).fresh.length, 1);
});

test('an audit that did not run is an error, not a pass', () => {
  assert.throws(() => judge({ message: 'registry unreachable' }, '2026-12-23'), /registry unreachable/);
  assert.throws(() => judge({}, '2026-12-23'));
});

test('every exception says why and until when', () => {
  for (const [id, e] of Object.entries(EXCEPTIONS)) {
    assert.match(id, /^GHSA-/);
    assert.ok(e.reason.length > 40, id);
    assert.match(e.until, /^\d{4}-\d\d-\d\d$/);
  }
});
