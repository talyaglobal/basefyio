import {
  forbiddenOperationHint,
  migrationErrorHint,
  viewSecurityNotice,
  viewsWithoutSecurityInvoker,
} from './sql-migration-hints';
import { findForbiddenSqlPattern } from './sql-guard';

/** #295: a next step for what a migration from another Postgres host runs into. */
describe('forbiddenOperationHint', () => {
  it.each([
    ['CREATE EXTENSION IF NOT EXISTS pgcrypto', /Database → Extensions/],
    ['GRANT SELECT ON notes TO anon', /direct database connection/],
    ['REVOKE ALL ON notes FROM anon', /direct database connection/],
    ['ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon', /Data access/],
    ['SET ROLE service_role', /SET LOCAL ROLE service_role/],
  ])('names a way forward for %s, which the guard still refuses for the owner', (sql, hint) => {
    const pattern = findForbiddenSqlPattern(sql, 'owner');
    expect(pattern).not.toBeNull();
    expect(forbiddenOperationHint(pattern!)).toMatch(hint);
  });

  it('adds nothing for operations that have no alternative', () => {
    expect(forbiddenOperationHint('DROP DATABASE')).toBeNull();
    expect(forbiddenOperationHint('pg_read_file')).toBeNull();
  });

  it('the suggested SET LOCAL ROLE stays allowed for the owner and refused on a public key', () => {
    const seed = 'SET LOCAL ROLE service_role; INSERT INTO notes(body) VALUES ($1)';
    expect(findForbiddenSqlPattern(seed, 'owner')).toBeNull();
    expect(findForbiddenSqlPattern(seed, 'anon')).not.toBeNull();
    expect(findForbiddenSqlPattern(seed, 'authenticated')).not.toBeNull();
  });
});

describe('migrationErrorHint', () => {
  it('explains uuid = text from a policy or filter on auth.uid()', () => {
    expect(migrationErrorHint({ code: '42883', message: 'operator does not exist: uuid = text' })).toMatch(/Switch to uuid/);
    expect(migrationErrorHint({ code: '42883', message: 'operator does not exist: text = uuid' })).toMatch(/Switch to uuid/);
    // #295: a project created since December 2026 has a uuid helper, so the hint must not claim text.
    expect(migrationErrorHint({ code: '42883', message: 'operator does not exist: uuid = text' })).not.toMatch(/returns text in this project/);
    expect(migrationErrorHint({ code: '42883', message: 'operator does not exist: uuid = text' })).toMatch(/owner_id = auth\.uid\(\)::text/);
  });

  it('explains DEFAULT auth.uid() on a uuid column', () => {
    const err = { code: '42804', message: 'column "owner" is of type uuid but default expression is of type text' };
    expect(migrationErrorHint(err)).toMatch(/\(auth\.uid\(\)\)::uuid/);
  });

  it('explains a foreign key to auth.users', () => {
    expect(migrationErrorHint({ code: '42P01', message: 'relation "auth.users" does not exist' })).toMatch(/REFERENCES auth\.users/);
  });

  it('leaves every other error alone', () => {
    expect(migrationErrorHint({ code: '42883', message: 'operator does not exist: integer = text' })).toBeNull();
    expect(migrationErrorHint({ code: '42P01', message: 'relation "public.users" does not exist' })).toBeNull();
    expect(migrationErrorHint({})).toBeNull();
  });
});

describe('viewsWithoutSecurityInvoker (#296)', () => {
  it('names views created without security_invoker', () => {
    expect(viewsWithoutSecurityInvoker('create view public.open_todos as select id from public.todos where not done')).toEqual([
      'public.open_todos',
    ]);
    expect(viewsWithoutSecurityInvoker('CREATE OR REPLACE VIEW "My View" AS SELECT 1')).toEqual(['"My View"']);
    expect(viewsWithoutSecurityInvoker('create view v with (check_option = local) as select 1')).toEqual(['v']);
    expect(viewsWithoutSecurityInvoker('create view v with (security_invoker = false) as select 1')).toEqual(['v']);
  });

  it('leaves alone views with security_invoker, temporary and materialized views and other statements', () => {
    expect(viewsWithoutSecurityInvoker('create view v with (security_invoker = true) as select 1')).toEqual([]);
    expect(viewsWithoutSecurityInvoker('create view v with (security_invoker) as select 1')).toEqual([]);
    expect(viewsWithoutSecurityInvoker('create temp view v as select 1')).toEqual([]);
    expect(viewsWithoutSecurityInvoker('create materialized view m as select 1')).toEqual([]);
    expect(viewsWithoutSecurityInvoker("select 'create view x as select 1'; -- create view y as select 1")).toEqual([]);
  });

  it('finds every view of a script', () => {
    expect(
      viewsWithoutSecurityInvoker('create table t (id int); create view a as select * from t; create view b with (security_invoker=on) as select 1; create view s.c as select 2;'),
    ).toEqual(['a', 's.c']);
  });

  it('the notice carries the one-line fix', () => {
    expect(viewSecurityNotice('public.open_todos')).toMatchObject({
      severity: 'WARNING',
      hint: expect.stringContaining('ALTER VIEW public.open_todos SET (security_invoker = true);'),
    });
  });
});
