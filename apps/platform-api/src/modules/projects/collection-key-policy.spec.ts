import { BadRequestException } from '@nestjs/common';
import { CollectionService } from './collection.service';
import { PublicCollectionApiService } from './public-collection-api.service';
import {
  assertSafeKeys,
  commentEnforcesKeys,
  findUnsafeKey,
  markStrictKeysSql,
  STRICT_KEYS_MARKER,
} from './collection-key-policy';

function buildCollections(comment: string | null) {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('obj_description')) return { rows: [{ comment }] };
    if (sql.startsWith('INSERT') || sql.trimStart().startsWith('UPDATE')) {
      return { rows: [{ id: '00000000-0000-0000-0000-000000000001', data: {} }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const pool = { connect: async () => ({ query, release: jest.fn() }), end: jest.fn() };
  const realtime = { publishChange: jest.fn() };
  const svc = new CollectionService({} as any, {} as any, realtime as any);
  jest.spyOn(svc as any, 'getProjectPool').mockResolvedValue({ pool, project: {} });
  const sql = () => query.mock.calls.map((c) => c[0] as string);
  return { svc, query, sql };
}

const DOC_ID = '00000000-0000-0000-0000-000000000001';

describe('document keys with "." or a leading "$" (#446)', () => {
  it('finds the first unsafe key, also nested and inside arrays', () => {
    expect(findUnsafeKey({ a: 1, b: { c: [1, { d: 2 }] } })).toBeNull();
    expect(findUnsafeKey({ 'a.b': 1 })).toBe('a.b');
    expect(findUnsafeKey({ $set: { a: 1 } })).toBe('$set');
    expect(findUnsafeKey({ a: { b: [{ ok: 1 }, { 'x.y': 2 }] } })).toBe('a.b[1].x.y');
    expect(findUnsafeKey({ price$: 1, a: 'x.y', b: '$v' })).toBeNull();
  });

  it('answers a 400 that names the key', () => {
    expect(() => assertSafeKeys([{ ok: 1 }, { 'a.b': 1 }])).toThrow(BadRequestException);
    expect(() => assertSafeKeys([{ 'a.b': 1 }])).toThrow('Document key "a.b" is not allowed');
    expect(() => assertSafeKeys([{ ok: { fine: true } }])).not.toThrow();
  });

  it('recognises the marker only where it is written', () => {
    expect(commentEnforcesKeys(STRICT_KEYS_MARKER)).toBe(true);
    expect(commentEnforcesKeys(null)).toBe(false);
    expect(commentEnforcesKeys('my notes')).toBe(false);
    expect(markStrictKeysSql('"nosql"."orders"')).toBe(`COMMENT ON TABLE "nosql"."orders" IS '${STRICT_KEYS_MARKER}'`);
  });

  it('marks a collection created from now on', async () => {
    const { svc, sql } = buildCollections(null);
    jest.spyOn(require('./name-clash'), 'collectionNameClash').mockResolvedValue(null);
    await svc.createCollection('p1', 'orders');
    expect(sql()).toContain(markStrictKeysSql('"nosql"."orders"'));
  });

  describe('a collection created from now on (marked)', () => {
    it('refuses an insert, an update and a replace with such a key, writing nothing', async () => {
      const { svc, sql } = buildCollections(STRICT_KEYS_MARKER);
      await expect(svc.insertDocument('p1', 'orders', [{ ok: 1 }, { 'a.b': 1 }])).rejects.toThrow('"a.b" is not allowed');
      await expect(svc.updateDocument('p1', 'orders', DOC_ID, { $inc: 1 })).rejects.toThrow('"$inc" is not allowed');
      await expect(svc.replaceDocument('p1', 'orders', DOC_ID, { x: { 'y.z': 1 } })).rejects.toThrow(BadRequestException);
      expect(sql().some((s) => /^\s*(INSERT|UPDATE)/.test(s))).toBe(false);
    });

    it('still accepts plain keys', async () => {
      const { svc } = buildCollections(STRICT_KEYS_MARKER);
      await expect(svc.insertDocument('p1', 'orders', { a: { b: 1 } })).resolves.toHaveLength(1);
    });
  });

  it('keeps accepting such keys in a collection made before this release (no marker)', async () => {
    const { svc, sql } = buildCollections(null);
    await svc.insertDocument('p1', 'orders', { 'a.b': 1, $x: 2 });
    await svc.updateDocument('p1', 'orders', DOC_ID, { 'c.d': 1 });
    await svc.replaceDocument('p1', 'orders', DOC_ID, { $e: 1 });
    expect(sql().filter((s) => /^\s*(INSERT|UPDATE)/.test(s))).toHaveLength(3);
  });

  describe('public collection API', () => {
    function buildPublic(comment: string | null) {
      const query = jest.fn(async (sql: string) => {
        if (sql.includes('obj_description')) return { rows: [{ comment }] };
        if (/^\s*(INSERT|UPDATE)/.test(sql)) return { rows: [{ id: DOC_ID }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      });
      const svc = new PublicCollectionApiService({} as any, {} as any, {} as any, {} as any);
      jest.spyOn(svc as any, 'withRls').mockImplementation(async (...args: any[]) => args[2]({ query }));
      jest.spyOn(svc as any, 'publish').mockResolvedValue(undefined);
      const ctx = { role: 'service_role' } as any;
      return { svc, query, ctx };
    }

    it('refuses in a marked collection', async () => {
      const { svc, ctx, query } = buildPublic(STRICT_KEYS_MARKER);
      await expect(svc.insertDocuments('p1', 'orders', { 'a.b': 1 }, true, ctx)).rejects.toThrow('"a.b" is not allowed');
      await expect(svc.updateDocument('p1', 'orders', DOC_ID, { $x: 1 }, true, ctx)).rejects.toThrow(BadRequestException);
      await expect(svc.replaceDocument('p1', 'orders', DOC_ID, { $x: 1 }, true, ctx)).rejects.toThrow(BadRequestException);
      expect(query.mock.calls.some((c) => /^\s*(INSERT|UPDATE)/.test(c[0] as string))).toBe(false);
    });

    it('accepts in an older collection', async () => {
      const { svc, ctx } = buildPublic(null);
      await expect(svc.insertDocuments('p1', 'orders', { 'a.b': 1 }, true, ctx)).resolves.toHaveLength(1);
    });
  });
});
