import { findForbiddenSqlPattern } from './sql-guard';
import { Statement, splitStatements } from './sql-lexer';

/**
 * Which statements of a "Run statements separately" script run and which are skipped (#24).
 *
 * The guard is unchanged: every statement is read by `findForbiddenSqlPattern` with the
 * owner's role, exactly as the single run reads the whole script. Here a refused statement
 * is skipped and reported instead of refusing the script, so a migration bundle with GRANT
 * lines can run in the editor; the skipped statement never reaches the database.
 *
 * Two kinds of refusal still refuse the whole script:
 *  - a statement that changes who the later statements run as (SET ROLE, SET SESSION
 *    AUTHORIZATION): skipping it would run the rest as the owner, with more privilege than
 *    the script was written for;
 *  - anything the guard finds in the statements that would run, read together as one script
 *    (a pattern across statement boundaries), so what runs is exactly what the single run
 *    would have accepted.
 *
 * Owner runs only: the service refuses separate mode for API keys, read-only mode and
 * parameters before it gets here.
 */
export const NEVER_SKIPPED = new Set(['SET ROLE', 'SET SESSION AUTHORIZATION']);

export interface SeparatePlanEntry {
  statement: Statement;
  /** The guard's pattern when this statement is skipped, else null. */
  skipped: string | null;
}

export interface SeparatePlan {
  entries: SeparatePlanEntry[];
  /** Set when the whole script must be refused; the guard pattern to report. */
  refuseScript: string | null;
}

export function planSeparateRun(query: string): SeparatePlan {
  const entries = splitStatements(query)
    .filter((st) => st.text.trim())
    .map((statement) => ({ statement, skipped: findForbiddenSqlPattern(statement.text, 'owner') }));
  const contextChange = entries.find((e) => e.skipped && NEVER_SKIPPED.has(e.skipped));
  if (contextChange) return { entries, refuseScript: contextChange.skipped };
  const runnable = entries.filter((e) => !e.skipped).map((e) => e.statement.text);
  const together = runnable.length ? findForbiddenSqlPattern(runnable.join(';\n'), 'owner') : null;
  return { entries, refuseScript: together };
}
