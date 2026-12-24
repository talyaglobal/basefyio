/**
 * What a collection filter really matches, and deletes, on a real PostgreSQL. Runs only with
 * MIGRATION_PG_TEST_URL set to a throwaway server (the test lab sets it).
 */
import { collectionsOn, freshDatabase } from '../source-migration/targets/pg-test-db.testing-spec';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('collection filters on PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let svc: ReturnType<typeof collectionsOn>;

  beforeAll(async () => {
    db = await freshDatabase(url!, 'collection_filter_test');
    svc = collectionsOn(db.url);
    (svc as any).realtimeData.isEnabled = async () => false;
    await svc.createCollection('p1', 'docs');
    await svc.insertDocument('p1', 'docs', [
      { n: 1, meta: { city: 'Izmir' }, tag: 'x' },
      { n: 2, meta: {}, tag: null },
      { n: 3 },
    ]);
  });
  afterAll(async () => {
    await db?.drop();
  });

  const found = async (filter: Record<string, unknown>) =>
    (await svc.findDocuments('p1', 'docs', { filter, sort: { n: 1 } })).data.map((r) => (r.data as any).n);

  it('$exists reaches a nested field', async () => {
    expect(await found({ 'meta.city': { $exists: true } })).toEqual([1]);
    expect(await found({ 'meta.city': { $exists: false } })).toEqual([2, 3]);
    expect(await found({ tag: { $exists: true } })).toEqual([1, 2]);
    expect(await found({ tag: { $exists: 1 } })).toEqual([1, 2]);
    await expect(found({ tag: { $exists: 'true' } })).rejects.toThrow(/must be true or false/);
  });

  it('null finds what is missing or null, and its opposite the rest', async () => {
    expect(await found({ tag: { $eq: null } })).toEqual([2, 3]);
    expect(await found({ tag: { $ne: null } })).toEqual([1]);
    expect(await found({ $or: [{ n: 3 }, { 'meta.city': 'Izmir' }] })).toEqual([1, 3]);
  });

  it('a condition list without conditions is refused in words', async () => {
    for (const bad of [{ $or: [] }, { $and: [null] }, { $or: [{ n: 1 }, {}] }, { $or: [{ n: 1 }, { tag: {} }] }]) {
      await expect(found(bad as any)).rejects.toThrow(/condition/);
    }
  });

  it('a delete never ignores a part of its filter', async () => {
    await expect(svc.deleteDocuments('p1', 'docs', { n: { $gte: 1 }, tag: {} })).rejects.toThrow('The filter on "tag" has no condition');
    await expect(svc.deleteDocuments('p1', 'docs', { $or: [{ n: 1 }, { meta: { city: {} } }] })).rejects.toThrow('"meta.city" has no condition');
    expect((await svc.countDocuments('p1', 'docs')).count).toBe(3);
    // Used to delete every document, because no document has a key literally named "meta.city".
    expect(await svc.deleteDocuments('p1', 'docs', { 'meta.city': { $exists: false } })).toEqual({ deleted: 2 });
    expect(await found({})).toEqual([1]);
  });

  it('a document stays an object', async () => {
    const [doc] = await svc.insertDocument('p1', 'docs', { n: 9 });
    await expect(svc.updateDocument('p1', 'docs', doc.id, [1, 2] as any)).rejects.toThrow('must be a JSON object');
    await expect(svc.replaceDocument('p1', 'docs', doc.id, [] as any)).rejects.toThrow('must be a JSON object');
    await expect(svc.insertDocument('p1', 'docs', ['x'] as any)).rejects.toThrow('must be a JSON object');
    expect((await svc.findDocumentById('p1', 'docs', doc.id)).data).toEqual({ n: 9 });
  });

  it('lists a collection too large to count in time with its estimate', async () => {
    const real = (await db.pool.connect()) as any;
    const slow = { query: (sql: string, params?: unknown[]) => (/COUNT\(\*\)/.test(sql) ? Promise.reject(Object.assign(new Error('timeout'), { code: '57014' })) : real.query(sql, params)) };
    try {
      await real.query('ANALYZE nosql.docs');
      expect(await (svc as any).documentCount(slow, 'docs')).toBe(2);
      expect(await (svc as any).documentCount(real, 'gone')).toBe(0);
    } finally {
      real.release();
    }
  });
});
