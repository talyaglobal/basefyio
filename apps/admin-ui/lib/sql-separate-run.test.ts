import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import sqlWorkbench from '../messages/en/sqlWorkbench.json';
import { separateRunSummary, separateRunToast, skippedStatements, statementOutcome } from './sql-separate-run';

const t = createTranslator({ locale: 'en', messages: { sqlWorkbench }, namespace: 'sqlWorkbench.sql.separate' });
const GRANT_REASON = 'Forbidden SQL operation: GRANT. Apply it over the direct database connection.';
const result = {
  statements: [
    { index: 1, statement: 'create table a(id int)', ok: true, rowCount: 0, duration: 1 },
    { index: 2, statement: 'grant select on a to anon', ok: false, skipped: true, rowCount: null, error: GRANT_REASON, line: 2, duration: 0 },
    { index: 3, statement: 'select * from nope', ok: false, rowCount: null, error: 'relation "nope" does not exist', line: 3, duration: 1 },
    { index: 4, statement: 'grant select on b to anon', ok: false, skipped: true, rowCount: null, error: GRANT_REASON, line: 4, duration: 0 },
  ],
  succeeded: 1,
  failed: 1,
  skipped: 2,
};

describe('separate run results (#24)', () => {
  it('tells skipped statements from failed ones', () => {
    expect(result.statements.map(statementOutcome)).toEqual(['ok', 'skipped', 'failed', 'skipped']);
  });

  it('summarises with the skipped count only when something was skipped', () => {
    expect(separateRunSummary(result, t)).toBe('1 succeeded · 1 failed · 2 skipped');
    expect(separateRunSummary({ ...result, statements: result.statements.slice(0, 1), failed: 0, skipped: 0 }, t)).toBe(
      '1 succeeded · 0 failed',
    );
  });

  it('derives the skipped count when the server does not send it', () => {
    expect(separateRunSummary({ ...result, skipped: undefined }, t)).toBe('1 succeeded · 1 failed · 2 skipped');
  });

  it('toasts failures and skips, and nothing when all ran', () => {
    expect(separateRunToast(result, t)).toBe(
      '1 of 4 statements failed; 2 statements were skipped (the SQL editor does not run GRANT, REVOKE and similar statements); the others ran.',
    );
    expect(separateRunToast({ ...result, failed: 0 }, t)).toMatch(/^2 statements were skipped/);
    expect(separateRunToast({ statements: result.statements.slice(0, 1), succeeded: 1, failed: 0, skipped: 0 }, t)).toBeNull();
  });

  it('lists the skipped statements with each reason once', () => {
    const { items, reasons } = skippedStatements(result);
    expect(items.map((st) => st.index)).toEqual([2, 4]);
    expect(reasons).toEqual([GRANT_REASON]);
  });
});
