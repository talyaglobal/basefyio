import { BadRequestException, NotFoundException } from '@nestjs/common';

jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService, sqlRunTag } from './sql.service';

/**
 * Cancel a running query (#41). A dashboard run carries its runId as the
 * connection's application_name while it runs; POST /sql/cancel looks that name
 * up in pg_stat_activity, on the project database and under the project login
 * only, so it works whichever API replica started the run.
 */

const RUN = '0b6f3a2e-1c4d-4e5f-8a9b-0c1d2e3f4a5b';

function harness() {
  const client = {
    query: jest.fn().mockResolvedValue({ rows: [], fields: [], rowCount: 0 }),
    release: jest.fn(),
    on: jest.fn(),
    removeListener: jest.fn(),
  };
  const poolQuery = jest.fn().mockResolvedValue({ rows: [{ cancelled: true }] });
  const prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'p1', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 's', dbName: 'db',
      }),
    },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
    sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
  };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const svc = new SqlService(prisma as any, {} as any, activity as any, { enqueueJob: jest.fn() } as any, {
    ensureRlsBootstrap: jest.fn(),
  } as any);
  (svc as any).getPool = () => ({ connect: async () => client, query: poolQuery });
  const texts = () =>
    client.query.mock.calls.map((c: any[]) => (typeof c[0] === 'string' ? c[0] : c[0].text) as string);
  return { svc, client, poolQuery, prisma, texts };
}

describe('sqlRunTag', () => {
  it('fits in Postgres application_name (63 characters)', () => {
    expect(sqlRunTag(RUN).length).toBeLessThanOrEqual(63);
    expect(sqlRunTag(RUN)).toBe(`bf-sql:${RUN}`);
  });
});

describe('SqlService.execute with a runId', () => {
  it('tags the connection for the run and clears the tag afterwards', async () => {
    const { svc, client, texts } = harness();
    await svc.execute('p1', 'SELECT pg_sleep(10)', 'u1', { runId: RUN });

    const t = texts();
    expect(t[0]).toContain("set_config('application_name'");
    expect(client.query.mock.calls[0][1]).toEqual([sqlRunTag(RUN)]);
    expect(t[1]).toContain('pg_sleep');
    expect(t[2]).toBe('RESET application_name');
  });

  it('sends nothing extra without a runId', async () => {
    const { svc, texts } = harness();
    await svc.execute('p1', 'SELECT 1', 'u1');
    expect(texts().some((x) => x.includes('application_name'))).toBe(false);
  });

  it('never tags an API-key call, even if it sends a runId', async () => {
    const { svc, texts } = harness();
    await svc.execute('p1', 'SELECT 1', undefined, { runId: RUN, rls: { role: 'anon' } });
    expect(texts().some((x) => x.includes('application_name'))).toBe(false);
  });

  it('clears the tag when the statement fails, and says a cancelled run was cancelled', async () => {
    const { svc, client, texts } = harness();
    client.query.mockImplementation(async (q: any) => {
      const text = typeof q === 'string' ? q : q.text;
      if (text.includes('pg_sleep')) {
        throw Object.assign(new Error('canceling statement due to user request'), { code: '57014' });
      }
      return { rows: [], fields: [], rowCount: 0 };
    });
    const err = await svc.execute('p1', 'SELECT pg_sleep(10)', 'u1', { runId: RUN }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err.getResponse() as any).message).toBe('Query cancelled.');
    expect((err.getResponse() as any).details).toEqual({ cancelled: true });
    expect(texts().at(-1)).toContain('RESET ALL'); // takes the run's tag off as well
  });

  it('stops a separate-statements script at the cancel and runs nothing after it', async () => {
    const { svc, client, texts } = harness();
    client.query.mockImplementation(async (q: any) => {
      const text = typeof q === 'string' ? q : q.text;
      if (text.includes('pg_sleep')) {
        throw Object.assign(new Error('canceling statement due to user request'), { code: '57014' });
      }
      return { rows: [], fields: [], rowCount: 0 };
    });
    const r: any = await svc.execute('p1', 'SELECT 1; SELECT pg_sleep(10); SELECT 3;', 'u1', {
      runId: RUN,
      separateStatements: true,
    });
    expect(r.statements.map((s: any) => s.ok)).toEqual([true, false, false]);
    expect(r.statements[2].error).toMatch(/cancelled/);
    expect(texts().some((x) => x.trim() === 'SELECT 3')).toBe(false);
    expect(texts().at(-1)).toContain('RESET ALL'); // takes the run's tag off as well
  });
});

describe('SqlService.cancelRun', () => {
  it('cancels only the backend tagged with the run, on this database and login', async () => {
    const { svc, poolQuery } = harness();
    await expect(svc.cancelRun('p1', RUN, 'u1')).resolves.toEqual({ cancelled: true });
    const [sql, params] = poolQuery.mock.calls[0];
    expect(sql).toContain('pg_cancel_backend(pid)');
    expect(sql).toContain('datname = current_database()');
    expect(sql).toContain('usename = current_user');
    expect(sql).toContain('application_name = $1');
    expect(params).toEqual([sqlRunTag(RUN)]);
  });

  it('reports false when nothing is running under the id', async () => {
    const { svc, poolQuery } = harness();
    poolQuery.mockResolvedValueOnce({ rows: [] });
    await expect(svc.cancelRun('p1', RUN, 'u1')).resolves.toEqual({ cancelled: false });
  });

  it('refuses someone who is not on the project team, without touching the database', async () => {
    const { svc, poolQuery, prisma } = harness();
    prisma.teamMember.findUnique.mockResolvedValueOnce(null);
    await expect(svc.cancelRun('p1', RUN, 'stranger')).rejects.toBeInstanceOf(NotFoundException);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});
