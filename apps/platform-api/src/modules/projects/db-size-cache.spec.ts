import { DbSizeCache } from './db-size-cache';

const measureAll = () => jest.fn(async (names: string[]) => new Map(names.filter((n) => n !== 'gone').map((n) => [n, n.length] as const)));

describe('DbSizeCache', () => {
  it('measures only what is unknown or older than the time limit', async () => {
    const measure = measureAll();
    const cache = new DbSizeCache(measure, 1000);
    expect(await cache.get(['a', 'bb'], 0)).toEqual(new Map([['a', 1], ['bb', 2]]));
    expect(await cache.get(['a', 'ccc'], 500)).toEqual(new Map([['a', 1], ['ccc', 3]]));
    await cache.get(['a'], 1000);
    expect(measure.mock.calls).toEqual([[['a', 'bb']], [['ccc']], [['a']]]);
  });

  it('shares one measurement between concurrent callers, each seeing only its own databases', async () => {
    const measure = measureAll();
    const cache = new DbSizeCache(measure);
    const [x, y] = await Promise.all([cache.get(['a', 'bb']), cache.get(['bb'])]);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(x.size).toBe(2);
    expect(y).toEqual(new Map([['bb', 2]]));
  });

  it('leaves out an unknown database and asks again next time', async () => {
    const measure = measureAll();
    const cache = new DbSizeCache(measure);
    expect((await cache.get(['gone'])).size).toBe(0);
    await cache.get(['gone']);
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it('does not remember a failure', async () => {
    const measure = measureAll().mockRejectedValueOnce(new Error('down'));
    const cache = new DbSizeCache(measure);
    await expect(cache.get(['a'])).rejects.toThrow('down');
    expect(await cache.get(['a'])).toEqual(new Map([['a', 1]]));
  });
});
