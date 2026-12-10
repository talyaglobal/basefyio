import { describe, expect, it } from 'vitest';
import { chunkDocuments, collectAll, importChunks, parseImportFile, withoutEnvelope } from '../data-transfer';

const docs = (n: number) => Array.from({ length: n }, (_, i) => ({ i }));

describe('data transfer (#175)', () => {
  it('drops the engine fields and keeps the data, underscore names of the user included', () => {
    expect(withoutEnvelope({ _id: '1', _version: 2, _createdAt: 'x', _note: 'mine', name: 'a' })).toEqual({
      _note: 'mine',
      name: 'a',
    });
  });

  it('reads every page', async () => {
    const all = docs(2500);
    const got = await collectAll(async (offset, limit) => ({ rows: all.slice(offset, offset + limit), total: all.length }));
    expect(got).toHaveLength(2500);
  });

  it('stops when a page comes back empty', async () => {
    const got = await collectAll(async (offset) => ({ rows: offset ? [] : docs(10), total: 20 }));
    expect(got).toHaveLength(10);
  });

  it('refuses more than it can hold', async () => {
    await expect(collectAll(async () => ({ rows: docs(1), total: 50_001 }))).rejects.toThrow('too many');
  });

  it('reads an array or a documents wrapper', () => {
    expect(parseImportFile('[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(parseImportFile('{"documents":[{"a":1}]}')).toEqual([{ a: 1 }]);
    expect(() => parseImportFile('nope')).toThrow('not valid JSON');
    expect(() => parseImportFile('[]')).toThrow('non-empty');
    expect(() => parseImportFile('[{}, 3]')).toThrow('Document 2');
  });

  it('splits by count and by size', () => {
    expect(chunkDocuments(docs(450)).map((c) => c.length)).toEqual([200, 200, 50]);
    const big = { s: 'x'.repeat(700_000) };
    expect(chunkDocuments([big, big, { a: 1 }]).map((c) => c.length)).toEqual([1, 2]);
  });

  it('reports how many are in and which document of the file failed', async () => {
    let call = 0;
    const res = await importChunks(docs(450), async (chunk) => {
      if (++call === 2) throw new Error('documents[3]: "name" is required');
      return { inserted: chunk.length };
    });
    expect(res).toEqual({ imported: 200, error: 'document 204: "name" is required' });
  });

  it('counts a partly written chunk', async () => {
    const res = await importChunks(docs(10), async () => ({ inserted: 4, error: 'disk' }));
    expect(res).toEqual({ imported: 4, error: 'Document 5: disk' });
  });
});
