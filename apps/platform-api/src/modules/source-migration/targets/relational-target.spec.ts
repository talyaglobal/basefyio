import { applySchemaDump, finalizeSchema, isDeferredStatement, splitSqlStatements } from './relational-target';
import { filterSchemaObjects } from '../../projects/migration-table-selection.util';

/**
 * SEC-53: the sequence name comes from the source's catalogue. quote_ident leaves a single quote inside a
 * quoted identifier, so it must reach setval as a bound value, never inside a string literal.
 */
describe('finalizeSchema', () => {
  it('passes the sequence name to setval as a parameter', async () => {
    const seq = `public."evil'); drop table x; --_seq"`;
    const calls: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        calls.push({ text, values });
        if (text.includes('relkind = \'S\'')) return { rows: [{ seq, tbl: 'public."t"', col: '"id"' }] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const progress: any = { warnings: [] };
    await finalizeSchema({ connect: async () => client as any }, progress, { log: jest.fn(), warn: jest.fn() });

    const setval = calls.find((c) => c.text.includes('setval'))!;
    expect(setval.text).toContain('setval($1::regclass');
    expect(setval.text).not.toContain(seq);
    expect(setval.text).not.toContain("'");
    expect(setval.values).toEqual([seq]);
    expect(client.release).toHaveBeenCalled();
  });
});

describe('constraint comments', () => {
  const fk = 'ALTER TABLE ONLY public.t2\n    ADD CONSTRAINT t2_p_fkey FOREIGN KEY (p) REFERENCES public.profiles(id) NOT VALID;';
  const comment = "COMMENT ON CONSTRAINT t2_p_fkey ON public.t2 IS 'owner';";
  const dump = ['CREATE TABLE public.t2 (id integer, p uuid);', fk, comment].join('\n');
  const logger = { log: jest.fn(), warn: jest.fn() };
  const progress = () => ({
    database: { tables: 0, rows: 0, failedTables: [] },
    auth: { users: 0, skipped: 0 },
    storage: { buckets: 0, objects: 0 },
    warnings: [],
  });

  it('are held back with the foreign keys, after them', async () => {
    expect(isDeferredStatement(comment)).toBe(true);
    const client = { query: jest.fn(async () => ({ rows: [] })), release: jest.fn() };
    const result = await applySchemaDump({ connect: async () => client as any }, dump, progress(), { logger });
    expect(result.deferred).toEqual([fk, comment]);
  });

  it('go with a foreign key left out by choice', async () => {
    const client = { query: jest.fn(async () => ({ rows: [] })), release: jest.fn() };
    const result = await applySchemaDump({ connect: async () => client as any }, dump, progress(), {
      logger,
      filter: (st) => filterSchemaObjects(st, { includeIndexes: true, includeForeignKeys: false }).kept,
    });
    expect(result.deferred).toEqual([]);
  });
});

describe('splitSqlStatements reads SQL as the server does', () => {
  const split = splitSqlStatements;
  const DROP = 'DROP ' + 'TABLE t';

  it('splits a pg_dump schema: header comments, settings, tables, function bodies', () => {
    const dump = [
      '--',
      '-- PostgreSQL database dump; Type: x',
      '--',
      '',
      'SET statement_timeout = 0;',
      "SELECT pg_catalog.set_config('search_path', '', false);",
      '',
      '-- Name: t; Type: TABLE; Schema: public; Owner: -',
      'CREATE TABLE public.t (',
      '    id integer NOT NULL,',
      "    note text DEFAULT 'a;b'::text",
      ');',
      '',
      'CREATE FUNCTION public.f() RETURNS trigger',
      '    LANGUAGE plpgsql',
      '    AS $$',
      'begin',
      "  new.note := 'x;';",
      '  return new;',
      'end $$;',
      '',
    ].join('\n');
    expect(split(dump)).toEqual([
      'SET statement_timeout = 0;',
      "SELECT pg_catalog.set_config('search_path', '', false);",
      "CREATE TABLE public.t (\n    id integer NOT NULL,\n    note text DEFAULT 'a;b'::text\n);",
      "CREATE FUNCTION public.f() RETURNS trigger\n    LANGUAGE plpgsql\n    AS $$\nbegin\n  new.note := 'x;';\n  return new;\nend $$;",
    ]);
  });

  it('a string that holds a semicolon at a line end stays inside its statement', () => {
    const sql = "CREATE TABLE public.t (a text DEFAULT 'x;\nSET statement_timeout = 0;\n');\nSELECT 1;";
    expect(split(sql)).toEqual(["CREATE TABLE public.t (a text DEFAULT 'x;\nSET statement_timeout = 0;\n');", 'SELECT 1;']);
  });

  it("doubled quotes, E'' strings with backslashes, and a standard string ending in a backslash", () => {
    expect(split("SELECT 'it''s; fine';\nSELECT 2;")).toEqual(["SELECT 'it''s; fine';", 'SELECT 2;']);
    expect(split(`SELECT E'x\\'; ${DROP}; --';\nSELECT 2;`)).toEqual([`SELECT E'x\\'; ${DROP}; --';`, 'SELECT 2;']);
    expect(split("SELECT e'a\\\\'; SELECT 2;")).toEqual(["SELECT e'a\\\\';", 'SELECT 2;']);
    expect(split("SELECT 'a\\'; SELECT 2;")).toEqual(["SELECT 'a\\';", 'SELECT 2;']);
    // The E belongs to an identifier here: a standard string.
    expect(split("SELECT note'x\\'; SELECT 2;")).toEqual(["SELECT note'x\\';", 'SELECT 2;']);
  });

  it('quoted identifiers', () => {
    expect(split('CREATE TABLE "we;ird" (id int);\nCREATE TABLE "a""b;\'" (id int);')).toEqual([
      'CREATE TABLE "we;ird" (id int);',
      'CREATE TABLE "a""b;\'" (id int);',
    ]);
  });

  it('line and nested block comments, with quotes and semicolons inside', () => {
    expect(split("-- it's; a comment\nSELECT 1; -- it's\nSELECT 2;")).toEqual(['SELECT 1;', 'SELECT 2;']);
    expect(split("/* a /* b; */ c' */ SELECT 1;\nSELECT /* ; ' */ 2;")).toEqual(['SELECT 1;', "SELECT /* ; ' */ 2;"]);
  });

  it('tagged and nested dollar quotes; $ inside identifiers and parameters is not a quote', () => {
    const fn = 'CREATE FUNCTION f() RETURNS text AS $fn$ SELECT $$a;b$$ || $x$;$x$; $fn$ LANGUAGE sql;';
    expect(split(`${fn}\nSELECT 2;`)).toEqual([fn, 'SELECT 2;']);
    expect(split('SELECT $Ä$;$Ä$; SELECT 2;')).toEqual(['SELECT $Ä$;$Ä$;', 'SELECT 2;']);
    expect(split('SELECT a$b$c FROM t; SELECT 2;')).toEqual(['SELECT a$b$c FROM t;', 'SELECT 2;']);
    expect(split("CREATE FUNCTION g(int) RETURNS int AS 'SELECT $1;' LANGUAGE sql; SELECT $1$;$1$;")).toEqual([
      "CREATE FUNCTION g(int) RETURNS int AS 'SELECT $1;' LANGUAGE sql;",
      'SELECT $1$;',
      '$1$;',
    ]);
  });

  it('two statements on one line are two statements; an unterminated tail is kept whole', () => {
    expect(split('SET a = 1; SET b = 2;')).toEqual(['SET a = 1;', 'SET b = 2;']);
    expect(split("SELECT 1;\nSELECT 'never closed; SELECT 2;")).toEqual(['SELECT 1;', "SELECT 'never closed; SELECT 2;"]);
    expect(split('  \n-- only a comment\n')).toEqual([]);
  });

  it('a multi-action rule, as pg_dump writes it, is one statement', () => {
    const rule = [
      'CREATE RULE r_split AS',
      '    ON INSERT TO public.t DO INSTEAD ( INSERT INTO public.a (id)',
      '  VALUES (new.id);',
      ' UPDATE public.b SET n = (b.n + 1);',
      ');',
    ].join('\n');
    expect(split(`${rule}\n\nCREATE TABLE public.c (id integer);\n`)).toEqual([rule, 'CREATE TABLE public.c (id integer);']);
  });

  it('nested parentheses; parentheses inside strings, comments, dollar quotes and quoted identifiers do not count', () => {
    expect(split('SELECT ((1; 2); (3)); SELECT 2;')).toEqual(['SELECT ((1; 2); (3));', 'SELECT 2;']);
    expect(split("SELECT '(' ; SELECT ')';")).toEqual(["SELECT '(' ;", "SELECT ')';"]);
    expect(split('SELECT 1 /* ( */; -- (\nSELECT 2;')).toEqual(['SELECT 1 /* ( */;', 'SELECT 2;']);
    expect(split('SELECT $$($$; SELECT "a(" FROM t; SELECT E\'\\\'(\';')).toEqual(['SELECT $$($$;', 'SELECT "a(" FROM t;', "SELECT E'\\'(';"]);
    // A stray closing parenthesis does not push the depth below zero.
    expect(split('SELECT 1); SELECT (2; 3); SELECT 4;')).toEqual(['SELECT 1);', 'SELECT (2; 3);', 'SELECT 4;']);
  });

  it('a statement whose parentheses never close does not swallow the rest: from it on, parentheses stop counting', () => {
    const sql = 'CREATE TABLE a (id int);\nCREATE VIEW v AS SELECT (1;\nCREATE TABLE b (id int);\nCREATE TABLE c (id int);\n';
    expect(split(sql)).toEqual(['CREATE TABLE a (id int);', 'CREATE VIEW v AS SELECT (1;', 'CREATE TABLE b (id int);', 'CREATE TABLE c (id int);']);
    // Linear: a long dump of unclosed statements splits at once.
    const many = 'SELECT (1;\n'.repeat(50_000);
    const started = Date.now();
    expect(split(many)).toHaveLength(50_000);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
