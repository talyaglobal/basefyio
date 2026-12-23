/**
 * An in-memory MongoReader for unit specs: collections with documents, indexes and types, `find` with the three
 * filters a session sends (`{}`, `{ _id: { $gt } }`, `{ _id: { $type: [...] } }`), sorted in MongoDB's `_id` order
 * (type bracket first). It can fail a chosen `find` call to exercise the resume. The real server is covered by
 * mongodb-source.mongo.spec.ts. Named *-spec.ts so the build leaves it out and jest does not run it.
 */
import { BSON, type Document } from 'mongodb';
import { listedDatabasesFrom, type FindOptions, type MongoReader } from './mongodb-source';
import type { MongoIndexSpec } from './mongodb-indexes';

export interface FakeCollection {
  docs: Document[];
  indexes?: MongoIndexSpec[];
  type?: string;
  options?: Document;
  /** Bytes reported by collStats; defaults to the BSON size of the documents. */
  size?: number;
  /** Size per document as `find` reports it (default: its BSON size). */
  sizeOf?: (doc: Document) => number;
}

export interface FakeReaderOptions {
  hello?: Document;
  buildInfo?: Document;
  dbStats?: Document;
  connectionStatus?: Document | null;
  /** `usersInfo` answer, or null to refuse the command. */
  users?: Array<{ user: string }> | null;
  /** Throw on these `find` call numbers (1-based). */
  failFindOn?: number[];
  /** The `listDatabases` answer (raw entries, as a server sends them), or an error to throw. */
  databases?: Document[] | Error;
}

export interface FakeReader extends MongoReader {
  finds: Array<{ collection: string; filter: Document; opts: FindOptions }>;
  /** Command names in order, and `listDatabases`. */
  commands: string[];
  /** listCollections calls. */
  listings: number;
  closed: boolean;
}

function bsontype(v: unknown): string | undefined {
  return v && typeof v === 'object' ? ((v as { _bsontype?: string })._bsontype ?? undefined) : undefined;
}

/** MongoDB's `$type` code of a value as the driver returns it. */
export function typeCode(v: unknown): number {
  if (v === null || v === undefined) return 10;
  if (typeof v === 'number') return 1;
  if (typeof v === 'bigint') return 18;
  if (typeof v === 'string') return 2;
  if (typeof v === 'boolean') return 8;
  if (v instanceof Date) return 9;
  if (v instanceof RegExp) return 11;
  switch (bsontype(v)) {
    case 'MinKey':
      return -1;
    case 'MaxKey':
      return 127;
    case 'Int32':
      return 16;
    case 'Double':
      return 1;
    case 'Long':
      return 18;
    case 'Decimal128':
      return 19;
    case 'BSONSymbol':
      return 14;
    case 'Binary':
      return 5;
    case 'ObjectId':
      return 7;
    case 'Timestamp':
      return 17;
    case 'BSONRegExp':
      return 11;
    default:
      return 3;
  }
}

const ORDER: Array<number[]> = [[-1], [10, 6], [1, 16, 18, 19], [2, 14], [3], [5], [7], [8], [9], [17], [11], [127]];
const bracketOf = (v: unknown) => ORDER.findIndex((codes) => codes.includes(typeCode(v)));

function compareWithin(a: any, b: any): number {
  const t = typeCode(a);
  if ([1, 16, 18, 19].includes(t)) {
    const x = Number(typeof a === 'object' ? a.toString() : a);
    const y = Number(typeof b === 'object' ? b.toString() : b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (t === 2 || t === 14) {
    const x = Buffer.from(String(typeof a === 'object' ? a.value : a));
    const y = Buffer.from(String(typeof b === 'object' ? b.value : b));
    return Buffer.compare(x, y);
  }
  if (t === 7) return Buffer.compare(Buffer.from(a.toHexString(), 'hex'), Buffer.from(b.toHexString(), 'hex'));
  if (t === 8) return Number(a) - Number(b);
  if (t === 9) return a.getTime() - b.getTime();
  if (t === 5) {
    const x = Buffer.from(a.buffer.subarray(0, a.position));
    const y = Buffer.from(b.buffer.subarray(0, b.position));
    return x.length - y.length || a.sub_type - b.sub_type || Buffer.compare(x, y);
  }
  if (t === 17) return a.compare(b);
  // Objects and regular expressions: stable but simplified (by Extended JSON).
  const x = BSON.EJSON.stringify(a as any, { relaxed: false });
  const y = BSON.EJSON.stringify(b as any, { relaxed: false });
  return x < y ? -1 : x > y ? 1 : 0;
}

export function compareIds(a: unknown, b: unknown): number {
  return bracketOf(a) - bracketOf(b) || (bracketOf(a) === bracketOf(b) ? compareWithin(a, b) : 0);
}

export function fakeReader(collections: Record<string, FakeCollection>, opts: FakeReaderOptions = {}): FakeReader {
  let findCalls = 0;
  const reader: FakeReader = {
    finds: [],
    commands: [],
    listings: 0,
    closed: false,
    async command(cmd) {
      const name = Object.keys(cmd)[0];
      reader.commands.push(name);
      switch (name) {
        case 'hello':
          return opts.hello ?? { isWritablePrimary: true, ok: 1 };
        case 'buildInfo':
          return opts.buildInfo ?? { version: '7.0.14', ok: 1 };
        case 'dbStats': {
          if (opts.dbStats) return opts.dbStats;
          const all = Object.values(collections).flatMap((c) => c.docs);
          return { dataSize: all.reduce((n, d) => n + BSON.calculateObjectSize(d), 0), ok: 1 };
        }
        case 'collStats': {
          const c = collections[String(cmd.collStats)];
          if (!c) throw Object.assign(new Error('ns not found'), { code: 26 });
          return { size: c.size ?? c.docs.reduce((n, d) => n + BSON.calculateObjectSize(d), 0), ok: 1 };
        }
        case 'connectionStatus':
          if (opts.connectionStatus === null) throw Object.assign(new Error('not authorized'), { code: 13 });
          return opts.connectionStatus ?? { authInfo: { authenticatedUsers: [{ user: 'r', db: 'admin' }], authenticatedUserPrivileges: [{ resource: { db: 'app', collection: '' }, actions: ['find'] }] }, ok: 1 };
        case 'usersInfo':
          if (opts.users === null) throw Object.assign(new Error('not authorized'), { code: 13 });
          return { users: opts.users ?? [], ok: 1 };
        default:
          throw new Error(`unexpected command ${name}`);
      }
    },
    async listDatabases() {
      reader.commands.push('listDatabases');
      if (opts.databases instanceof Error) throw opts.databases;
      return listedDatabasesFrom({ databases: opts.databases ?? [{ name: 'admin', sizeOnDisk: 40960 }, { name: 'app', sizeOnDisk: 1024 }] });
    },
    async listCollections() {
      reader.listings++;
      return Object.entries(collections).map(([name, c]) => ({ name, type: c.type ?? 'collection', ...(c.options ? { options: c.options } : {}) }));
    },
    async listIndexes(collection) {
      return collections[collection]?.indexes ?? [{ v: 2, key: { _id: 1 }, name: '_id_' }];
    },
    async estimatedCount(collection) {
      return collections[collection]?.docs.length ?? 0;
    },
    async find(collection, filter, o) {
      findCalls++;
      reader.finds.push({ collection, filter, opts: o });
      if (opts.failFindOn?.includes(findCalls)) throw Object.assign(new Error('connection reset by peer'), { code: 'ECONNRESET' });
      const c = collections[collection];
      if (!c) return [];
      const idf = (filter as any)._id;
      let docs = [...c.docs].sort((a, b) => compareIds(a._id, b._id));
      if (idf && '$gt' in idf) {
        const gt = idf.$gt;
        docs = docs.filter((d) => bracketOf(d._id) === bracketOf(gt) && compareWithin(d._id, gt) > 0);
      } else if (idf && '$type' in idf) {
        const codes: number[] = idf.$type;
        docs = docs.filter((d) => codes.includes(typeCode(d._id)));
      }
      docs = docs.slice(0, o.limit);
      const out: Array<{ doc: Document; size: number }> = [];
      let bytes = 0;
      for (const doc of docs) {
        const size = c.sizeOf ? c.sizeOf(doc) : BSON.calculateObjectSize(doc);
        out.push({ doc, size });
        bytes += size;
        if (bytes >= o.maxBytes) break;
      }
      return out;
    },
    async close() {
      reader.closed = true;
    },
  };
  return reader;
}

// ── For the specs against a real server (MONGO_TEST_URL) ──

/** The test server's port on 127.0.0.1 (the dialer refuses the name "localhost"). */
export function loopbackMongoString(url: string, database: string): string {
  const u = new URL(url.replace(/^mongodb:/, 'http:'));
  return `mongodb://127.0.0.1:${u.port || 27017}/${database}`;
}

export const noDns = {
  resolveSrv: async () => {
    throw Object.assign(new Error('no'), { code: 'ENOTFOUND' });
  },
  resolveTxt: async () => [],
};
