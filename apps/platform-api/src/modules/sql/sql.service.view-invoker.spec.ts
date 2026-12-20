// SqlService imports ProjectsService only for its type and DI token; see sql.service.spec.ts.
jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService } from './sql.service';

/**
 * #576: a view created through the SQL path (dashboard editor, service_role key, MCP) runs as its
 * reader, so an RLS table read through it keeps its policies for anon and authenticated callers.
 */
function harness(serverVersion: string | null = '160004') {
  const client = {
    query: jest.fn(async (q: unknown) => {
      const text = typeof q === 'string' ? q : (q as { text: string }).text;
      if (text.includes('server_version_num')) return { rows: serverVersion === null ? [] : [{ v: serverVersion }] };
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
  const svc = new SqlService(prisma as any, {} as any, activity as any, { enqueueJob: jest.fn() } as any, {
    ensureRlsBootstrap: jest.fn(),
  } as any);
  (svc as any).getPool = () => ({ connect: async () => client });
  const texts = () =>
    client.query.mock.calls.map((c) => (typeof c[0] === 'string' ? c[0] : (c[0] as { text: string }).text));
  return { svc, client, prisma, texts };
}

describe('SqlService.execute — views run as their readers (#576)', () => {
  it('sends CREATE VIEW with security_invoker = true and says so', async () => {
    const { svc, texts, prisma } = harness();
    const r: any = await svc.execute('p1', 'create view qa_owned_v as select * from qa_owned', 'u1');
    expect(texts()).toContain('create view qa_owned_v WITH (security_invoker = true) as select * from qa_owned');
    expect(r.notices).toEqual([
      expect.objectContaining({ severity: 'NOTICE', message: expect.stringContaining('qa_owned_v was created with security_invoker = true') }),
    ]);
    // The audit log keeps what the caller wrote.
    expect(prisma.sqlAuditLog.create.mock.calls[0][0].data.query).toBe('create view qa_owned_v as select * from qa_owned');
  });

  it('reads the server version once per project', async () => {
    const { svc, texts } = harness();
    await svc.execute('p1', 'create view a as select 1', 'u1');
    await svc.execute('p1', 'create view b as select 1', 'u1');
    expect(texts().filter((t) => t.includes('server_version_num'))).toHaveLength(1);
  });

  it('a statement with no view never asks for the version', async () => {
    const { svc, texts } = harness();
    await svc.execute('p1', 'create table t (id int)', 'u1');
    expect(texts().some((t) => t.includes('server_version_num'))).toBe(false);
  });

  it('keeps an explicit security_invoker = false, and warns about it', async () => {
    const { svc, texts } = harness();
    const sql = 'create view v with (security_invoker = false) as select 1';
    const r: any = await svc.execute('p1', sql, 'u1');
    expect(texts()).toContain(sql);
    expect(r.notices).toEqual([expect.objectContaining({ severity: 'WARNING' })]);
  });

  it.each([['140010'], [null]])('on a server older than Postgres 15 (version %s) sends the view unchanged and warns', async (v) => {
    const { svc, texts } = harness(v);
    const r: any = await svc.execute('p1', 'create view v as select 1', 'u1');
    expect(texts()).toContain('create view v as select 1');
    expect(r.notices).toEqual([expect.objectContaining({ severity: 'WARNING' })]);
  });

  it('rewrites a view created with the service_role key too', async () => {
    const { svc, texts } = harness();
    await svc.execute('p1', 'create view v as select 1', undefined, { rls: { role: 'service_role' } });
    expect(texts()).toContain('create view v WITH (security_invoker = true) as select 1');
  });

  it('gives an error position in the caller\'s own text', async () => {
    const { svc, client } = harness();
    const sql = 'create view a as select 1;\ncreate view b as select nope from t;';
    const sentPos = 'create view a WITH (security_invoker = true) as select 1;\ncreate view b WITH (security_invoker = true) as select '.length + 1;
    client.query.mockImplementation(async (q: unknown) => {
      const text = typeof q === 'string' ? q : (q as { text: string }).text;
      if (text.includes('server_version_num')) return { rows: [{ v: '160004' }] } as any;
      throw Object.assign(new Error('column "nope" does not exist'), { code: '42703', position: String(sentPos) });
    });
    await expect(svc.execute('p1', sql, 'u1')).rejects.toMatchObject({
      response: { details: { code: '42703', line: 2, column: 'create view b as select '.length + 1 } },
    });
  });

  it('a separate run rewrites each view statement', async () => {
    const { svc, texts } = harness();
    const r: any = await svc.execute('p1', 'create table t (id int); create view v as select * from t;', 'u1', {
      separateStatements: true,
    });
    expect(texts()).toContain('create view v WITH (security_invoker = true) as select * from t');
    expect(texts()).toContain('create table t (id int)');
    expect(r.notices).toEqual([expect.objectContaining({ severity: 'NOTICE', message: expect.stringContaining('security_invoker = true') })]);
  });
});
