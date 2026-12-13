jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { writeTargetOf } from './sql-write-target';
import { SqlService } from './sql.service';

describe('writeTargetOf (#167)', () => {
  it.each([
    ['INSERT INTO "orders" ("a") VALUES ($1) RETURNING *', 'INSERT', 'orders'],
    ['insert into Orders (a) values (1) returning *', 'INSERT', 'orders'],
    ['UPDATE "orders" SET "a" = $1 WHERE "id" = $2 RETURNING *', 'UPDATE', 'orders'],
    ['UPDATE ONLY public.orders SET a = 1 RETURNING id', 'UPDATE', 'orders'],
    ['DELETE FROM "public"."Orders" WHERE "id" = $1 RETURNING *', 'DELETE', 'Orders'],
    ['  -- note\n DELETE FROM orders WHERE id = 1 RETURNING *;', 'DELETE', 'orders'],
    ['INSERT INTO "t" ("id") VALUES ($1) ON CONFLICT ("id") DO NOTHING RETURNING *', 'INSERT', 't'],
  ])('reads %s', (sql, type, table) => {
    expect(writeTargetOf(sql)).toEqual({ type, table });
  });

  it('marks an upsert that merges (#434), and only that', () => {
    expect(
      writeTargetOf('INSERT INTO "t" ("id") VALUES ($1) ON CONFLICT ("id") DO UPDATE SET "id" = EXCLUDED."id" RETURNING *'),
    ).toEqual({ type: 'INSERT', table: 't', upsert: true });
    expect(writeTargetOf("INSERT INTO t (a) VALUES ('ON CONFLICT DO UPDATE') RETURNING *")).toEqual({ type: 'INSERT', table: 't' });
  });

  it.each([
    'SELECT * FROM orders',
    'WITH x AS (SELECT 1) INSERT INTO orders SELECT * FROM x RETURNING *',
    'INSERT INTO audit.log (a) VALUES (1) RETURNING *',
    'INSERT INTO a VALUES (1) RETURNING *; DELETE FROM b RETURNING *',
    "SELECT 'INSERT INTO orders'",
    'MERGE INTO orders USING x ON true WHEN MATCHED THEN DELETE',
  ])('returns null for %s', (sql) => {
    expect(writeTargetOf(sql)).toBeNull();
  });
});

describe('SqlService.execute publishes realtime events for written rows (#167)', () => {
  function harness(result: { command: string; rows: unknown[][]; fields: { name: string; dataTypeID: number }[] }) {
    const client = {
      query: jest.fn().mockResolvedValue({ ...result, rowCount: result.rows.length }),
      release: jest.fn(),
      on: jest.fn(),
      removeListener: jest.fn(),
    };
    const prisma = {
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'p1', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 's', dbName: 'db',
        }),
      },
      teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
      sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
    };
    const realtime = { publishChange: jest.fn() };
    const svc = new SqlService(
      prisma as any,
      {} as any,
      { append: jest.fn().mockResolvedValue(undefined) } as any,
      { enqueueJob: jest.fn() } as any,
      { ensureRlsBootstrap: jest.fn() } as any,
      realtime as any,
    );
    (svc as any).getPool = () => ({ connect: async () => client });
    return { svc, realtime };
  }

  const fields = [{ name: 'id', dataTypeID: 23 }, { name: 'title', dataTypeID: 25 }];

  it('publishes one INSERT per returned row, like a REST write', async () => {
    const { svc, realtime } = harness({ command: 'INSERT', rows: [[1, 'a'], [2, 'b']], fields });
    await svc.execute('p1', 'INSERT INTO "todos" ("id", "title") VALUES ($1, $2), ($3, $4) RETURNING *', 'u1', {
      params: [1, 'a', 2, 'b'],
    });
    expect(realtime.publishChange).toHaveBeenCalledTimes(2);
    expect(realtime.publishChange).toHaveBeenCalledWith('p1', {
      type: 'INSERT', kind: 'table', entity: 'todos', new: { id: 1, title: 'a' },
    });
  });

  it('publishes a DELETE with the removed row as old', async () => {
    const { svc, realtime } = harness({ command: 'DELETE', rows: [[1, 'a']], fields });
    await svc.execute('p1', 'DELETE FROM "todos" WHERE "id" = $1 RETURNING *', 'u1', { params: [1] });
    expect(realtime.publishChange).toHaveBeenCalledWith('p1', {
      type: 'DELETE', kind: 'table', entity: 'todos', old: { id: 1, title: 'a' }, new: null,
    });
  });

  it('publishes nothing for a write without RETURNING, or a read', async () => {
    const a = harness({ command: 'UPDATE', rows: [], fields: [] });
    await a.svc.execute('p1', 'UPDATE todos SET title = $1 WHERE id = 1', 'u1', { params: ['x'] });
    expect(a.realtime.publishChange).not.toHaveBeenCalled();

    const b = harness({ command: 'SELECT', rows: [[1, 'a']], fields });
    await b.svc.execute('p1', 'SELECT * FROM todos', 'u1');
    expect(b.realtime.publishChange).not.toHaveBeenCalled();
  });
});
