#!/usr/bin/env node
// Acceptance runner. Deploys the scenario functions through the HTTP API, calls them through /functions/v1 and
// prints a red/green table. Credentials only from the environment (see lib/client.mjs and README.md).
//   node run.mjs [--safe] [--only <regex>] [--json <file>] [--md <file>] [--fail-on-red] [--keep]
import { readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Ctx, ROOT, API, IS_PROD, callsMade, sleep } from './lib/client.mjs';
import { Skip } from './lib/t.mjs';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const safe = flag('--safe');
const only = val('--only') ? new RegExp(val('--only')) : null;

const ctx = await new Ctx().init();
console.log(`target ${API}${IS_PROD ? ' (production)' : ''}; project ${ctx.projectId}; mode ${safe ? 'safe (no heavy/destructive cases)' : 'full'}\n`);

const rows = [];
const files = readdirSync(join(ROOT, 'suites')).filter((f) => f.endsWith('.mjs')).sort();
const started = Date.now();
try {
  for (const f of files) {
    const mod = await import(pathToFileURL(join(ROOT, 'suites', f)).href);
    const tests = mod.tests.filter((t) => (!safe || !t.heavy) && (!only || only.test(t.id) || only.test(t.area)));
    if (!tests.length) continue;
    ctx.register(mod.fns);
    for (const t of tests) {
      const row = { suite: f.replace('.mjs', ''), id: t.id, area: t.area, name: t.name, status: 'PASS', note: '', ms: 0 };
      const t0 = Date.now(); ctx.note = '';
      try {
        if (t.setup) await t.setup(ctx);
        await t.run(ctx);
        row.note = ctx.note || '';
      } catch (e) {
        if (e instanceof Skip) { row.status = 'SKIP'; row.note = e.message; } else { row.status = 'FAIL'; row.note = String(e.message ?? e).slice(0, 300); }
      }
      row.ms = Date.now() - t0; rows.push(row);
      console.log(`${row.status === 'PASS' ? 'green' : row.status === 'SKIP' ? 'skip ' : 'RED  '} ${row.id.padEnd(8)} ${row.name}${row.note ? '  [' + row.note + ']' : ''}`);
    }
  }
} finally {
  if (!flag('--keep')) await ctx.cleanup();
}

const count = (s) => rows.filter((r) => r.status === s).length;
const summary = { target: API, project: ctx.projectId, at: new Date().toISOString(), mode: safe ? 'safe' : 'full', pass: count('PASS'), fail: count('FAIL'), skip: count('SKIP'), total: rows.length, httpCalls: callsMade(), deploys: ctx.deploys, seconds: Math.round((Date.now() - started) / 1000) };
console.log(`\n${summary.pass} green, ${summary.fail} red, ${summary.skip} skipped of ${summary.total}; ${summary.httpCalls} function calls, ${summary.deploys} deploys, ${summary.seconds} s`);

const byArea = {};
for (const r of rows) { const a = (byArea[r.suite] ??= { PASS: 0, FAIL: 0, SKIP: 0 }); a[r.status]++; }
const md = [`# Functions acceptance results`, '', `Target ${summary.target}, project ${summary.project}, ${summary.at}, mode ${summary.mode}.`, '', `**${summary.pass} green, ${summary.fail} red, ${summary.skip} skipped of ${summary.total}**`, '',
  '| Suite | Green | Red | Skipped |', '|---|---|---|---|', ...Object.entries(byArea).map(([k, v]) => `| ${k} | ${v.PASS} | ${v.FAIL} | ${v.SKIP} |`), '',
  '| Id | Area | Test | Result | Note |', '|---|---|---|---|---|', ...rows.map((r) => `| ${r.id} | ${r.area} | ${r.name.replace(/\|/g, '/')} | ${r.status === 'PASS' ? 'green' : r.status === 'SKIP' ? 'skipped' : '**RED**'} | ${r.note.replace(/\|/g, '/').replace(/\n/g, ' ')} |`)].join('\n');
mkdirSync(join(ROOT, 'results'), { recursive: true });
writeFileSync(val('--md') ?? join(ROOT, 'results', 'latest.md'), md + '\n');
if (val('--json')) { mkdirSync(dirname(val('--json')), { recursive: true }); writeFileSync(val('--json'), JSON.stringify({ summary, rows }, null, 2)); }
if (flag('--fail-on-red') && summary.fail) process.exit(1);
