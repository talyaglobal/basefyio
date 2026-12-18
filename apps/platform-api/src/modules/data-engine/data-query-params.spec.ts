import { BadRequestException } from '@nestjs/common';
import {
  parseBulkDocuments,
  parseBulkIds,
  parseFieldsParam,
  parseFilterParam,
  parsePagingParams,
  parseSortParam,
  projectDocument,
} from './data-query-params';

describe('data query params', () => {
  it('compiles the plain-object filter', () => {
    expect(parseFilterParam('{"grp":"g1"}')).toMatchObject({ type: 'field', operator: 'eq', value: 'g1' });
  });
  it('passes the AST format through', () => {
    const ast = { type: 'field', path: { path: 'grp' }, operator: 'eq', value: 'g1' };
    expect(parseFilterParam(JSON.stringify(ast))).toMatchObject(ast);
  });
  it('refuses an AST whose path or operator is not safe (SEC-1218-28)', () => {
    const evil = "x' OR EXISTS(SELECT 1 FROM projects) OR 'a'='b";
    const f = (path: unknown, operator = 'exists', value: unknown = true) =>
      JSON.stringify({ type: 'field', path: { path }, operator, value });
    expect(() => parseFilterParam(f(evil))).toThrow(BadRequestException);
    expect(() => parseFilterParam(f('a', 'drop'))).toThrow(BadRequestException);
    expect(() => parseFilterParam(f('a', 'exists', 'yes'))).toThrow(BadRequestException);
    expect(() => parseFilterParam(JSON.stringify({ type: 'and', conditions: [JSON.parse(f(evil))] }))).toThrow(BadRequestException);
    expect(() => parseFilterParam(JSON.stringify({ type: 'not', condition: JSON.parse(f(evil)) }))).toThrow(BadRequestException);
    expect(() => parseFilterParam(JSON.stringify({ type: 'field', path: 'a.b', operator: 'eq', value: 1, extra: 1 }))).not.toThrow();
  });
  it('rebuilds the AST so unknown keys do not pass through', () => {
    const out = parseFilterParam({ type: 'field', path: { path: 'a', junk: 1 }, operator: 'eq', value: 1, junk: 2 });
    expect(Object.keys(out).sort()).toEqual(['operator', 'path', 'type', 'value']);
  });
  it('takes an already-parsed object (request body) with the same grammar', () => {
    expect(parseFilterParam({ grp: 'g1' })).toEqual(parseFilterParam('{"grp":"g1"}'));
    expect(parseFilterParam({ age: { $gt: 3 } })).toMatchObject({ type: 'field', operator: 'gt', value: 3 });
    expect(parseFilterParam(undefined)).toBeUndefined();
    expect(parseFilterParam(null)).toBeUndefined();
    expect(() => parseFilterParam({ a: { $bad: 1 } })).toThrow(BadRequestException);
    expect(() => parseFilterParam(['a'])).toThrow(BadRequestException);
    expect(() => parseFilterParam(42)).toThrow(BadRequestException);
  });
  it('rejects bad filters with 400', () => {
    expect(() => parseFilterParam('{nope')).toThrow(BadRequestException);
    expect(() => parseFilterParam('{"a":{"$bad":1}}')).toThrow(BadRequestException);
  });
  it('accepts SDK sort array and object sort', () => {
    expect(parseSortParam('[{"path":"_createdAt","direction":"desc"}]')).toEqual([
      { path: { path: '_createdAt', isArrayPath: false }, direction: 'desc' },
    ]);
    expect(parseSortParam('{"a":-1}')).toEqual([{ path: { path: 'a', isArrayPath: false }, direction: 'desc' }]);
  });
  it('rejects invalid sort direction', () => {
    expect(() => parseSortParam('[{"path":"a","direction":"up"}]')).toThrow(BadRequestException);
  });
});

describe('paging params', () => {
  it('passes through nothing, plain numbers and a cursor', () => {
    expect(parsePagingParams()).toEqual({ limit: undefined, offset: undefined });
    expect(parsePagingParams('25', '50')).toEqual({ limit: 25, offset: 50 });
    expect(parsePagingParams('25', undefined, '75')).toEqual({ limit: 25, offset: 75 });
  });
  it.each([['0'], ['-1'], ['abc'], ['1.5'], ['1001']])('rejects limit=%s with 400', (v) => {
    expect(() => parsePagingParams(v)).toThrow(BadRequestException);
  });
  it('rejects a bad offset or cursor and both together', () => {
    expect(() => parsePagingParams(undefined, '-3')).toThrow(BadRequestException);
    expect(() => parsePagingParams(undefined, undefined, 'x')).toThrow(BadRequestException);
    expect(() => parsePagingParams(undefined, '1', '2')).toThrow(BadRequestException);
  });
});

describe('bulk documents', () => {
  it('accepts 1 to 500 objects', () => {
    expect(parseBulkDocuments([{ a: 1 }])).toEqual([{ a: 1 }]);
    expect(parseBulkDocuments(Array.from({ length: 500 }, () => ({})))).toHaveLength(500);
  });
  it('rejects empty, oversized, non-array and non-object items', () => {
    expect(() => parseBulkDocuments([])).toThrow(BadRequestException);
    expect(() => parseBulkDocuments(undefined)).toThrow(BadRequestException);
    expect(() => parseBulkDocuments(Array.from({ length: 501 }, () => ({})))).toThrow(BadRequestException);
    expect(() => parseBulkDocuments([{ a: 1 }, 'x'])).toThrow(/documents\[1\]/);
    expect(() => parseBulkDocuments([[1]])).toThrow(BadRequestException);
  });
});

describe('parseFieldsParam / projectDocument / parseBulkIds (#175)', () => {
  it('reads comma-separated paths and refuses junk', () => {
    expect(parseFieldsParam(undefined)).toBeUndefined();
    expect(parseFieldsParam(' ')).toBeUndefined();
    expect(parseFieldsParam('a, b.c,a')).toEqual(['a', 'b.c']);
    expect(() => parseFieldsParam('items[]')).toThrow(BadRequestException);
    expect(() => parseFieldsParam('a;drop')).toThrow(BadRequestException);
    expect(() => parseFieldsParam(Array.from({ length: 51 }, (_, i) => `f${i}`).join(','))).toThrow(BadRequestException);
  });
  it('keeps envelope fields and skips missing paths', () => {
    const doc = { _id: '1', _version: 1, a: 1, b: { c: 2, d: 3 }, e: null };
    expect(projectDocument(doc, ['b.c', 'zz', 'e', 'a.x'])).toEqual({ _id: '1', _version: 1, b: { c: 2 }, e: null });
    expect(projectDocument(doc, undefined)).toBe(doc);
  });
  it('bulk ids: 1-500 strings, duplicates dropped', () => {
    expect(parseBulkIds(['a', 'a', 'b'])).toEqual(['a', 'b']);
    expect(() => parseBulkIds([])).toThrow(BadRequestException);
    expect(() => parseBulkIds([1])).toThrow(BadRequestException);
    expect(() => parseBulkIds(Array.from({ length: 501 }, (_, i) => `i${i}`))).toThrow(BadRequestException);
  });
});
