import { createHash } from 'crypto';
import { BSON } from 'mongodb';
import type { ProposedField, ProposedFieldType } from '../../source';

/**
 * MongoDB (BSON) values to plain JSON for a basefyio collection (plan: migration-sources, section 2(b)).
 *
 *   ObjectId          → its 24-digit hex string
 *   Decimal128        → its decimal string (exact; JSON numbers are doubles)
 *   Date              → ISO 8601 text in UTC ("2024-01-02T03:04:05.000Z"); an invalid date → null, reported
 *   Int32, Double     → number (NaN and ±Infinity have no JSON form: kept as "NaN", "Infinity", "-Infinity", reported)
 *   Int64 (Long)      → number when within ±(2^53 - 1), else its decimal string, reported
 *   Binary            → base64 text; a UUID (subtype 4) → its canonical "xxxxxxxx-xxxx-…" text
 *   Timestamp         → { t, i } (seconds and ordinal)
 *   RegExp            → "/pattern/flags"
 *   DBRef             → { collection, id, db? }
 *   Symbol            → string
 *   undefined         → null
 *   arrays, objects   → arrays, objects (keys as they are: a key with "." or a leading "$" is judged by the
 *                       document store's key rule, which skips the document and reports it)
 *   Code, MinKey, MaxKey and any type not listed → left out of the document, reported
 *
 * The document keeps its `_id` (mapped as above), so `findOne({ _id: "<hex>" })` finds it.
 */

export interface MongoMappingIssue {
  /** long beyond 2^53 kept as text; double with no JSON form; invalid date; a type with no JSON form. */
  kind: 'long' | 'double' | 'date' | 'unknown-type';
  path: string;
  /** For unknown types: the BSON type name. */
  type?: string;
}

/** Deeper than this the value is cut (the document store refuses depth above 8 anyway; this only bounds work). */
const MAX_WALK_DEPTH = 120;

function bsontype(v: unknown): string | undefined {
  return v && typeof v === 'object' ? ((v as { _bsontype?: unknown })._bsontype as string | undefined) : undefined;
}

function child(path: string, key: string | number): string {
  return typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key;
}

function bigToJson(b: bigint, path: string, issues: MongoMappingIssue[]): number | string {
  if (b <= BigInt(Number.MAX_SAFE_INTEGER) && b >= BigInt(Number.MIN_SAFE_INTEGER)) return Number(b);
  issues.push({ kind: 'long', path });
  return b.toString();
}

function doubleToJson(d: number, path: string, issues: MongoMappingIssue[]): number | string {
  if (Number.isFinite(d)) return d;
  issues.push({ kind: 'double', path });
  return Number.isNaN(d) ? 'NaN' : d > 0 ? 'Infinity' : '-Infinity';
}

const UNSET = Symbol('unset');

/** One value to JSON; issues are appended. Returns UNSET for a value that is left out. */
function convert(v: unknown, path: string, issues: MongoMappingIssue[], depth: number): unknown {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case 'string':
    case 'boolean':
      return v;
    case 'number':
      return doubleToJson(v, path, issues);
    case 'bigint':
      return bigToJson(v, path, issues);
    case 'function':
    case 'symbol':
      issues.push({ kind: 'unknown-type', path, type: typeof v });
      return UNSET;
  }
  if (depth > MAX_WALK_DEPTH) return null;
  if (v instanceof Date) {
    const t = v.getTime();
    if (Number.isNaN(t)) {
      issues.push({ kind: 'date', path });
      return null;
    }
    return v.toISOString();
  }
  if (v instanceof RegExp) return `/${v.source}/${v.flags}`;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.from(v as Uint8Array).toString('base64');
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    v.forEach((item, i) => {
      const m = convert(item, child(path, i), issues, depth + 1);
      // A left-out item becomes null in an array, so positions keep their meaning.
      out.push(m === UNSET ? null : m);
    });
    return out;
  }
  const t = bsontype(v);
  if (t) {
    const o = v as any;
    switch (t) {
      case 'ObjectId':
      case 'ObjectID':
        return o.toHexString();
      case 'Decimal128':
        return o.toString();
      case 'Int32':
        return Number(o.valueOf());
      case 'Double':
        return doubleToJson(Number(o.valueOf()), path, issues);
      case 'Long':
        return bigToJson(BigInt(o.toString()), path, issues);
      case 'Binary': {
        const bytes: Uint8Array = o.buffer instanceof Uint8Array ? o.buffer.subarray(0, o.position ?? o.buffer.length) : Buffer.alloc(0);
        if (o.sub_type === 4 && bytes.length === 16) {
          const h = Buffer.from(bytes).toString('hex');
          return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
        }
        return Buffer.from(bytes).toString('base64');
      }
      case 'Timestamp':
        return { t: Number(o.t ?? o.high), i: Number(o.i ?? o.low) };
      case 'BSONRegExp':
        return `/${String(o.pattern)}/${String(o.options ?? '')}`;
      case 'BSONSymbol':
      case 'Symbol':
        return String(o.value ?? o.valueOf());
      case 'DBRef': {
        const id = convert(o.oid, child(path, 'id'), issues, depth + 1);
        return {
          collection: String(o.collection),
          id: id === UNSET ? null : id,
          ...(o.db ? { db: String(o.db) } : {}),
        };
      }
      default:
        // Code, CodeWithScope, MinKey, MaxKey and anything newer.
        issues.push({ kind: 'unknown-type', path, type: t.slice(0, 40) });
        return UNSET;
    }
  }
  const out: Record<string, unknown> = {};
  for (const [k, item] of Object.entries(v as Record<string, unknown>)) {
    const m = convert(item, child(path, k), issues, depth + 1);
    if (m !== UNSET) out[k] = m;
  }
  return out;
}

/** A whole document as JSON (`_id` included, mapped like any value). */
export function mongoDocumentToJson(doc: Record<string, unknown>, issues: MongoMappingIssue[]): Record<string, unknown> {
  const out = convert(doc, '', issues, 0);
  return out && typeof out === 'object' && !Array.isArray(out) ? (out as Record<string, unknown>) : {};
}

/** A stable text for an `_id`, whatever its type: canonical Extended JSON. Used for row ids and resume cursors. */
export function idKey(id: unknown): string {
  return BSON.EJSON.stringify({ _id: id } as any, { relaxed: false });
}

/** The `_id` back from `idKey` (BSON types restored; Int64 as bigint, as the driver reads them). */
export function idFromKey(key: string): unknown {
  const parsed = BSON.EJSON.parse(key, { relaxed: false, useBigInt64: true } as any) as { _id?: unknown };
  return parsed._id;
}

/** How a source id is named in the report: the hex of an ObjectId, the text of a string, else short Extended JSON. */
export function displayId(id: unknown): string {
  const t = bsontype(id);
  if (t === 'ObjectId' || t === 'ObjectID') return (id as any).toHexString();
  if (typeof id === 'string') return id.length > 120 ? `${id.slice(0, 117)}...` : id;
  if (typeof id === 'number' || typeof id === 'bigint') return String(id);
  const s = BSON.EJSON.stringify(id as any, { relaxed: true });
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

/** When the document was created, if its `_id` says so (an ObjectId carries its creation second). */
export function createdAtOf(id: unknown): string | null {
  const t = bsontype(id);
  if (t !== 'ObjectId' && t !== 'ObjectID') return null;
  try {
    const d: Date = (id as any).getTimestamp();
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  } catch {
    return null;
  }
}

/** RFC 4122 version 5 uuid: the same source document gets the same row id on every run (writes are upserts). */
export function uuidV5(name: string, namespace: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const h = hash.subarray(0, 16).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Namespace for row ids derived from MongoDB documents (a fixed random uuid). */
export const MONGO_ID_NAMESPACE = '2d8f6a1c-9b4e-4f7a-8c3d-1e5b7a9c0f26';

/** The row id of one source document: database, collection and `_id`, within the project. */
export function rowIdFor(projectId: string, database: string, collection: string, id: unknown): string {
  return uuidV5(`${projectId}\u0000${database}\u0000${collection}\u0000${idKey(id)}`, MONGO_ID_NAMESPACE);
}

// ── _id order (resume by last _id) ─────────────────────────────────────────────

/**
 * MongoDB sorts `_id` by type bracket first (numbers < strings < objects < binary < ObjectId < booleans < dates <
 * timestamps < regular expressions), and `$gt` only matches values of the same bracket. A copy that pages with
 * `{ _id: { $gt: last } }` therefore pages through one bracket; when it ends, the next brackets are found with
 * `$type` (numeric codes). Arrays cannot be an `_id`.
 */
export const ID_BRACKETS: ReadonlyArray<{ name: string; codes: number[] }> = [
  { name: 'minKey', codes: [-1] },
  { name: 'null', codes: [10, 6] },
  { name: 'number', codes: [1, 16, 18, 19] },
  { name: 'string', codes: [2, 14] },
  { name: 'object', codes: [3] },
  { name: 'binData', codes: [5] },
  { name: 'objectId', codes: [7] },
  { name: 'bool', codes: [8] },
  { name: 'date', codes: [9] },
  { name: 'timestamp', codes: [17] },
  { name: 'regex', codes: [11] },
  { name: 'maxKey', codes: [127] },
];

/** The bracket index of an `_id` as the driver returns it. */
export function idBracket(v: unknown): number {
  if (v === null || v === undefined) return 1;
  if (typeof v === 'number' || typeof v === 'bigint') return 2;
  if (typeof v === 'string') return 3;
  if (typeof v === 'boolean') return 7;
  if (v instanceof Date) return 8;
  if (v instanceof RegExp) return 10;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return 5;
  switch (bsontype(v)) {
    case 'MinKey':
      return 0;
    case 'Int32':
    case 'Double':
    case 'Long':
    case 'Decimal128':
      return 2;
    case 'BSONSymbol':
    case 'Symbol':
      return 3;
    case 'Binary':
      return 5;
    case 'ObjectId':
    case 'ObjectID':
      return 6;
    case 'Timestamp':
      return 9;
    case 'BSONRegExp':
      return 10;
    case 'MaxKey':
      return 11;
    default:
      return 4; // plain objects, DBRef
  }
}

/** `$type` codes of every bracket after `bracket`; empty after the last. */
export function laterBracketCodes(bracket: number): number[] {
  return ID_BRACKETS.slice(bracket + 1).flatMap((b) => b.codes);
}

// ── Field shapes for the proposal ───────────────────────────────────────────────

/** The type a value has once mapped (what a query in basefyio will see). */
export function proposedTypeOf(v: unknown): ProposedFieldType {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'number') return Number.isFinite(v) ? (Number.isInteger(v) ? 'integer' : 'number') : 'string';
  if (typeof v === 'bigint') return 'integer';
  if (v instanceof Date) return 'timestamp';
  if (v instanceof RegExp) return 'string';
  if (Array.isArray(v)) return 'array';
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return 'binary';
  switch (bsontype(v)) {
    case 'ObjectId':
    case 'ObjectID':
    case 'Decimal128':
    case 'BSONRegExp':
    case 'BSONSymbol':
    case 'Symbol':
      return 'string';
    case 'Int32':
    case 'Long':
      return 'integer';
    case 'Double':
      return 'number';
    case 'Binary':
      return (v as any).sub_type === 4 ? 'string' : 'binary';
    case 'DBRef':
      return 'reference';
    case 'Timestamp':
      return 'object';
    case undefined:
      return 'object';
    default:
      return 'mixed';
  }
}

/** Distinct field paths one collection's statistics keep, and how many a proposal lists. */
const MAX_FIELD_PATHS = 2_000;
const MAX_PROPOSED_FIELDS = 100;
const MAX_STATS_DEPTH = 8;

/** Field paths of sampled documents, their types and in how many documents they occur. */
export class MongoFieldStats {
  private readonly seen = new Map<string, { types: Set<ProposedFieldType>; docs: number; references?: string }>();
  private docs = 0;

  add(doc: Record<string, unknown>): void {
    const inThisDoc = new Set<string>();
    const visit = (v: unknown, path: string, depth: number) => {
      if (depth > MAX_STATS_DEPTH) return;
      let e = this.seen.get(path);
      if (!e) {
        if (this.seen.size >= MAX_FIELD_PATHS) return;
        e = { types: new Set(), docs: 0 };
        this.seen.set(path, e);
      }
      const t = proposedTypeOf(v);
      e.types.add(t);
      if (!inThisDoc.has(path)) {
        inThisDoc.add(path);
        e.docs++;
      }
      if (t === 'reference') e.references = String((v as any).collection ?? '').slice(0, 120) || undefined;
      if (t === 'object' && bsontype(v) === undefined && v && typeof v === 'object') {
        for (const [k, c] of Object.entries(v as Record<string, unknown>)) visit(c, `${path}.${k}`, depth + 1);
      } else if (t === 'array') {
        for (const item of (v as unknown[]).slice(0, 50)) visit(item, `${path}[]`, depth + 1);
      }
    };
    for (const [k, v] of Object.entries(doc)) visit(v, k, 1);
    this.docs++;
  }

  result(): ProposedField[] {
    const n = this.docs;
    return [...this.seen.entries()]
      .map(([path, e]) => ({
        path,
        types: [...e.types].sort(),
        presence: n ? Math.round((e.docs / n) * 100) / 100 : 0,
        ...(e.references ? { references: e.references } : {}),
      }))
      .sort((a, b) => b.presence - a.presence || (a.path < b.path ? -1 : 1))
      .slice(0, MAX_PROPOSED_FIELDS);
  }
}
