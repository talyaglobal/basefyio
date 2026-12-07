import { BadRequestException } from '@nestjs/common';

jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService } from './sql.service';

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
      'ROLLBACK',
    ]);
    expect(res.mode).toBe('separate');
    expect(res.succeeded).toBe(2);
    expect(res.failed).toBe(1);
    expect(res.statements.map((s: any) => s.ok)).toEqual([true, false, true]);
    expect(res.statements[1]).toMatchObject({ index: 2, line: 2, error: expect.stringContaining('does not exist') });
    expect(res.rows).toEqual([{ x: 1 }]);
    expect(prisma.sqlAuditLog.create.mock.calls[0][0].data.error).toBe('1 of 3 statements failed');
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

  it('still applies the guard to the whole script first', async () => {
    const { svc, client } = harness();
    await expect(
      svc.execute('p1', 'select 1; copy t from program \'id\';', 'u1', { separateStatements: true }),
    ).rejects.toThrow(/Forbidden SQL operation/);
    expect(client.query).not.toHaveBeenCalled();
  });
});
