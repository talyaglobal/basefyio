// Tests for the guided-tour guard (check-tours.js): it must fail when a tour step loses its anchor,
// including when the anchor survives only inside a comment. Runs the script against a fixture copy
// of the real tree (lib/tours plus every file that carries an anchor), so no tour content is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const script = path.join(here, 'check-tours.js');

function copyTree(from, to, filter) {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.next') continue;
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (e.isDirectory()) copyTree(src, dst, filter);
    else if (filter(src)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-tours-'));
  copyTree(path.join(root, 'lib', 'tours'), path.join(dir, 'lib', 'tours'), () => true);
  for (const d of ['app', 'components']) {
    copyTree(path.join(root, d), path.join(dir, d), (f) => /\.(tsx?|jsx?)$/.test(f) && /data-tour|tourAnchor/.test(fs.readFileSync(f, 'utf8')));
  }
  return dir;
}

const run = (dir) => spawnSync(process.execPath, [script], { env: { ...process.env, CHECK_TOURS_ROOT: dir }, encoding: 'utf8' });

function edit(dir, file, from, to) {
  const p = path.join(dir, file);
  const src = fs.readFileSync(p, 'utf8');
  assert.ok(src.includes(from), `fixture line not found in ${file}: ${from}`);
  fs.writeFileSync(p, src.replace(from, to));
}

test('the untouched fixture passes', () => {
  const dir = fixture();
  const r = run(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Passed\./);
});

test('removing a literal anchor that a step targets fails', () => {
  const dir = fixture();
  edit(dir, 'app/dashboard/(home)/page.tsx', ' data-tour="overview-new-project"', '');
  const r = run(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /overview-new-project/);
});

test('removing a tourAnchor field that a step targets fails', () => {
  const dir = fixture();
  edit(dir, 'components/project-shell.tsx', "tourAnchor: 'project-shell-nav-tables', ", '');
  const r = run(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /project-shell-nav-tables/);
});

test('an anchor that survives only inside a comment fails', () => {
  const dir = fixture();
  edit(dir, 'app/dashboard/(home)/page.tsx', ' data-tour="overview-new-project"', ' {/* data-tour="overview-new-project" */}');
  const r = run(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /overview-new-project/);
});

test('strings that contain /* (accept="image/*") do not hide the anchors after them', () => {
  const dir = fixture();
  // storage-browser.tsx carries accept strings such as "image/*" before its anchors.
  const r = run(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
});

test('data-tour written inside another attribute\'s template string does not count as an anchor', () => {
  const dir = fixture();
  edit(dir, 'app/dashboard/(home)/page.tsx', ' data-tour="overview-new-project"', ' data-x={`data-tour="overview-new-project"`}');
  const r = run(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /overview-new-project/);
});

test('removing a preserved anchor that no tour uses fails', () => {
  const dir = fixture();
  edit(dir, 'components/ai-assistant-v2.tsx', '<div data-tour="shell-ai-v2" className=', '<div className=');
  edit(dir, 'components/ai-assistant-v2.tsx', '      data-tour="shell-ai-v2"\n', '');
  const r = run(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /preserved anchor "shell-ai-v2"/);
});

test('every preserved anchor is present exactly where the script finds it on the real tree', () => {
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /preserved anchor/);
});
