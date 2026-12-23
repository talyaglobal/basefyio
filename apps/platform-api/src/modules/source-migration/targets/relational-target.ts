import type { Pool, PoolClient } from 'pg';
import {
  isAlreadyPresentError,
  makeIdempotent,
  runStatementGroup,
  sanitizeSchemaDump,
} from '../../projects/supabase-schema-dump.util';
import type { ImportProgress } from '../progress';
import { foreignKeyName, statementHead } from '../../projects/migration-table-selection.util';

/**
 * The relational target's shared steps, lifted out of the Supabase import unchanged (stage 0): apply a schema
 * dump statement by statement, put the foreign keys and triggers back after the data, advance sequences, and
 * reconcile what each table holds against what the source reported.
 */

export interface TargetLogger {
  log(message: string): void;
  warn(message: string): void;
}

type Queryable = Pick<PoolClient, 'query' | 'release'>;
type Connectable = { connect(): Promise<Queryable> } | Pool;

/** Report note of a table whose rows an earlier, interrupted run of the same job had brought. */
export const COPIED_BEFORE_INTERRUPTION = 'Copied before the migration was interrupted';

/**
 * Rows of a table that an earlier run of this job has already copied, or null when it has to be copied now.
 *
 * The queue runs a job again when its worker disappears. Each table arrives with a single COPY, so a table that
 * holds rows holds all of them: copying it again would double the rows of a table without a key and report one
 * with a key as failed.
 */
export async function rowsOfEarlierRun(
  job: { attemptsStarted?: number },
  target: Pick<PoolClient, 'query'>,
  table: string,
): Promise<number | null> {
  if (!((job.attemptsStarted ?? 0) > 1)) return null;
  const { rows } = await target.query(`SELECT count(*)::bigint AS n FROM public."${table.replace(/"/g, '""')}"`);
  const n = Number(rows[0].n);
  return n > 0 ? n : null;
}

/**
 * Settle the per-table report against what the destination holds.
 *
 * The copy loop recorded what the source reported and what it believed it
 * wrote; this adds what is actually there, names every table that differs,
 * and every table that has no key — the two facts a person needs before
 * trusting a migration or planning a sync. An estimated source count is
 * shown but never called a mismatch.
 */
export function reconcileTables(
  progress: ImportProgress,
  destinationCounts: Map<string, number>,
  keyedTables: Set<string> | null,
): void {
  const entries = (progress.tables ??= []);
  const byName = new Map(entries.map((e) => [e.table, e]));

  for (const [table, n] of destinationCounts) {
    let entry = byName.get(table);
    if (!entry) {
      entry = {
        table,
        sourceRows: null,
        importedRows: 0,
        destinationRows: null,
        rowCountMismatch: false,
        sourceCountMethod: 'unavailable',
        primaryKey: 'unknown',
      };
      entries.push(entry);
      byName.set(table, entry);
    }
    entry.destinationRows = n;
    if (entry.primaryKey === 'unknown' && keyedTables) {
      entry.primaryKey = keyedTables.has(table) ? 'present' : 'missing';
    }
    entry.rowCountMismatch =
      entry.sourceRows != null &&
      entry.sourceCountMethod !== 'rest-planned' &&
      entry.sourceRows !== n;
  }

  const mismatched = entries.filter((e) => e.rowCountMismatch);
  for (const e of mismatched.slice(0, 10)) {
    const diff = (e.sourceRows ?? 0) - (e.destinationRows ?? 0);
    progress.warnings.push(
      `Reconciliation: "${e.table}" has ${e.sourceRows} row(s) at the source and ${e.destinationRows} here ` +
        `(${Math.abs(diff)} ${diff > 0 ? 'missing' : 'extra'}).`,
    );
  }
  if (mismatched.length > 10) {
    progress.warnings.push(
      `Reconciliation: ${mismatched.length - 10} more table(s) differ from the source.`,
    );
  }

  const keyless = entries.filter((e) => e.primaryKey === 'missing');
  if (keyless.length) {
    progress.warnings.push(
      `${keyless.length} table(s) have no primary key, so a later sync cannot match their rows: ` +
        `${keyless.slice(0, 10).map((e) => e.table).join(', ')}${keyless.length > 10 ? ', …' : ''}. ` +
        `Use "Add missing primary keys" to repair.`,
    );
  }
}

/** A character that may continue an identifier (PostgreSQL also takes any non-ASCII character). */
const isIdentChar = (c: string | undefined) => !!c && (/[A-Za-z0-9_$]/.test(c) || c.charCodeAt(0) >= 0x80);
/** The tag of a dollar quote (`$$`, `$fn$`) starting at `sql[i]`, or null. */
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;

/**
 * Split a dump into statements, reading it as the server's lexer does: a ";" ends a statement only outside string
 * literals ('…' with '' doubled, E'…' with backslash escapes too), quoted identifiers ("…"), dollar quotes ($tag$…$tag$,
 * any tag, one inside another passed over whole), line comments (--) and nested block comments, and, as psql reads it,
 * only outside parentheses (a multi-action rule, `DO INSTEAD ( INSERT …; UPDATE …; );`, is one statement). So a value
 * from the source can never become a statement of its own, and each statement is sent to the server alone. Comments
 * and blank space between statements are dropped. (standard_conforming_strings is on, as pg_dump writes it.)
 *
 * A stray ")" does not take the depth below zero. A statement whose "(" never closes would swallow the rest of the
 * dump; instead it ends at its first ";", and from there on parentheses stop counting (the split as it was before
 * they counted). The fallback reads the rest once, so the split stays linear.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  const unbalancedAt = scanStatements(sql, 0, true, statements);
  if (unbalancedAt !== null) scanStatements(sql, unbalancedAt, false, statements);
  return statements;
}

/** Appends the statements of `sql` from `from` to `out`; with `countParens`, stops where an unclosed "(" begins. */
function scanStatements(sql: string, from: number, countParens: boolean, out: string[]): number | null {
  const statements = out;
  const n = sql.length;
  let start = -1; // first character of the statement being read
  let parens = 0;
  let i = from;
  const push = (end: number) => {
    if (start >= 0) {
      const statement = sql.slice(start, end).trim();
      if (statement) statements.push(statement);
    }
    start = -1;
  };

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      const eol = sql.indexOf('\n', i);
      i = eol === -1 ? n : eol + 1;
      continue;
    }
    if (c === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }
    if (c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f' || c === '\v') {
      i++;
      continue;
    }
    if (start < 0) start = i;
    if (c === ';' && parens === 0) {
      push(i + 1);
      i++;
      continue;
    }
    if (countParens && c === '(') parens++;
    else if (countParens && c === ')' && parens > 0) parens--;
    if (c === "'") {
      // E'…' (not the end of a longer identifier) also takes backslash escapes.
      const escapes = i > 0 && (sql[i - 1] === 'E' || sql[i - 1] === 'e') && !isIdentChar(sql[i - 2]);
      i++;
      while (i < n) {
        if (escapes && sql[i] === '\\') {
          i += 2;
        } else if (sql[i] === "'") {
          if (sql[i + 1] === "'") i += 2;
          else break;
        } else {
          i++;
        }
      }
      i++;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < n) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') i += 2;
          else break;
        } else {
          i++;
        }
      }
      i++;
      continue;
    }
    if (c === '$' && !isIdentChar(sql[i - 1])) {
      DOLLAR_TAG.lastIndex = i;
      const tag = DOLLAR_TAG.exec(sql)?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? n : end + tag.length;
        continue;
      }
    }
    i++;
  }
  if (parens > 0 && start >= 0) return start;
  push(n);
  return null;
}

const DEFERRED_HEADS = [
  /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\b/i,
  /^\s*COMMENT\s+ON\s+CONSTRAINT\b/i,
];

/**
 * A statement that must wait for the data: a foreign key or a trigger, and a
 * constraint comment, which may name a foreign key that is only restored then.
 * (The dumps run with --no-comments today; this keeps a comment from failing
 * if one ever arrives.) Only the statement's start is read, with anchored,
 * adjacent-token patterns, so the cost does not grow with the statement.
 */
export function isDeferredStatement(raw: string): boolean {
  if (foreignKeyName(raw) !== null) return true;
  const head = statementHead(raw);
  return DEFERRED_HEADS.some((re) => re.test(head));
}

export interface ApplySchemaOptions {
  logger: TargetLogger;
  /** Run once on the connection before the first statement (stubs the dump expects to land on). */
  prepare?: (client: Queryable) => Promise<void>;
  /** Statements left out on purpose, with the one warning that explains them. */
  leaveOut?: { test: (raw: string) => boolean; warning: (count: number) => string };
  /** Narrows the split, cleaned statements before any runs (e.g. to a chosen set of tables). */
  filter?: (statements: string[]) => string[];
  /** Called with each statement the destination refused (not the ones already in place). */
  onFailure?: (raw: string) => void;
}

export interface ApplySchemaResult {
  applied: number;
  failed: number;
  skipped: number;
  deferred: string[];
  failures: string[];
}

/**
 * Apply a dumped schema to the destination, one statement at a time.
 *
 * Statement by statement rather than as one script because a dump from a
 * managed provider always carries a few things this cluster cannot accept —
 * an extension it does not have, a role that exists only there. Failing the
 * whole schema over one of those would lose the other several thousand
 * objects, so each failure is counted and reported and the rest goes in.
 */
export async function applySchemaDump(
  pool: Connectable,
  sql: string,
  progress: ImportProgress,
  opts: ApplySchemaOptions,
): Promise<ApplySchemaResult> {
  const client = await pool.connect();
  let applied = 0;
  let failed = 0;
  let skipped = 0;
  let leftOut = 0;
  const failures: string[] = [];
  const deferred: string[] = [];

  try {
    if (opts.prepare) await opts.prepare(client);

    // Cleaned here as well as where the dump is read: the statements that follow
    // must never carry a psql meta-command or a setting this server rejects.
    const statements = splitSqlStatements(sanitizeSchemaDump(sql));
    for (const raw of opts.filter ? opts.filter(statements) : statements) {
      if (opts.leaveOut?.test(raw)) {
        leftOut++;
        continue;
      }
      // Foreign keys and triggers cannot be in place while the rows load:
      // tables are filled in listing order, which no key ordering respects,
      // and the source's triggers would fire a second time on data they
      // already produced. Both go on after the data does.
      if (isDeferredStatement(raw)) {
        deferred.push(raw);
        continue;
      }

      // Applied so that a second import over the same project leaves every
      // object as the source defines it, instead of failing on each one that
      // already exists.
      // One object's statements run as a unit: a policy or trigger that is dropped
      // to be created again keeps its old definition if the new one is refused.
      try {
        await runStatementGroup(client as any, makeIdempotent(raw));
        applied++;
      } catch (err: any) {
        if (isAlreadyPresentError(err)) {
          skipped++;
          continue;
        }
        failed++;
        opts.onFailure?.(raw);
        if (failures.length < 8) {
          // The statement as the source wrote it, not as it was rewritten to be re-runnable.
          failures.push(`${raw.slice(0, 70).replace(/\s+/g, ' ')}… — ${err.message}`);
        }
      }
    }
  } finally {
    client.release();
  }

  if (leftOut > 0 && opts.leaveOut) {
    progress.warnings.push(opts.leaveOut.warning(leftOut));
  }

  opts.logger.log(
    `Source schema applied: ${applied} statements, ${skipped} already in place, ${failed} rejected, ${deferred.length} held back until the data is in`,
  );
  if (failed > 0) {
    progress.warnings.push(
      `${failed} schema statement(s) could not be applied. First few: ${failures.join(' | ')}`,
    );
  }
  return { applied, failed, skipped, deferred, failures };
}

/**
 * Put back what the load could not run with: the foreign keys and triggers.
 *
 * A key that the copied rows genuinely violate will refuse to attach. That is
 * worth reporting rather than forcing, since it means the two databases
 * disagree about the data.
 */
export async function applyDeferredSchema(
  pool: Connectable,
  statements: string[],
  progress: ImportProgress,
  logger: TargetLogger,
  onFailure?: (raw: string) => void,
): Promise<void> {
  if (statements.length === 0) return;

  const client = await pool.connect();
  let applied = 0;
  const failures: string[] = [];

  let present = 0;
  try {
    for (const raw of statements) {
      try {
        await runStatementGroup(client as any, makeIdempotent(raw));
        applied++;
      } catch (err: any) {
        if (isAlreadyPresentError(err)) {
          present++;
          applied++;
          continue;
        }
        onFailure?.(raw);
        if (failures.length < 8) {
          failures.push(`${raw.slice(0, 70).replace(/\s+/g, ' ')}… — ${err.message}`);
        }
      }
    }
  } finally {
    client.release();
  }

  const failed = statements.length - applied;
  if (present > 0) logger.log(`Deferred schema: ${present} object(s) were already in place`);
  logger.log(`Deferred schema: ${applied} of ${statements.length} applied`);
  if (failed > 0) {
    progress.warnings.push(
      `${failed} foreign key(s)/trigger(s) could not be restored. First few: ${failures.join(' | ')}`,
    );
  }
}

/**
 * Leave the database ready to be written to.
 *
 * A sequence restored from a dump carries the source's starting point, not
 * its current position, so the first insert would collide with an existing
 * row. Materialized views arrive defined but empty. Neither is data loss, but
 * both look like one the first time the application runs.
 */
export async function finalizeSchema(
  pool: Connectable,
  progress: ImportProgress,
  logger: TargetLogger,
): Promise<void> {
  const client = await pool.connect();
  try {
    const { rows: seqs } = await client.query<{
      seq: string;
      tbl: string;
      col: string;
    }>(`
      select quote_ident(ns.nspname) || '.' || quote_ident(s.relname) as seq,
             quote_ident(tns.nspname) || '.' || quote_ident(t.relname) as tbl,
             quote_ident(a.attname) as col
        from pg_class s
        join pg_namespace ns on ns.oid = s.relnamespace
        join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass
        join pg_class t on t.oid = d.refobjid
        join pg_namespace tns on tns.oid = t.relnamespace
        join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
       where s.relkind = 'S' and ns.nspname = 'public'
    `);

    for (const { seq, tbl, col } of seqs) {
      // The sequence name is a value here (setval takes regclass text), so it is bound, never spliced into a
      // string literal: a quoted identifier may itself hold a quote (SEC-53). Table and column stay identifiers,
      // already quoted by quote_ident.
      await client
        .query(`select setval($1::regclass, coalesce((select max(${col}) from ${tbl}), 0) + 1, false)`, [seq])
        .catch(() => undefined);
    }

    const { rows: mviews } = await client.query<{ name: string }>(`
      select quote_ident(n.nspname) || '.' || quote_ident(c.relname) as name
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind = 'm' and n.nspname = 'public'
    `);

    let refreshed = 0;
    for (const { name } of mviews) {
      try {
        await client.query(`refresh materialized view ${name}`);
        refreshed++;
      } catch (err: any) {
        progress.warnings.push(`Could not populate materialized view ${name}: ${err.message}`);
      }
    }

    await client.query('analyze').catch(() => undefined);

    logger.log(
      `Schema finalised: ${seqs.length} sequence(s) advanced, ${refreshed}/${mviews.length} materialized view(s) populated`,
    );
  } finally {
    client.release();
  }
}
