/** The one-step counter on a real Redis. Runs only with REDIS_TEST_URL set: a scratch server, never a shared one. */
import Redis from 'ioredis';
import { COUNT_HIT, RedisService } from './redis.service';

const url = process.env.REDIS_TEST_URL;
const d = url ? describe : describe.skip;

d('COUNT_HIT', () => {
  let redis: Redis;
  const key = `hit-test:${Date.now()}`;
  const hit = (k: string, seconds: number) => redis.eval(COUNT_HIT, 1, k, String(seconds)) as Promise<number>;

  beforeAll(() => { redis = new Redis(url!); });
  afterAll(async () => {
    await redis.del(key, `${key}:stuck`, `${key}:short`);
    await redis.quit();
  });

  it('counts, and the window runs from the first hit', async () => {
    expect(await hit(key, 100)).toBe(1);
    await redis.expire(key, 40);
    expect(await hit(key, 100)).toBe(2);
    expect(await redis.ttl(key)).toBeLessThanOrEqual(40);
  });

  it('counts every one of many simultaneous hits', async () => {
    const counts = await Promise.all(Array.from({ length: 50 }, () => hit(`${key}:short`, 1)));
    expect(new Set(counts).size).toBe(50);
    await new Promise((r) => setTimeout(r, 1_200));
    expect(await hit(`${key}:short`, 1)).toBe(1);
  });

  it('repairs a counter that was left without an end', async () => {
    await redis.set(`${key}:stuck`, '99');
    expect(await redis.ttl(`${key}:stuck`)).toBe(-1);
    expect(await hit(`${key}:stuck`, 60)).toBe(100);
    expect(await redis.ttl(`${key}:stuck`)).toBeGreaterThan(0);
  });
});

d('claim and release', () => {
  const service = new RedisService({ get: () => url } as any);
  const key = `claim-test:${Date.now()}`;
  beforeAll(() => service.onModuleInit());
  afterAll(async () => {
    await service.durable().del(key);
    service.onApplicationShutdown();
  });

  it('says whether the key is new, sets it either way, and only the last value releases it', async () => {
    const redis = service.durable();
    expect(await redis.claim(key, 'a', 100)).toBe(true);
    expect(await redis.claim(key, 'b', 50)).toBe(false);
    expect(await redis.get(key)).toBe('b');
    expect(await service.getDurableClient().ttl(key)).toBeLessThanOrEqual(50);
    await redis.release(key, 'a');
    expect(await redis.get(key)).toBe('b');
    await redis.release(key, 'b');
    expect(await redis.get(key)).toBeNull();
  });
});

d('hashes of counters', () => {
  const service = new RedisService({ get: () => url } as any);
  const key = `hash-test:${Date.now()}`;
  beforeAll(() => service.onModuleInit());
  afterAll(async () => {
    await service.durable().del(key);
    await service.durable().del(`${key}:b`);
    service.onApplicationShutdown();
  });

  it('counts fields, reads several hashes in order, and takes one away in a single step', async () => {
    const redis = service.durable();
    expect(await redis.hincrby(key, '2026-12-24:api', 2)).toBe(2);
    expect(await redis.hincrby(key, '2026-12-24:api', 3)).toBe(5);
    await redis.hincrby(`${key}:b`, 'x', 1);
    expect(await redis.hashes([`${key}:b`, `${key}:none`, key])).toEqual([{ x: '1' }, {}, { '2026-12-24:api': '5' }]);
    expect(await redis.takeHash(key)).toEqual({ '2026-12-24:api': '5' });
    expect(await redis.takeHash(key)).toEqual({});
  });

  it('loses and doubles nothing when it is taken while counting goes on', async () => {
    const redis = service.durable();
    const taken: Record<string, string>[] = [];
    await Promise.all([
      ...Array.from({ length: 200 }, () => redis.hincrby(key, 'n', 1)),
      ...Array.from({ length: 20 }, () => redis.takeHash(key).then((h) => taken.push(h))),
    ]);
    taken.push(await redis.takeHash(key));
    expect(taken.reduce((sum, h) => sum + Number(h.n ?? 0), 0)).toBe(200);
  });
});
