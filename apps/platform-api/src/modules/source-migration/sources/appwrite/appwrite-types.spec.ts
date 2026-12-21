import { ExactNumber } from '../rest-collections/exact-json';
import { buildRestSchema, restCopyLine } from '../rest-collections/rest-schema';
import { mapAppwriteAttribute, mapAppwriteIndex, readAttribute, readCollection, relationIds, relationIsSingle, type AwAttribute } from './appwrite-types';
import { attr, awCollection, awIndex } from './fake-appwrite.testing-spec';

const a = (key: string, type: string, extra: Record<string, unknown> = {}): AwAttribute => readAttribute(attr(key, type, extra))!;
const none = new Map<string, { table: string; idColumn: string }>();

describe('attribute types', () => {
  it.each([
    [a('title', 'string', { size: 255 }), 'varchar(255)', 'text'],
    [a('body', 'string', { size: 100_000_000 }), 'text', 'text'],
    [a('mail', 'string', { size: 254, format: 'email' }), 'varchar(254)', 'text'],
    [a('mood', 'string', { size: 5, format: 'enum', elements: ['sad', 'happy'] }), 'varchar(5)', 'text'],
    [a('n', 'integer', { min: -9223372036854775808, max: 9223372036854775807 }), 'bigint', 'integer'],
    [a('price', 'double'), 'double precision', 'float'],
    [a('ok', 'boolean'), 'boolean', 'boolean'],
    [a('at', 'datetime', { format: 'datetime' }), 'timestamptz', 'timestamptz'],
    [a('tags', 'string', { size: 32, array: true }), 'varchar(32)[]', 'text[]'],
    [a('scores', 'integer', { array: true }), 'bigint[]', 'integer[]'],
    [a('flags', 'boolean', { array: true }), 'boolean[]', 'boolean[]'],
    [a('when', 'datetime', { array: true }), 'timestamptz[]', 'timestamptz[]'],
    [a('spot', 'point'), 'jsonb', 'jsonb'],
    [a('area', 'polygon'), 'jsonb', 'jsonb'],
  ])('%#: %p becomes %s', (attribute, pgType, kind) => {
    const m = mapAppwriteAttribute(attribute, none);
    expect(m.column).toMatchObject({ name: attribute.key, source: attribute.key, pgType, kind });
    expect(m.warning).toBeUndefined();
  });

  it('an unknown type becomes jsonb with a warning; an attribute that is not available is left out with a note', () => {
    expect(mapAppwriteAttribute(a('x', 'vector'), none)).toMatchObject({ column: { pgType: 'jsonb' }, warning: expect.stringMatching(/vector are copied as jsonb/) });
    const m = mapAppwriteAttribute(a('y', 'string', { status: 'processing', size: 10 }), none);
    expect(m.column).toBeUndefined();
    expect(m.note?.reason).toMatch(/processing/);
  });
});

describe('relationships', () => {
  it.each([
    ['oneToOne', 'parent', true],
    ['oneToOne', 'child', true],
    ['manyToOne', 'parent', true],
    ['manyToOne', 'child', false],
    ['oneToMany', 'parent', false],
    ['oneToMany', 'child', true],
    ['manyToMany', 'parent', false],
  ])('%s on the %s side holds one document: %s', (relationType, side, single) => {
    expect(relationIsSingle({ relationType, side })).toBe(single);
  });

  it('one document: text with a foreign key when the collection comes too; the child side carries onDelete', () => {
    const targets = new Map([['authors', { table: 'authors', idColumn: 'id' }]]);
    const child = a('author', 'relationship', { relatedCollection: 'authors', relationType: 'oneToMany', side: 'child', onDelete: 'cascade' });
    expect(mapAppwriteAttribute(child, targets)).toMatchObject({
      column: { pgType: 'text', kind: 'text', emptyIsNull: true },
      foreignKey: { column: 'author', refTable: 'authors', refColumn: 'id', onDelete: 'CASCADE' },
    });
    const restrict = a('author', 'relationship', { relatedCollection: 'authors', relationType: 'oneToMany', side: 'child', onDelete: 'restrict' });
    expect(mapAppwriteAttribute(restrict, targets).foreignKey?.onDelete).toBe('RESTRICT');
    const parent = a('editor', 'relationship', { relatedCollection: 'authors', relationType: 'manyToOne', side: 'parent', onDelete: 'cascade' });
    expect(mapAppwriteAttribute(parent, targets).foreignKey?.onDelete).toBe('SET NULL');
    const away = mapAppwriteAttribute(a('owner', 'relationship', { relatedCollection: 'users', relationType: 'manyToOne', side: 'parent' }), targets);
    expect(away.foreignKey).toBeUndefined();
    expect(away.note?.kind).toBe('foreign key');
  });

  it('several documents: text[] of ids without a foreign key', () => {
    const m = mapAppwriteAttribute(a('posts', 'relationship', { relatedCollection: 'posts', relationType: 'oneToMany', side: 'parent' }), new Map([['posts', { table: 'posts', idColumn: 'id' }]]));
    expect(m).toMatchObject({ column: { pgType: 'text[]', kind: 'text[]' }, note: { kind: 'foreign key' } });
    expect(m.foreignKey).toBeUndefined();
  });

  it('reads a relationship value as ids, expanded or not', () => {
    expect(relationIds('a1', true)).toBe('a1');
    expect(relationIds({ $id: 'a1', name: 'Ada', posts: [{ $id: 'p1' }] }, true)).toBe('a1');
    expect(relationIds(null, true)).toBeNull();
    expect(relationIds([], true)).toBeNull();
    expect(relationIds([{ $id: 'a1' }, 'a2'], false)).toEqual(['a1', 'a2']);
    expect(() => relationIds(['a1', 'a2'], true)).toThrow(/several/);
    expect(() => relationIds(5, true)).toThrow(/could not be read/);
    expect(() => relationIds([{ id: 'x' }], false)).toThrow(/could not be read/);
  });
});

describe('indexes', () => {
  const cols = new Map([['$id', 'id'], ['$createdAt', 'created_at'], ['title', 'title'], ['views', 'views']]);
  it('key and unique indexes come across with their order', () => {
    expect(mapAppwriteIndex(readCollection(awCollection('c', 'c', [], [awIndex('by_title', 'unique', ['title'])]), 'main')!.indexes[0], cols)).toEqual({
      index: { name: 'by_title', unique: true, columns: [{ name: 'title' }] },
    });
    const ix = readCollection(awCollection('c', 'c', [], [awIndex('recent', 'key', ['$createdAt', 'views'], ['DESC', null])]), 'main')!.indexes[0];
    expect(mapAppwriteIndex(ix, cols)).toEqual({ index: { name: 'recent', unique: false, columns: [{ name: 'created_at', desc: true }, { name: 'views' }] } });
  });

  it.each([
    [awIndex('ft', 'fulltext', ['title']), /Full-text/],
    [awIndex('sp', 'spatial', ['title']), /spatial are not migrated/],
    [{ ...awIndex('p', 'key', ['title']), status: 'failed' }, /failed/],
    [awIndex('gone', 'key', ['missing']), /not copied/],
  ])('%#: reports %p', (raw, reason) => {
    const ix = readCollection(awCollection('c', 'c', [], [raw]), 'main')!.indexes[0];
    const r = mapAppwriteIndex(ix, cols);
    expect('reason' in r && r.reason).toMatch(reason);
  });
});

describe('schema and values end to end', () => {
  it('writes the table, keeps every digit of a bigint and the ids of a relationship', () => {
    const plan = buildRestSchema([
      {
        name: 'posts', source: 'main/posts',
        columns: [
          { name: 'id', source: '$id', pgType: 'text', kind: 'text', notNull: true },
          { name: 'n', source: 'n', pgType: 'bigint', kind: 'integer' },
          { name: 'tags', source: 'tags', pgType: 'varchar(32)[]', kind: 'text[]' },
          { name: 'author', source: 'author', pgType: 'text', kind: 'text', emptyIsNull: true },
        ],
        primaryKey: ['id'], indexes: [], foreignKeys: [],
      },
    ]);
    expect(plan.statements[0]).toContain('"tags" varchar(32)[]');
    expect(restCopyLine(plan.mappings.get('posts')!, { $id: 'p1', n: new ExactNumber('9223372036854775807'), tags: ['a', 'b"c'], author: 'a1' })).toBe(
      'p1\t9223372036854775807\t{"a","b\\\\"c"}\ta1\n',
    );
  });
});
