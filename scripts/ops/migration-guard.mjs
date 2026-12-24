#!/usr/bin/env node
/**
 * Blue/green migration guard: refuses a release whose new Prisma migrations
 * would break the version that is still running beside it.
 *
 *   node scripts/ops/migration-guard.mjs <live-ref> <target-ref> [--allow-destructive] [--repo <dir>]
 *   node scripts/ops/migration-guard.mjs --file <migration.sql>       (check one file)
 *
 * During a blue/green release the old API keeps serving for the whole rollback
 * window while the new API has already applied its migrations at boot
 * (scripts/migrate.mjs). Every migration must therefore be backward compatible
 * (expand now, contract in a later release, docs/ops/blue-green-deploys.md).
 *
 * Exit codes: 0 = safe (warnings may be printed), 1 = destructive statement or
 * an edited/removed migration found (no override), 2 = usage or git error.
 * With --allow-destructive the findings are printed and the exit code is 0:
 * an explicit, logged owner decision, never a default.
 *
 * The checker is deliberately simple and conservative: it reads SQL text, not
 * a parsed plan. A false positive costs one look and an override; a false
 * negative costs customer data. Pure functions are exported for the unit tests.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = 'apps/platform-api/prisma/migrations';

/** Remove comments and the contents of string literals so text inside them never matches a rule. */
export function stripSql(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const n = sql[i + 1];
    if (c === '-' && n === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && n === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
      continue;
    }
    if (c === "'") {
      // '' inside a literal is an escaped quote
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") { i += 2; continue; }
        if (sql[i] === "'") { i++; break; }
        i++;
      }
      out += "''";
      continue;
    }
    if (c === '$') {
      // dollar-quoted body ($$ ... $$ or $tag$ ... $tag$): kept out of the rules, flagged separately
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length);
        i = end === -1 ? sql.length : end + m[0].length;
        out += ' $body$ ';
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

/** Split into statements on top-level semicolons; whitespace collapsed. */
export function splitStatements(sql) {
  return stripSql(sql)
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** Split "ADD COLUMN a INT, DROP COLUMN b" into its clauses (commas outside parentheses). */
export function splitClauses(body) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

const BLOCK = 'block';
const WARN = 'warn';

/**
 * Rules for one statement. Each returns { severity, rule, why } or null.
 * `block` = the old version, still serving, breaks or data is lost.
 * `warn`  = usually fine, worth a look (old code may hit a new constraint).
 */
function statementFindings(stmt, newTables = new Set()) {
  const s = stmt;
  const out = [];
  const add = (severity, rule, why) => out.push({ severity, rule, why, statement: s.slice(0, 200) });

  if (/^DROP\s+(TABLE|VIEW|MATERIALIZED\s+VIEW|SCHEMA|TYPE|SEQUENCE|EXTENSION)\b/i.test(s)) {
    add(BLOCK, 'drop-object', 'removes an object the running (old) version still reads or writes');
  } else if (/^DROP\s+INDEX\b/i.test(s)) {
    add(WARN, 'drop-index', 'old code keeps working but queries that used the index slow down');
  } else if (/^DROP\s+(FUNCTION|TRIGGER|POLICY|RULE)\b/i.test(s)) {
    add(WARN, 'drop-routine', 'check that the old version does not call or rely on it');
  }
  if (/^TRUNCATE\b/i.test(s)) add(BLOCK, 'truncate', 'deletes every row of a table');
  if (/^DELETE\s+FROM\b/i.test(s)) add(BLOCK, 'delete-rows', 'a data migration that removes rows cannot be rolled back by switching colors');
  if (/^UPDATE\b/i.test(s)) add(WARN, 'update-rows', 'backfill: make sure the old version still understands the values it writes');
  if (/^ALTER\s+TYPE\b.*\bRENAME\b/i.test(s)) add(BLOCK, 'rename', 'renames an enum value or type the old version still uses');
  if (/^ALTER\s+TABLE\b.*\bRENAME\s+CONSTRAINT\b/i.test(s)) {
    add(WARN, 'rename-constraint', 'renaming a constraint does not affect queries; check error-message parsing');
  } else if (/^ALTER\s+(TABLE|VIEW|MATERIALIZED\s+VIEW|SEQUENCE|SCHEMA)\b.*\bRENAME\b/i.test(s)) {
    add(BLOCK, 'rename', 'a rename is a drop for the old version: add the new name, copy, remove the old one in a later release');
  }
  const indexOn = /^CREATE\s+UNIQUE\s+INDEX\b.*?\bON\s+(?:ONLY\s+)?(\S+?)\s*\(/i.exec(s);
  if (indexOn && !newTables.has(normName(indexOn[1]))) add(WARN, 'unique-index', 'old code may insert duplicates and now get an error');
  if (/\$body\$/.test(s)) add(WARN, 'procedural-body', 'a function or DO block was not inspected; read it');

  const alter = /^ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?(\S+)\s+(.*)$/i.exec(s);
  if (alter && !/\bRENAME\b/i.test(alter[2])) {
    for (const clause of splitClauses(alter[2])) {
      if (/^DROP\s+(COLUMN\s+)?(?!CONSTRAINT\b)/i.test(clause) && !/^DROP\s+CONSTRAINT\b/i.test(clause)) {
        add(BLOCK, 'drop-column', `${clause.slice(0, 80)}: the old version still selects or writes this column`);
      } else if (/^DROP\s+CONSTRAINT\b/i.test(clause)) {
        add(WARN, 'drop-constraint', `${clause.slice(0, 80)}: harmless for old code, check data integrity`);
      }
      if (/^ALTER\s+(COLUMN\s+)?\S+\s+(SET\s+DATA\s+)?TYPE\b/i.test(clause)) {
        add(BLOCK, 'change-type', `${clause.slice(0, 80)}: type changes rewrite or narrow data the old version writes`);
      }
      if (/^ALTER\s+(COLUMN\s+)?\S+\s+SET\s+NOT\s+NULL\b/i.test(clause)) {
        add(BLOCK, 'set-not-null', `${clause.slice(0, 80)}: the old version may still write NULL here`);
      }
      if (/^ALTER\s+(COLUMN\s+)?\S+\s+DROP\s+DEFAULT\b/i.test(clause)) {
        add(BLOCK, 'drop-default', `${clause.slice(0, 80)}: the old version may rely on the default when it inserts`);
      }
      if (/^ADD\s+(COLUMN\s+)?(?!CONSTRAINT\b)/i.test(clause) && !/^ADD\s+(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK)\b/i.test(clause)) {
        if (/\bNOT\s+NULL\b/i.test(clause) && !/\bDEFAULT\b/i.test(clause) && !/\bGENERATED\b/i.test(clause)) {
          add(BLOCK, 'add-not-null-without-default', `${clause.slice(0, 80)}: the old version inserts rows without this column`);
        }
      }
      if (/^ADD\s+(CONSTRAINT\s+\S+\s+)?(UNIQUE|CHECK|FOREIGN\s+KEY|PRIMARY\s+KEY)\b/i.test(clause) && !newTables.has(normName(alter[1]))) {
        add(WARN, 'add-constraint', `${clause.slice(0, 80)}: old code may write rows the new constraint refuses`);
      }
    }
  }
  return out;
}

const normName = (n) => n.replace(/"/g, '').toLowerCase();

/**
 * All findings for one migration file's SQL. Constraints and unique indexes on a
 * table created in the same file are not warned about: no old code writes there.
 */
export function checkMigrationSql(sql) {
  const stmts = splitStatements(sql);
  const newTables = new Set(
    stmts.map((s) => /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(\S+?)\s*\(/i.exec(s)?.[1]).filter(Boolean).map(normName),
  );
  return stmts.flatMap((s) => statementFindings(s, newTables));
}

/**
 * Findings for the migration changes between two refs, given the
 * `git diff --name-status` lines and a reader for added files.
 * Any change to an existing migration (M, D, R, C) is a block: a migration that
 * has run cannot be edited, and an edit never reaches the database anyway.
 */
export function checkMigrationChanges(nameStatusLines, readFile) {
  const files = [];
  for (const line of nameStatusLines) {
    if (!line.trim()) continue;
    const [status, ...paths] = line.split('\t');
    const path = paths[paths.length - 1];
    if (!path.endsWith('.sql')) continue;
    if (status === 'A') {
      files.push({ path, findings: checkMigrationSql(readFile(path)) });
    } else {
      files.push({
        path,
        findings: [{ severity: BLOCK, rule: 'edited-migration', why: `status ${status}: an applied migration was changed or removed`, statement: '' }],
      });
    }
  }
  const blocked = files.some((f) => f.findings.some((x) => x.severity === BLOCK));
  return { files, blocked };
}

export function formatReport({ files, blocked }) {
  if (!files.length) return 'migration-guard: no migration changes';
  const lines = [];
  for (const f of files) {
    lines.push(`${f.path}${f.findings.length ? '' : ': additive, ok'}`);
    for (const x of f.findings) lines.push(`  ${x.severity.toUpperCase()} ${x.rule}: ${x.why}${x.statement ? `\n      ${x.statement}` : ''}`);
  }
  lines.push(blocked ? 'migration-guard: DESTRUCTIVE changes found (see docs/ops/blue-green-deploys.md, expand/contract)' : 'migration-guard: backward compatible');
  return lines.join('\n');
}

function main(argv) {
  const allow = argv.includes('--allow-destructive');
  const repoIdx = argv.indexOf('--repo');
  const repo = repoIdx >= 0 ? argv[repoIdx + 1] : process.cwd();
  const fileIdx = argv.indexOf('--file');
  let result;
  if (fileIdx >= 0) {
    const path = argv[fileIdx + 1];
    result = { files: [{ path, findings: checkMigrationSql(readFileSync(path, 'utf8')) }] };
    result.blocked = result.files[0].findings.some((x) => x.severity === BLOCK);
  } else {
    const refs = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--repo');
    if (refs.length !== 2) {
      console.error('usage: migration-guard.mjs <live-ref> <target-ref> [--allow-destructive] [--repo <dir>] | --file <sql>');
      return 2;
    }
    const [from, to] = refs;
    let diff;
    try {
      diff = execFileSync('git', ['-C', repo, 'diff', '--name-status', `${from}`, `${to}`, '--', MIGRATIONS_DIR], { encoding: 'utf8' });
    } catch (e) {
      console.error(`migration-guard: git diff ${from} ${to} failed: ${e.message.split('\n')[0]}`);
      return 2;
    }
    result = checkMigrationChanges(diff.split('\n'), (p) =>
      execFileSync('git', ['-C', repo, 'show', `${to}:${p}`], { encoding: 'utf8' }),
    );
  }
  console.log(formatReport(result));
  if (result.blocked && allow) {
    console.log('migration-guard: --allow-destructive given: proceeding (record the owner decision in the release notes)');
    return 0;
  }
  return result.blocked ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}
