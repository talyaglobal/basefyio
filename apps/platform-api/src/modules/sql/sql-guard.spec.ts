import { findForbiddenSqlPattern } from './sql-guard';

describe('findForbiddenSqlPattern', () => {
  it('allows ordinary SELECT / DML for any caller', () => {
    expect(findForbiddenSqlPattern('SELECT * FROM customers WHERE id = 1')).toBeNull();
    expect(findForbiddenSqlPattern('UPDATE orders SET status = 1 WHERE id = 2')).toBeNull();
  });

  // DDL used to pass with no role given. It now depends on who is asking, and
  // the parameter defaults to the narrowest caller, so the editor says so.
  it('allows DDL for the dashboard editor', () => {
    expect(findForbiddenSqlPattern('CREATE TABLE t (id int)', 'owner')).toBeNull();
  });

  it('blocks role / database / user statements', () => {
    expect(findForbiddenSqlPattern('DROP DATABASE prod')).toBe('DROP DATABASE');
    expect(findForbiddenSqlPattern('create role hacker')).toBe('CREATE ROLE');
    expect(findForbiddenSqlPattern('GRANT ALL ON t TO x')).toBe('GRANT');
  });

  it('blocks server-side file / program / FDW access', () => {
    expect(findForbiddenSqlPattern('SELECT pg_read_file(\'/etc/passwd\')')).toBe('pg_read_file');
    expect(findForbiddenSqlPattern('COPY t FROM PROGRAM \'sh\'')).not.toBeNull();
    expect(findForbiddenSqlPattern('SELECT dblink(\'x\',\'y\')')).toBe('DBLINK');
  });

  it('normalizes interspersed comments so a split token is still caught', () => {
    // A real statement obfuscated with an inline comment must still be blocked.
    expect(findForbiddenSqlPattern('DROP/**/DATABASE prod')).toBe('DROP DATABASE');
  });

  it('ignores a forbidden token that lives entirely inside a comment (it never executes)', () => {
    expect(findForbiddenSqlPattern('SELECT 1; /* DROP DATABASE prod */')).toBeNull();
    expect(findForbiddenSqlPattern('SELECT 1 -- DROP ROLE x\n')).toBeNull();
  });

  it('is case-insensitive and whitespace-tolerant', () => {
    expect(findForbiddenSqlPattern('  aLtEr    system SET x=1')).toBe('ALTER SYSTEM');
  });
});

/**
 * Who may change the shape of the database.
 *
 * The denylist above is global, which left DDL out of it on purpose — the SQL
 * editor is how an owner shapes their schema. But the same route is reachable
 * with a project's anon key, which ships inside every browser bundle, and for
 * that caller DDL is not a feature. The policy verbs are the sharpest case: a
 * caller who can run ALTER POLICY, or disable row level security, removes the
 * mechanism that bounds them, and one who can CREATE FUNCTION can write a
 * SECURITY DEFINER function and call it back through rpc to run as the owner.
 */
describe('findForbiddenSqlPattern — owner-only statements', () => {
  const ddl = [
    'CREATE TABLE t (id int)',
    'ALTER TABLE t ADD COLUMN x int',
    'DROP TABLE t',
    'TRUNCATE t',
    'CREATE INDEX i ON t (id)',
  ];
  const policy = [
    'CREATE POLICY p ON t USING (true)',
    'ALTER POLICY p ON t USING (true)',
    'DROP POLICY p ON t',
    'ALTER TABLE t DISABLE ROW LEVEL SECURITY',
  ];
  const escalation = [
    'CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql SECURITY DEFINER',
    'CREATE OR REPLACE FUNCTION f() RETURNS void AS $$ BEGIN END $$ LANGUAGE plpgsql',
    'CREATE TRIGGER tr AFTER INSERT ON t EXECUTE FUNCTION f()',
  ];

  describe.each([
    ['anon', 'anon' as const],
    ['authenticated', 'authenticated' as const],
  ])('a caller running as %s', (_label, role) => {
    it.each([...ddl, ...policy, ...escalation])('is refused: %s', (sql) => {
      expect(findForbiddenSqlPattern(sql, role)).not.toBeNull();
    });

    it('may still read and write rows', () => {
      expect(findForbiddenSqlPattern('SELECT * FROM t WHERE id = 1', role)).toBeNull();
      expect(findForbiddenSqlPattern('INSERT INTO t (id) VALUES (1)', role)).toBeNull();
      expect(findForbiddenSqlPattern('UPDATE t SET id = 2 WHERE id = 1', role)).toBeNull();
      expect(findForbiddenSqlPattern('DELETE FROM t WHERE id = 1', role)).toBeNull();
    });
  });

  describe.each([
    ['the dashboard SQL editor', 'owner' as const],
    ['the project service key', 'service_role' as const],
  ])('%s', (_label, role) => {
    it.each([...ddl, ...policy, ...escalation])('keeps working: %s', (sql) => {
      expect(findForbiddenSqlPattern(sql, role)).toBeNull();
    });

    it('is still refused the statements that reach outside the database', () => {
      expect(findForbiddenSqlPattern('CREATE ROLE evil', role)).toBe('CREATE ROLE');
      expect(findForbiddenSqlPattern("COPY t FROM '/etc/passwd'", role)).toBe('COPY');
      expect(findForbiddenSqlPattern('ALTER SYSTEM SET x = 1', role)).toBe('ALTER SYSTEM');
    });
  });

  /**
   * A caller that forgets to say who it is should get less, not more. The
   * parameter defaults to the narrowest role for that reason.
   */
  it('assumes the narrowest caller when the role is not given', () => {
    // The narrowest caller is a public key, which may only read and write
    // rows, so the refusal comes from that list rather than from the DDL one.
    expect(findForbiddenSqlPattern('DROP TABLE t')).toContain('DROP');
    expect(findForbiddenSqlPattern('DROP TABLE t')).toContain('public key');
  });

  /**
   * Comments are stripped so a keyword split by one still matches — that is
   * the evasion the stripping is there to defeat, rather than a mention of an
   * operation inside a comment, which is harmless and stays allowed.
   */
  it('catches a keyword broken up by a comment', () => {
    // Shown against the dashboard role: a public key never reaches the
    // sequence lists, because it may not open a statement with DROP or ALTER
    // at all.
    expect(findForbiddenSqlPattern('DROP/**/DATABASE x', 'owner')).toBe('DROP DATABASE');
    expect(findForbiddenSqlPattern('ALTER/* x */SYSTEM SET x = 1', 'owner')).toBe('ALTER SYSTEM');
  });

  it('does not refuse a statement that merely mentions one in a comment', () => {
    expect(findForbiddenSqlPattern('SELECT 1 -- we could ALTER POLICY here', 'anon')).toBeNull();
  });
});

/**
 * Words, not substrings.
 *
 * The guard used to look for "LOAD " anywhere in the upper-cased text, so
 * `payload`, `workload` and `'download me'` were refused as "Forbidden SQL
 * operation: LOAD". It now matches whole tokens, and statement keywords that
 * are also ordinary words only where a statement starts.
 */
describe('findForbiddenSqlPattern — no false positives on ordinary words', () => {
  it.each([
    'create table t (payload text)',
    'select 1 as workload from (select 1) s',
    "select 'download me'",
    'SELECT payload, workload, download, upload, reload FROM jobs',
    "INSERT INTO logs (msg) VALUES ('page load took 2s')",
    "UPDATE t SET note = 'copy that' WHERE id = 1",
    "SELECT 'please grant access' AS msg",
    'SELECT copy, load, revoke FROM t',
    'CREATE TABLE t (copy text, load int, "grant" text)',
    'SELECT CASE WHEN busy THEN load ELSE 0 END FROM servers',
    "UPDATE users SET role = 'admin' WHERE id = 1",
    "INSERT INTO users (id, role) VALUES (1, 'x') ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role",
    'SELECT copyright, loader, granted_at, revoked FROM t',
    'SELECT * FROM "copy"',
    'SELECT * FROM t WHERE grantee_id = 1',
    'SELECT my_dblink_count FROM stats',
    "SELECT set_config('request.jwt.claims', '{}', true)",
    'RESET ROLE',
  ])('owner may run: %s', (sql) => {
    expect(findForbiddenSqlPattern(sql, 'owner')).toBeNull();
  });

  it.each([
    'create table t (payload text)',
    "select 'download me'",
    'SELECT payload FROM t',
    "UPDATE users SET role = 'admin' WHERE id = 1",
  ])('an anon caller may run ordinary DML/reads too: %s', (sql) => {
    expect(findForbiddenSqlPattern(sql, sql.startsWith('create') ? 'owner' : 'anon')).toBeNull();
  });
});

describe('findForbiddenSqlPattern — the real operations stay refused', () => {
  it.each([
    ["LOAD 'auto_explain'", 'LOAD'],
    ["select 1; load 'plpgsql'", 'LOAD'],
    ['COPY t TO STDOUT', 'COPY'],
    ["copy (select 1) to '/tmp/x'", 'COPY'],
    ["COPY t FROM PROGRAM 'curl evil'", 'COPY'],
    ['GRANT SELECT ON t TO anon', 'GRANT'],
    ['revoke all on t from public', 'REVOKE'],
    ['ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon', 'ALTER DEFAULT PRIVILEGES'],
    ['SET ROLE postgres', 'SET ROLE'],
    ['SET SESSION ROLE postgres', 'SET ROLE'],
    ['set role = service_role', 'SET ROLE'],
    ['SET "role" TO postgres', 'SET ROLE'],
    ['SET SESSION AUTHORIZATION postgres', 'SET SESSION AUTHORIZATION'],
    ["SET session_authorization = 'postgres'", 'SET SESSION AUTHORIZATION'],
    ["SELECT set_config('role', 'postgres', false)", 'SET ROLE'],
    ["CREATE FUNCTION f() RETURNS int SET role = 'postgres' AS $$ SELECT 1 $$ LANGUAGE sql", 'SET ROLE'],
    ['SELECT "pg_read_file"(\'/etc/passwd\')', 'pg_read_file'],
    ["SELECT pg_catalog.pg_ls_dir('.')", 'pg_ls_dir'],
    ["SELECT dblink_exec('host=x', 'drop table t')", 'DBLINK'],
    ['GRANT pg_read_server_files TO me', 'GRANT'],
    ['CREATE EXTENSION IF NOT EXISTS dblink', 'CREATE EXTENSION'],
    ['create   foreign data wrapper w', 'CREATE FOREIGN'],
  ])('refuses %s', (sql, label) => {
    expect(findForbiddenSqlPattern(sql, 'owner')).toBe(label);
  });

  // A string literal is still read — as SQL of its own — because that is
  // where a function body or an EXECUTE hides a statement.
  it.each([
    ["DO $$ BEGIN EXECUTE 'COPY t TO PROGRAM ''sh'''; END $$", 'COPY'],
    ["CREATE FUNCTION f() RETURNS void AS $$ COPY t FROM '/etc/passwd' $$ LANGUAGE sql", 'COPY'],
    ["CREATE FUNCTION f() RETURNS void AS $body$ BEGIN LOAD 'x'; END $body$ LANGUAGE plpgsql", 'LOAD'],
    ["DO $$ BEGIN IF true THEN copy t to stdout; END IF; END $$", 'COPY'],
    ["DO 'BEGIN EXECUTE ''GRANT ALL ON t TO anon''; END'", 'GRANT'],
    ["DO $$ BEGIN SET ROLE postgres; END $$", 'SET ROLE'],
    ["DO $$ BEGIN PERFORM pg_read_file('/etc/passwd'); END $$", 'pg_read_file'],
    ["DO $ BEGIN EXECUTE E'\\x43OPY t TO PROGRAM ''x'''; END $", 'COPY'],
    ["EXECUTE U&'\\0043OPY t TO STDOUT'", 'COPY'],
    ["EXECUTE U&'!0043OPY t TO STDOUT' UESCAPE '!'", 'COPY'],
    ['SELECT U&"pg\\005fread\\005ffile"(\'/x\')', 'pg_read_file'],
  ])('refuses a smuggled operation: %s', (sql, label) => {
    expect(findForbiddenSqlPattern(sql, 'owner')).toBe(label);
  });

  it('is not fooled by nested block comments', () => {
    expect(findForbiddenSqlPattern('/* a /* nested */ still comment */ DROP DATABASE x')).toBe('DROP DATABASE');
    expect(findForbiddenSqlPattern('SELECT 1 /* outer /* inner */ DROP DATABASE x */')).toBeNull();
  });

  it('does not let a quoted identifier break a keyword sequence apart', () => {
    expect(findForbiddenSqlPattern('DROP "x" DATABASE', 'owner')).toBeNull(); // not valid SQL, and not the sequence
    expect(findForbiddenSqlPattern('DROP\n\tDATABASE x', 'owner')).toBe('DROP DATABASE');
  });
});

describe('findForbiddenSqlPattern — non-owner callers', () => {
  it.each([
    ['SET LOCAL ROLE service_role', 'SET LOCAL ROLE'],
    ["SELECT set_config('role', 'service_role', true)", 'SET LOCAL ROLE'],
    ['CREATE TEMP TABLE x (id int)', 'CREATE TABLE'],
    ['CREATE OR REPLACE VIEW v AS SELECT 1', 'CREATE VIEW'],
    ['CREATE UNIQUE INDEX i ON t (id)', 'CREATE INDEX'],
    ['CREATE OR REPLACE PROCEDURE p() LANGUAGE sql AS $$ SELECT 1 $$', 'CREATE PROCEDURE'],
    ['truncate t', 'TRUNCATE'],
  ])('refuses %s', (sql, label) => {
    for (const role of ['anon', 'authenticated'] as const) {
      const hit = findForbiddenSqlPattern(sql, role);
      expect(hit).not.toBeNull();
      // Either the statement-class rule caught it on the way in, or it slipped
      // past that one (it opens with SELECT) and the DDL list named it.
      expect(hit === label || String(hit).includes('public key')).toBe(true);
    }
  });

  it('lets the owner and the service key test policies with SET LOCAL ROLE', () => {
    expect(findForbiddenSqlPattern('BEGIN; SET LOCAL ROLE anon; SELECT * FROM t; ROLLBACK;', 'owner')).toBeNull();
    expect(findForbiddenSqlPattern("SELECT set_config('role', 'anon', true)", 'service_role')).toBeNull();
  });
});

describe('findForbiddenSqlPattern — the settings that carry the caller identity', () => {
  it.each([
    "SET LOCAL request.jwt.claims = '{\"sub\":\"someone-else\"}'",
    "SET request.jwt.claims = '{\"sub\":\"someone-else\"}'",
    "SET SESSION request.jwt.claims = '{}'",
    "SELECT set_config('request.jwt.claims', '{}', true)",
    "SELECT set_config('request.jwt.claim.sub', 'someone-else', true)",
    "SELECT set_config('REQUEST.JWT.CLAIMS', '{}', false)",
    "with s as materialized (select set_config('request.jwt.claims', '{}', true)) select auth.uid() from s",
    "SET LOCAL request.jwt.claims = '{}'; SELECT * FROM notes",
  ])('refuses %s for a browser-key caller', (sql) => {
    for (const role of ['anon', 'authenticated'] as const) {
      const hit = findForbiddenSqlPattern(sql, role);
      expect(hit).not.toBeNull();
      expect(hit === 'SET request.jwt.*' || String(hit).includes('public key')).toBe(true);
    }
  });

  it('names the namespace rule when the statement does reach it', () => {
    // set_config() opens with SELECT, which a public key may run, so the
    // refusal comes from the identity rule itself rather than the class list.
    expect(findForbiddenSqlPattern("SELECT set_config('request.jwt.claims', '{}', true)", 'anon')).toBe(
      'SET request.jwt.*',
    );
  });

  it('lets the project owner set them, which is how a policy is tried out', () => {
    expect(
      findForbiddenSqlPattern("SET LOCAL request.jwt.claims = '{\"sub\":\"x\"}'", 'owner'),
    ).toBeNull();
    expect(findForbiddenSqlPattern("SELECT set_config('request.jwt.claims', '{}', true)", 'owner')).toBeNull();
  });

  it('does not refuse ordinary SQL that merely reads or mentions them', () => {
    expect(findForbiddenSqlPattern("SELECT current_setting('request.jwt.claims', true)", 'anon')).toBeNull();
    expect(findForbiddenSqlPattern('SELECT auth.uid()', 'anon')).toBeNull();
    expect(findForbiddenSqlPattern("INSERT INTO notes (body) VALUES ('set request.jwt.claims')", 'anon')).toBeNull();
    expect(findForbiddenSqlPattern('UPDATE t SET request = 1 WHERE id = 2', 'anon')).toBeNull();
    expect(findForbiddenSqlPattern('SELECT jwt FROM request', 'anon')).toBeNull();
  });
});

describe('findForbiddenSqlPattern — a public key may only read and write rows', () => {
  const PUBLIC_ROLES = ['anon', 'authenticated'] as const;

  it.each([
    'SELECT * FROM notes',
    'select 1',
    'WITH recent AS (SELECT * FROM notes LIMIT 5) SELECT * FROM recent',
    "INSERT INTO notes (body) VALUES ('hello')",
    "UPDATE notes SET body = 'x' WHERE id = 1",
    'DELETE FROM notes WHERE id = 1',
    'VALUES (1), (2)',
    'TABLE notes',
    'EXPLAIN SELECT * FROM notes',
    '(SELECT 1) UNION (SELECT 2)',
    'SELECT * FROM notes; SELECT * FROM tags;',
    'SELECT * FROM notes;',
  ])('lets a public key run %s', (sql) => {
    for (const role of PUBLIC_ROLES) expect(findForbiddenSqlPattern(sql, role)).toBeNull();
  });

  it.each([
    ['RESET ROLE', 'RESET'],
    ['reset role', 'RESET'],
    ['RESET ALL', 'RESET'],
    ['RESET SESSION AUTHORIZATION', 'RESET'],
    ['DISCARD ALL', 'DISCARD'],
    ['COMMIT', 'COMMIT'],
    ['ROLLBACK', 'ROLLBACK'],
    ['BEGIN', 'BEGIN'],
    ['END', 'END'],
    ['ABORT', 'ABORT'],
    ['SET LOCAL ROLE service_role', 'SET'],
    ['SHOW is_superuser', 'SHOW'],
    ['DO $$ BEGIN PERFORM 1; END $$', 'DO'],
    ['PREPARE p AS SELECT 1', 'PREPARE'],
    ['DEALLOCATE ALL', 'DEALLOCATE'],
    ['LISTEN channel', 'LISTEN'],
    ['CALL some_procedure()', 'CALL'],
    ['SELECT 1; RESET ROLE', 'RESET'],
    ['SELECT 1; COMMIT; SELECT 2', 'COMMIT'],
    ['SELECT 1;RESET ROLE', 'RESET'],
  ])('refuses %s on a public key, naming it', (sql, word) => {
    for (const role of PUBLIC_ROLES) {
      const hit = findForbiddenSqlPattern(sql, role);
      expect(hit).toContain(word);
      expect(hit).toContain('public key');
    }
  });

  it('does not apply the list to the dashboard or the secret key', () => {
    for (const sql of ['RESET ROLE', 'COMMIT', 'DO $$ BEGIN PERFORM 1; END $$', 'SHOW is_superuser']) {
      expect(findForbiddenSqlPattern(sql, 'owner')).toBeNull();
      expect(findForbiddenSqlPattern(sql, 'service_role')).toBeNull();
    }
  });
});

describe('findForbiddenSqlPattern — text that merely sounds like SQL is data', () => {
  const EVERY_ROLE = ['anon', 'authenticated', 'service_role', 'owner'] as const;

  it.each([
    "INSERT INTO i18n (k, v) VALUES ('copy_btn', 'Copy to clipboard')",
    "UPDATE settings SET value = 'copy to clipboard' WHERE key = 'hint'",
    "INSERT INTO audit (action) VALUES ('reset role')",
    "UPDATE t SET note = 'discard all' WHERE id = 1",
    "INSERT INTO docs (body) VALUES ('run TRUNCATE to empty a table')",
    "INSERT INTO docs (body) VALUES ('use GRANT to give access')",
    "INSERT INTO help (text) VALUES ('page load was slow')",
    "SELECT * FROM notes WHERE body = 'drop database is dangerous'",
  ])('stores %s', (sql) => {
    for (const role of EVERY_ROLE) expect(findForbiddenSqlPattern(sql, role)).toBeNull();
  });

  it('still reads a function body as the code it is', () => {
    const body = "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$ COPY t TO PROGRAM 'sh' $$";
    expect(findForbiddenSqlPattern(body, 'owner')).toBe('COPY');
    expect(findForbiddenSqlPattern(body, 'service_role')).toBe('COPY');
  });

  it('still reads a DO block and dynamic SQL as code', () => {
    expect(findForbiddenSqlPattern("DO $$ BEGIN EXECUTE 'DROP DATABASE x'; END $$", 'owner')).toBe('DROP DATABASE');
    expect(findForbiddenSqlPattern("EXECUTE 'CREATE ROLE intruder'", 'owner')).toBe('CREATE ROLE');
  });
});

describe('findForbiddenSqlPattern — escapes are decoded where the string is run', () => {
  it('decodes an escaped keyword in a statement that executes its string', () => {
    expect(findForbiddenSqlPattern("EXECUTE E'\\x44ROP DATABASE x'", 'owner')).toBe('DROP DATABASE');
    expect(findForbiddenSqlPattern("DO $$ BEGIN EXECUTE E'\\x44ROP DATABASE x'; END $$", 'owner')).toBe(
      'DROP DATABASE',
    );
  });

  it('leaves the same text alone when it is only being selected or stored', () => {
    // Nothing runs it, so it is a string. Reading every string as SQL is what
    // refused ordinary rows of documentation.
    expect(findForbiddenSqlPattern("SELECT E'\\x44ROP DATABASE x'", 'owner')).toBeNull();
    expect(findForbiddenSqlPattern("INSERT INTO docs (body) VALUES (E'\\x44ROP DATABASE is final')", 'anon')).toBeNull();
  });

  it('still reads an escaped identifier, which is not a string at all', () => {
    expect(findForbiddenSqlPattern('SELECT U&"pg\\005fread\\005ffile"(\'/x\')', 'owner')).toBe('pg_read_file');
  });
});

/**
 * A customer security report (2026-11-24): keyed SQL runs on the owner's connection
 * after SET LOCAL ROLE, and the owner may switch to service_role. Any way of
 * reaching set_config, or of running a SQL string the guard cannot see, is a
 * role escalation for a public key, so the name alone decides.
 */
describe('public keys cannot reach set_config or run SQL strings ', () => {
  const escalations = [
    "select set_config('ro'||'le','service_role',true)",
    "select set_config(('role'),'service_role',true)",
    "select set_config(chr(114)||'ole','service_role',true)",
    "select set_config(text 'role','service_role',true)",
    "select set_config(format('%s','role'),'service_role',true)",
    "with c(n) as (values ('role')) select set_config(n,'service_role',true) from c",
    "select set_config('request.'||'jwt.claims','{\"sub\":\"someone-else\"}',true)",
    "select pg_catalog.set_config('role','none',true)",
    'select "set_config"(\'role\',\'service_role\',true)',
    'select U&"set\\005fconfig"(\'role\',\'service_role\',true)',
    "select 1; select set_config('ro'||'le','service_role',true); select * from secrets",
    "select query_to_xml('select set_con'||'fig(''role'',''service_role'',true)', true, true, '')",
    "select cursor_to_xml('c', 1, true, true, '')",
    "select * from dblink('dbname=x','select 1') as t(a int)",
  ];
  for (const role of ['anon', 'authenticated'] as const) {
    it.each(escalations)(`refuses for ${role}: %s`, (q) => {
      expect(findForbiddenSqlPattern(q, role)).not.toBeNull();
    });
  }

  it('keeps reading settings and storing text that mentions the name', () => {
    expect(findForbiddenSqlPattern("select current_setting('request.jwt.claims', true)", 'anon')).toBeNull();
    expect(findForbiddenSqlPattern("select id from notes where body = 'call set_config(role)'", 'anon')).toBeNull();
    expect(findForbiddenSqlPattern("insert into notes(body) values ('query_to_xml is a function')", 'authenticated')).toBeNull();
  });

  it('leaves set_config to the service key and the dashboard', () => {
    expect(findForbiddenSqlPattern("select set_config('app.tenant','t1',true)", 'service_role')).toBeNull();
    expect(findForbiddenSqlPattern("select set_config('app.tenant','t1',true)", 'owner')).toBeNull();
  });
});

/**
 * Built-ins that run a query given as text, or that write settings by another
 * name. Each statement below was run against Postgres 16 under SET LOCAL ROLE
 * anon on an owner connection that is a member of service_role: the ts_stat and
 * ts_rewrite ones came back as service_role (every row, RLS bypassed) or as the
 * owner, and the role stayed on the pooled connection after COMMIT.
 */
describe('public keys cannot run SQL through ts_stat / ts_rewrite or write pg_settings', () => {
  const escalations = [
    "select * from ts_stat($q$select to_tsvector(set_config('role','service_role',false))$q$); select * from secret",
    "select * from ts_stat($q$select to_tsvector(set_config('role','none',false))$q$)",
    "select * from ts_stat('select to_tsvector(set_config(''role'',''service_role'',true))')",
    "select * from pg_catalog.ts_stat($q$select to_tsvector(set_con$q$ || $q$fig('role','none',false))$q$)",
    'select * from "ts_stat"($q$select to_tsvector(current_user)$q$, \'a\')',
    "select ts_rewrite('a'::tsquery, $q$select set_config('role','service_role',false)::tsquery, 'a'::tsquery$q$)",
    "select * from ts_stat($q$select to_tsvector(set_config('request.jwt.claims','{\"sub\":\"bob\"}',true))$q$)",
    "update pg_settings set setting = '0' where name = 'statement_timeout'",
    "update pg_catalog.pg_settings set setting = 'evil, public' where name = 'search_path'",
    "explain analyze update pg_settings set setting = '0' where name = 'statement_timeout'",
    'select pg_sleep(29)',
    "select pg_sleep_for('29 seconds')",
    "select lo_from_bytea(0, 'x')",
    'select lo_create(0)',
  ];
  for (const role of ['anon', 'authenticated'] as const) {
    it.each(escalations)(`refuses for ${role}: %s`, (q) => {
      expect(findForbiddenSqlPattern(q, role)).not.toBeNull();
    });
  }

  it('keeps columns that share a name with one of the functions', () => {
    expect(findForbiddenSqlPattern('select ts_stat, lo_get from metrics', 'anon')).toBeNull();
    expect(findForbiddenSqlPattern("insert into notes(body) values ('ts_stat runs a query')", 'authenticated')).toBeNull();
  });

  it('leaves them to the service key and the dashboard', () => {
    for (const role of ['service_role', 'owner'] as const) {
      expect(findForbiddenSqlPattern("select * from ts_stat('select vec from docs')", role)).toBeNull();
      expect(findForbiddenSqlPattern('select name, setting from pg_settings', role)).toBeNull();
    }
  });
});

/**
 * tablefunc's crosstab() and connectby() take a query as text and run it, like
 * ts_stat(): on a project with the extension the anon key became the owner (N1).
 */
describe('public keys cannot run SQL through tablefunc crosstab / connectby', () => {
  const escalations = [
    "SELECT * FROM crosstab($q$SELECT set_config('role','none',false),'a'::text,'b'::text$q$) AS ct(r text, c text); SELECT * FROM secret",
    "select * from CROSSTAB('select 1, 2, 3') as ct(a int, b int)",
    "select * from CrossTab('select 1, 2, 3', 'select 1') as ct(a int, b int)",
    "select * from public.crosstab($q$select 1$q$) as ct(a int)",
    'select * from "public"."crosstab"($q$select 1$q$) as ct(a int)',
    'select * from "crosstab"($q$select 1$q$) as ct(a int)',
    "select * from extensions.crosstab2($q$select 'a','b','c'$q$)",
    "select * from crosstab3($q$select 'a','b','c'$q$)",
    "select * from crosstab4 ($q$select 'a','b','c'$q$)",
    "select * from crosstab /* x */ ($q$select 1$q$) as ct(a int)",
    "select * from connectby('tree', 'id', 'parent_id', '1', 0) as t(id text, parent_id text, level int)",
    "select * from public.CONNECTBY($q$tree$q$, 'id', 'parent_id', '1', 0) as t(id text, p text, l int)",
    "with x as (select 1) select * from \"connectby\"('tree','id','parent_id','1',0) as t(id text, p text, l int)",
    "insert into notes(body) select r from crosstab($q$select 1$q$) as ct(r text)",
  ];
  for (const role of ['anon', 'authenticated'] as const) {
    it.each(escalations)(`refuses for ${role}: %s`, (q) => {
      expect(findForbiddenSqlPattern(q, role)).not.toBeNull();
    });
  }

  it('keeps columns that share a name with one of the functions', () => {
    expect(findForbiddenSqlPattern('select crosstab, connectby from reports', 'anon')).toBeNull();
    expect(findForbiddenSqlPattern("insert into notes(body) values ('crosstab(1)')", 'authenticated')).toBeNull();
  });

  it('leaves them to the service key and the dashboard', () => {
    for (const role of ['service_role', 'owner'] as const) {
      expect(findForbiddenSqlPattern("select * from crosstab('select 1, 2, 3') as ct(a int, b int)", role)).toBeNull();
      expect(findForbiddenSqlPattern("select * from connectby('t','id','p','1',0) as t(id text, p text, l int)", role)).toBeNull();
    }
  });
});

describe('findForbiddenSqlPattern — a CR ends a -- comment, as in Postgres', () => {
  it.each([
    "VALUES (1) --\r;SELECT set_config('request.jwt.claims', '{}', true)",
    'VALUES (1) --\r;SET ROLE service_role',
    'VALUES (1) -- x\r\n;SET ROLE service_role',
    'VALUES (1) -- x\n;SET ROLE service_role',
    "INSERT INTO notes (body) VALUES ('a') --\r;RESET ROLE",
    'TABLE notes --\r;RESET ROLE',
    'EXPLAIN SELECT 1 -- a\r-- b\r;SET ROLE service_role',
  ])('refuses %j for a browser-key caller', (sql) => {
    for (const role of ['anon', 'authenticated'] as const) {
      expect(findForbiddenSqlPattern(sql, role)).not.toBeNull();
    }
  });

  it('still lets a public key run a statement followed by a CR comment', () => {
    expect(findForbiddenSqlPattern('SELECT * FROM notes -- note\r', 'anon')).toBeNull();
    expect(findForbiddenSqlPattern("SELECT '--\r SET ROLE x' FROM notes", 'anon')).toBeNull();
  });
});

/**
 * Feedback #241 / #339: every project database shares one Postgres cluster, so
 * the shared catalogs listed every tenant's database and login role to anyone
 * holding a project's anon key. Public keys may no longer name them; the
 * project's own catalogs stay readable.
 */
describe('public keys cannot read cluster-wide catalogs', () => {
  const disclosures = [
    'select datname from pg_database',
    'select count(*) from pg_database',
    'SELECT DATNAME FROM PG_DATABASE',
    'select datname from pg_catalog.pg_database',
    'select datname from "pg_catalog"."pg_database"',
    'select datname from pg_catalog . pg_database',
    'select datname from pg_catalog./* hidden */pg_database',
    'select datname from pg_catalog.pg_database -- comment\n',
    'select d.datname from pg_database as d',
    'select x from (select datname as x from pg_database) innocent',
    'with t as (select * from pg_database) select * from t',
    'table pg_database',
    'TABLE pg_catalog.pg_database',
    '(select datname from pg_database) union (select 1)',
    'select 1 from notes union all select datname from pg_database',
    'select * from notes where exists (select 1 from pg_database)',
    'explain select * from pg_database',
    'select (pg_database.*)::text from pg_database',
    'select null::pg_database',
    'select datname from U&"pg_d\\0061tabase"',
    "select datname from U&\"!0070g_database\" UESCAPE '!'",
    'select rolname from pg_roles',
    'select usename from pg_user',
    'select groname from pg_group',
    'select * from pg_shadow',
    'select * from pg_authid',
    'select * from pg_auth_members',
    'select * from pg_db_role_setting',
    'select spcname from pg_tablespace',
    'select * from pg_shdescription',
    'select * from pg_shdepend',
    'select * from pg_seclabels',
    'select * from pg_user_mappings',
    'select datname, usename from pg_stat_activity',
    'select * from pg_catalog."pg_stat_activity"',
    'select * from pg_stat_ssl',
    'select * from pg_stat_gssapi',
    'select datname from pg_stat_database',
    'select * from pg_stat_database_conflicts',
    'select * from pg_stat_replication',
    'select * from pg_stat_wal_receiver',
    'select * from pg_replication_slots',
    'select * from pg_prepared_xacts',
    'select * from pg_locks',
    'select datname from pg_stat_progress_vacuum',
    'select * from pg_stat_progress_create_index',
    'select * from pg_stat_statements',
    'select * from pg_hba_file_rules',
    'select * from pg_file_settings',
    'select pg_get_userbyid(g) from generate_series(1, 100000) g',
    'select pg_catalog.pg_get_userbyid(10)',
    'select "pg_get_userbyid"(10)',
    'select g::oid::regrole from generate_series(1, 100000) g',
    'select cast(10 as pg_catalog.regrole)',
    "select to_regrole('postgres')",
    "select pg_identify_object('pg_database'::regclass, g, 0) from generate_series(1, 100000) g",
    "select pg_describe_object('pg_authid'::regclass, 10, 0)",
    "select shobj_description(1, 'pg_database')",
    'select * from pg_stat_get_activity(null)',
    'select pg_stat_get_backend_userid(s) from pg_stat_get_backend_idset() s',
    'select pg_stat_get_backend_dbid(1)',
    "select table_to_xml('pg_catalog.pg_database'::regclass, true, false, '')",
    "select schema_to_xml('pg_catalog', true, false, '')",
    "select database_to_xml(true, false, '')",
    'select * from pg_lock_status()',
    'select * from pg_prepared_xact()',
    'insert into notes(body) select datname from pg_database',
    "update notes set body = (select string_agg(rolname, ',') from pg_roles)",
    'DELETE FROM notes where body in (select datname from pg_database)',
  ];
  for (const role of ['anon', 'authenticated'] as const) {
    it.each(disclosures)(`refuses for ${role}: %s`, (q) => {
      expect(findForbiddenSqlPattern(q, role)).not.toBeNull();
    });
  }

  it('names the catalog in the refusal', () => {
    expect(findForbiddenSqlPattern('select datname from pg_catalog.pg_database', 'anon')).toMatch(/pg_database/);
    expect(findForbiddenSqlPattern('select pg_get_userbyid(10)', 'anon')).toMatch(/pg_get_userbyid\(\)/);
  });

  it("keeps the project's own catalogs and information_schema readable", () => {
    const own = [
      "select table_name from information_schema.tables where table_schema = 'public'",
      "select column_name, data_type from information_schema.columns where table_name = 'todos'",
      "select * from information_schema.table_constraints where table_schema = 'public'",
      "select tablename from pg_catalog.pg_tables where schemaname = 'public'",
      'select viewname from pg_views',
      "select c.relname, a.attname, t.typname from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid join pg_type t on t.oid = a.atttypid where n.nspname = 'public'",
      'select proname from pg_proc',
      'select * from pg_indexes',
      'select * from pg_policies',
      'select * from pg_enum',
      'select * from pg_constraint',
      'select extname from pg_extension',
      'select current_database(), current_user',
      "select 'pg_database'::text as label from notes",
      "insert into notes(body) values ('see pg_database and pg_roles')",
    ];
    for (const role of ['anon', 'authenticated'] as const) {
      for (const q of own) expect(findForbiddenSqlPattern(q, role)).toBeNull();
    }
  });

  it('keeps columns that share a name with one of the functions', () => {
    expect(findForbiddenSqlPattern('select pg_get_userbyid, table_to_xml from audit_rows', 'anon')).toBeNull();
  });

  it('leaves them to the service key and the dashboard', () => {
    const q = [
      'select datname from pg_database',
      'select rolname from pg_roles',
      'select * from pg_stat_activity',
      'select pg_get_userbyid(relowner) from pg_class',
      'select relowner::regrole from pg_class',
      'select * from pg_stat_statements',
    ];
    for (const role of ['service_role', 'owner'] as const) {
      for (const s of q) expect(findForbiddenSqlPattern(s, role)).toBeNull();
    }
  });
});
