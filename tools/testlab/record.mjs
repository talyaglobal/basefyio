#!/usr/bin/env node
/**
 * Add finished runs to the root console's Tests page; they reach it with the next release.
 *
 *   node tools/testlab/record.mjs <run.json> [...]                      a run written by run.mjs
 *   node tools/testlab/record.mjs --acceptance <results.json> "<label>" a Functions acceptance run or a live read check (run.mjs --json)
 *
 * The repository is public: read the failure texts before committing.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { clean } from './parse.mjs';

const FILE = new URL('../../apps/platform-api/src/modules/root-console/test-lab-data/runs.json', import.meta.url);
const KEEP = 50;
const version = JSON.parse(readFileSync(new URL('../../apps/platform-api/package.json', import.meta.url), 'utf8')).version;
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const shortPaths = (t) =>
  String(t ?? '')
    .replace(/(?:\/[\w.@-]+)+\/((?:apps|packages|src|node_modules)\/)/g, '$1')
    // The runner cuts long texts, sometimes in the middle of a path.
    .replace(/\/(?:private|Users|home|tmp|var)\/[^\s():"']*/g, '(path)');
/** Paths of the machine that ran the tests say nothing to a reader. */
const tidy = (list = []) => list.map((f) => ({ name: clean(f.name, 300), message: clean(shortPaths(f.message)) }));

function fromRunner({ id, label, status, commit, version: v, branch, passed, failed, skipped, startedAt, finishedAt, suites }) {
  return {
    id, label, environment: 'local', status, version: v, commitSha: commit, branch, passed, failed, skipped, startedAt, finishedAt,
    suites: suites.map((s) => ({ id: s.id, title: s.title, kind: s.kind, status: s.status, durationMs: s.durationMs, passed: s.passed, failed: s.failed, skipped: s.skipped, failures: tidy(s.failures), flaky: tidy(s.flaky) })),
  };
}

function fromAcceptance({ summary, rows }, label) {
  const by = Map.groupBy(rows, (r) => r.suite);
  const suites = [...by].map(([suite, list]) => {
    const n = (s) => list.filter((r) => r.status === s).length;
    return {
      id: `live-${suite.replaceAll(' ', '-')}`, title: `${summary.title ?? 'Live Functions'}: ${suite}`, kind: summary.kind ?? 'functions', status: n('FAIL') ? 'failed' : 'passed',
      durationMs: list.reduce((t, r) => t + r.ms, 0), passed: n('PASS'), failed: n('FAIL'), skipped: n('SKIP'),
      failures: tidy(list.filter((r) => r.status === 'FAIL').map((r) => ({ name: `${r.id}: ${r.name}`, message: r.note }))), flaky: [],
    };
  });
  // The same results always get the same id, so recording a file twice adds it once.
  const h = createHash('sha256').update(summary.at + summary.project).digest('hex');
  return {
    id: `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`,
    label, environment: 'production', status: summary.fail ? 'failed' : 'passed', version: summary.version ?? version,
    passed: summary.pass, failed: summary.fail, skipped: summary.skip,
    startedAt: new Date(Date.parse(summary.at) - summary.seconds * 1000).toISOString(), finishedAt: summary.at, suites,
  };
}

const args = process.argv.slice(2);
const added = args[0] === '--acceptance' ? [fromAcceptance(read(args[1]), args[2] || 'Functions acceptance')] : args.map((f) => fromRunner(read(f)));
if (!added.length) { console.error('nothing to record'); process.exit(2); }
const ids = new Set(added.map((r) => r.id));
const runs = [...added, ...read(FILE).filter((r) => !ids.has(r.id))].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, KEEP);
writeFileSync(FILE, `${JSON.stringify(runs, null, 1)}\n`);
console.log(`${added.length} recorded, ${runs.length} kept`);
