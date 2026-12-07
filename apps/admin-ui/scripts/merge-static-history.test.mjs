// node --test scripts/merge-static-history.test.mjs
// Builds the .next/static layout of a few fake releases the way the Dockerfile does
// (previous image's static copied aside, fresh build in .next/static) and checks that
// the produced layout still serves the previous builds' chunks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_NAME, mergeStaticHistory, selectRetained } from './merge-static-history.mjs';

const DAY = 24 * 60 * 60 * 1000;
const here = dirname(fileURLToPath(import.meta.url));

function put(root, rel, body = rel) {
  const f = join(root, rel);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, body);
}

/** Simulates `npm run build` for one release, then the merge step of the Dockerfile. */
function release(work, previousStatic, buildId, now, files) {
  const current = join(work, `${buildId}-static`);
  rmSync(current, { recursive: true, force: true });
  for (const f of files) put(current, f);
  const summary = mergeStaticHistory({ previousDir: previousStatic, currentDir: current, buildId, now });
  return { current, summary };
}

test('the new image keeps the previous build chunks and drops expired ones', () => {
  const work = mkdtempSync(join(tmpdir(), 'skew-'));
  try {
    const t0 = Date.parse('2026-12-01T00:00:00Z');
    // Seven releases a day apart; each has its own chunk, its build manifest and a shared chunk.
    let prev = join(work, 'empty');
    const outputs = [];
    for (let i = 1; i <= 7; i += 1) {
      const id = `sha${i}`;
      const { current } = release(work, prev, id, t0 + (i - 1) * DAY, [
        `chunks/page-${i}.js`,
        `${id}/_buildManifest.js`,
        'chunks/framework-shared.js',
        `css/app-${i}.css`,
      ]);
      outputs.push(current);
      prev = current;
    }
    const last = outputs.at(-1);
    // Release 6 is what blue served before the switch: its chunks must be in green.
    assert.ok(existsSync(join(last, 'chunks/page-6.js')), 'previous release chunk present');
    assert.ok(existsSync(join(last, 'sha6/_buildManifest.js')), 'previous build manifest present');
    assert.ok(existsSync(join(last, 'css/app-6.css')), 'previous css present');
    // All releases within 7 days (t0 .. t0+6d) are kept: 7 of them, more than KEEP_BUILDS.
    for (let i = 1; i <= 7; i += 1) assert.ok(existsSync(join(last, `chunks/page-${i}.js`)), `page-${i} kept`);

    // Ten days later, with five newer builds a minute apart, release 1..7 expire.
    let p = last;
    const tLate = t0 + 16 * DAY;
    for (let i = 8; i <= 12; i += 1) {
      p = release(work, p, `sha${i}`, tLate + i * 60_000, [`chunks/page-${i}.js`, `sha${i}/_buildManifest.js`]).current;
    }
    assert.ok(!existsSync(join(p, 'chunks/page-7.js')), 'release older than 7 days and beyond the last 5 builds is gone');
    assert.ok(!existsSync(join(p, 'chunks/framework-shared.js')), 'shared file of expired builds only is gone');
    for (let i = 8; i <= 11; i += 1) assert.ok(existsSync(join(p, `chunks/page-${i}.js`)), `page-${i} kept`);
    const manifest = JSON.parse(readFileSync(join(p, MANIFEST_NAME), 'utf8'));
    assert.deepEqual(
      manifest.builds.map((b) => b.buildId),
      ['sha12', 'sha11', 'sha10', 'sha9', 'sha8'],
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('a previous image without a history manifest is adopted as a legacy build', () => {
  const work = mkdtempSync(join(tmpdir(), 'skew-'));
  try {
    const legacy = join(work, 'legacy');
    put(legacy, 'chunks/old-123.js');
    put(legacy, 'oldbuild/_ssgManifest.js');
    const { current, summary } = release(work, legacy, 'shaNew', Date.now(), ['chunks/new-1.js']);
    assert.ok(existsSync(join(current, 'chunks/old-123.js')));
    assert.ok(existsSync(join(current, 'oldbuild/_ssgManifest.js')));
    assert.deepEqual(summary.keptBuilds, ['shaNew', 'legacy']);
    assert.equal(summary.copied, 2);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('a missing previous directory (first build) only writes the manifest', () => {
  const work = mkdtempSync(join(tmpdir(), 'skew-'));
  try {
    const { current, summary } = release(work, join(work, 'nope'), 'sha1', Date.now(), ['chunks/a.js']);
    assert.deepEqual(summary.keptBuilds, ['sha1']);
    assert.ok(existsSync(join(current, MANIFEST_NAME)));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('the newest file wins over an old copy with the same name', () => {
  const work = mkdtempSync(join(tmpdir(), 'skew-'));
  try {
    const prev = join(work, 'prev');
    put(prev, 'chunks/same.js', 'old');
    const current = join(work, 'cur');
    put(current, 'chunks/same.js', 'new');
    mergeStaticHistory({ previousDir: prev, currentDir: current, buildId: 'b2' });
    assert.equal(readFileSync(join(current, 'chunks/same.js'), 'utf8'), 'new');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('retention keeps the last N builds or anything young, under a hard cap', () => {
  const now = Date.parse('2026-12-07T00:00:00Z');
  const b = (id, daysAgo) => ({ buildId: id, builtAt: new Date(now - daysAgo * DAY).toISOString(), files: [] });
  const builds = [b('a', 0), b('b', 20), b('c', 30), b('d', 40), b('e', 50), b('f', 60), b('g', 70)];
  assert.deepEqual(selectRetained(builds, { now }).kept.map((x) => x.buildId), ['a', 'b', 'c', 'd', 'e']);
  const young = Array.from({ length: 8 }, (_, i) => b(`y${i}`, i * 0.5));
  assert.equal(selectRetained(young, { now }).kept.length, 8);
  const capped = selectRetained(young, { now, maxBuilds: 6 });
  assert.equal(capped.kept.length, 6);
  assert.equal(capped.dropped.filter((x) => x.young).length, 2);
});

test('the admin-ui and website copies of the script are identical', () => {
  const ui = readFileSync(join(here, 'merge-static-history.mjs'), 'utf8');
  const site = readFileSync(join(here, '../../website/scripts/merge-static-history.mjs'), 'utf8');
  assert.equal(site, ui);
});
