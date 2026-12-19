import { createHash } from 'crypto';
import { MAX_COLLECTION_NAME } from '../../targets/document-target';

/**
 * How Firestore collections are named in basefyio.
 *
 * A source unit is a collection path pattern: the collection ids from the root down, with `{}` where a document id
 * sits. "users" is a root collection; "users/{}/posts" is every `posts` subcollection under a `users` document.
 *
 * Rule (documented in docs/reference/migrations.md):
 *  - A root collection keeps its id: users → users.
 *  - A subcollection is named after its path, parent first, joined with "_": users/{}/posts → users_posts,
 *    users/{}/posts/{}/comments → users_posts_comments. Each document gets a `_parent` field with its parent
 *    document's path ("users/u1"), so the tree can be rebuilt with a filter.
 *  - Characters a collection name may not hold (anything but letters, digits and "_") become "_"; a name that
 *    would start with a digit gets a leading "_".
 *  - Names longer than 63 characters (the Postgres identifier limit) are cut to 54 and given "_" and 8 hex digits
 *    of a hash of the full path, so two long paths do not meet.
 *  - When two paths still produce the same name (compared without case), the later one in sorted order gets
 *    "_2", "_3", ...: "user-posts" and "user_posts" become user_posts and user_posts_2.
 */

export const DOC_PLACEHOLDER = '{}';
/** Subcollections are looked for this many levels down (a root collection is level 1). */
export const MAX_COLLECTION_LEVELS = 4;

/** Firestore collection ids: 1-1500 bytes, no "/", not "." or "..", not __.*__ (reserved). */
export function isCollectionId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    Buffer.byteLength(id, 'utf8') <= 1500 &&
    !id.includes('/') &&
    id !== '.' &&
    id !== '..' &&
    !/^__.*__$/.test(id) &&
    // Control characters never come from Firestore; refusing them keeps every log line one line.
    !/[\u0000-\u001f\u007f]/.test(id)
  );
}

/** The collection ids of a unit pattern, or null when the pattern is malformed. */
export function unitCollections(unit: unknown): string[] | null {
  if (typeof unit !== 'string' || unit.length === 0 || unit.length > 4000) return null;
  const parts = unit.split('/');
  if (parts.length % 2 !== 1) return null;
  const ids: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      if (parts[i] !== DOC_PLACEHOLDER) return null;
    } else {
      if (!isCollectionId(parts[i])) return null;
      ids.push(parts[i]);
    }
  }
  if (ids.length > MAX_COLLECTION_LEVELS) return null;
  return ids;
}

export function isUnitPattern(unit: unknown): unit is string {
  return unitCollections(unit) !== null;
}

/** The unit a collection path belongs to: "users/u1/posts" → "users/{}/posts". */
export function unitOfCollectionPath(collectionPath: string): string {
  return collectionPath
    .split('/')
    .map((s, i) => (i % 2 === 1 ? DOC_PLACEHOLDER : s))
    .join('/');
}

/** The parent unit of a subcollection unit, or null for a root collection. */
export function parentUnit(unit: string): string | null {
  const parts = unit.split('/');
  return parts.length <= 1 ? null : parts.slice(0, -2).join('/');
}

function sanitizeSegment(id: string): string {
  const s = id.replace(/[^A-Za-z0-9_]/g, '_');
  return s.length ? s : '_';
}

/**
 * A basefyio collection name from source name parts, joined with "_": characters other than letters, digits and
 * "_" become "_", a leading digit gets a "_" before it, and a name over 63 characters is cut to 54 plus "_" and 8
 * hex digits of a hash of `whole`. Shared by the document sources.
 */
export function sanitizedCollectionName(parts: readonly string[], whole: string): string {
  let name = parts.map(sanitizeSegment).join('_');
  if (/^[0-9]/.test(name)) name = `_${name}`;
  if (name.length > MAX_COLLECTION_NAME) {
    const hash = createHash('sha1').update(whole).digest('hex').slice(0, 8);
    name = `${name.slice(0, MAX_COLLECTION_NAME - 9)}_${hash}`;
  }
  return name;
}

/** The basefyio collection name for one unit, before collisions are resolved. */
export function baseCollectionName(unit: string): string {
  return sanitizedCollectionName(unitCollections(unit) ?? [unit], unit);
}

/** Names for every unit (sorted, root collections first), with collisions resolved as documented above. */
export function collectionNames(units: readonly string[]): Map<string, string> {
  const sorted = [...new Set(units)].sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : a > b ? 1 : 0));
  return resolveCollectionNames(sorted, baseCollectionName);
}

/**
 * Names for units in the given order: each gets its base name, and a name already taken (compared without case)
 * gets "_2", "_3", ... Shared by the document sources.
 */
export function resolveCollectionNames(ordered: readonly string[], baseName: (unit: string) => string): Map<string, string> {
  const taken = new Set<string>();
  const out = new Map<string, string>();
  for (const unit of ordered) {
    const base = baseName(unit);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) {
      const suffix = `_${n}`;
      name = `${base.slice(0, MAX_COLLECTION_NAME - suffix.length)}${suffix}`;
    }
    taken.add(name.toLowerCase());
    out.set(unit, name);
  }
  return out;
}
