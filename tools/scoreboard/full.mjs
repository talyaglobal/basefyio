#!/usr/bin/env node
/**
 * The 139-check scoreboard, measured. rubric.json holds the check list, weights
 * and the Supabase verdicts (rated from their docs); basefyio's verdict comes
 * from a probe in probes.mjs (111 checks) or extra.mjs (the rest). A check no
 * probe can answer carries the hand verdict stored in rubric.json and is
 * reported as "carried", never as measured. `hosted` entries are verdicts fixed
 * by the live cluster manifests (ts_cluster), where the live platform differs from
 * what the repository ships.
 *
 *   node tools/scoreboard/full.mjs            table + largest open gaps
 *   node tools/scoreboard/full.mjs --json     machine-readable
 *   node tools/scoreboard/full.mjs --gaps     every unmet check by points
 *   node tools/scoreboard/full.mjs --check [N]  exit 1 when the total is below N, or below the stored floor (CI)
 *   node tools/scoreboard/full.mjs --ratchet    raise the stored floor to today's score (never lowers it)
 */
import { readFileSync, writeFileSync } from 'fs';
import { CATEGORIES } from './probes.mjs';
import { EXTRA } from './extra.mjs';

const argv = process.argv.slice(2);
const rubric = JSON.parse(readFileSync(new URL('./rubric.json', import.meta.url), 'utf8'));
const probes = new Map();
for (const c of CATEGORIES) for (const k of c.checks) probes.set(k.name, k);
const hosted = rubric.hosted ?? {};

function measure(c) {
  if (hosted[c.name]) return { score: hosted[c.name].ours, source: hosted[c.name].kind ?? 'hosted', evidence: hosted[c.name].reason };
  const run = probes.get(c.name)?.verdict ?? EXTRA[c.name];
  if (run) {
    try {
      const v = run();
      if (v) return { score: v.score, source: 'measured', evidence: v.evidence };
    } catch (e) {
      return { score: 0, source: 'measured', evidence: `probe failed: ${e.message}` };
    }
  }
  return { score: c.ours, source: 'carried', evidence: 'hand verdict from the workbook, no probe' };
}

const byCat = new Map();
for (const c of rubric.checks) {
  const m = measure(c);
  const list = byCat.get(c.category) ?? [];
  list.push({ ...c, ...m });
  byCat.set(c.category, list);
}

const rows = [];
for (const [category, weight] of Object.entries(rubric.categories)) {
  const cs = byCat.get(category) ?? [];
  const tw = cs.reduce((s, c) => s + c.weight, 0) || 1;
  const ours = (cs.reduce((s, c) => s + c.weight * c.score, 0) / tw) * 100;
  const rival = (cs.reduce((s, c) => s + c.weight * c.rival, 0) / tw) * 100;
  rows.push({ category, weight, ours, rival, checks: cs, tw });
}
const total = rows.reduce((s, r) => s + (r.ours * r.weight) / 100, 0);
const rivalTotal = rows.reduce((s, r) => s + (r.rival * r.weight) / 100, 0);
const all = rows.flatMap((r) => r.checks.map((c) => ({ ...c, points: (r.weight * c.weight) / r.tw })));
const open = all.map((c) => ({ ...c, open: c.points * (1 - c.score) })).filter((c) => c.open > 0.005).sort((a, b) => b.open - a.open);
const count = (s) => all.filter((c) => c.source === s).length;

if (argv.includes('--json')) {
  console.log(JSON.stringify({ total, rivalTotal, measured: count('measured'), carried: count('carried'), hosted: count('hosted'), categories: rows.map(({ checks, ...r }) => r), open: open.map(({ category, name, points, score, open, source }) => ({ category, name, points, score, open, source })) }, null, 2));
} else {
  console.log(`\n  basefyio vs rival — ${rubric.checks.length} checks, measured from the tree\n  ${'─'.repeat(78)}`);
  for (const r of [...rows].sort((a, b) => (b.rival - b.ours) * b.weight - (a.rival - a.ours) * a.weight)) {
    console.log(`  ${r.category.padEnd(34)} w${String(r.weight).padStart(3)}  ours ${r.ours.toFixed(0).padStart(3)}  rival ${r.rival.toFixed(0).padStart(3)}  gap ${(((r.rival - r.ours) * r.weight) / 100).toFixed(2).padStart(6)}`);
  }
  console.log(`  ${'─'.repeat(78)}\n  TOTAL  basefyio ${total.toFixed(1)}   rival ${rivalTotal.toFixed(1)}   gap ${(rivalTotal - total).toFixed(1)}`);
  console.log(`  verdicts: ${count('measured')} measured, ${count('hosted')} from the live cluster, ${count('tightened')} tightened by hand, ${count('carried')} carried by hand\n`);
  const top = argv.includes('--gaps') ? open : open.slice(0, 12);
  console.log(`  ${argv.includes('--gaps') ? 'Every' : 'Largest'} open check${top.length === 1 ? '' : 's'} (points to gain):`);
  for (const c of top) console.log(`   ${c.open.toFixed(2).padStart(5)}  ${c.name}  [${c.source}, ${Math.round(c.score * 100)}%]`);
  console.log('');
}
const ci = argv.indexOf('--check');
if (ci >= 0) {
  const given = Number(argv[ci + 1]);
  const floor = Number.isFinite(given) ? given : rubric.floor ?? 0;
  if (total < floor) {
    console.error(`score ${total.toFixed(1)} is below the floor ${floor}: a capability was removed or a probe stopped matching`);
    process.exit(1);
  }
}
if (argv.includes('--ratchet')) {
  const next = Math.floor(total * 10) / 10;
  if (next > (rubric.floor ?? 0)) {
    writeFileSync(new URL('./rubric.json', import.meta.url), JSON.stringify({ ...rubric, floor: next }, null, 1) + '\n');
    console.log(`  floor raised to ${next}`);
  }
}
