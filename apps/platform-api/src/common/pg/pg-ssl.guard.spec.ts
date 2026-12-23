/**
 * Guard: every node-postgres Pool/Client the API builds takes its `ssl` from common/pg/pg-ssl.ts,
 * so POSTGRES_TLS_MODE reaches it. A new `new Pool(...)` / `new Client(...)` without the helper
 * fails here; a connection that must not use it (a foreign host, the pooler's admin console) goes
 * on the list below with its reason.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

const SRC = join(__dirname, '..', '..');

interface Exemption {
  file: string;
  /** Text inside the constructor's argument that identifies the one site. */
  marker: string;
  reason: string;
}

const EXEMPT: Exemption[] = [
  {
    file: 'modules/platform-status/probe-runner.ts',
    marker: 'rejectUnauthorized: false',
    reason: 'probes the customer-facing pooler, always over TLS like a customer',
  },
  {
    file: 'modules/projects/supabase-import.service.ts',
    marker: 'supabase.co',
    reason: "a customer's Supabase database: external host, TLS from the migration dialer (verified, pinned address)",
  },
  {
    file: 'modules/projects/supabase-import.service.ts',
    marker: 'postgres.${ref}',
    reason: "Supabase's pooler for a customer's database: external host, TLS from the migration dialer (verified, pinned address)",
  },
  {
    file: 'modules/source-migration/sources/postgres/postgres-source.ts',
    marker: 'dial.pgPoolConfig',
    reason: "a customer's PostgreSQL server (migration source): external host, TLS from the migration dialer (verified, or trusted only by the user's explicit opt-in; pinned, re-checked address)",
  },
  {
    file: 'modules/source-migration/targets/pg-test-db.testing-spec.ts',
    marker: 'connectionString: adminUrl',
    reason: 'test helper only (left out of the build): the throwaway local PostgreSQL of MIGRATION_PG_TEST_URL',
  },
  {
    file: 'modules/source-migration/targets/pg-test-db.testing-spec.ts',
    marker: 'connectionString: u.toString()',
    reason: 'test helper only (left out of the build): the throwaway local PostgreSQL of MIGRATION_PG_TEST_URL',
  },
  {
    file: 'modules/capacity/capacity-sampler.service.ts',
    marker: "'pgbouncer.host'",
    reason: "PgBouncer's admin console, not PostgreSQL; follows PGBOUNCER_CLIENT_TLS_MODE",
  },
  {
    file: 'modules/pgbouncer/pgbouncer.service.ts',
    marker: "'pgbouncer.host'",
    reason: "PgBouncer's admin console, not PostgreSQL; follows PGBOUNCER_CLIENT_TLS_MODE",
  },
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== '__tests__' && name !== 'node_modules') out.push(...sourceFiles(p));
    } else if (name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.d.ts')) {
      out.push(p);
    }
  }
  return out;
}

/** The text between the constructor's parentheses (string and template contents included). */
function argumentAt(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

interface Site {
  file: string;
  line: number;
  arg: string;
  fileSrc: string;
}

function constructionSites(): Site[] {
  const sites: Site[] = [];
  const re = /new\s+(?:pg\.)?(?:Pool|Client)\s*\(/g;
  for (const path of sourceFiles(SRC)) {
    const fileSrc = readFileSync(path, 'utf8');
    // Only node-postgres: a file that never imports pg cannot build its Pool/Client.
    if (!/from 'pg'|import\('pg'\)|require\('pg'\)/.test(fileSrc)) continue;
    for (let m = re.exec(fileSrc); m; m = re.exec(fileSrc)) {
      const open = m.index + m[0].length - 1;
      sites.push({
        file: relative(SRC, path),
        line: fileSrc.slice(0, m.index).split('\n').length,
        arg: argumentAt(fileSrc, open),
        fileSrc,
      });
    }
  }
  return sites;
}

const usesHelper = (s: Site): boolean =>
  s.arg.includes('platformPgSsl(') ||
  // connection-string sites: { connectionString, ssl } from platformPgConnectionString(...)
  (/\bssl\b/.test(s.arg) && s.fileSrc.includes('platformPgConnectionString(')) ||
  // WAL: the target carries the helper's ssl, with the helper as the fallback
  /platformPgSsl\(this\.target\.host\)|platformPgSsl\(target\.host\)/.test(s.arg);

describe('pg TLS guard', () => {
  const sites = constructionSites();

  it('finds the node-postgres constructions (the scan itself works)', () => {
    expect(sites.length).toBeGreaterThan(50);
  });

  it('every Pool/Client to our own PostgreSQL takes ssl from common/pg/pg-ssl.ts', () => {
    const missing = sites
      .filter((s) => !usesHelper(s))
      .filter((s) => !EXEMPT.some((e) => e.file === s.file && s.arg.includes(e.marker)))
      .map((s) => `${s.file}:${s.line}`);
    // Fix: add `ssl: platformPgSsl(<host>)` to the options (or exempt it above, with the reason).
    expect(missing).toEqual([]);
  });

  it('every exemption still matches a site (no stale entries)', () => {
    const stale = EXEMPT.filter((e) => !sites.some((s) => s.file === e.file && s.arg.includes(e.marker)));
    expect(stale).toEqual([]);
  });

  it('nothing sets PGSSLMODE for the whole process', () => {
    const offenders = sourceFiles(SRC)
      .filter((p) => /process\.env\.PGSSLMODE\s*=|process\.env\[['"]PGSSLMODE['"]\]\s*=/.test(readFileSync(p, 'utf8')))
      .map((p) => relative(SRC, p));
    expect(offenders).toEqual([]);
  });
});
