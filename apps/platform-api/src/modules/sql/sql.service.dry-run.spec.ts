import { BadRequestException } from '@nestjs/common';

jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService } from './sql.service';

/** Dry run of repository migrations (#330): one transaction, always rolled back. */
function harness(opts: { commitEndsTx?: boolean } = {}) {
  let xid: string | null = '42';
  const client = {
    query: jest.fn(async (q: any) => {
      const text = typeof q === 'string' ? q : q.text;
      if (/^SELECT txid_current\(\)/.test(text)) return { rows: [{ x: xid }], fields: [], rowCount: 1 };
      if (/txid_current_if_assigned/.test(text)) return { rows: [{ x: xid }], fields: [], rowCount: 1 };
      // A real server: a COMMIT ends the transaction; later statements get no xid.
      if (opts.commitEndsTx && /\bcommit\b/i.test(text)) xid = null;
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

const texts = (client: { query: jest.Mock }) =>
  client.query.mock.calls.map((c) => (typeof c[0] === 'string' ? c[0] : c[0].text));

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
    expect(t).toContain('create table a(id int)');
    // Each statement goes alone over the extended protocol (one command per string).
    const stmt = client.query.mock.calls.find((c) => typeof c[0] === 'object' && c[0].text === 'create table a(id int)');
    expect(stmt?.[0].queryMode).toBe('extended');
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

  // M1: a `begin atomic` outside a function body hid the COMMIT from the splitter, and
  // the whole script went over the simple protocol, so the COMMIT made the dry run write.
  const M1 = 'CREATE DOMAIN atomic AS int; CREATE TABLE x (begin atomic); COMMIT; INSERT INTO t VALUES (1);';

  it('refuses the begin-atomic COMMIT smuggling payload before opening a connection', async () => {
    const { svc, connect } = harness();
    await expect(svc.dryRunScripts('p1', [{ name: 'm1.sql', sql: M1 }], 'u1')).rejects.toThrow(/COMMIT/);
    expect(connect).not.toHaveBeenCalled();
  });

  it('stops and discards the connection if the transaction ends mid-script', async () => {
    const { svc, client } = harness({ commitEndsTx: true });
    // Simulate a splitter miss: the up-front check passes, the server still commits.
    const spy = jest.spyOn(require('./sql-transaction-control'), 'findTransactionControl').mockReturnValue(null);
    const res = await svc.dryRunScripts('p1', [
      { name: 'a.sql', sql: 'create table a(id int); commit; insert into t values (1);' },
      { name: 'b.sql', sql: 'create table b(id int);' },
    ], 'u1');
    expect(res.ok).toBe(false);
    expect(res.results[0].error).toMatch(/transaction ended/);
    expect(res.results[1]).toMatchObject({ skipped: true });
    expect(texts(client)).not.toContain('insert into t values (1)');
    expect(client.release).toHaveBeenCalledWith(true);
    spy.mockRestore();
  });
});
