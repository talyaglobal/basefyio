import { DataQueryService } from './data-query.service';
import { filterAstToLegacyFilter } from './filter-ast-to-legacy';

function world(o: { entity?: boolean; collection?: boolean; member?: boolean; project?: boolean; engine?: any } = {}) {
  const col = {
    query: jest.fn(async () => ({ data: [{ id: '1', a: 1 }, { id: '2', b: 2 }], total: 2 })),
    count: jest.fn(async () => 7),
  };
  const saved: any[] = [{ id: 's1', projectId: 'other', name: 'x', mode: 'js', entity: null, sql: 'q', createdAt: new Date(0) }];
  const prisma: any = {
    project: { findFirst: jest.fn(async () => (o.project === false ? null : { id: 'p1', teamId: 't1' })) },
    teamMember: { findUnique: jest.fn(async () => (o.member === false ? null : { id: 'm' })) },
    entityDefinition: { findUnique: jest.fn(async () => (o.entity ? { id: 'e' } : null)) },
    savedDataQuery: {
      findUnique: jest.fn(async ({ where }: any) => saved.find((s) => s.id === where.id) ?? null),
      delete: jest.fn(),
      create: jest.fn(),
      findMany: jest.fn(async () => []),
    },
  };
  const activity: any = { append: jest.fn(async () => undefined) };
  const engine: any = {
    getEngine: () => o.engine ?? null,
    isAvailable: () => true,
    getEntityCollection: jest.fn(async () => col),
  };
  const collections: any = {
    listCollections: jest.fn(async () => (o.collection ? [{ name: 'notes' }] : [])),
    countDocuments: jest.fn(async () => ({ count: 3 })),
    findDocuments: jest.fn(async () => ({
      data: [{ id: 'd1', created_at: 'c', updated_at: 'u', data: { id: 'spoof', title: 't' } }], total: 1,
    })),
  };
  return { service: new DataQueryService(prisma, activity, engine, collections), prisma, activity, engine, collections, col };
}

const Q = "db.notes.find({ title: 't' })";

describe('access', () => {
  const calls: Array<[string, (s: DataQueryService) => Promise<unknown>]> = [
    ['executeJs', (s) => s.executeJs('p1', Q, 'u1')],
    ['executeAggregation', (s) => s.executeAggregation('p1', 'notes', [], 'u1')],
    ['getCapabilities', (s) => s.getCapabilities('p1', 'u1')],
    ['listSavedQueries', (s) => s.listSavedQueries('p1', 'u1')],
    ['createSavedQuery', (s) => s.createSavedQuery('p1', { name: 'n', source: 'q' }, 'u1')],
    ['deleteSavedQuery', (s) => s.deleteSavedQuery('p1', 's1', 'u1')],
  ];
  it.each(calls)('%s refuses a stranger with 403 and a deleted project with 404', async (_name, call) => {
    await expect(call(world({ member: false }).service)).rejects.toMatchObject({ status: 403 });
    await expect(call(world({ project: false }).service)).rejects.toMatchObject({ status: 404 });
  });

  it("does not delete another project's saved query", async () => {
    const w = world();
    await expect(w.service.deleteSavedQuery('p1', 's1', 'u1')).rejects.toMatchObject({ status: 404 });
    expect(w.prisma.savedDataQuery.delete).not.toHaveBeenCalled();
  });
});

describe('executeJs', () => {
  it('reads an entity through the engine, scoped to the project, with paging', async () => {
    const w = world({ entity: true });
    const r = await w.service.executeJs('p1', Q, 'u1', { page: 3, limit: 20 });
    expect(w.engine.getEntityCollection).toHaveBeenCalledWith('p1', 'notes');
    expect((w.col.query.mock.calls as any)[0][0]).toMatchObject({ limit: 20, offset: 40 });
    expect(r).toMatchObject({ target: 'entity', paginated: true, page: 3, rowCount: 2 });
    expect(r.fields.map((f) => f.name)).toEqual(['id', 'a', 'b']);
  });

  it('caps the page and an explicit .limit() at 1000 rows', async () => {
    const w = world({ entity: true });
    await w.service.executeJs('p1', Q, 'u1', { limit: 1e6 });
    expect((w.col.query.mock.calls as any)[0][0].limit).toBe(1000);
    const explicit = await w.service.executeJs('p1', `${Q}.limit(50000)`, 'u1').catch((e) => e);
    if (explicit.status) expect(explicit.status).toBe(400);
    else expect(explicit.limit).toBeLessThanOrEqual(1000);
  });

  it('reads a collection and keeps the stored id over a document field called id', async () => {
    const r = await world({ collection: true }).service.executeJs('p1', Q, 'u1');
    expect(r.rows).toEqual([{ id: 'd1', title: 't', created_at: 'c', updated_at: 'u' }]);
  });

  it.each(['process.exit()', 'db.notes.deleteMany({})', 'not a query', "db['notes'].constructor('x')()"])(
    'refuses %j with 400 and logs the failure', async (source) => {
      const w = world({ entity: true });
      await expect(w.service.executeJs('p1', source, 'u1')).rejects.toMatchObject({ status: 400 });
      expect(w.engine.getEntityCollection).not.toHaveBeenCalled();
      expect(w.activity.append).toHaveBeenCalledTimes(1);
    });

  it('answers 400 for an unknown name', async () => {
    await expect(world().service.executeJs('p1', Q, 'u1')).rejects.toMatchObject({ status: 400 });
  });
});

it('refuses an aggregation when the engine is missing or cannot do it', async () => {
  await expect(world().service.executeAggregation('p1', 'notes', [])).rejects.toMatchObject({ status: 400 });
  const engine = { capabilities: () => ({ aggregationPipeline: false }), aggregate: jest.fn() };
  await expect(world({ engine }).service.executeAggregation('p1', 'notes', [])).rejects.toMatchObject({ status: 400 });
  expect(engine.aggregate).not.toHaveBeenCalled();
});

describe('filterAstToLegacyFilter', () => {
  const f = (path: string, operator = 'eq', value: unknown = 1): any => ({ type: 'field', path: { path }, operator, value });
  it('keeps both conditions on one path', () => {
    expect(filterAstToLegacyFilter({ type: 'and', conditions: [f('a', 'gt', 1), f('a', 'lt', 5)] } as any)).toEqual({
      $and: [{ a: { $gt: 1 } }, { a: { $lt: 5 } }],
    });
  });
  it.each([
    [{ type: 'not', condition: f('a') }],
    [f('a', 'ilike')],
    [f('tags[]')],
    [f('__proto__')],
    [{ type: 'and', conditions: [f('a'), f('__proto__')] }],
  ])('refuses %j instead of matching more rows', (filter: any) => {
    expect(() => filterAstToLegacyFilter(filter)).toThrow();
  });
});
