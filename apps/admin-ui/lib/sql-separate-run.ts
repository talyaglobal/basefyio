import type { SqlResult } from './types';

type Statement = NonNullable<SqlResult['statements']>[number];

/** How one statement of a "Run statements separately" result ended. */
export function statementOutcome(st: Statement): 'ok' | 'failed' | 'skipped' {
  if (st.ok) return 'ok';
  return st.skipped ? 'skipped' : 'failed';
}

/** Counts of a separate run; `skipped` is derived when an older server does not send it. */
export function separateRunCounts(r: Pick<SqlResult, 'statements' | 'succeeded' | 'failed' | 'skipped'>) {
  const statements = r.statements ?? [];
  const skipped = r.skipped ?? statements.filter((st) => st.skipped).length;
  return { total: statements.length, succeeded: r.succeeded ?? 0, failed: r.failed ?? 0, skipped };
}

/** "2 succeeded · 1 failed · 3 skipped"; the skipped part only when something was skipped. */
export function separateRunSummary(r: Pick<SqlResult, 'statements' | 'succeeded' | 'failed' | 'skipped'>): string {
  const c = separateRunCounts(r);
  return `${c.succeeded} succeeded · ${c.failed} failed${c.skipped ? ` · ${c.skipped} skipped` : ''}`;
}

/** The toast after a separate run, or null when every statement ran. */
export function separateRunToast(r: Pick<SqlResult, 'statements' | 'succeeded' | 'failed' | 'skipped'>): string | null {
  const c = separateRunCounts(r);
  if (!c.failed && !c.skipped) return null;
  const parts = [
    c.failed ? `${c.failed} of ${c.total} statements failed` : '',
    c.skipped
      ? `${c.skipped} ${c.skipped === 1 ? 'statement was' : 'statements were'} skipped (the SQL editor does not run GRANT, REVOKE and similar statements)`
      : '',
  ].filter(Boolean);
  return `${parts.join('; ')}; the others ran.`;
}

/** The skipped statements, and each distinct reason once (a bundle repeats the same GRANT hint). */
export function skippedStatements(r: Pick<SqlResult, 'statements'>): { items: Statement[]; reasons: string[] } {
  const items = (r.statements ?? []).filter((st) => statementOutcome(st) === 'skipped');
  const reasons = [...new Set(items.map((st) => st.error ?? '').filter(Boolean))];
  return { items, reasons };
}
