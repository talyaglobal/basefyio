// scripts/ops/functions-enable-projects.mjs: the planner, batching, SQL shape and the dry-run default (no database).
//   node --test scripts/ops/functions-enable-projects.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { batchSql, batches, parseArgs, planBackfill } from './functions-enable-projects.mjs';

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const row = (n, o = {}) => ({ id: id(n), status: 'ACTIVE', createdAt: `2026-01-${String(n).padStart(2, '0')}`, switchOn: false, suspended: false, planName: 'pro', features: {}, accountId: 'acct-1', ...o });

test('defaults: dry run, batch 50, free cap 2', () => {
  assert.deepEqual(parseArgs([]), { apply: false, batch: 50, pauseMs: 5000, limit: Infinity, freeCap: 2, psql: null });
  assert.equal(parseArgs(['--apply', '--batch', '9999']).batch, 500);
  assert.throws(() => parseArgs(['--nope']));
});

test('plan matrix, suspension, status and the free cap per account (oldest first)', () => {
  const rows = [
    row(1, { planName: 'free', accountId: 'a' }),
    row(2, { planName: 'free', accountId: 'a' }),
    row(3, { planName: null, accountId: 'a' }), // no subscription = Free: third for account a
    row(4, { planName: 'free', accountId: 'b', switchOn: true }),
    row(5, { planName: 'free', accountId: 'b' }),
    row(6, { planName: 'free', accountId: 'b' }), // b already had one on
    row(7, { planName: 'pro', accountId: 'b' }),
    row(8, { planName: 'legacy' }),
    row(9, { planName: 'starter-2027' }),
    row(10, { planName: 'pro', features: { edge_functions: false } }),
    row(11, { planName: 'custom', features: { edge_functions: true } }),
    row(12, { suspended: true }),
    row(13, { status: 'PAUSED' }),
  ];
  const { enable, skipped } = planBackfill(rows, { freeCap: 2 });
  assert.deepEqual(enable, [id(1), id(2), id(5), id(7), id(8), id(11)]);
  assert.deepEqual(skipped, { notActive: 1, alreadyOn: 1, suspended: 1, planExcluded: 2, freeCap: 2, limit: 0 });
  assert.equal(planBackfill(rows, { freeCap: 2, limit: 2 }).enable.length, 2);
});

test('batches and the SQL: one guarded statement per batch, audit rows, ids validated', () => {
  assert.deepEqual(batches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  const sql = batchSql([id(1), id(2)]);
  assert.match(sql, /jsonb_set/);
  assert.match(sql, /edge_functions_suspended/);
  assert.match(sql, /'functions\.switch_on'/);
  assert.throws(() => batchSql(["x'; DROP TABLE projects; --"]));
});

test('without --apply nothing is written', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fn-enable-'));
  const log = path.join(dir, 'sql.log');
  const fake = path.join(dir, 'fakepsql');
  const line = JSON.stringify(row(1));
  writeFileSync(fake, `#!/usr/bin/env bash\ncat >> "${log}"\necho '${line}'\n`);
  chmodSync(fake, 0o755);
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, 'functions-enable-projects.mjs'), '--psql', fake], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DRY RUN/);
  assert.match(r.stdout, /Nothing was written/);
  assert.ok(existsSync(log));
  assert.doesNotMatch(readFileSync(log, 'utf8'), /UPDATE/);
});
