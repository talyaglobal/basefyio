import { BadRequestException } from '@nestjs/common';

jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService } from './sql.service';

/** Dry run of repository migrations (#330): one transaction, always rolled back. */
function harness() {
  const client = {
    query: jest.fn(async (q: any) => {
      const text = typeof q === 'string' ? q : q.text;
      if (/no_such_tbl/.test(text)) {
        throw Object.assign(new Error('relation "no_such_tbl" does not exist'), { code: '42P01' });
      }
      return { rows: [], fields: [], rowCount: 0 };
    }),
    release: jest.fn(),
  };
  const prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'p1', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'secret', dbName: 'db',
      }),
    },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
  };
  const svc = new SqlService(prisma as any, {} as any, {} as any, { enqueueJob: jest.fn() } as any, {} as any);
  const connect = jest.fn(async () => client);
  (svc as any).getPool = () => ({ connect });
  return { svc, client, connect };
}

const texts = (client: { query: jest.Mock }) => client.query.mock.calls.map((c) => String(c[0]));

describe('SqlService.dryRunScripts', () => {
  it('runs every script in one transaction and always rolls back', async () => {
    const { svc, client } = harness();
    const res = await svc.dryRunScripts('p1', [
      { name: 'a.sql', sql: 'create table a(id int);' },
      { name: 'b.sql', sql: 'alter table a add column n text;' },
    ], 'u1');
    expect(res.ok).toBe(true);
    const t = texts(client);
    expect(t[0]).toBe('BEGIN');
    expect(t).toContain('create table a(id int);');
    expect(t).toContain('ROLLBACK');
    expect(t).not.toContain('COMMIT');
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('stops at the first failing script and reports the rest as not run', async () => {
    const { svc, client } = harness();
    const res = await svc.dryRunScripts('p1', [
      { name: 'a.sql', sql: 'select * from no_such_tbl;' },
      { name: 'b.sql', sql: 'create table b(id int);' },
    ], 'u1');
    expect(res.ok).toBe(false);
    expect(res.results[0]).toMatchObject({ name: 'a.sql', ok: false });
    expect(res.results[0].error).toMatch(/no_such_tbl/);
    expect(res.results[1]).toMatchObject({ name: 'b.sql', ok: false, skipped: true });
    expect(texts(client)).toContain('ROLLBACK');
  });

  it('refuses a script with its own COMMIT before opening a connection', async () => {
    const { svc, connect } = harness();
    await expect(
      svc.dryRunScripts('p1', [{ name: 'a.sql', sql: 'begin; create table a(); commit;' }], 'u1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(connect).not.toHaveBeenCalled();
  });

  it('applies the SQL editor guard to each script', async () => {
    const { svc, connect } = harness();
    await expect(
      svc.dryRunScripts('p1', [{ name: 'a.sql', sql: "COPY t FROM PROGRAM 'id'" }], 'u1'),
    ).rejects.toThrow(/a\.sql/);
    expect(connect).not.toHaveBeenCalled();
  });
});
