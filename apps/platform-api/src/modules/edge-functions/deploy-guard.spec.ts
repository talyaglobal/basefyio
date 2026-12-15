import { DeployGuard, DEPLOYS_PER_PROJECT_PER_HOUR } from './deploy-guard';

function fakeRedis() {
  const kv = new Map<string, string>();
  const client = {
    incr: jest.fn(async (k: string) => {
      const n = Number(kv.get(k) ?? 0) + 1;
      kv.set(k, String(n));
      return n;
    }),
    expire: jest.fn(async () => 1),
    set: jest.fn(async (k: string, v: string, _px: string, _ms: number, nx: string) => {
      if (nx === 'NX' && kv.has(k)) return null;
      kv.set(k, v);
      return 'OK';
    }),
    eval: jest.fn(async (_s: string, _n: number, k: string, token: string) => {
      if (kv.get(k) === token) {
        kv.delete(k);
        return 1;
      }
      return 0;
    }),
  };
  return { kv, service: { getDurableClient: () => client } as any, client };
}

const statusOf = (p: Promise<unknown>) => p.then(() => 200, (e: any) => e.getStatus?.() ?? e);

describe('DeployGuard (R11.3)', () => {
  it('allows one deploy per project at a time, across replicas', async () => {
    const { service } = fakeRedis();
    const a = new DeployGuard(service);
    const b = new DeployGuard(service); // another replica, same Redis
    const release = await a.acquire('p1');
    await expect(statusOf(a.acquire('p1'))).resolves.toBe(409);
    await expect(statusOf(b.acquire('p1'))).resolves.toBe(409);
    await expect(statusOf(b.acquire('p2'))).resolves.toBe(200);
    await release();
    await expect(statusOf(b.acquire('p1'))).resolves.toBe(200);
  });

  it('answers 429 past the hourly budget', async () => {
    const { service } = fakeRedis();
    const g = new DeployGuard(service);
    for (let i = 0; i < DEPLOYS_PER_PROJECT_PER_HOUR; i++) await (await g.acquire('p1'))();
    await expect(statusOf(g.acquire('p1'))).resolves.toBe(429);
    await expect(statusOf(g.acquire('p2'))).resolves.toBe(200);
  });

  it('still holds a slot in-process when Redis is down or absent', async () => {
    const broken = { getDurableClient: () => ({ incr: async () => { throw new Error('down'); } }) } as any;
    for (const g of [new DeployGuard(broken), new DeployGuard()]) {
      const release = await g.acquire('p1');
      await expect(statusOf(g.acquire('p1'))).resolves.toBe(409);
      await release();
      await expect(statusOf(g.acquire('p1'))).resolves.toBe(200);
    }
  });

  it('a released slot of an expired holder does not free a newer holder', async () => {
    const { service, kv } = fakeRedis();
    const g = new DeployGuard(service);
    const release = await g.acquire('p1');
    kv.set('fn:deploy-slot:p1', 'someone-else'); // the first slot expired and another replica took it
    await release();
    expect(kv.get('fn:deploy-slot:p1')).toBe('someone-else');
  });
});
