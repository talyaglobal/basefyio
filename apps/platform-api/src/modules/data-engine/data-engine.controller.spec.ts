import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotImplementedException } from '@nestjs/common';
import { DocumentNotFoundError, ConcurrencyError, EntityNotFoundError } from '@basefyio/data-engine';
import { DataEngineController, parseIfMatch, toHttpError } from './data-engine.controller';

/** #173: engine errors keep their status, If-Match reaches the engine, deleted documents can be restored. */
function build(col: Record<string, jest.Mock | undefined>, opts: { collectionError?: unknown } = {}) {
  const svc = {
    isAvailable: () => true,
    getEntityCollection: jest.fn(async () => {
      if (opts.collectionError) throw opts.collectionError;
      return col;
    }),
    getEntityDefinition: jest.fn(async () => ({ fields: [] })),
  };
  const afterWrite = jest.fn();
  const ctrl = new DataEngineController(svc as any, { afterWrite } as any);
  const res = { setHeader: jest.fn() } as any;
  return { ctrl, res, svc, afterWrite };
}

describe('DataEngineController (#173)', () => {
  it('maps a missing document to 404, not 500', async () => {
    const { ctrl } = build({ delete: jest.fn().mockRejectedValue(new DocumentNotFoundError('note', 'x')) });
    const err: any = await ctrl.deleteRecord('p', 'note', 'x').catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(404);
  });

  it('purges only with ?purge=true, through the scoped collection, and never soft-deletes then', async () => {
    const purge = jest.fn().mockResolvedValue(undefined);
    const del = jest.fn();
    const { ctrl, svc } = build({ purge, delete: del });
    await ctrl.deleteRecord('p1', 'note', 'x', undefined, 'true');
    expect(svc.getEntityCollection).toHaveBeenCalledWith('p1', 'note');
    expect(purge).toHaveBeenCalledWith('x');
    expect(del).not.toHaveBeenCalled();
    await ctrl.deleteRecord('p1', 'note', 'x', undefined, 'false');
    await ctrl.deleteRecord('p1', 'note', 'y');
    expect(purge).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledTimes(2);
  });

  it('purge: unknown document is 404, junk flag is 400, a provider without purge is 501', async () => {
    const a = build({ purge: jest.fn().mockRejectedValue(new DocumentNotFoundError('note', 'x')) });
    expect(((await a.ctrl.deleteRecord('p', 'note', 'x', undefined, 'true').catch((e) => e)) as any).getStatus()).toBe(404);
    await expect(a.ctrl.deleteRecord('p', 'note', 'x', undefined, 'yes')).rejects.toBeInstanceOf(BadRequestException);
    const b = build({ purge: undefined });
    await expect(b.ctrl.deleteRecord('p', 'note', 'x', undefined, 'true')).rejects.toBeInstanceOf(NotImplementedException);
  });

  it('passes If-Match to the engine and answers a stale version with 409', async () => {
    const update = jest.fn().mockRejectedValue(new ConcurrencyError('note', 'x', 1, 4));
    const { ctrl, res } = build({ update });
    const err: any = await ctrl.updateRecord('p', 'note', 'x', { a: 1 }, res, '"1"').catch((e) => e);
    expect(update).toHaveBeenCalledWith('x', { a: 1 }, { userId: undefined, ifMatch: 1 });
    expect(err.getStatus()).toBe(409);
  });

  it('sets ETag from the document version', async () => {
    const { ctrl, res } = build({ update: jest.fn().mockResolvedValue({ _id: 'x', _version: 5 }) });
    await ctrl.updateRecord('p', 'note', 'x', { a: 1 }, res, undefined);
    expect(res.setHeader).toHaveBeenCalledWith('ETag', '"5"');
  });

  it('restores a soft-deleted document, and says so when the provider cannot', async () => {
    const restore = jest.fn().mockResolvedValue({ _id: 'x', _version: 3 });
    const a = build({ restore });
    expect(await a.ctrl.restoreRecord('p', 'note', 'x', a.res)).toEqual({ _id: 'x', _version: 3 });
    const b = build({ restore: undefined });
    await expect(b.ctrl.restoreRecord('p', 'note', 'x', b.res)).rejects.toBeInstanceOf(NotImplementedException);
  });

  it('lists soft-deleted documents only when asked', async () => {
    const query = jest.fn().mockResolvedValue({ data: [] });
    const { ctrl } = build({ query });
    await ctrl.listRecords('p', 'note', undefined, undefined, undefined, undefined, 'true');
    expect(query.mock.calls[0][0].includeSoftDeleted).toBe(true);
    await ctrl.listRecords('p', 'note');
    expect(query.mock.calls[1][0].includeSoftDeleted).toBe(false);
  });

  it('a driver error in a query is a 400 without its internals', async () => {
    const { ctrl } = build({ query: jest.fn().mockRejectedValue(new TypeError("Cannot read properties of undefined (reading 'x')")) });
    const err: any = await ctrl.listRecords('p', 'note').catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).not.toContain('Cannot read');
  });

  it('an unknown entity is 404, not 503', async () => {
    const { ctrl } = build({}, { collectionError: new EntityNotFoundError('nope') });
    const err: any = await ctrl.listRecords('p', 'nope').catch((e) => e);
    expect(err.getStatus()).toBe(404);
  });
});

describe('DataEngineController.listEntities counts (#176)', () => {
  it('adds document counts only when asked, and a failing count is null', async () => {
    const svc = {
      isAvailable: () => true,
      listEntities: jest.fn(async () => [{ logicalName: 'a' }, { logicalName: 'b' }]),
      getEntityCollection: jest.fn(async (_p: string, e: string) => ({
        count: e === 'a' ? jest.fn(async () => 7) : jest.fn(async () => { throw new Error('down'); }),
      })),
    };
    const ctrl = new DataEngineController(svc as any, { afterWrite: jest.fn() } as any);
    expect(await ctrl.listEntities('p')).toEqual([{ logicalName: 'a' }, { logicalName: 'b' }]);
    expect(svc.getEntityCollection).not.toHaveBeenCalled();
    expect(await ctrl.listEntities('p', 'true')).toEqual([
      { logicalName: 'a', documentCount: 7 },
      { logicalName: 'b', documentCount: null },
    ]);
  });
});

describe('parseIfMatch / toHttpError', () => {
  it('reads plain, quoted and weak versions', () => {
    expect(parseIfMatch(undefined)).toBeUndefined();
    expect(parseIfMatch('3')).toBe(3);
    expect(parseIfMatch('"3"')).toBe(3);
    expect(parseIfMatch('W/"3"')).toBe(3);
    expect(() => parseIfMatch('abc')).toThrow(BadRequestException);
  });

  it('leaves Nest exceptions alone', () => {
    const e = new ConflictException('x');
    expect(toHttpError(e)).toBe(e);
  });
});

describe('DataEngineController queues platform vectors after a write', () => {
  const PLATFORM = { mode: 'platform', dimensions: 3, sourcePaths: ['title'], modelTag: 'openai/m', updatedAt: 't' };
  const CLIENT = { mode: 'client', dimensions: 3, updatedAt: 't' };

  function withVectors(vectorConfig: unknown) {
    const doc = { _id: 'r1', _version: 2, title: 'x' };
    const col = {
      insert: jest.fn(async () => doc),
      update: jest.fn(async () => doc),
      replace: jest.fn(async () => doc),
      restore: jest.fn(async () => doc),
      delete: jest.fn(async () => undefined),
    };
    const svc = {
      isAvailable: () => true,
      getEntityCollection: jest.fn(async () => col),
      getEntityDefinition: jest.fn(async () => ({ fields: [], vectorConfig })),
    };
    const jobs = { afterWrite: jest.fn() };
    const ctrl = new DataEngineController(svc as any, jobs as any);
    const res = { setHeader: jest.fn() } as any;
    return { ctrl, res, jobs, col };
  }

  it('after create, update, replace and restore, with the loaded entity setup', async () => {
    const { ctrl, res, jobs } = withVectors(PLATFORM);
    await ctrl.createRecord('p', 'docs', { title: 'x' });
    await ctrl.updateRecord('p', 'docs', 'r1', { title: 'y' }, res);
    await ctrl.replaceRecord('p', 'docs', 'r1', { title: 'z' }, res);
    await ctrl.restoreRecord('p', 'docs', 'r1', res);
    expect(jobs.afterWrite.mock.calls).toEqual([
      ['p', 'docs', 'r1', PLATFORM],
      ['p', 'docs', 'r1', PLATFORM],
      ['p', 'docs', 'r1', PLATFORM],
      // Restore has no definition at hand; the queue reads the setup itself.
      ['p', 'docs', 'r1'],
    ]);
  });

  it('never after a delete, and never when the write failed', async () => {
    const { ctrl, res, jobs, col } = withVectors(PLATFORM);
    await ctrl.deleteRecord('p', 'docs', 'r1');
    col.update.mockRejectedValueOnce(new DocumentNotFoundError('docs', 'r1'));
    await ctrl.updateRecord('p', 'docs', 'r1', { title: 'y' }, res).catch(() => undefined);
    expect(jobs.afterWrite).not.toHaveBeenCalled();
  });
});

describe('DataEngineController bulk insert and entity delete (#175)', () => {
  it('inserts every document of a valid batch and reports the count', async () => {
    const insert = jest.fn(async (d: any) => ({ _id: String(d.n), ...d }));
    const { ctrl } = build({ insert });
    const res = { status: jest.fn() } as any;
    const out: any = await ctrl.createRecordsBulk('p', 'note', { documents: [{ n: 1 }, { n: 2 }] }, res);
    expect(out.inserted).toBe(2);
    expect(insert).toHaveBeenCalledTimes(2);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('rejects the whole batch with 400 before writing anything when one document is not an object', async () => {
    const insert = jest.fn();
    const { ctrl } = build({ insert });
    await expect(ctrl.createRecordsBulk('p', 'note', { documents: [{ n: 1 }, 'x' as any] }, { status: jest.fn() } as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(insert).not.toHaveBeenCalled();
  });

  it('never stores client "_" keys: envelope fields are dropped, others are 422 before any write (AZ-14)', async () => {
    const insert = jest.fn(async (d: any) => ({ _id: 'n', ...d }));
    const update = jest.fn(async (_id: string, d: any) => ({ _id: 'n', ...d }));
    const replace = jest.fn(async (_id: string, d: any) => ({ _id: 'n', ...d }));
    const { ctrl } = build({ insert, update, replace });
    const res = { status: jest.fn(), setHeader: jest.fn() } as any;
    await ctrl.createRecord('p', 'note', { title: 'a', _id: 'mine', _version: 9, _status: 'deleted' });
    expect(insert).toHaveBeenLastCalledWith({ title: 'a' }, { userId: undefined });
    await ctrl.updateRecord('p', 'note', 'n', { title: 'b', _deletedAt: 'now' }, res);
    expect(update).toHaveBeenLastCalledWith('n', { title: 'b' }, { userId: undefined, ifMatch: undefined });
    await ctrl.replaceRecord('p', 'note', 'n', { title: 'c', _projectId: 'other' }, res);
    expect(replace).toHaveBeenLastCalledWith('n', { title: 'c' }, { userId: undefined, ifMatch: undefined });
    await ctrl.createRecordsBulk('p', 'note', { documents: [{ n: 1, _id: 'x' }] }, res);
    expect(insert).toHaveBeenLastCalledWith({ n: 1 }, { userId: undefined });

    insert.mockClear();
    for (const call of [
      () => ctrl.createRecord('p', 'note', { title: 'a', _deleted: true }),
      () => ctrl.createRecord('p', 'note', { _secret: 's' }),
      () => ctrl.updateRecord('p', 'note', 'n', { _deleted: true }, res),
      () => ctrl.replaceRecord('p', 'note', 'n', { _custom: 1 }, res),
      () => ctrl.createRecordsBulk('p', 'note', { documents: [{ n: 1 }, { n: 2, _deleted: true }] }, res),
    ]) {
      const err: any = await call().catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(422);
    }
    expect(insert).not.toHaveBeenCalled();
  });

  it('answers 207 with the failing index when a write fails midway', async () => {
    const insert = jest.fn().mockResolvedValueOnce({ _id: 'a' }).mockRejectedValueOnce(new Error('boom'));
    const { ctrl } = build({ insert });
    const res = { status: jest.fn() } as any;
    const out: any = await ctrl.createRecordsBulk('p', 'note', { documents: [{ n: 1 }, { n: 2 }, { n: 3 }] }, res);
    expect(res.status).toHaveBeenCalledWith(207);
    expect(out).toMatchObject({ inserted: 1, failedIndex: 1 });
    expect(insert).toHaveBeenCalledTimes(2);
  });

  it('queues the vector of every document a bulk insert wrote, and of no other', async () => {
    const insert = jest.fn().mockResolvedValueOnce({ _id: 'a' }).mockResolvedValueOnce({ _id: 'b' }).mockRejectedValueOnce(new Error('boom'));
    const { ctrl, afterWrite } = build({ insert });
    await ctrl.createRecordsBulk('p', 'note', { documents: [{ n: 1 }, { n: 2 }, { n: 3 }] }, { status: jest.fn() } as any);
    expect(afterWrite.mock.calls.map((c) => c.slice(0, 3))).toEqual([['p', 'note', 'a'], ['p', 'note', 'b']]);
  });

  it('refuses to delete an entity that still holds documents, and deletes an empty one', async () => {
    const notEmpty = build({ query: jest.fn().mockResolvedValue({ total: 3 }) });
    const del = jest.fn();
    (notEmpty.svc as any).deleteEntityDefinition = async (_p: string, _e: string, count: () => Promise<number>) => {
      if ((await count()) > 0) throw new ConflictException('still holds documents');
      del();
    };
    await expect(notEmpty.ctrl.deleteEntity('p', 'note')).rejects.toBeInstanceOf(ConflictException);
    const empty = build({ query: jest.fn().mockResolvedValue({ total: 0 }) });
    (empty.svc as any).deleteEntityDefinition = async (_p: string, _e: string, count: () => Promise<number>) => {
      if ((await count()) > 0) throw new ConflictException('x');
      del();
    };
    await empty.ctrl.deleteEntity('p', 'note');
    expect(del).toHaveBeenCalledTimes(1);
  });
});

describe('DataEngineController projection, count, bulk delete, entity update (#175)', () => {
  it('projects listed documents to the requested paths and keeps the envelope', async () => {
    const query = jest.fn().mockResolvedValue({
      data: [{ _id: 'a', _version: 1, name: 'x', age: 3, address: { city: 'I', country: 'TR' } }],
      total: 1,
      hasMore: false,
    });
    const { ctrl } = build({ query });
    const out: any = await ctrl.listRecords('p', 'note', undefined, undefined, undefined, undefined, undefined, undefined, 'name,address.city');
    expect(out.data).toEqual([{ _id: 'a', _version: 1, name: 'x', address: { city: 'I' } }]);
    expect(out.total).toBe(1);
  });

  it('projects a single document, and rejects an unsafe path with 400', async () => {
    const get = jest.fn().mockResolvedValue({ _id: 'a', _version: 2, name: 'x', secret: 's' });
    const { ctrl, res } = build({ get });
    expect(await ctrl.getRecord('p', 'note', 'a', res, 'name')).toEqual({ _id: 'a', _version: 2, name: 'x' });
    await expect(ctrl.getRecord('p', 'note', 'a', res, '__proto__.x')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('counts with the filter', async () => {
    const count = jest.fn().mockResolvedValue(42);
    const { ctrl } = build({ count });
    expect(await ctrl.countRecords('p', 'note', '{"grp":"g1"}')).toEqual({ count: 42 });
    expect(count).toHaveBeenCalledTimes(1);
    expect(count.mock.calls[0][0]).toBeDefined();
  });

  it('bulk delete soft-deletes by default and lists unknown ids without failing', async () => {
    const del = jest.fn(async (id: string) => {
      if (id === 'gone') throw new DocumentNotFoundError('note', id);
    });
    const purge = jest.fn();
    const { ctrl } = build({ delete: del, purge });
    const res = { status: jest.fn() } as any;
    const out = await ctrl.deleteRecordsBulk('p', 'note', { ids: ['a', 'gone', 'b', 'a'] }, res);
    expect(out).toEqual({ deleted: 2, purged: false, notFound: ['gone'] });
    expect(del).toHaveBeenCalledTimes(3);
    expect(purge).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('bulk delete purges only with purge: true, stops with 207 on another error, validates input', async () => {
    const purge = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('db down'));
    const { ctrl } = build({ delete: jest.fn(), purge });
    const res = { status: jest.fn() } as any;
    const out: any = await ctrl.deleteRecordsBulk('p', 'note', { ids: ['a', 'b', 'c'], purge: true }, res);
    expect(res.status).toHaveBeenCalledWith(207);
    expect(out).toMatchObject({ deleted: 1, purged: true, failedId: 'b' });
    expect(purge).toHaveBeenCalledTimes(2);
    await expect(ctrl.deleteRecordsBulk('p', 'note', { ids: [] }, res)).rejects.toBeInstanceOf(BadRequestException);
    await expect(ctrl.deleteRecordsBulk('p', 'note', { ids: ['a'], purge: 'yes' }, res)).rejects.toBeInstanceOf(BadRequestException);
    const noPurge = build({ delete: jest.fn(), purge: undefined });
    await expect(noPurge.ctrl.deleteRecordsBulk('p', 'note', { ids: ['a'], purge: true }, res)).rejects.toBeInstanceOf(NotImplementedException);
  });

  it('entity update changes only displayName/description', async () => {
    const { ctrl, svc } = build({});
    const upd = jest.fn(async (_p: string, _e: string, patch: any) => ({ logicalName: 'note', ...patch }));
    (svc as any).updateEntityDefinition = upd;
    expect(await ctrl.updateEntity('p', 'note', { displayName: ' Notes ', description: null })).toEqual({
      logicalName: 'note',
      displayName: 'Notes',
      description: null,
    });
    await expect(ctrl.updateEntity('p', 'note', { logicalName: 'x' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(ctrl.updateEntity('p', 'note', {})).rejects.toBeInstanceOf(BadRequestException);
    await expect(ctrl.updateEntity('p', 'note', { displayName: '' })).rejects.toBeInstanceOf(BadRequestException);
    expect(upd).toHaveBeenCalledTimes(1);
  });
});

describe('DataEngineController soft-deleted documents (#581)', () => {
  it('lists soft-deleted documents with includeDeleted=true as well as includeSoftDeleted=true', async () => {
    const query = jest.fn().mockResolvedValue({ data: [], total: 0 });
    const { ctrl } = build({ query });
    await ctrl.listRecords('p', 'note', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'true');
    expect(query.mock.calls[0][0].includeSoftDeleted).toBe(true);
    await ctrl.listRecords('p', 'note', undefined, undefined, undefined, undefined, 'true');
    expect(query.mock.calls[1][0].includeSoftDeleted).toBe(true);
    await ctrl.listRecords('p', 'note');
    expect(query.mock.calls[2][0].includeSoftDeleted).toBe(false);
  });

  it('deleteEntity?purgeDeleted=true purges the soft-deleted documents, then deletes the entity', async () => {
    let left = [{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }];
    const purge = jest.fn(async (id: string) => {
      left = left.filter((d) => d._id !== id);
    });
    const query = jest.fn(async () => ({ data: [...left], total: left.length }));
    const { ctrl, svc } = build({ query, purge, count: jest.fn().mockResolvedValue(0) });
    const del = jest.fn();
    (svc as any).deleteEntityDefinition = async (_p: string, _e: string, count: () => Promise<number>) => {
      if ((await count()) > 0) throw new ConflictException('still holds documents');
      del();
    };
    await ctrl.deleteEntity('p', 'note', 'true');
    expect(purge.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'c']);
    expect(del).toHaveBeenCalledTimes(1);
  });

  it('never purges when a live document exists: the entity stays and the answer is 409', async () => {
    const purge = jest.fn();
    const query = jest.fn().mockResolvedValue({ data: [{ _id: 'live' }], total: 1 });
    const { ctrl, svc } = build({ query, purge, count: jest.fn().mockResolvedValue(1) });
    (svc as any).deleteEntityDefinition = async (_p: string, _e: string, count: () => Promise<number>) => {
      if ((await count()) > 0) throw new ConflictException('still holds documents');
    };
    await expect(ctrl.deleteEntity('p', 'note', 'true')).rejects.toBeInstanceOf(ConflictException);
    expect(purge).not.toHaveBeenCalled();
  });

  it('rejects a purgeDeleted value that is not true or false', async () => {
    const { ctrl } = build({});
    await expect(ctrl.deleteEntity('p', 'note', 'yes')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('DataEngineController.renameEntity', () => {
  it('passes the new name to the service and returns the renamed entity', async () => {
    const renameEntityDefinition = jest.fn(async () => ({ logicalName: 'purchases' }));
    const ctrl = new DataEngineController({ isAvailable: () => true, assertEntityRenameEnabled: jest.fn(), renameEntityDefinition } as any, {} as any);
    await expect(ctrl.renameEntity('p1', 'orders', { name: 'purchases' })).resolves.toEqual({ logicalName: 'purchases' });
    expect(renameEntityDefinition).toHaveBeenCalledWith('p1', 'orders', 'purchases');
  });

  it('answers 503 while the engine is down, and keeps a 409 from the service', async () => {
    const down = new DataEngineController({ isAvailable: () => false, assertEntityRenameEnabled: jest.fn() } as any, {} as any);
    expect(((await down.renameEntity('p1', 'orders', { name: 'x' }).catch((e) => e)) as any).getStatus()).toBe(503);
    const taken = new DataEngineController(
      { isAvailable: () => true, assertEntityRenameEnabled: jest.fn(), renameEntityDefinition: jest.fn().mockRejectedValue(new ConflictException('taken')) } as any,
      {} as any,
    );
    expect(((await taken.renameEntity('p1', 'orders', { name: 'x' }).catch((e) => e)) as any).getStatus()).toBe(409);
  });

  it('answers 403 before anything else while the switch is off', async () => {
    const renameEntityDefinition = jest.fn();
    const ctrl = new DataEngineController(
      {
        isAvailable: () => false,
        assertEntityRenameEnabled: () => { throw new ForbiddenException('Entity rename is not enabled for this installation yet.'); },
        renameEntityDefinition,
      } as any,
      {} as any,
    );
    const err: any = await ctrl.renameEntity('p1', 'orders', { name: 'x' }).catch((e) => e);
    expect(err.getStatus()).toBe(403);
    expect(err.message).toBe('Entity rename is not enabled for this installation yet.');
    expect(renameEntityDefinition).not.toHaveBeenCalled();
  });

  it('points the PATCH refusal of a logicalName change to the rename route', async () => {
    const ctrl = new DataEngineController({} as any, {} as any);
    const err: any = await ctrl.updateEntity('p1', 'orders', { logicalName: 'x' }).catch((e) => e);
    expect(err.message).toContain('entities/:entity/rename');
  });
});
