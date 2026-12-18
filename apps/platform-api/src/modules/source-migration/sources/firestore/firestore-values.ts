import type { ProposedFieldType } from '../../source';

/**
 * Firestore REST values (`Value` in the v1 API) to plain JSON for a basefyio collection.
 *
 *   stringValue     → string
 *   integerValue    → number (sent as a decimal string; kept as that string when beyond ±2^53-1, and reported)
 *   doubleValue     → number ("NaN", "Infinity", "-Infinity" have no JSON form: kept as those strings, reported)
 *   booleanValue    → boolean
 *   nullValue       → null
 *   timestampValue  → the RFC 3339 / ISO 8601 UTC string as Google sends it (nanoseconds kept)
 *   geoPointValue   → { lat, lng }
 *   referenceValue  → the document path inside the database ("users/u1"), without the project prefix
 *   bytesValue      → the base64 string as Google sends it
 *   arrayValue      → array
 *   mapValue        → object (nested)
 *
 * A type this list does not know is left out of the document and reported (a newer Firestore type); the rest of the
 * document is kept. Nesting depth is not limited here: the document store's own limits decide (document-target.ts),
 * and a document that breaks one is skipped whole and reported.
 */

export type FirestoreValue = Record<string, any>;

export interface MappingIssue {
  /** integer beyond 2^53 kept as text; double with no JSON form; a type not known; a field the migration replaced. */
  kind: 'integer' | 'double' | 'unknown-type' | 'reserved-field';
  /** Dotted field path inside the document. */
  path: string;
  /** For unknown types: the type key Google sent. */
  type?: string;
}

const DOCUMENTS_MARKER = '/documents/';

/** "projects/p/databases/(default)/documents/users/u1" → "users/u1". */
export function relativeDocumentPath(name: string): string {
  const at = name.indexOf(DOCUMENTS_MARKER);
  return at >= 0 ? name.slice(at + DOCUMENTS_MARKER.length) : name;
}

function child(path: string, key: string | number): string {
  return typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key;
}

/** One value to JSON; issues are appended to `issues`. Returns `undefined` for a value that is left out. */
export function fromFirestoreValue(v: FirestoreValue, path: string, issues: MappingIssue[]): unknown {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return String(v.stringValue);
  if ('integerValue' in v) {
    const s = String(v.integerValue);
    const n = Number(s);
    if (/^-?\d+$/.test(s) && Number.isSafeInteger(n)) return n;
    issues.push({ kind: 'integer', path });
    return s;
  }
  if ('doubleValue' in v) {
    const d = v.doubleValue;
    if (typeof d === 'number' && Number.isFinite(d)) return d;
    const n = Number(d);
    if (typeof d === 'string' && Number.isFinite(n) && d.trim() !== '') return n;
    issues.push({ kind: 'double', path });
    return String(d);
  }
  if ('booleanValue' in v) return v.booleanValue === true;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return String(v.timestampValue);
  if ('geoPointValue' in v) {
    const g = v.geoPointValue ?? {};
    return { lat: Number(g.latitude ?? 0), lng: Number(g.longitude ?? 0) };
  }
  if ('referenceValue' in v) return relativeDocumentPath(String(v.referenceValue));
  if ('bytesValue' in v) return String(v.bytesValue);
  if ('arrayValue' in v) {
    const values: FirestoreValue[] = Array.isArray(v.arrayValue?.values) ? v.arrayValue.values : [];
    const out: unknown[] = [];
    values.forEach((item, i) => {
      const mapped = fromFirestoreValue(item, child(path, i), issues);
      // An array keeps its positions: an unknown element becomes null rather than shifting the rest.
      out.push(mapped === undefined ? null : mapped);
    });
    return out;
  }
  if ('mapValue' in v) return fromFirestoreFields(v.mapValue?.fields ?? {}, path, issues);
  const type = Object.keys(v)[0] ?? 'empty';
  issues.push({ kind: 'unknown-type', path, type });
  return undefined;
}

/** A `fields` map (a document or a mapValue) to a JSON object. */
export function fromFirestoreFields(
  fields: Record<string, FirestoreValue>,
  path: string,
  issues: MappingIssue[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields ?? {})) {
    const mapped = fromFirestoreValue(value, child(path, key), issues);
    // defineProperty, not assignment: a field named "__proto__" stays an ordinary field instead of being
    // swallowed by the prototype setter (and "constructor" / "prototype" are plain fields either way).
    if (mapped !== undefined) Object.defineProperty(out, key, { value: mapped, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** The proposal's name for a Firestore value's type. */
export function proposedType(v: FirestoreValue): ProposedFieldType {
  if (!v || typeof v !== 'object') return 'null';
  if ('stringValue' in v) return 'string';
  if ('integerValue' in v) return 'integer';
  if ('doubleValue' in v) return 'number';
  if ('booleanValue' in v) return 'boolean';
  if ('nullValue' in v) return 'null';
  if ('timestampValue' in v) return 'timestamp';
  if ('geoPointValue' in v) return 'geopoint';
  if ('referenceValue' in v) return 'reference';
  if ('bytesValue' in v) return 'binary';
  if ('arrayValue' in v) return 'array';
  if ('mapValue' in v) return 'object';
  return 'mixed';
}
