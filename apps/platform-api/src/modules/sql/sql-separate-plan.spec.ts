import { findForbiddenSqlPattern } from './sql-guard';
import { planSeparateRun } from './sql-separate-plan';

const skipped = (sql: string) => planSeparateRun(sql).entries.map((e) => e.skipped);

describe('planSeparateRun (#24)', () => {
  it('skips nothing and refuses nothing in a script the guard accepts', () => {
    const sql = 'create table a(id int);\ninsert into a values (1);\nselect * from a;';
    expect(findForbiddenSqlPattern(sql, 'owner')).toBeNull();
    expect(planSeparateRun(sql)).toMatchObject({ refuseScript: null });
    expect(skipped(sql)).toEqual([null, null, null]);
  });

  it('skips exactly the statements the guard refuses on their own', () => {
    expect(skipped('create table a(id int); grant select on a to anon; select 1;')).toEqual([null, 'GRANT', null]);
    expect(skipped('revoke all on a from public; select 1;')).toEqual(['REVOKE', null]);
  });

  it('a GRANT hidden in a DO block or a function body skips the whole statement', () => {
    const doBlock = "do $$ begin execute 'grant select on a to anon'; end $$;\nselect 1;";
    expect(skipped(doBlock)[0]).not.toBeNull();
    expect(skipped(doBlock)[1]).toBeNull();
    const fn = 'create function f() returns void language plpgsql as $$ begin grant select on a to anon; end $$;\nselect 1;';
    expect(skipped(fn)[0]).toBe('GRANT');
    expect(planSeparateRun(fn).refuseScript).toBeNull();
  });

  it('refuses the script for SET ROLE and SET SESSION AUTHORIZATION in any spelling', () => {
    expect(planSeparateRun('select 1; set role postgres; select 2;').refuseScript).toBe('SET ROLE');
    expect(planSeparateRun("select set_config('role', 'postgres', false); select 2;").refuseScript).toBe('SET ROLE');
    expect(planSeparateRun('set session authorization postgres; select 2;').refuseScript).toBe('SET SESSION AUTHORIZATION');
  });

  it('what is left to run always passes the guard as one script', () => {
    const sql = "grant all on a to anon; select 1; copy a to program 'x'; create table b(id int);";
    const plan = planSeparateRun(sql);
    expect(plan.refuseScript).toBeNull();
    const rest = plan.entries.filter((e) => !e.skipped).map((e) => e.statement.text).join(';\n');
    expect(findForbiddenSqlPattern(rest, 'owner')).toBeNull();
  });
});
