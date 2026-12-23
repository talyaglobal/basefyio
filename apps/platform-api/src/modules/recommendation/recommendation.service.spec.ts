import { RecommendationService } from './recommendation.service';

function world(o: { member?: boolean; project?: boolean; queries?: string[]; indexed?: boolean } = {}) {
  const logs = (o.queries ?? []).map((query, i) => ({ id: `l${i}`, query, rowCount: i, duration: 1 }));
  const prisma: any = {
    project: { findFirst: jest.fn(async () => (o.project === false ? null : { teamId: 't1' })) },
    teamMember: { findUnique: jest.fn(async () => (o.member === false ? null : { userId: 'u1' })) },
    sqlAuditLog: { findMany: jest.fn(async () => logs) },
  };
  const embedding: any = { generateEmbedding: jest.fn(async () => [1, 2]), enqueueJob: jest.fn() };
  const store: any = { findSimilar: jest.fn(async () => logs.map((l) => ({ entityId: l.id, score: 0.9, projectId: 'p1' }))) };
  const redis: any = { get: jest.fn(async () => (o.indexed ? '1' : null)), set: jest.fn(async () => undefined) };
  return { service: new RecommendationService(prisma, embedding, store, redis), prisma, embedding, store, redis };
}

describe.each([
  ['similar queries', 'getSimilarQueries', 'p1', { projectId: 'p1' }],
  ['related patterns', 'getRelatedPatterns', 't1', { teamId: 't1' }],
] as const)('%s', (_n, method, scope, where) => {
  const run = (w: ReturnType<typeof world>, query: any = 'select 1', limit?: number) => (w.service[method] as any)('u1', scope, query, limit);

  it('gives a stranger nothing and spends no embedding on them', async () => {
    const w = world({ member: false, queries: ['select * from secrets'] });
    await expect(run(w)).resolves.toEqual([]);
    expect(w.embedding.generateEmbedding).not.toHaveBeenCalled();
    expect(w.store.findSimilar).not.toHaveBeenCalled();
  });

  it('searches only inside what the caller asked for', async () => {
    const w = world();
    await run(w);
    expect(w.store.findSimilar.mock.calls[0][1]).toMatchObject({ ...where, entityTypes: ['sql_audit_log'] });
  });

  it.each([undefined, '', '   ', ['a', 'b']])('answers an empty list for the query %j', async (query) => {
    const w = world({ queries: ['select a'] });
    await expect((w.service[method] as any)('u1', scope, query)).resolves.toEqual([]);
    expect(w.embedding.generateEmbedding).not.toHaveBeenCalled();
  });

  it('leaves out the same query with other values, and repeats', async () => {
    const w = world({ queries: ['SELECT 2', 'select a from t where id = 1', "select a from t where id = 7 -- again", 'select b from t'] });
    const rows = await run(w);
    expect(rows.map((r: any) => r.query)).toEqual(['select a from t where id = 1', 'select b from t']);
  });

  it('bounds the number of results and the text it embeds', async () => {
    const w = world({ queries: Array.from({ length: 60 }, (_, i) => `select c${i}x from t`) });
    await expect(run(w, 'x'.repeat(50_000), 1e9)).resolves.toHaveLength(20);
    expect(w.store.findSimilar.mock.calls[0][1].limit).toBe(60);
    expect(w.embedding.generateEmbedding.mock.calls[0][0]).toHaveLength(8000);
    await expect(run(w, 'select 1', -5)).resolves.toHaveLength(1);
  });
});

describe('indexUserSession', () => {
  it('indexes the recent queries once per window, for members only', async () => {
    const w = world({ queries: ['select   a'] });
    await w.service.indexUserSession('u1', 'p1');
    expect(w.embedding.enqueueJob.mock.calls[0][0][0]).toMatchObject({ entityType: 'user_behavior_session', content: 'select a', projectId: 'p1' });
    for (const o of [{ indexed: true }, { member: false }, { project: false }]) {
      const other = world({ queries: ['select a'], ...o });
      await other.service.indexUserSession('u1', 'p1');
      expect(other.embedding.enqueueJob).not.toHaveBeenCalled();
    }
  });
});
