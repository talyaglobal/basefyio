import { Binary, BSONRegExp, BSONSymbol, Code, DBRef, Decimal128, Double, Int32, Long, MaxKey, MinKey, ObjectId, Timestamp, UUID } from 'mongodb';
import {
  createdAtOf,
  displayId,
  idBracket,
  idFromKey,
  idKey,
  laterBracketCodes,
  MongoFieldStats,
  mongoDocumentToJson,
  rowIdFor,
  uuidV5,
  type MongoMappingIssue,
} from './mongodb-values';
import { INDEX_REASONS, MAX_INDEXES_PER_COLLECTION, planIndexes, TOO_MANY_COLLECTION_INDEXES } from './mongodb-indexes';
import { isMongoCollectionName, mongoCollectionNames } from './mongodb-naming';

const map = (doc: Record<string, unknown>) => {
  const issues: MongoMappingIssue[] = [];
  return { out: mongoDocumentToJson(doc, issues), issues };
};

describe('BSON to JSON', () => {
  it('maps every documented type', () => {
    const oid = new ObjectId('64b7f0c2a1b2c3d4e5f60718');
    const { out, issues } = map({
      _id: oid,
      price: Decimal128.fromString('12345678901234567890.123'),
      at: new Date('2024-01-02T03:04:05.000Z'),
      small: 42n,
      big: 9007199254740993n,
      neg: -9007199254740993n,
      long: Long.fromString('12'),
      i32: new Int32(7),
      dbl: new Double(1.5),
      bin: new Binary(Buffer.from('hello')),
      uuid: new UUID('0f8fad5b-d9cb-469f-a165-70867728950e'),
      ts: new Timestamp({ t: 1700000000, i: 3 }),
      re: new BSONRegExp('^a.c$', 'im'),
      nativeRe: /x+/g,
      sym: new BSONSymbol('s'),
      ref: new DBRef('users', oid, 'other'),
      nested: { deep: [1, 'two', { three: oid }] },
      nothing: null,
      undef: undefined,
      flag: true,
    });
    expect(out).toEqual({
      _id: '64b7f0c2a1b2c3d4e5f60718',
      price: '12345678901234567890.123',
      at: '2024-01-02T03:04:05.000Z',
      small: 42,
      big: '9007199254740993',
      neg: '-9007199254740993',
      long: 12,
      i32: 7,
      dbl: 1.5,
      bin: Buffer.from('hello').toString('base64'),
      uuid: '0f8fad5b-d9cb-469f-a165-70867728950e',
      ts: { t: 1700000000, i: 3 },
      re: '/^a.c$/im',
      nativeRe: '/x+/g',
      sym: 's',
      ref: { collection: 'users', id: '64b7f0c2a1b2c3d4e5f60718', db: 'other' },
      nested: { deep: [1, 'two', { three: '64b7f0c2a1b2c3d4e5f60718' }] },
      nothing: null,
      undef: null,
      flag: true,
    });
    expect(issues).toEqual([
      { kind: 'long', path: 'big' },
      { kind: 'long', path: 'neg' },
    ]);
  });

  it('reports NaN, Infinity and invalid dates, and keeps a text form', () => {
    const { out, issues } = map({ a: NaN, b: new Double(Infinity), c: -Infinity, d: new Date(NaN) });
    expect(out).toEqual({ a: 'NaN', b: 'Infinity', c: '-Infinity', d: null });
    expect(issues.map((i) => i.kind)).toEqual(['double', 'double', 'double', 'date']);
  });

  it('leaves out Code, MinKey and MaxKey (null in arrays, so positions hold) and reports them', () => {
    const { out, issues } = map({ fn: new Code('function(){}'), lo: new MinKey(), list: [1, new MaxKey(), 3] });
    expect(out).toEqual({ list: [1, null, 3] });
    expect(issues).toEqual([
      { kind: 'unknown-type', path: 'fn', type: 'Code' },
      { kind: 'unknown-type', path: 'lo', type: 'MinKey' },
      { kind: 'unknown-type', path: 'list[1]', type: 'MaxKey' },
    ]);
  });

  it('keeps keys with "." or "$" as they are (the document store rule judges them)', () => {
    expect(map({ 'a.b': 1, $c: 2 }).out).toEqual({ 'a.b': 1, $c: 2 });
  });
});

describe('ids', () => {
  const ids: unknown[] = [
    new ObjectId(),
    'text-id',
    42,
    new Int32(3),
    9007199254740993n,
    new Date('2020-01-01T00:00:00Z'),
    { a: 1, b: 'x' },
    new UUID(),
    true,
    null,
    new MinKey(),
    new MaxKey(),
    new BSONRegExp('a', 'i'),
    new Timestamp({ t: 1, i: 2 }),
    Decimal128.fromString('1.5'),
  ];

  it.each(ids.map((id) => [id]))('idKey round trips %p', (id) => {
    const back = idFromKey(idKey(id));
    expect(idKey(back)).toBe(idKey(id));
  });

  it('a long id comes back as a bigint, as the driver reads it (useBigInt64)', () => {
    expect(idFromKey(idKey(9007199254740993n))).toBe(9007199254740993n);
  });

  it('row ids are stable uuid v5 and differ by collection, database and project', () => {
    const id = new ObjectId('64b7f0c2a1b2c3d4e5f60718');
    const a = rowIdFor('p1', 'db', 'users', id);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(rowIdFor('p1', 'db', 'users', new ObjectId('64b7f0c2a1b2c3d4e5f60718'))).toBe(a);
    expect(rowIdFor('p1', 'db', 'orders', id)).not.toBe(a);
    expect(rowIdFor('p2', 'db', 'users', id)).not.toBe(a);
    expect(rowIdFor('p1', 'db2', 'users', id)).not.toBe(a);
    // The string "1" and the number 1 are different documents.
    expect(rowIdFor('p1', 'db', 'users', '1')).not.toBe(rowIdFor('p1', 'db', 'users', 1));
  });

  it('uuidV5 matches the RFC test vector', () => {
    // python: uuid.uuid5(uuid.NAMESPACE_DNS, 'python.org')
    expect(uuidV5('python.org', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe('886313e1-3b8a-5372-9b90-0c9aee199e5d');
  });

  it('display ids and created-at', () => {
    const oid = new ObjectId('64b7f0c2a1b2c3d4e5f60718');
    expect(displayId(oid)).toBe('64b7f0c2a1b2c3d4e5f60718');
    expect(displayId('x'.repeat(200))).toHaveLength(120);
    expect(displayId(5n)).toBe('5');
    expect(createdAtOf(oid)).toBe(new Date(0x64b7f0c2 * 1000).toISOString());
    expect(createdAtOf('abc')).toBeNull();
  });

  it('brackets follow MongoDB order and the later codes skip earlier brackets', () => {
    const order = [new MinKey(), null, 1, 'a', { a: 1 }, new UUID(), new ObjectId(), false, new Date(), new Timestamp({ t: 1, i: 1 }), new BSONRegExp('a'), new MaxKey()];
    expect(order.map(idBracket)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(laterBracketCodes(6)).toEqual([8, 9, 17, 11, 127]);
    expect(laterBracketCodes(11)).toEqual([]);
  });
});

describe('field shapes for the proposal', () => {
  it('counts presence and types per path, nested and in arrays', () => {
    const s = new MongoFieldStats();
    s.add({ _id: new ObjectId(), name: 'Batuhan', age: new Int32(30), tags: ['a'], addr: { city: 'Izmir' } });
    s.add({ _id: new ObjectId(), name: 'Ada', age: 31.5, ref: new DBRef('companies', new ObjectId()) });
    const fields = s.result();
    const by = Object.fromEntries(fields.map((f) => [f.path, f]));
    expect(by._id).toMatchObject({ types: ['string'], presence: 1 });
    expect(by.name).toMatchObject({ types: ['string'], presence: 1 });
    expect(by.age.types.sort()).toEqual(['integer', 'number']);
    expect(by['addr.city']).toMatchObject({ types: ['string'], presence: 0.5 });
    expect(by['tags[]']).toMatchObject({ types: ['string'], presence: 0.5 });
    expect(by.ref).toMatchObject({ references: 'companies' });
  });
});

describe('index plan', () => {
  it('creates single and compound indexes, unique ones as plain (reported), and reports the rest by name', () => {
    const plan = planIndexes('users', [
      { name: '_id_', key: { _id: 1 } },
      { name: 'email_1', key: { email: 1 }, unique: true },
      { name: 'company_1_name_-1', key: { company: 1, name: -1 } },
      { name: 'addr.city_1', key: { 'addr.city': 1 } },
      { name: 'email_-1', key: { email: -1 } },
      { name: 'ttl', key: { at: 1 }, expireAfterSeconds: 60 },
      { name: 'txt', key: { _fts: 'text', _ftsx: 1 } },
      { name: 'loc', key: { loc: '2dsphere' } },
      { name: 'h', key: { k: 'hashed' } },
      { name: 'all', key: { '$**': 1 } },
      { name: 'part', key: { a: 1 }, partialFilterExpression: { a: { $exists: true } } },
      { name: 'coll', key: { b: 1 }, collation: { locale: 'tr' } },
      { name: 'weird', key: { 'bad-name': 1 } },
    ]);
    expect(plan.create.map((c) => [c.source, c.paths, c.unique])).toEqual([
      ['email_1', ['email'], true],
      ['company_1_name_-1', ['company', 'name'], false],
      ['addr.city_1', ['addr.city'], false],
    ]);
    const reasons = Object.fromEntries(plan.notMigrated.map((e) => [e.reason, e.ids]));
    expect(reasons[INDEX_REASONS.unique]).toEqual(['email_1']);
    expect(reasons[INDEX_REASONS.ttl]).toEqual(['ttl']);
    expect(reasons[INDEX_REASONS.text]).toEqual(['txt']);
    expect(reasons[INDEX_REASONS.geo]).toEqual(['loc']);
    expect(reasons[INDEX_REASONS.hashed]).toEqual(['h']);
    expect(reasons[INDEX_REASONS.wildcard]).toEqual(['all']);
    expect(reasons[INDEX_REASONS.partial]).toEqual(['part']);
    expect(reasons[INDEX_REASONS.collation]).toEqual(['coll']);
    expect(reasons[INDEX_REASONS.path]).toEqual(['weird']);
  });
});

describe('collection names', () => {
  it('accepts normal names and refuses system and operator names', () => {
    expect(isMongoCollectionName('users')).toBe(true);
    expect(isMongoCollectionName('a.b')).toBe(true);
    expect(isMongoCollectionName('system.profile')).toBe(false);
    expect(isMongoCollectionName('a$b')).toBe(false);
    expect(isMongoCollectionName('a\u0000')).toBe(false);
    expect(isMongoCollectionName('')).toBe(false);
  });

  it('maps names to basefyio collection names without clashes', () => {
    const m = mongoCollectionNames(['Users', 'users', 'order-items', 'a.b']);
    const targets = [...m.values()];
    expect(new Set(targets).size).toBe(4);
    expect([...m.entries()]).toEqual([["Users", "Users"], ["a.b", "a_b"], ["order-items", "order_items"], ["users", "users_2"]]);
  });
});

describe('planIndexes caps', () => {
  it('reads 64 indexes of a collection at most and reports the rest with a count', () => {
    const specs = Array.from({ length: MAX_INDEXES_PER_COLLECTION + 6 }, (_, i) => ({ name: `f${i}_1`, key: { [`f${i}`]: 1 } }));
    const plan = planIndexes('users', specs);
    expect(plan.create).toHaveLength(MAX_INDEXES_PER_COLLECTION);
    expect(plan.notMigrated).toContainEqual({ kind: 'index', name: 'users', count: 6, reason: TOO_MANY_COLLECTION_INDEXES });
  });
});
