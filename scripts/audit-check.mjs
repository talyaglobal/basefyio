#!/usr/bin/env node
/**
 * Known vulnerabilities (high and critical) in the production dependencies of one package.
 *
 *   node scripts/audit-check.mjs apps/platform-api
 *
 * Red means: something new, or an exception below that is due for another look. An exception needs a reason why
 * the hole cannot be reached here, and a date; an upgrade is always the better answer.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DECODE = 'reached only through query-string in the minio client, which builds queries and never parses one; the patched release is ESM only and minio loads it with require()';

export const EXCEPTIONS = {
  // GHSA id: { reason, until }
  'GHSA-qr28-fpjm-wq7f': { reason: DECODE, until: '2027-03-31' },
};

/** Advisories of one `npm audit --json` report, split into new ones, expired exceptions and accepted ones. */
export function judge(report, today, exceptions = EXCEPTIONS) {
  if (!report?.vulnerabilities) throw new Error(`npm audit gave no result: ${report?.message ?? report?.error?.summary ?? 'unknown'}`);
  const out = { fresh: [], expired: [], accepted: [] };
  const seen = new Set();
  for (const [name, v] of Object.entries(report.vulnerabilities)) {
    for (const a of v.via) {
      // A plain name points at another entry, where the advisory itself is.
      if (typeof a === 'string' || !['high', 'critical'].includes(a.severity)) continue;
      const id = a.url?.split('/').pop() ?? String(a.source);
      if (seen.has(id)) continue;
      seen.add(id);
      const e = exceptions[id];
      const line = `${a.severity} ${name} ${a.range}: ${a.title} (${id})`;
      if (!e) out.fresh.push(line);
      else if (e.until < today) out.expired.push(`${line}, looked at until ${e.until}`);
      else out.accepted.push(`${line}: ${e.reason}, until ${e.until}`);
    }
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? '.';
  const r = spawnSync('npm', ['audit', '--omit=dev', '--json'], { cwd: dir, encoding: 'utf8', maxBuffer: 64e6 });
  const { fresh, expired, accepted } = judge(JSON.parse(r.stdout || '{}'), new Date().toISOString().slice(0, 10));
  for (const [title, list] of [['NEW', fresh], ['LOOK AGAIN', expired], ['accepted', accepted]]) for (const l of list) console.log(`${title}  ${l}`);
  if (fresh.length + expired.length) process.exit(1);
  console.log(`${dir}: nothing new, ${accepted.length} accepted`);
}
