import { buildRestSchema } from '../rest-collections/rest-schema';
import { pbCollection, pbUsers } from './fake-pocketbase.testing-spec';
import { isSecretField, mapPocketbaseField, parsePocketbaseIndex, readCollection, type PbField } from './pocketbase-types';

const f = (over: Partial<PbField>): PbField => ({
  name: 'x', type: 'text', system: false, hidden: false, required: false, maxSelect: null, collectionId: null, cascadeDelete: false, onCreate: false, onUpdate: false, primaryKey: false, ...over,
});

describe('field types', () => {
  const targets = new Map([['pbc_authors', 'authors']]);
  it.each([
    ['text', {}, 'text'],
    ['editor', {}, 'text'],
    ['email', {}, 'text'],
    ['url', {}, 'text'],
    ['number', {}, 'double precision'],
    ['bool', {}, 'boolean'],
    ['date', {}, 'timestamptz'],
    ['autodate', {}, 'timestamptz'],
    ['select', { maxSelect: 1 }, 'text'],
    ['select', { maxSelect: 3 }, 'text[]'],
    ['json', {}, 'jsonb'],
    ['file', { maxSelect: 1 }, 'text'],
    ['file', { maxSelect: 5 }, 'text[]'],
    ['relation', { maxSelect: 1, collectionId: 'pbc_authors' }, 'text'],
    ['relation', { maxSelect: 4, collectionId: 'pbc_authors' }, 'text[]'],
    ['geoPoint', {}, 'jsonb'],
    ['vector', {}, 'jsonb'],
  ] as const)('%s %p → %s', (type, extra, pgType) => {
    expect(mapPocketbaseField(f({ type, ...extra }), targets).column?.pgType).toBe(pgType);
  });

  it('the id is the text primary key; empty dates and single relations are NULL', () => {
    expect(mapPocketbaseField(f({ name: 'id', type: 'text', primaryKey: true, system: true }), new Map()).column).toMatchObject({ pgType: 'text', notNull: true });
    expect(mapPocketbaseField(f({ type: 'date' }), new Map()).column?.emptyIsNull).toBe(true);
    expect(mapPocketbaseField(f({ type: 'relation', maxSelect: 1 }), new Map()).column?.emptyIsNull).toBe(true);
  });

  it('a single relation to a migrated collection gets a foreign key with PocketBase\'s delete behaviour; others are noted', () => {
    const targets = new Map([['pbc_a', 'authors']]);
    expect(mapPocketbaseField(f({ name: 'author', type: 'relation', maxSelect: 1, collectionId: 'pbc_a', cascadeDelete: true }), targets).foreignKey).toMatchObject({
      column: 'author', refTable: 'authors', refColumn: 'id', onDelete: 'CASCADE',
    });
    expect(mapPocketbaseField(f({ type: 'relation', maxSelect: 1, collectionId: 'pbc_a' }), targets).foreignKey?.onDelete).toBe('SET NULL');
    expect(mapPocketbaseField(f({ type: 'relation', maxSelect: 1, collectionId: 'pbc_a', required: true }), targets).foreignKey?.onDelete).toBe('NO ACTION');
    expect(mapPocketbaseField(f({ type: 'relation', maxSelect: 1, collectionId: 'pbc_other' }), targets).note?.kind).toBe('foreign key');
    expect(mapPocketbaseField(f({ type: 'relation', maxSelect: 9, collectionId: 'pbc_a' }), targets)).toMatchObject({ note: { kind: 'foreign key' } });
  });

  it('autodate: DEFAULT now when set on create; the update refresh is noted; an unknown type warns', () => {
    const created = mapPocketbaseField(f({ type: 'autodate', onCreate: true }), new Map());
    expect(created.column?.defaultNow).toBe(true);
    expect(created.note).toBeUndefined();
    expect(mapPocketbaseField(f({ type: 'autodate', onCreate: true, onUpdate: true }), new Map()).note?.kind).toBe('column behaviour');
    expect(mapPocketbaseField(f({ type: 'vector' }), new Map()).warning).toMatch(/vector are copied as jsonb/);
  });

  it('passwords and token keys are secret', () => {
    expect(isSecretField({ type: 'auth' }, f({ name: 'password', type: 'password' }))).toBe(true);
    expect(isSecretField({ type: 'auth' }, f({ name: 'tokenKey' }))).toBe(true);
    expect(isSecretField({ type: 'base' }, f({ name: 'tokenKey' }))).toBe(false);
    expect(isSecretField({ type: 'base' }, f({ name: 'pin', type: 'password' }))).toBe(true);
  });
});

describe('collections in both API shapes', () => {
  it('reads 0.23+ fields with their options', () => {
    const c = readCollection(pbCollection('pbc_1', 'posts', [{ name: 'tags', type: 'select', maxSelect: 3, values: ['a'] }], { listRule: '' }))!;
    expect(c).toMatchObject({ id: 'pbc_1', name: 'posts', type: 'base', system: false, rules: 1 });
    expect(c.fields.map((x) => x.name)).toEqual(['id', 'tags', 'created', 'updated']);
    expect(c.fields[1].maxSelect).toBe(3);
    expect(readCollection(pbUsers())!.fields.filter((x) => isSecretField({ type: 'auth' }, x)).map((x) => x.name)).toEqual(['password', 'tokenKey']);
  });

  it('reads the shape before 0.23 and adds the system fields it implies', () => {
    const c = readCollection({
      id: 'a1', name: 'members', type: 'auth', system: false, listRule: null,
      schema: [
        { name: 'friends', type: 'relation', options: { collectionId: 'a1', maxSelect: null, cascadeDelete: false } },
        { name: 'boss', type: 'relation', options: { collectionId: 'a1', maxSelect: 1 } },
        { name: 'level', type: 'number', options: { noDecimal: true } },
      ],
      indexes: [],
    })!;
    expect(c.fields.map((x) => x.name)).toEqual(['id', 'username', 'email', 'emailVisibility', 'verified', 'friends', 'boss', 'level', 'created', 'updated']);
    expect(c.fields.find((x) => x.name === 'friends')!.maxSelect).toBeGreaterThan(1);
    expect(c.fields.find((x) => x.name === 'boss')!.maxSelect).toBe(1);
    expect(c.fields[0]).toMatchObject({ primaryKey: true });
    expect(readCollection({ name: 'x' })).toBeNull();
    expect(readCollection(null)).toBeNull();
  });
});

describe('indexes', () => {
  it.each([
    ['CREATE UNIQUE INDEX `idx_a` ON `authors` (`name`)', { name: 'idx_a', unique: true, columns: [{ name: 'name' }] }],
    ['CREATE INDEX idx_b ON posts (title DESC, `views` ASC)', { name: 'idx_b', unique: false, columns: [{ name: 'title', desc: true }, { name: 'views' }] }],
    ['CREATE INDEX IF NOT EXISTS "idx_c" ON "posts" ("a" COLLATE BINARY)', { name: 'idx_c', unique: false, columns: [{ name: 'a' }] }],
    ["CREATE UNIQUE INDEX `idx_email_x` ON `users` (`email`) WHERE `email` != ''", { name: 'idx_email_x', unique: true, columns: [{ name: 'email' }], whereNotEmpty: 'email' }],
  ])('carries %s', (sql, index) => {
    expect(parsePocketbaseIndex(sql)).toEqual({ index });
  });

  it.each([
    ['CREATE INDEX `idx_l` ON `posts` (lower(title))', /expression/],
    ['CREATE INDEX `idx_n` ON `posts` (`title` COLLATE NOCASE)', /case-insensitive/],
    ['CREATE INDEX `idx_w` ON `posts` (`views`) WHERE `views` > 0', /partial/],
    ['DROP TABLE posts', /plain column/],
  ])('reports %s', (sql, reason) => {
    const r = parsePocketbaseIndex(sql);
    expect('reason' in r && r.reason).toMatch(reason);
  });

  it('names an index it cannot read by its index name, not by its statement', () => {
    expect(parsePocketbaseIndex('CREATE INDEX `idx_posts_lower` ON `posts` (lower(title))')).toMatchObject({ name: 'idx_posts_lower' });
    expect(parsePocketbaseIndex('CREATE UNIQUE INDEX IF NOT EXISTS "idx_q" ON "posts" (substr(a, 1))')).toMatchObject({ name: 'idx_q' });
  });

  it('an index on a field that is not copied (the token key) is left out of the schema, with a note', () => {
    const plan = buildRestSchema([
      {
        name: 'users', source: 'users',
        columns: [{ name: 'id', source: 'id', pgType: 'text', kind: 'text', notNull: true }, { name: 'email', source: 'email', pgType: 'text', kind: 'text' }],
        primaryKey: ['id'],
        indexes: [
          (parsePocketbaseIndex('CREATE UNIQUE INDEX `idx_tokenKey_u` ON `users` (`tokenKey`)') as any).index,
          (parsePocketbaseIndex("CREATE UNIQUE INDEX `idx_email_u` ON `users` (`email`) WHERE `email` != ''") as any).index,
        ],
        foreignKeys: [],
      },
    ]);
    expect(plan.statements[1]).toBe('CREATE UNIQUE INDEX "idx_email_u" ON public."users" USING btree ("email") WHERE ("email" <> \'\')');
    expect(plan.notMigrated).toEqual([expect.objectContaining({ kind: 'index', name: 'users.idx_tokenKey_u' })]);
  });
});
