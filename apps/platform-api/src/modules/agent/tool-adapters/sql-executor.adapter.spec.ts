const queries: unknown[] = [];
const connect = jest.fn();

jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({
    connect,
    end: jest.fn().mockResolvedValue(undefined),
  })),
}));

import { SqlExecutorAdapter, sqlExecutorRejection } from './sql-executor.adapter';

describe('sql_executor accepts one read statement only', () => {
  it.each([
    'SELECT 1; COMMIT; DROP TABLE x',
    'select 1;commit;drop table x',
    'SELECT 1; END; DELETE FROM notes',
    'SELECT 1 /* ; */ ; COMMIT; DROP TABLE x',
    'SELECT 1 --\r; COMMIT; DROP TABLE x',
    "SELECT 'a;b'; DROP TABLE x",
    'SELECT 1; SELECT 2',
    'COMMIT',
    'DROP TABLE x',
    'insert into notes(body) values (1)',
    'WITH d AS (DELETE FROM notes RETURNING *) SELECT * FROM d; COMMIT',
    "DO $$ BEGIN EXECUTE 'DROP TABLE x'; END $$",
    'SET ROLE postgres',
    'SET default_transaction_read_only = off',
    'RESET ROLE',
    'CALL do_something()',
    "SELECT set_config('transaction_read_only', 'off', true)",
    "select SET_CONFIG('role','none',false)",
    "SELECT * FROM ts_stat($q$select to_tsvector(set_config('role','none',false))$q$)",
    "SELECT * FROM crosstab($q$SELECT set_config('role','none',false),'a'::text,'b'::text$q$) AS ct(r text, c text)",
    "SELECT query_to_xml('delete from notes', true, true, '')",
    "SELECT * FROM dblink('host=x', 'select 1') AS t(a int)",
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity',
    "SELECT pg_read_file('/etc/passwd')",
    "SELECT lo_from_bytea(0, 'x')",
    '',
    ';',
  ])('refuses %j', (q) => {
    expect(sqlExecutorRejection(q)).not.toBeNull();
  });

  it.each([
    'SELECT * FROM notes LIMIT 10',
    'select count(*) from public.orders where status = $$open$$',
    'WITH t AS (SELECT 1 AS a) SELECT a FROM t',
    'SELECT 1;',
    'VALUES (1), (2)',
    'TABLE notes',
    'EXPLAIN SELECT * FROM notes',
    "SELECT body FROM notes WHERE body LIKE '%commit; drop%'",
  ])('accepts %j', (q) => {
    expect(sqlExecutorRejection(q)).toBeNull();
  });
});

describe('SqlExecutorAdapter.execute', () => {
  const project = { dbHost: 'db', dbPort: 5432, dbUser: 'kb_user', dbPassword: 'pw', dbName: 'kb_db' };
  const prisma: any = { project: { findFirst: jest.fn().mockResolvedValue(project) } };
  const adapter = new SqlExecutorAdapter(prisma);
  const ctx: any = { runId: 'r1', projectId: 'p1' };

  beforeEach(() => {
    queries.length = 0;
    connect.mockReset();
    prisma.project.findFirst.mockClear();
    connect.mockResolvedValue({
      query: jest.fn(async (q: unknown) => {
        queries.push(q);
        return { rows: typeof q === 'object' ? [{ a: 1 }] : [] };
      }),
      release: jest.fn(),
    });
  });

  it('never opens a connection for a refused query', async () => {
    const res = await adapter.execute({ query: 'SELECT 1; COMMIT; DROP TABLE x' }, ctx);
    expect((res.output as any).error).toMatch(/one SELECT/);
    expect(prisma.project.findFirst).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('runs the query alone, on the extended protocol, in a READ ONLY transaction that is rolled back', async () => {
    const res = await adapter.execute({ query: 'SELECT 1 AS a' }, ctx);
    expect((res.output as any).rows).toEqual([{ a: 1 }]);
    expect(queries).toEqual([
      'BEGIN READ ONLY',
      { text: 'SELECT 1 AS a', queryMode: 'extended' },
      'ROLLBACK',
    ]);
  });
});
