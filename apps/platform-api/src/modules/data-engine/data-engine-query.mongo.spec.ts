/** Data Engine queries on a real MongoDB. Runs only with MONGO_TEST_URL set to a throwaway server. */
import * as os from 'node:os';
import * as mongodb from 'mongodb';
import { createDataEngine, validateAggregation, type DataEngine } from '@basefyio/data-engine';
import { querySuite } from './data-engine-query.testing-spec';

const url = process.env.MONGO_TEST_URL;

/** The driver reads the OS for its handshake through a dynamic import, which jest cannot load. */
class TestClient extends mongodb.MongoClient {
  constructor(uri: string, options?: mongodb.MongoClientOptions) {
    super(uri, { ...options, runtimeAdapters: { os } });
  }
}

(url ? describe : describe.skip)('Data Engine queries on MongoDB', () => {
  jest.setTimeout(120_000);
  const name = `basefyio_query_test_${process.pid}_${Date.now()}`;
  let client: mongodb.MongoClient;
  let engine: DataEngine;
  beforeAll(async () => {
    client = await new TestClient(url!).connect();
    engine = await createDataEngine({
      provider: 'mongodb', connectionString: url, container: name, namespace: 'records',
      maxDocumentKb: 1024, maxNestingDepth: 8, maxArrayItems: 1000,
    });
    (engine as any).driver = { ...mongodb, MongoClient: TestClient };
    await engine.provisionTenant('p1');
  });
  afterAll(async () => {
    await client?.db(name).dropDatabase().catch(() => undefined);
    await (engine as any)?._close?.();
    await client?.close();
  });
  querySuite(() => engine);

  it('a pipeline whose answer would not fit in memory is refused, with $limit it runs', async () => {
    const blob = 'x'.repeat(1_000_000);
    const col = engine.collection('p2', 'big');
    for (let i = 0; i < 36; i++) await col.insert({ i, blob });
    const run = (pipeline: unknown[]) => engine.aggregate('p2', validateAggregation('big', pipeline));
    await expect(run([{ $match: { i: { $gte: 0 } } }])).rejects.toMatchObject({ code: 'QUERY_VALIDATION_FAILED', message: expect.stringContaining('$limit') });
    expect((await run([{ $match: { i: { $gte: 0 } } }, { $limit: 3 }])).data).toHaveLength(3);
    expect((await run([{ $project: { i: 1 } }])).data).toHaveLength(36);
  });

  it('listing goes on past the 100,000 records the total counts up to', async () => {
    const rows = Array.from({ length: 100_030 }, (_, n) => ({
      _id: `r${n}`, envelope: { projectId: 'p3', entity: 'many', status: 'active', version: 1, createdAt: '2026-01-01T00:00:00.000Z' }, data: { n },
    }));
    await client.db(name).collection('records').insertMany(rows as any[]);
    const page = (offset: number) => engine.collection('p3', 'many').query({ entity: 'many', limit: 20, offset } as any);
    expect(await page(99_980)).toMatchObject({ total: 100_000, hasMore: true, nextCursor: '100000' });
    expect((await page(100_000)).hasMore).toBe(true);
    expect(await page(100_020)).toMatchObject({ hasMore: false, nextCursor: undefined });
  });
});
