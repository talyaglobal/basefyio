jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
import { DataEngineService, MAX_RENAME_DOCUMENTS } from './data-engine.service';

/** Renaming an entity moves its documents first, then flips the definition; any refusal happens before a write. */
function build(opts: { taken?: boolean; updated?: number; reembed?: unknown; totals?: Record<string, number>; p2002?: boolean; enabled?: boolean } = {}) {
  const def = { id: 'e1', logicalName: 'orders', schemaVersion: 3, vectorReembedState: opts.reembed ?? null };
  const renamed = { ...def, logicalName: 'purchases' };
  const tx = {
    entityDefinition: { updateMany: jest.fn(async (_: any) => ({ count: opts.updated ?? 1 })) },
    dataEngineOutbox: { create: jest.fn(async (_: any) => ({})) },
  };
  const findUnique = jest.fn(async ({ where }: any) => {
    const { projectId, logicalName } = where.projectId_logicalName;
    if (projectId !== 'p1') return null;
    if (logicalName === 'orders') return def;
    if (logicalName === 'purchases') return opts.taken ? { id: 'e2' } : tx.entityDefinition.updateMany.mock.calls.length ? renamed : null;
    return null;
  });
  const prisma = {
    entityDefinition: { findUnique },
    $transaction: jest.fn(async (fn: any) => {
      if (opts.p2002) throw Object.assign(new Error('unique'), { code: 'P2002' });
      return fn(tx);
    }),
  };
  const svc = new DataEngineService({ get: (k: string) => (k === 'dataEngine.entityRename' ? opts.enabled !== false : undefined) } as any, prisma as any);
  const totals = opts.totals ?? {};
  const engine = {
    provisionTenant: jest.fn(async () => ({})),
    renameEntity: jest.fn(async (..._a: any[]) => 4),
    collection: jest.fn((_p: string, entity: string) => ({ query: jest.fn(async () => ({ total: totals[entity] ?? 0 })) })),
  };
  (svc as any).engine = engine;
  return { svc, engine, tx, prisma };
}

describe('DataEngineService.renameEntityDefinition', () => {
  it('moves the documents, flips the definition with an outbox event, then sweeps once more', async () => {
    const { svc, engine, tx } = build({ totals: { orders: 4 } });
    const out: any = await svc.renameEntityDefinition('p1', 'orders', '  purchases ');
    expect(engine.renameEntity.mock.calls.map((c) => c.slice(1))).toEqual([
      ['orders', 'purchases'],
      ['orders', 'purchases'],
    ]);
    const write = tx.entityDefinition.updateMany.mock.calls[0][0];
    expect(write.where).toEqual({ id: 'e1', logicalName: 'orders' });
    expect(write.data).toMatchObject({ logicalName: 'purchases', physicalCollection: 'purchases' });
    expect(tx.dataEngineOutbox.create.mock.calls[0][0].data).toMatchObject({
      type: 'entity.renamed', projectId: 'p1', entity: 'purchases', payload: { from: 'orders', to: 'purchases' },
    });
    expect(out.logicalName).toBe('purchases');
  });

  it('answers 403 and touches nothing while DATA_ENGINE_ENTITY_RENAME is not on', async () => {
    const { svc, engine, prisma } = build({ enabled: false });
    const err: any = await svc.renameEntityDefinition('p1', 'orders', 'purchases').catch((e) => e);
    expect(err.getStatus()).toBe(403);
    expect(err.message).toBe('Entity rename is not enabled for this installation yet.');
    expect(engine.renameEntity).not.toHaveBeenCalled();
    expect(prisma.entityDefinition.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 409 for a name that is taken and moves nothing', async () => {
    const { svc, engine, prisma } = build({ taken: true });
    const err: any = await svc.renameEntityDefinition('p1', 'orders', 'purchases').catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.message).toContain('already exists');
    expect(engine.renameEntity).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown entity and treats the same name as no change', async () => {
    const a = build();
    expect(((await a.svc.renameEntityDefinition('p1', 'ghost', 'purchases').catch((e) => e)) as any).getStatus()).toBe(404);
    const b = build();
    await b.svc.renameEntityDefinition('p1', 'orders', 'orders');
    expect(b.engine.renameEntity).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing name', undefined],
    ['a blank name', '   '],
    ['a non-string', 5],
    ['a name over 100 characters', 'x'.repeat(101)],
  ])('refuses %s with 400 before touching the store', async (_l, name) => {
    const { svc, engine } = build();
    const err: any = await svc.renameEntityDefinition('p1', 'orders', name).catch((e) => e);
    expect(err.getStatus()).toBe(400);
    expect(engine.renameEntity).not.toHaveBeenCalled();
  });

  it('refuses while a vector re-embed runs, and when the new name already holds documents', async () => {
    const running = { status: 'RUNNING', done: 1, total: 9, failed: 0, model: 'm', dimensions: 3, lastError: null, updatedAt: new Date().toISOString() };
    const a = build({ reembed: running });
    const errA: any = await a.svc.renameEntityDefinition('p1', 'orders', 'purchases').catch((e) => e);
    expect(errA.getStatus()).toBe(409);
    expect(errA.message).toContain('re-embed');
    const b = build({ totals: { purchases: 2 } });
    const errB: any = await b.svc.renameEntityDefinition('p1', 'orders', 'purchases').catch((e) => e);
    expect(errB.getStatus()).toBe(409);
    expect(errB.message).toContain('left by an earlier interrupted rename');
    expect(a.engine.renameEntity).not.toHaveBeenCalled();
    expect(b.engine.renameEntity).not.toHaveBeenCalled();
  });

  it('refuses an entity with more documents than one rename moves (422)', async () => {
    const { svc, engine } = build({ totals: { orders: MAX_RENAME_DOCUMENTS + 1 } });
    const err: any = await svc.renameEntityDefinition('p1', 'orders', 'purchases').catch((e) => e);
    expect(err.getStatus()).toBe(422);
    expect(engine.renameEntity).not.toHaveBeenCalled();
  });

  it('moves the documents back when the definition cannot be flipped', async () => {
    const { svc, engine } = build({ updated: 0 });
    const err: any = await svc.renameEntityDefinition('p1', 'orders', 'purchases').catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(engine.renameEntity.mock.calls.map((c) => c.slice(1))).toEqual([
      ['orders', 'purchases'],
      ['purchases', 'orders'],
    ]);
  });

  it('turns a lost name race (P2002) into 409 and moves the documents back', async () => {
    const { svc, engine } = build({ p2002: true });
    const err: any = await svc.renameEntityDefinition('p1', 'orders', 'purchases').catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(engine.renameEntity.mock.calls[1].slice(1)).toEqual(['purchases', 'orders']);
  });

  it('moves the documents back and rethrows when the store fails midway', async () => {
    const { svc, engine, prisma } = build();
    engine.renameEntity.mockRejectedValueOnce(new Error('store down'));
    await expect(svc.renameEntityDefinition('p1', 'orders', 'purchases')).rejects.toThrow('store down');
    expect(engine.renameEntity.mock.calls[1].slice(1)).toEqual(['purchases', 'orders']);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('is 501 for a provider without rename and 503 without an engine', async () => {
    const a = build();
    delete (a.engine as any).renameEntity;
    expect(((await a.svc.renameEntityDefinition('p1', 'orders', 'purchases').catch((e) => e)) as any).getStatus()).toBe(501);
    const b = build();
    (b.svc as any).engine = null;
    expect(((await b.svc.renameEntityDefinition('p1', 'orders', 'purchases').catch((e) => e)) as any).getStatus()).toBe(503);
  });
});
