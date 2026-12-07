import { BadRequestException } from '@nestjs/common';
import { CollectionService } from './collection.service';
import { collectionNameClash, tableNameClash } from './name-clash';

/** A table and a collection may not share a name (#300). */
describe('name clash between tables and collections', () => {
  const client = (taken: Array<[string, string]>) => ({
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (/pg_catalog\.pg_class/.test(sql)) {
        const [schema, name] = params as [string, string];
        const hit = taken.some(([s, n]) => s === schema && n.toLowerCase() === name.toLowerCase());
        return { rows: hit ? [{ '?column?': 1 }] : [] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  });

  it('a collection named like a table is refused, case-insensitively', async () => {
    expect(await collectionNameClash(client([['public', 'orders']]), 'Orders')).toMatch(/A table named "Orders"/);
    expect(await collectionNameClash(client([['nosql', 'orders']]), 'orders')).toBeNull();
  });

  it('a table named like a collection is refused', async () => {
    expect(await tableNameClash(client([['nosql', 'orders']]), 'orders')).toMatch(/A collection named "orders"/);
    expect(await tableNameClash(client([['public', 'orders']]), 'orders')).toBeNull();
  });

  it('createCollection answers 400 before creating anything', async () => {
    const c = client([['public', 'orders']]);
    const svc = new CollectionService({} as any, {} as any, {} as any);
    jest.spyOn(svc as any, 'getProjectPool').mockResolvedValue({
      pool: { connect: async () => c, end: async () => undefined },
    });
    await expect(svc.createCollection('p1', 'orders', 'u1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.createCollection('p1', 'orders', 'u1')).rejects.toThrow(/A table named "orders"/);
    expect(c.query.mock.calls.some(([sql]) => /CREATE TABLE/.test(sql))).toBe(false);
  });

  it('a generated table that clashes with a collection is skipped with the reason', async () => {
    const c = client([['nosql', 'orders']]);
    const svc = new CollectionService({} as any, {} as any, {} as any);
    jest.spyOn(svc as any, 'getProjectPool').mockResolvedValue({
      pool: { connect: async () => c, end: async () => undefined },
    });
    const res = await svc.createRelationalTable('p1', 'orders', [], 'u1');
    expect(res.created).toBe(false);
    expect(res.reason).toMatch(/A collection named "orders"/);
  });
});
