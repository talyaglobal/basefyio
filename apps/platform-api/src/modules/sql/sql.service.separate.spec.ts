import { BadRequestException } from '@nestjs/common';

jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService } from './sql.service';
import { exactValueTypes } from '../../common/pg/exact-values';

/** "Run statements separately" in the SQL editor (#325). */
function harness() {
  const client = {
    query: jest.fn(async (q: any) => {
      const text = typeof q === 'string' ? q : q.text;
      if (/no_such_tbl/.test(text)) {
        throw Object.assign(new Error('relation "no_such_tbl" does not exist'), { code: '42P01' });
      }
      if (/^select/i.test(text)) return { rows: [[1]], fields: [{ name: 'x', dataTypeID: 23 }], rowCount: 1 };
      return { rows: [], fields: [], rowCount: 0 };
    }),
    release: jest.fn(),
    on: jest.fn(),
    removeListener: jest.fn(),
  };
  const prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'p1', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'secret', dbName: 'db',
      }),
    },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
    sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
  };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const svc = new SqlService(prisma as any, {} as any, activity as any, { enqueueJob: jest.fn() } as any, {} as any);
  (svc as any).getPool = () => ({ connect: async () => client });
  return { svc, client, prisma, activity };
}

const texts = (client: { query: jest.Mock }) =>
  client.query.mock.calls.map((c) => (typeof c[0] === 'string' ? c[0] : c[0].text));

describe('SqlService.execute separateStatements (#325)', () => {
  it('runs each statement on its own and keeps going past a failure', async () => {
    const { svc, client, prisma } = harness();
    const res: any = await svc.execute(
      'p1',
      'create table qa_a(id int);\nselect * from no_such_tbl;\nselect 1 as x;',
      'u1',
      { separateStatements: true },
    );
    expect(texts(client)).toEqual([
      'create table qa_a(id int)',
      'select * from no_such_tbl',
      'select 1 as x',
      'ROLLBACK; SET SESSION AUTHORIZATION DEFAULT; RESET ALL; DISCARD TEMP; SELECT pg_advisory_unlock_all()',
    ]);
    expect(res.mode).toBe('separate');
    expect(res.succeeded).toBe(2);
    expect(res.failed).toBe(1);
    expect(res.statements.map((s: any) => s.ok)).toEqual([true, false, true]);
    expect(res.statements[1]).toMatchObject({ index: 2, line: 2, error: expect.stringContaining('does not exist') });
    expect(res.rows).toEqual([{ x: 1 }]);
    expect(prisma.sqlAuditLog.create.mock.calls[0][0].data.error).toBe('1 of 3 statements failed');
  });

  it('reads exact values in both modes, only when asked', async () => {
    const { svc, client } = harness();
    const typed = () => client.query.mock.calls.filter((c) => c[0]?.types === exactValueTypes).length;
    await svc.execute('p1', 'select 1', 'u1', { separateStatements: true });
    await svc.execute('p1', 'select 1', 'u1');
    expect(typed()).toBe(0);
    await svc.execute('p1', 'select 1', 'u1', { separateStatements: true, exactValues: true });
    expect(typed()).toBe(1);
    await svc.execute('p1', 'select 1', 'u1', { exactValues: true });
    expect(typed()).toBeGreaterThan(1);
  });

  it('keeps dollar-quoted bodies in one statement', async () => {
    const { svc, client } = harness();
    await svc.execute(
      'p1',
      "create function f() returns int language plpgsql as $$ begin return 1; end $$;\nselect 1;",
      'u1',
      { separateStatements: true },
    );
    expect(texts(client).slice(0, 2)).toEqual([
      'create function f() returns int language plpgsql as $$ begin return 1; end $$',
      'select 1',
    ]);
  });

  it('is refused with parameters, read-only mode or an API key', async () => {
    const { svc } = harness();
    await expect(svc.execute('p1', 'select $1', 'u1', { separateStatements: true, params: [1] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(svc.execute('p1', 'select 1', 'u1', { separateStatements: true, readOnly: true })).rejects.toThrow(
      /only for the dashboard SQL editor/,
    );
    await expect(
      svc.execute('p1', 'select 1', undefined, { separateStatements: true, rls: { role: 'anon' } as any }),
    ).rejects.toThrow(/only for the dashboard SQL editor/);
  });

  it('refuses the whole script when a refused statement would change who the rest runs as', async () => {
    const { svc, client } = harness();
    await expect(
      svc.execute('p1', "select 1; select set_config('role', 'postgres', false);", 'u1', { separateStatements: true }),
    ).rejects.toThrow(/Forbidden SQL operation: SET ROLE/);
    expect(client.query).not.toHaveBeenCalled();
  });
});

/** #24: a migration bundle with GRANT lines runs in separate mode; the GRANT lines are skipped. */
describe('SqlService.execute separateStatements skips what the SQL guard refuses (#24)', () => {
  const bundle = [
    'create table qa_g(id int);',
    'grant select on qa_g to anon;',
    'alter default privileges in schema public grant select on tables to authenticated;',
    'revoke all on qa_g from public;',
    "copy qa_g from program 'id';",
    'select 1 as x;',
  ].join('\n');

  it('skips each refused statement with the reason and runs the rest', async () => {
    const { svc, client, prisma, activity } = harness();
    const res: any = await svc.execute('p1', bundle, 'u1', { separateStatements: true });
    // Nothing refused reaches the database.
    expect(texts(client)).toEqual([
      'create table qa_g(id int)',
      'select 1 as x',
      'ROLLBACK; SET SESSION AUTHORIZATION DEFAULT; RESET ALL; DISCARD TEMP; SELECT pg_advisory_unlock_all()',
    ]);
    expect(res.succeeded).toBe(2);
    expect(res.failed).toBe(0);
    expect(res.skipped).toBe(4);
    expect(res.statements.map((s: any) => [s.index, s.ok, s.skipped ?? false, s.line])).toEqual([
      [1, true, false, undefined],
      [2, false, true, 2],
      [3, false, true, 3],
      [4, false, true, 4],
      [5, false, true, 5],
      [6, true, false, undefined],
    ]);
    expect(res.statements[1].error).toMatch(/^Forbidden SQL operation: GRANT\. .*direct database connection/);
    expect(res.statements[2].error).toMatch(/^Forbidden SQL operation: (ALTER DEFAULT PRIVILEGES|GRANT)/);
    expect(res.statements[3].error).toMatch(/^Forbidden SQL operation: REVOKE/);
    expect(res.statements[4].error).toMatch(/^Forbidden SQL operation: COPY/);
    expect(res.rows).toEqual([{ x: 1 }]);
    expect(prisma.sqlAuditLog.create.mock.calls[0][0].data.error).toBe('0 of 6 statements failed, 4 skipped by the SQL guard');
    expect(activity.append.mock.calls[0][1].title).toMatch(/2 of 6 statements succeeded, 4 skipped by the SQL guard/);
  });

  it('opens no connection when every statement is refused', async () => {
    const { svc, client } = harness();
    const pool = jest.fn(() => ({ connect: async () => client }));
    (svc as any).getPool = pool;
    const res: any = await svc.execute('p1', 'grant select on t to anon; revoke all on t from public;', 'u1', {
      separateStatements: true,
    });
    expect(pool).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
    expect(res).toMatchObject({ succeeded: 0, failed: 0, skipped: 2 });
  });

  it('never skips SET ROLE or SET SESSION AUTHORIZATION: the rest would run with more privilege, so the script is refused', async () => {
    const { svc, client } = harness();
    const rest = 'update t set x = 1;';
    await expect(svc.execute('p1', `set role anon;\n${rest}`, 'u1', { separateStatements: true })).rejects.toThrow(
      /Forbidden SQL operation: SET ROLE/,
    );
    await expect(
      svc.execute('p1', `set session authorization anon;\n${rest}`, 'u1', { separateStatements: true }),
    ).rejects.toThrow(/Forbidden SQL operation: SET SESSION AUTHORIZATION/);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('the single run still refuses the whole script, and nothing runs', async () => {
    const { svc, client } = harness();
    await expect(svc.execute('p1', bundle, 'u1')).rejects.toThrow(/Forbidden SQL operation: (GRANT|ALTER DEFAULT PRIVILEGES|REVOKE|COPY)/);
    await expect(
      svc.execute('p1', 'create table a(id int); grant select on a to anon;', 'u1', { separateStatements: false }),
    ).rejects.toThrow(/Forbidden SQL operation: GRANT/);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('API keys get no skipping: separate mode is refused for them, and the guard still refuses the script', async () => {
    const { svc, client } = harness();
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await expect(
        svc.execute('p1', 'grant select on t to anon; select 1;', undefined, { separateStatements: true, rls: { role } as any }),
      ).rejects.toThrow(/only for the dashboard SQL editor/);
      await expect(
        svc.execute('p1', 'grant select on t to anon; select 1;', undefined, { rls: { role } as any }),
      ).rejects.toThrow(/Forbidden SQL operation: GRANT/);
    }
    expect(client.query).not.toHaveBeenCalled();
  });
});
