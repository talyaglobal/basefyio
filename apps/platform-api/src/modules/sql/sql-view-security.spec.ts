import {
  createViewStatements,
  originalPosition,
  viewInvokerAppliedNotice,
  withSecurityInvoker,
} from './sql-view-security';
import { viewsWithoutSecurityInvoker } from './sql-migration-hints';
import { findForbiddenSqlPattern } from './sql-guard';

/** #576: a view created through the SQL path runs as its reader, so its tables' RLS applies. */
describe('withSecurityInvoker (#576)', () => {
  it.each([
    ['create view qa_owned_v as select * from qa_owned', 'create view qa_owned_v WITH (security_invoker = true) as select * from qa_owned'],
    ['CREATE OR REPLACE VIEW public.v AS SELECT 1', 'CREATE OR REPLACE VIEW public.v WITH (security_invoker = true) AS SELECT 1'],
    ['create view "My View" (a, b) as select 1, 2', 'create view "My View" (a, b) WITH (security_invoker = true) as select 1, 2'],
    ['create recursive view r (n) as select 1', 'create recursive view r (n) WITH (security_invoker = true) as select 1'],
    ['create view v with (check_option = local) as select 1', 'create view v with (security_invoker = true, check_option = local) as select 1'],
    ['create view v with (security_barrier) as select 1 with local check option', 'create view v with (security_invoker = true, security_barrier) as select 1 with local check option'],
  ])('writes the option into %s', (sql, expected) => {
    const r = withSecurityInvoker(sql);
    expect(r.sql).toBe(expected);
    expect(r.views).toHaveLength(1);
  });

  it.each([
    'create view v with (security_invoker = true) as select 1',
    'create view v with (security_invoker) as select 1',
    'create view v with (security_invoker = on) as select 1',
    'create view v with (security_invoker = false) as select 1',
    "create view v with (security_invoker = 'off') as select 1",
    'create view v with (security_invoker = 0) as select 1',
    'create temp view v as select 1',
    'create temporary view v as select 1',
    'create materialized view m as select 1',
    "select 'create view x as select 1'",
    '-- create view y as select 1\nselect 1',
    'create function f() returns void language plpgsql as $$ begin execute \'create view z as select 1\'; end $$',
    'alter view v set (security_invoker = false)',
    'create view broken (a as select 1',
  ])('leaves %s as it is', (sql) => {
    expect(withSecurityInvoker(sql)).toEqual({ sql, views: [], insertions: [] });
  });

  it('an explicit security_invoker = false is kept and still reported as owner-rights', () => {
    for (const sql of [
      'create view v with (security_invoker = false) as select 1',
      "create view v with (security_invoker = 'off') as select 1",
      'create view v with (security_invoker = 0) as select 1',
    ]) {
      expect(createViewStatements(sql)).toEqual([{ name: 'v', invoker: 'off' }]);
      expect(viewsWithoutSecurityInvoker(sql)).toEqual(['v']);
    }
  });

  it('rewrites every view of a script and leaves the other statements byte for byte', () => {
    const sql =
      "create table t (id int, note text default 'as'); create view a as select * from t;\n" +
      'create view b with (security_invoker=on) as select 1; create view s.c as select 2;';
    const r = withSecurityInvoker(sql);
    expect(r.views).toEqual(['a', 's.c']);
    expect(r.sql).toBe(
      "create table t (id int, note text default 'as'); create view a WITH (security_invoker = true) as select * from t;\n" +
        'create view b with (security_invoker=on) as select 1; create view s.c WITH (security_invoker = true) as select 2;',
    );
    // Nothing is left that runs with its owner's rights.
    expect(viewsWithoutSecurityInvoker(r.sql)).toEqual([]);
  });

  it('adds nothing the guard refuses for the callers that may create views', () => {
    const r = withSecurityInvoker('create view v as select 1');
    expect(findForbiddenSqlPattern(r.sql, 'owner')).toBeNull();
    expect(findForbiddenSqlPattern(r.sql, 'service_role')).toBeNull();
  });

  it('maps an error position in the sent script back to the caller\'s text', () => {
    const sql = 'create view a as select 1;\ncreate view b as select nope from t;';
    const r = withSecurityInvoker(sql);
    const callerPos = sql.indexOf('nope') + 1;
    const sentPos = r.sql.indexOf('nope') + 1;
    expect(sentPos).not.toBe(callerPos);
    expect(originalPosition(sentPos, r.insertions)).toBe(callerPos);
    // Before the first insertion nothing moves.
    expect(originalPosition(3, r.insertions)).toBe(3);
    // Inside the added text: where it was added.
    expect(originalPosition(r.sql.indexOf('security_invoker') + 1, r.insertions)).toBe(sql.indexOf(' as select 1') + 2);
  });

  it('the notice says how to opt out', () => {
    expect(viewInvokerAppliedNotice('public.v')).toMatchObject({
      severity: 'NOTICE',
      hint: expect.stringContaining('WITH (security_invoker = false)'),
    });
  });
});
