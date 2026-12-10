import { CollectionService } from './collection.service';

const rows = [
  { name: 'orders_pkey', definition: 'd', unique: true, primary: true },
  { name: 'idx_orders_data_gin', definition: 'd', unique: false, primary: false },
  { name: 'idx_orders_status', definition: 'd', unique: false, primary: false },
  { name: 'my_own_index', definition: 'd', unique: false, primary: false },
  { name: 'idx_orders_email', definition: 'd', unique: true, primary: false },
];

function build(tableExists = true) {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('pg_tables')) return { rows: tableExists ? [{}] : [] };
    if (sql.includes('pg_index')) return { rows };
    return { rows: [], rowCount: 0 };
  });
  const pool = { connect: async () => ({ query, release: jest.fn() }), end: jest.fn() };
  const svc = new CollectionService(...([{}, {}] as unknown as ConstructorParameters<typeof CollectionService>));
  const getPool = jest.spyOn(svc as any, 'getProjectPool').mockResolvedValue({ pool, project: {} });
  const sql = () => query.mock.calls.map((c) => c[0] as string);
  return { svc, query, sql, getPool };
}

describe('collection indexes (#175)', () => {
  it('lists indexes and marks which can be removed, for a member of the project', async () => {
    const { svc, getPool } = build();
    const list = await svc.listIndexes('p1', 'orders', 'u1');
    expect(list.filter((i) => i.removable).map((i) => i.name)).toEqual(['idx_orders_status']);
    expect(getPool).toHaveBeenCalledWith('p1', 'u1');
  });

  it('is a 404 for an unknown collection', async () => {
    await expect(build(false).svc.listIndexes('p1', 'nope')).rejects.toThrow('Collection "nope" not found');
  });

  it('removes a field index', async () => {
    const { svc, sql } = build();
    await svc.removeIndex('p1', 'orders', 'idx_orders_status', 'u1');
    expect(sql().at(-1)).toContain('"nosql"."idx_orders_status"');
  });

  it.each(['orders_pkey', 'idx_orders_data_gin', 'my_own_index', 'idx_orders_email'])('keeps %s', async (name) => {
    const { svc, sql } = build();
    await expect(svc.removeIndex('p1', 'orders', name)).rejects.toThrow('cannot be removed');
    expect(sql().some((s) => s.startsWith('DROP'))).toBe(false);
  });

  it('is a 404 for a name that is not an index of this collection', async () => {
    await expect(build().svc.removeIndex('p1', 'orders', 'x"; --')).rejects.toThrow('not found');
  });

  it('indexes a nested path with the expression the filter uses', async () => {
    const { svc, sql } = build();
    await svc.createIndex('p1', 'orders', 'address.city');
    expect(sql().at(-1)).toBe(
      `CREATE INDEX IF NOT EXISTS "idx_orders_address$city" ON "nosql"."orders" ((data #>> '{address,city}'))`,
    );
  });

  it.each(['', '.a', 'a.', 'a..b', "a'b", 'a.1b', 'a.b.c.d.e.f.g.h.i'])('refuses the path %p', async (path) => {
    await expect(build().svc.createIndex('p1', 'orders', path)).rejects.toThrow('Invalid field path');
  });

  it('orders the administrative list by sort, then creation time and id', async () => {
    const { svc, sql } = build();
    await svc.findDocuments('p1', 'orders', {});
    await svc.findDocuments('p1', 'orders', { sort: { total: -1 } });
    const selects = sql().filter((s) => s.includes('LIMIT'));
    expect(selects[0]).toContain('ORDER BY created_at, id LIMIT');
    expect(selects[1]).toMatch(/ORDER BY .*total.* DESC.*, created_at, id LIMIT/);
  });
});
