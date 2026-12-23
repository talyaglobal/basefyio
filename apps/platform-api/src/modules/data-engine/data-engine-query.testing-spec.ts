/**
 * Filters, sorting, paging and ids of the Data Engine, asserted the same way against every real store
 * (data-engine-query.mongo.spec.ts and data-engine-query.pg.spec.ts). Named *-spec.ts so the build leaves it out and
 * jest does not run it as a suite.
 */
import { compileFilterObject, compileSortObject, type DataEngine } from '@basefyio/data-engine';

const DOCS: Record<string, any>[] = [
  { n: 1, name: 'Ada', age: 9, city: { name: 'Izmir' }, tags: ['a', 'b'], active: true, items: [{ sku: 'x', qty: 1 }, { sku: 'y', qty: 5 }] },
  { n: 2, name: 'ada\nLovelace', age: 10, city: { name: 'Ankara' }, tags: ['b'], active: false, note: null },
  { n: 3, name: '50%_off\\', age: 100, tags: [], items: [{ sku: 'y', qty: 2 }] },
  { n: 4, name: "O'Brien", age: '10', tags: 'b' },
];

const CASES: [string, Record<string, unknown>, number[]][] = [
  ['a number equals a number, not its text', { age: 10 }, [2]],
  ['a text equals a text', { age: '10' }, [4]],
  ['true', { active: true }, [1]],
  ['null matches null and a missing field', { note: null }, [1, 2, 3, 4]],
  ['not null', { active: { $ne: null } }, [1, 2]],
  ['not equal also matches a missing field', { active: { $ne: true } }, [2, 3, 4]],
  ['a quote in a value', { name: "O'Brien" }, [4]],
  ['numbers compare as numbers', { age: { $gt: 9 } }, [2, 3]],
  ['a range on one field', { age: { $gte: 9, $lt: 100 } }, [1, 2]],
  ['texts compare as texts', { name: { $lt: 'B' } }, [1, 3]],
  ['a nested path', { 'city.name': 'Izmir' }, [1]],
  ['a path across an array', { 'items[].sku': 'y' }, [1, 3]],
  ['a comparison across an array', { 'items.qty': { $gte: 5 } }, [1]],
  ['a scalar against an array field', { tags: 'b' }, [1, 2, 4]],
  ['contains', { tags: { $contains: 'a' } }, [1]],
  ['containsAny', { tags: { $containsAny: ['a', 'z'] } }, [1]],
  ['a whole array', { tags: { $eq: ['a', 'b'] } }, [1]],
  ['an object in an array', { items: { $contains: { sku: 'y', qty: 2 } } }, [3]],
  ['in', { age: { $in: [9, 100] } }, [1, 3]],
  ['in with nothing', { age: { $in: [] } }, []],
  ['not in', { age: { $nin: [9, 100] } }, [2, 4]],
  ['not in with nothing', { age: { $nin: [] } }, [1, 2, 3, 4]],
  ['exists', { city: { $exists: true } }, [1, 2]],
  ['does not exist', { 'city.name': { $exists: false } }, [3, 4]],
  ['like crosses a line break', { name: { $like: 'ada%Love%' } }, [2]],
  ['like is case-sensitive, ilike is not', { $and: [{ name: { $ilike: 'ADA%' } }, { $not: { name: { $like: 'ada%' } } }] }, [1]],
  ['a backslash in a like pattern', { name: { $like: '50%\\' } }, [3]],
  ['regex', { name: { $regex: "^O'B" } }, [4]],
  ['iregex', { name: { $iregex: '^ADA$' } }, [1]],
  ['or', { $or: [{ n: 1 }, { 'city.name': 'Ankara' }] }, [1, 2]],
  ['several conditions', { tags: 'b', active: false, age: { $in: [10] } }, [2]],
  ['an envelope field', { _version: { $gte: 1 }, _status: 'active' }, [1, 2, 3, 4]],
  ['a creation time', { _createdAt: { $gt: '2100-01-01T00:00:00.000Z' } }, []],
];

export function querySuite(engineOf: () => DataEngine) {
  const project = '5b0f3c1e-0000-4000-8000-000000000001';
  const col = (entity: string) => engineOf().collection(project, entity);
  const find = async (entity: string, opts: Record<string, any> = {}) =>
    (await col(entity).query({ entity, limit: 1000, sort: compileSortObject({ n: 1 }), ...opts } as any)).data.map((d: any) => d.n);

  beforeAll(async () => {
    for (const d of DOCS) await col('people').insert(d);
  });

  it.each(CASES)('filter: %s', async (_name, filter, expected) => {
    const ast = compileFilterObject(filter)!;
    expect(await find('people', { filter: ast })).toEqual(expected);
    expect(await col('people').count(ast)).toBe(expected.length);
  });

  it('sorts numbers as numbers', async () => {
    const f = compileFilterObject({ age: { $gt: 0 } })!;
    expect(await find('people', { filter: f, sort: compileSortObject({ age: 1 }) })).toEqual([1, 2, 3]);
    expect(await find('people', { filter: f, sort: compileSortObject({ age: -1 }) })).toEqual([3, 2, 1]);
  });

  it('pages over records with the same sort value without repeating or skipping one', async () => {
    for (let n = 0; n < 60; n++) await col('ties').insert({ n, grade: n % 2 });
    const seen: number[] = [];
    let cursor: string | undefined = '0';
    while (cursor !== undefined) {
      const page: any = await col('ties').query({ entity: 'ties', limit: 7, offset: Number(cursor), sort: compileSortObject({ grade: 1 }) } as any);
      seen.push(...page.data.map((d: any) => d.n));
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(60);
    expect(new Set(seen).size).toBe(60);
  });

  it('an id of another shape is "not found"', async () => {
    expect(await col('people').get('nope')).toBeNull();
    await expect(col('people').update('nope', { a: 1 })).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
    await expect(col('people').delete('nope')).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
  });
}
