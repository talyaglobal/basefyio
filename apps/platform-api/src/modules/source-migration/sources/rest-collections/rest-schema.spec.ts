import { filterSchemaObjects, filterSchemaStatements, foreignKeyName, schemaStatementTable } from '../../../projects/migration-table-selection.util';
import { isDeferredStatement } from '../../targets/relational-target';
import { ExactNumber, exactJsonText, parseExactJson } from './exact-json';
import { buildRestSchema, restCopyLine, restCopyValue, RestValueError, type RestColumn, type RestTable } from './rest-schema';

const col = (name: string, pgType: string, kind: RestColumn['kind'], extra: Partial<RestColumn> = {}): RestColumn => ({ name, source: name, pgType, kind, ...extra });

describe('exact JSON', () => {
  it('keeps integers beyond 2^53 and long decimals as the server wrote them', () => {
    const v = parseExactJson('{"big":12345678901234567890,"small":42,"f":1.5,"long":0.12345678901234567,"arr":[9007199254740993]}') as any;
    expect(v.big).toBeInstanceOf(ExactNumber);
    expect(v.big.text).toBe('12345678901234567890');
    expect(v.small).toBe(42);
    expect(v.f).toBe(1.5);
    expect(v.long.text).toBe('0.12345678901234567');
    expect(exactJsonText(v)).toBe('{"big":12345678901234567890,"small":42,"f":1.5,"long":0.12345678901234567,"arr":[9007199254740993]}');
  });
});

describe('values as COPY text', () => {
  it('text keeps tabs, newlines and backslashes (escaped), and refuses a NUL or a lone surrogate', () => {
    const c = col('t', 'text', 'text');
    expect(restCopyValue(c, 'a\tb\nc\\d ü')).toBe('a\\tb\\nc\\\\d ü');
    expect(restCopyValue(c, '')).toBe('');
    expect(restCopyValue(c, null)).toBe('\\N');
    expect(() => restCopyValue(c, 'x\u0000y')).toThrow(RestValueError);
    expect(() => restCopyValue(c, 'x\ud800y')).toThrow(/Unicode/);
    expect(() => restCopyValue(c, { a: 1 })).toThrow(/not text/);
  });

  it('numbers, integers and booleans exactly', () => {
    expect(restCopyValue(col('n', 'double precision', 'float'), 1.5)).toBe('1.5');
    expect(restCopyValue(col('n', 'double precision', 'float'), -0)).toBe('-0');
    expect(restCopyValue(col('i', 'bigint', 'integer'), new ExactNumber('9223372036854775807'))).toBe('9223372036854775807');
    expect(() => restCopyValue(col('i', 'bigint', 'integer'), new ExactNumber('9223372036854775808'))).toThrow(/integer/);
    expect(() => restCopyValue(col('i', 'bigint', 'integer'), 1.5)).toThrow(/integer/);
    expect(restCopyValue(col('b', 'boolean', 'boolean'), false)).toBe('f');
    expect(() => restCopyValue(col('b', 'boolean', 'boolean'), 'yes')).toThrow(/boolean/);
  });

  it('dates in both API spellings; an empty date is NULL where the source keeps "" for none', () => {
    const c = col('d', 'timestamptz', 'timestamptz', { emptyIsNull: true });
    expect(restCopyValue(c, '2024-05-06 07:08:09.123Z')).toBe('2024-05-06 07:08:09.123Z');
    expect(restCopyValue(c, '2024-05-06T07:08:09.123+00:00')).toBe('2024-05-06T07:08:09.123+00:00');
    expect(restCopyValue(c, '')).toBe('\\N');
    expect(() => restCopyValue(c, 'yesterday')).toThrow(/date/);
    expect(restCopyValue(col('r', 'text', 'text', { emptyIsNull: true }), '')).toBe('\\N');
  });

  it('lists become PostgreSQL arrays, every element quoted', () => {
    expect(restCopyValue(col('a', 'text[]', 'text[]'), ['a', 'b"c', 'd\\e', 'x,y', null])).toBe('{"a","b\\\\"c","d\\\\\\\\e","x,y",NULL}');
    expect(restCopyValue(col('a', 'text[]', 'text[]'), [])).toBe('{}');
    expect(restCopyValue(col('a', 'bigint[]', 'integer[]'), [1, new ExactNumber('9007199254740993')])).toBe('{"1","9007199254740993"}');
    expect(() => restCopyValue(col('a', 'text[]', 'text[]'), 'a')).toThrow(/not a list/);
  });

  it('json as jsonb text with every digit; a NUL inside is refused', () => {
    const c = col('j', 'jsonb', 'jsonb');
    expect(restCopyValue(c, parseExactJson('{"a":[1,"t\\tx"],"big":12345678901234567890}'))).toBe('{"a":[1,"t\\\\tx"],"big":12345678901234567890}');
    expect(restCopyValue(c, null)).toBe('\\N');
    expect(() => restCopyValue(c, { k: 'a\u0000' })).toThrow(/NUL/);
  });

  it('a record is one line in column order; a missing key is NULL', () => {
    const cols = [col('id', 'text', 'text'), col('n', 'double precision', 'float'), col('x', 'text', 'text')];
    expect(restCopyLine(cols, { id: 'abc', n: 2, extra: 'ignored' })).toBe('abc\t2\t\\N\n');
    expect(() => restCopyLine(cols, [] as any)).toThrow(RestValueError);
  });
});

describe('the schema', () => {
  const authors: RestTable = {
    name: 'authors', source: 'authors',
    columns: [col('id', 'text', 'text', { notNull: true }), col('name', 'text', 'text'), col('created', 'timestamptz', 'timestamptz', { defaultNow: true })],
    primaryKey: ['id'],
    indexes: [{ name: 'idx_authors_name', unique: true, columns: [{ name: 'name' }] }],
    foreignKeys: [],
  };
  const posts: RestTable = {
    name: 'posts', source: 'posts',
    columns: [col('id', 'text', 'text', { notNull: true }), col('author', 'text', 'text'), col('Title "x"', 'text', 'text'), col('tags', 'text[]', 'text[]')],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_posts_title', unique: false, columns: [{ name: 'Title "x"', desc: true }] },
      { name: 'idx_email', unique: true, columns: [{ name: 'author' }], whereNotEmpty: 'author' },
      { name: 'idx_gone', unique: false, columns: [{ name: 'nope' }] },
    ],
    foreignKeys: [
      { name: '', column: 'author', refTable: 'authors', refColumn: 'id', onDelete: 'CASCADE' },
      { name: '', column: 'author', refTable: 'not_copied', refColumn: 'id', onDelete: 'SET NULL' },
    ],
    notes: [{ kind: 'column behaviour', name: 'posts.updated', reason: 'set on update' }],
    warnings: ['w1'],
  };

  it('writes tables, indexes and foreign keys in dump form, names always quoted', () => {
    const plan = buildRestSchema([authors, posts]);
    expect(plan.statements).toEqual([
      'CREATE TABLE public."authors" ("id" text NOT NULL, "name" text, "created" timestamptz DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "authors_pkey" PRIMARY KEY ("id"))',
      'CREATE TABLE public."posts" ("id" text NOT NULL, "author" text, "Title ""x""" text, "tags" text[], CONSTRAINT "posts_pkey" PRIMARY KEY ("id"))',
      'CREATE UNIQUE INDEX "idx_authors_name" ON public."authors" USING btree ("name")',
      'CREATE INDEX "idx_posts_title" ON public."posts" USING btree ("Title ""x""" DESC)',
      'CREATE UNIQUE INDEX "idx_email" ON public."posts" USING btree ("author") WHERE ("author" <> \'\')',
      'ALTER TABLE ONLY public."posts" ADD CONSTRAINT "posts_author_fkey" FOREIGN KEY ("author") REFERENCES public."authors"("id") ON DELETE CASCADE',
    ]);
    expect(plan.mappings.get('posts')!.map((c) => c.name)).toEqual(['id', 'author', 'Title "x"', 'tags']);
    expect(plan.notMigrated.map((e) => [e.kind, e.name])).toEqual([
      ['column behaviour', 'posts.updated'],
      ['index', 'posts.idx_gone'],
      ['foreign key', 'posts.author'],
    ]);
    expect(plan.warnings).toEqual(['w1']);
  });

  it('the statements are read by the shared schema steps as a dump would be: per table, keys deferred, indexes optional', () => {
    const { statements } = buildRestSchema([authors, posts]);
    expect(statements.map(schemaStatementTable)).toEqual(['authors', 'posts', 'authors', 'posts', 'posts', 'posts']);
    expect(statements.filter(isDeferredStatement)).toHaveLength(1);
    expect(foreignKeyName(statements[5])).toBe('posts_author_fkey');
    const picked = filterSchemaStatements(statements, new Set(['posts']));
    expect(picked.droppedForeignKeys).toEqual([{ from: 'posts', to: 'authors' }]);
    const chosen = filterSchemaObjects(statements, { includeIndexes: false, includeForeignKeys: true });
    expect(chosen.skippedIndexes).toBe(1);
  });

  it('skips a table whose names PostgreSQL cannot hold, and says why', () => {
    const long = { ...authors, name: 'x'.repeat(64) };
    const badCol = { ...authors, name: 'b', columns: [col('y'.repeat(70), 'text', 'text')] };
    const empty = { ...authors, name: 'e', columns: [] };
    const plan = buildRestSchema([long, badCol, empty]);
    expect(plan.statements).toEqual([]);
    expect(plan.skippedTables.map((s) => s.name)).toEqual(['x'.repeat(64), 'b', 'e']);
    expect(plan.notMigrated.every((e) => e.kind === 'table')).toBe(true);
  });
});
