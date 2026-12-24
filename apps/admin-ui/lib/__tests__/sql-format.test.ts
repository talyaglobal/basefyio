import { describe, expect, it } from 'vitest';
import { formatSql, significantTokens, tokenizeSql } from '../sql-format';

// The SQL editor's Format button (#41). Formatting may only move whitespace and
// change the case of unquoted keywords; everything that carries meaning must
// come out exactly as it went in.
const SAMPLES = [
  "select id, email, count(*) as n from users u left join orders o on o.user_id = u.id where u.created_at > now() - interval '7 days' and o.total between 1 and 10 or u.id = -1 group by id, email order by n desc limit 10;",
  "insert into users (email, name) values ('a@b.c', 'it''s'), ('x', E'line\\nbreak \\' quote') returning id;",
  'update t set a = 1, b = b + 1 where id = $1;',
  'select * from (select id from t where x in (select y from z)) s;',
  "create table posts (id bigint generated always as identity primary key, title varchar(200) not null, body text default '', created_at timestamptz default now());",
  '-- top comment\nselect 1 -- trailing\n, 2;',
  'create or replace function f(a int) returns int language plpgsql as $$ begin\n  return a+1;   \nend $$;',
  "with x as (select 1 as a) select a::text, data->>'k', arr[1] from x union all select 2, null, null",
  "select \"Mixed Case\".\"Col\" from \"Mixed Case\" where note = 'select from where   \n  trailing  ' /* block /* nested */ still */",
  "do $body$ begin raise notice 'x'; end $body$; select B'101', X'ff', 1.5e-3, -2",
  'select a from t where b = -(c + 1) and d <> -e',
  "select string_agg(name, ',' order by name) over (partition by g order by id) from t",
];

describe('formatSql', () => {
  it.each(SAMPLES)('changes nothing but layout and keyword case: %s', (sql) => {
    expect(significantTokens(formatSql(sql))).toEqual(significantTokens(sql));
  });

  it.each(SAMPLES)('is stable when run twice: %s', (sql) => {
    const once = formatSql(sql);
    expect(formatSql(once)).toBe(once);
  });

  it('keeps every literal, quoted identifier, comment and dollar body byte for byte', () => {
    for (const sql of SAMPLES) {
      const keep = (s: string) =>
        tokenizeSql(s)
          .filter((t) => ['string', 'qident', 'block-comment', 'dollar'].includes(t.kind))
          .map((t) => t.text);
      expect(keep(formatSql(sql))).toEqual(keep(sql));
    }
  });

  it('always ends a line comment with a line break, so it cannot swallow code', () => {
    const out = formatSql('select 1 -- note\n, 2 from t');
    const line = out.split('\n').find((l) => l.includes('-- note'))!;
    expect(line.trim().endsWith('-- note')).toBe(true);
    expect(out).toMatch(/FROM t/);
  });

  it('lays out a query by clause', () => {
    expect(
      formatSql('select id, email from users where active and age > 18 order by id limit 5'),
    ).toBe(['SELECT id,', '  email', 'FROM users', 'WHERE active', '  AND age > 18', 'ORDER BY id', 'LIMIT 5'].join('\n'));
  });

  it('indents subqueries and keeps function calls tight', () => {
    expect(formatSql('select count(*) from (select id from t) s')).toBe(
      ['SELECT count(*)', 'FROM (', '  SELECT id', '  FROM t', ') s'].join('\n'),
    );
  });

  it('keeps BETWEEN ... AND on one line', () => {
    expect(formatSql('select 1 from t where a between 1 and 2 and b = 3')).toContain('a BETWEEN 1 AND 2\n  AND b = 3');
  });

  it('puts each column of CREATE TABLE on its own line', () => {
    expect(formatSql('create table t (id int primary key, name text not null)')).toBe(
      ['CREATE TABLE t (', '  id int PRIMARY KEY,', '  name text NOT NULL', ')'].join('\n'),
    );
  });

  it('separates statements with a blank line', () => {
    expect(formatSql('select 1; select 2;')).toBe('SELECT 1;\n\nSELECT 2;');
  });

  it('keeps signs against their value and casts tight', () => {
    expect(formatSql('select x::int from t where y = -1')).toBe('SELECT x::int\nFROM t\nWHERE y = -1');
  });

  it('leaves the words of a column after a dot alone', () => {
    expect(formatSql('select t.select, t.from from t')).toContain('t.select');
  });
});

describe('tokenizeSql', () => {
  it('gives back the input exactly when the tokens are joined', () => {
    for (const sql of SAMPLES) {
      expect(tokenizeSql(sql).map((t) => t.text).join('')).toBe(sql);
    }
  });

  it('reads $1 as a parameter and $tag$...$tag$ as one body', () => {
    const toks = tokenizeSql('select $1, $fn$ a; b $fn$');
    expect(toks.find((t) => t.text === '$1')?.kind).toBe('word');
    expect(toks.find((t) => t.kind === 'dollar')?.text).toBe('$fn$ a; b $fn$');
  });
});

describe('literals the layout must not split or join', () => {
  it('keeps digit groups and based integers in one piece', () => {
    expect(formatSql('select 1_000, 0x1F, 0b1_01, 0o17, 1.5e3')).toBe('SELECT 1_000,\n  0x1F,\n  0b1_01,\n  0o17,\n  1.5e3');
  });

  it('keeps the prefix of a Unicode text or name against its quote', () => {
    expect(formatSql(`select U&'\\0041', u&"d\\0061t"`)).toBe(`SELECT U&'\\0041',\n  u&"d\\0061t"`);
    expect(formatSql('select u & 1')).toBe('SELECT u & 1');
  });

  it('keeps the line break that joins two texts', () => {
    expect(formatSql("select 'a'\n'b'")).toBe("SELECT 'a'\n  'b'");
  });

  it('formats a script of megabytes without holding up the page', () => {
    const rows = Array.from({ length: 60_000 }, (_, i) => `(${i}, 'n', null)`).join(',');
    const started = Date.now();
    formatSql(`insert into t (a, b, c) values ${rows}`);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
