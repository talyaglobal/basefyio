import assert from 'node:assert/strict';
import test from 'node:test';
import { buildManifest, mergeManifests, parseLocales, renderedIn, shotFile } from '../lib/shots-locales.mjs';

const shot = (file, at = '1') => ({ file, capturedAt: at });
const head = { source: 'demo' };
const newer = (s) => s;

test('locales are checked against the registry', () => {
  assert.deepEqual(parseLocales('en, tr,tr,pt-BR'), ['en', 'tr', 'pt-BR']);
  assert.throws(() => parseLocales('en,xx'), /unknown locale: xx/);
  assert.throws(() => parseLocales('../x'), /unknown locale/);
  assert.throws(() => parseLocales(''), /needs a value/);
});

test('English stays at the top, other languages get a folder', () => {
  assert.equal(shotFile('en', 'sql', 'dark'), 'sql-dark.webp');
  assert.equal(shotFile('zh-Hans', 'sql', 'dark'), 'zh-Hans/sql-dark.webp');
});

test('a page in another language than asked for is not that language', () => {
  assert.equal(renderedIn('tr', 'tr'), true);
  assert.equal(renderedIn('en', 'tr'), false);
  assert.equal(renderedIn('', 'en'), false);
});

test('the manifest of a run separates the languages', () => {
  const m = buildManifest(head, [{ locale: 'en', shot: shot('a.webp') }, { locale: 'tr', shot: shot('tr/a.webp') }]);
  assert.deepEqual(m, { source: 'demo', shots: [shot('a.webp')], localized: { tr: [shot('tr/a.webp')] } });
  assert.equal('localized' in buildManifest(head, [{ locale: 'en', shot: shot('a.webp') }]), false);
});

test('a run of one language keeps every other one', () => {
  const old = { source: 'demo', shots: [shot('a.webp')], localized: { de: [shot('de/a.webp')] } };
  const turkish = mergeManifests(old, buildManifest(head, [{ locale: 'tr', shot: shot('tr/a.webp', '2') }]), newer);
  assert.deepEqual(turkish.shots, old.shots);
  assert.deepEqual(Object.keys(turkish.localized), ['de', 'tr']);
  const english = mergeManifests(turkish, buildManifest(head, [{ locale: 'en', shot: shot('a.webp', '3') }]), newer);
  assert.deepEqual(english.shots, [shot('a.webp', '3')]);
  assert.deepEqual(english.localized, turkish.localized);
});

test('an unchanged picture keeps its old entry', () => {
  const old = { source: 'demo', shots: [], localized: { tr: [shot('tr/a.webp', '1')] } };
  const merged = mergeManifests(old, buildManifest(head, [{ locale: 'tr', shot: shot('tr/a.webp', '2') }]), (s, before) => before ?? s);
  assert.equal(merged.localized.tr[0].capturedAt, '1');
});

test('a fixture capture never joins the demo pictures', () => {
  const next = buildManifest({ source: 'fixture' }, [{ locale: 'tr', shot: shot('tr/a.webp') }]);
  assert.throws(() => mergeManifests({ source: 'demo', shots: [] }, next, newer), /fixture/);
});
