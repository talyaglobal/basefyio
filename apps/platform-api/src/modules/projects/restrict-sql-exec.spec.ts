import { restrictSqlExecFunctionsSql, SQL_EXEC_FUNCTIONS, TABLEFUNC_SQL_EXEC_FUNCTIONS } from './restrict-sql-exec';

describe('restrictSqlExecFunctionsSql', () => {
  it('names every function that runs its argument as SQL', () => {
    const sql = restrictSqlExecFunctionsSql('kb_user_x');
    for (const fn of ['ts_stat', 'ts_rewrite', 'query_to_xml', 'cursor_to_xml', 'database_to_xml']) {
      expect(sql).toContain(`'${fn}'`);
    }
    expect(SQL_EXEC_FUNCTIONS.length).toBe(16);
  });
  it('names tablefunc crosstab and connectby, matched by extension membership in any schema', () => {
    const sql = restrictSqlExecFunctionsSql('kb_user_x');
    for (const fn of ['crosstab', 'crosstab2', 'crosstab3', 'crosstab4', 'connectby']) {
      expect(sql).toContain(`'${fn}'`);
    }
    expect(TABLEFUNC_SQL_EXEC_FUNCTIONS).toHaveLength(5);
    expect(sql).toContain("e.extname = 'tablefunc'");
    expect(sql).toContain("d.deptype = 'e'");
    // The built-in list stays limited to pg_catalog, so a user function named query_to_xml is untouched.
    expect(sql).toMatch(/n\.nspname = 'pg_catalog' AND p\.proname IN \('ts_stat'/);
  });
  it('revokes from PUBLIC and keeps the owner able to call them', () => {
    const sql = restrictSqlExecFunctionsSql('kb_user_x');
    expect(sql).toContain('FROM PUBLIC');
    expect(sql).toContain('TO "kb_user_x"');
  });
  it('keeps only identifier characters of the owner name', () => {
    const sql = restrictSqlExecFunctionsSql('a"; SELECT pg_sleep(1);--');
    expect(sql).toContain('TO "apg_sleep1"');
    expect(sql).not.toContain('--');
  });
});
