import { classifyStatement, splitStatements, tokenize } from './sql-lexer';

const kinds = (sql: string) => splitStatements(sql).map((s) => classifyStatement(s.tokens).kind);
const texts = (sql: string) => splitStatements(sql).map((s) => s.text);

describe('tokenize', () => {
  it('keeps words whole and drops comments, nested ones included', () => {
    const t = tokenize('select payload /* a /* b */ c */ -- x\n from t');
    expect(t.filter((x) => x.type === 'word').map((x) => x.upper)).toEqual(['SELECT', 'PAYLOAD', 'FROM', 'T']);
  });

  it('decodes the string forms Postgres accepts', () => {
    const values = (sql: string) => tokenize(sql).filter((x) => x.type === 'string').map((x) => x.value);
    expect(values("select 'it''s'")).toEqual(["it's"]);
    expect(values("select E'a\\nb\\x41\\'c'")).toEqual(["a\nbA'c"]);
    expect(values("select $$ a ' b $$, $q$ $$ $q$")).toEqual([" a ' b ", ' $$ ']);
    expect(values("select U&'d\\0061t\\+000061'")).toEqual(['data']);
  });

  it('tells a positional parameter from a dollar quote', () => {
    const t = tokenize('select $1, $a$x$a$, a$b');
    expect(t.map((x) => x.type)).toEqual(['word', 'param', 'punct', 'string', 'punct', 'word']);
  });
});

describe('splitStatements', () => {
  it('splits on top-level semicolons only', () => {
    expect(texts("select ';'; select 2 -- ; not here\n; select $$;$$")).toEqual([
      "select ';'",
      'select 2',
      'select $$;$$',
    ]);
  });

  it('keeps a BEGIN ATOMIC function body, CASE … END included, in one statement', () => {
    const sql = `CREATE FUNCTION f(x int) RETURNS int LANGUAGE sql
BEGIN ATOMIC
  SELECT CASE WHEN x > 0 THEN 1 ELSE 0 END;
  SELECT 2;
END;
SELECT f(1)`;
    const parts = texts(sql);
    expect(parts).toHaveLength(2);
    expect(parts[1]).toBe('SELECT f(1)');
  });

  it('does not treat a column called begin as a function body', () => {
    expect(texts('create table t (begin int); select 1')).toHaveLength(2);
  });

  it('does not open a function body for begin atomic outside CREATE FUNCTION/PROCEDURE (M1)', () => {
    const sql = 'CREATE DOMAIN atomic AS int; CREATE TABLE x (begin atomic); COMMIT; INSERT INTO t VALUES (1);';
    expect(texts(sql)).toEqual([
      'CREATE DOMAIN atomic AS int',
      'CREATE TABLE x (begin atomic)',
      'COMMIT',
      'INSERT INTO t VALUES (1)',
    ]);
    expect(texts('CREATE TABLE begin (atomic int); COMMIT')).toHaveLength(2);
    expect(texts('CREATE VIEW v AS SELECT 1 AS begin, 2 AS atomic; COMMIT')).toHaveLength(2);
  });

  it('only opens the body after the argument list of a routine, outside parentheses', () => {
    // A begin column of type atomic inside RETURNS TABLE (…) is not the body.
    expect(
      texts('CREATE FUNCTION f() RETURNS TABLE (begin atomic) LANGUAGE sql AS $$ select 1 $$; COMMIT'),
    ).toHaveLength(2);
    expect(texts('CREATE FUNCTION f(begin atomic) RETURNS int LANGUAGE sql RETURN 1; COMMIT')).toHaveLength(2);
    const proc = `CREATE OR REPLACE PROCEDURE p(a int) LANGUAGE sql BEGIN ATOMIC INSERT INTO t VALUES (a); END; SELECT 1`;
    expect(texts(proc)).toHaveLength(2);
    expect(texts(proc)[1]).toBe('SELECT 1');
  });

  it('ignores empty statements and trailing comments', () => {
    expect(texts(';; select 1 ; -- done')).toEqual(['select 1']);
  });
});

describe('classifyStatement', () => {
  it.each([
    ['select 1', 'select'],
    ['VALUES (1), (2)', 'select'],
    ['table t', 'select'],
    ['(select 1) union (select 2)', 'select'],
    ['with a as (select 1) select * from a', 'select'],
    ['with recursive r(n) as (select 1 union all select n + 1 from r where n < 3) select * from r', 'select'],
    ['with u as (update t set a = 1 returning id) select count(*) from u', 'select_with_dml'],
    ['with a as (select 1), d as (delete from t returning *) select * from d', 'select_with_dml'],
    ['with a as (with b as (insert into t default values returning *) select * from b) select * from a', 'select_with_dml'],
    ['with a as (select 1) insert into t select * from a', 'dml'],
    ['insert into t values (1)', 'dml'],
    ['update t set a = 1', 'dml'],
    ['delete from t', 'dml'],
    ['select * into t2 from t', 'other'],
    ['create table t (id int)', 'other'],
    ['explain select 1', 'other'],
    ['show search_path', 'other'],
    // A CTE may be named after an unreserved keyword.
    ['with update as (select 1) select * from update', 'select'],
  ])('%s → %s', (sql, kind) => {
    expect(kinds(sql)).toEqual([kind]);
  });

  it('finds a LIMIT on the primary query but not inside a CTE', () => {
    const info = (sql: string) => classifyStatement(splitStatements(sql)[0].tokens);
    expect(info('with u as (update t set a = 1 returning id) select * from u limit 5').hasTopLevelLimit).toBe(true);
    expect(info('with u as (select * from t limit 5) select * from u').hasTopLevelLimit).toBe(false);
  });
});

describe('line comments end where Postgres ends them (LF or CR)', () => {
  const words = (sql: string) => tokenize(sql).filter((x) => x.type === 'word').map((x) => x.upper);

  it.each([
    ['LF', 'values (1) -- c\nselect 2'],
    ['CRLF', 'values (1) -- c\r\nselect 2'],
    ['lone CR', 'values (1) -- c\rselect 2'],
    ['CR at the very start', '-- c\rselect 2'],
  ])('a %s ends the comment', (_label, sql) => {
    expect(words(sql)).toContain('SELECT');
    expect(words(sql)).not.toContain('C');
  });

  it('a lone CR exposes a second statement to the splitter', () => {
    expect(texts('values (1) -- x\r; select set_config(1)')).toHaveLength(2);
    expect(kinds('values (1) --\r;set role service_role')).toEqual([kinds('values (1)')[0], kinds('set role service_role')[0]]);
  });

  it('keeps a comment that runs to the end of the text', () => {
    expect(words('select 1 -- trailing')).toEqual(['SELECT']);
  });

  it('does not treat -- or a CR inside a string, dollar quote or block comment as a comment', () => {
    const values = (sql: string) => tokenize(sql).filter((x) => x.type === 'string').map((x) => x.value);
    expect(values("select '-- not\r a comment'")).toEqual(['-- not\r a comment']);
    expect(values('select $$ -- x\r y $$')).toEqual([' -- x\r y ']);
    expect(words('select /* -- \r still block */ 1 from t')).toEqual(['SELECT', 'FROM', 'T']);
  });
});
