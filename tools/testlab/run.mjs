#!/usr/bin/env node
/**
 * Run the platform's test suites side by side and store one JSON file per run.
 *
 *   node tools/testlab/run.mjs [--only id,id] [--kind security,functions] [--cores 9] [--label text] [--out dir]
 *
 * Suites start as soon as there is room under --cores, longest first, so a full run takes about as long as
 * its slowest suite. Exit code 1 when anything failed. Suites that need a database get a throwaway one
 * (db.mjs). Nothing here talks to a live system.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { cpus, homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUITES } from './suites.mjs';
import { startDatabases } from './db.mjs';
import { parseJest, parseNode, parseDeno, parseExit, finish } from './parse.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const list = (n) => (opt(n, '') || '').split(',').filter(Boolean);
const only = list('--only');
const kinds = list('--kind');
const cores = Number(opt('--cores', Math.max(2, Math.floor(cpus().length * 0.6))));
const OUT = resolve(opt('--out', join(ROOT, 'tools/testlab/results')));
const TIMEOUT_MS = Number(opt('--timeout', 1_200)) * 1000;
mkdirSync(OUT, { recursive: true });

/** The API image runs Node 22 (apps/platform-api/Dockerfile), so its suites do too when that version is installed. */
function node22Dir() {
  if (process.env.NODE22_BIN) return process.env.NODE22_BIN;
  if (process.versions.node.startsWith('22.')) return null;
  const nvm = join(homedir(), '.nvm/versions/node');
  const v = existsSync(nvm) ? readdirSync(nvm).filter((d) => d.startsWith('v22.')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1) : null;
  return v ? join(nvm, v, 'bin') : null;
}
const node22 = node22Dir();

const git = (...a) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const runId = randomUUID();
const run = {
  id: runId,
  label: opt('--label', 'Test run'),
  commit: git('rev-parse', '--short=12', 'HEAD'),
  branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
  dirty: git('status', '--porcelain').length > 0,
  version: JSON.parse(readFileSync(join(ROOT, 'apps/platform-api/package.json'), 'utf8')).version,
  startedAt: new Date().toISOString(),
  suites: [],
};

const wanted = SUITES.filter((s) => (!s.linuxOnly || process.platform === 'linux') && (!only.length || only.includes(s.id)) && (!kinds.length || kinds.includes(s.kind)));
if (!wanted.length) {
  console.error(`no suite matches; known: ${SUITES.map((s) => s.id).join(', ')}`);
  process.exit(2);
}

const db = wanted.some((s) => s.needsDb) ? await startDatabases(ROOT) : { env: {}, stop() {} };
if (db.reason) {
  // A suite that could not run is not a pass.
  console.log(`databases did not start: ${db.reason}`);
  for (const s of wanted.filter((x) => x.needsDb))
    run.suites.push({ id: s.id, title: s.title, kind: s.kind, status: 'failed', durationMs: 0, passed: 0, failed: 1, skipped: 0, failures: [{ name: `${s.title}: databases did not start`, message: db.reason.slice(0, 600) }] });
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { db.stop(); setTimeout(() => process.exit(130), 1800); });

/** What the working tree looks like, changes included. */
const tree = () => createHash('sha1').update(git('rev-parse', 'HEAD') + git('diff', 'HEAD') + git('status', '--porcelain')).digest('hex');

/**
 * A failed test file is run once more on its own. Green the second time means it depends on timing or load: it is
 * counted as passed but listed as flaky, so it is seen rather than hidden.
 */
async function runWithRetry(suite) {
  const before = tree();
  const first = await runSuite(suite);
  if (!first.files?.length || !suite.retry) return first;
  const flat = first.cmdBase.filter((a) => !a.startsWith('--maxWorkers'));
  const again = await runSuite({ ...suite, cmd: [...flat, '--runInBand', ...first.files] }, true);
  // Edited between the two tries: green now may be a fix, not a flaky test. Keep the failure.
  if (again.failed || tree() !== before) return first;
  const n = first.failed;
  return { ...first, status: 'passed', failed: 0, passed: first.passed + n, flaky: first.failures, failures: [] };
}

function runSuite(suite, isRetry = false) {
  return new Promise((done) => {
    const out = join(OUT, `.${runId}-${suite.id}.json`);
    const started = Date.now();
    const env = { ...process.env, ...(suite.needsDb ? db.env : {}) };
    if (node22 && !suite.anyNode && suite.cwd === 'apps/platform-api') env.PATH = `${node22}:${env.PATH}`;
    let text = '';
    const child = spawn(suite.cmd[0], suite.cmd.slice(1).map((a) => a.replace('{out}', out)), {
      cwd: join(ROOT, suite.cwd),
      env: { ...env, CI: '1', NO_COLOR: '1', NODE_OPTIONS: '--max-old-space-size=4096' },
      detached: true,
    });
    const add = (b) => { text = (text + b).slice(-400_000); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => {
      add(`\ntimed out after ${TIMEOUT_MS / 1000}s`);
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    }, TIMEOUT_MS);
    child.on('error', (e) => add(String(e)));
    child.on('close', (code) => {
      clearTimeout(timer);
      let parsed = null;
      try {
        if (suite.parser === 'jest') parsed = existsSync(out) ? parseJest(JSON.parse(readFileSync(out, 'utf8'))) : null;
        else if (suite.parser === 'node') parsed = parseNode(text);
        else if (suite.parser === 'deno') parsed = parseDeno(text);
        else parsed = parseExit(code, text, suite.title);
      } catch (e) { add(`\n${e}`); }
      rmSync(out, { force: true });
      const r = finish(parsed, code ?? 1, text, suite.title);
      const row = { id: suite.id, title: suite.title, kind: suite.kind, status: r.failed ? 'failed' : 'passed', durationMs: Date.now() - started, ...r, failures: r.failures.slice(0, 50), cmdBase: suite.cmd.slice(0, suite.cmd.indexOf('--outputFile={out}') + 1) };
      if (r.failed) writeFileSync(join(OUT, `${runId.slice(0, 8)}-${suite.id}.log`), text);
      console.log(`${isRetry ? 'again: ' : ''}${r.failed ? 'FAIL' : 'ok  '} ${suite.id.padEnd(18)} ${String(r.passed).padStart(5)} passed ${String(r.failed).padStart(3)} failed ${String(r.skipped).padStart(4)} skipped  ${(row.durationMs / 1000).toFixed(0)}s`);
      done(row);
    });
  });
}

const queue = wanted.filter((s) => !s.needsDb || !db.reason).sort((a, b) => b.weight - a.weight);
let used = 0;
for (const s of SUITES.filter((x) => x.linuxOnly && process.platform !== 'linux')) console.log(`--   ${s.id.padEnd(18)} not run here, covered by CI`);
await new Promise((allDone) => {
  const next = () => {
    if (!queue.length && used === 0) return allDone();
    for (let i = 0; i < queue.length; ) {
      const s = queue[i];
      if (used && used + s.weight > cores) { i++; continue; }
      queue.splice(i, 1);
      used += s.weight;
      runWithRetry(s).then(({ files, cmdBase, ...r }) => { run.suites.push(r); used -= s.weight; next(); });
    }
  };
  next();
});

db.stop();
run.finishedAt = new Date().toISOString();
const sum = (k) => run.suites.reduce((n, s) => n + s[k], 0);
Object.assign(run, { passed: sum('passed'), failed: sum('failed'), skipped: sum('skipped') });
run.status = run.failed ? 'failed' : 'passed';
run.suites.sort((a, b) => SUITES.findIndex((s) => s.id === a.id) - SUITES.findIndex((s) => s.id === b.id));
const file = join(OUT, `run-${run.startedAt.replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify(run, null, 2));
console.log(`\n${run.status.toUpperCase()}: ${run.passed} passed, ${run.failed} failed, ${run.skipped} skipped in ${((Date.now() - Date.parse(run.startedAt)) / 1000).toFixed(0)}s\n${file}`);
// Leave the servers time to stop (see db.mjs) before the exit code is set.
setTimeout(() => process.exit(run.failed ? 1 : 0), 2000);
