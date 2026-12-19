import { resolveCollectionNames, sanitizedCollectionName } from '../firestore/firestore-naming';

/**
 * How MongoDB collections are named in basefyio (documented in docs/reference/project-admin-api.md):
 *  - A collection keeps its name when it is a valid basefyio name: orders → orders.
 *  - Characters a collection name may not hold (anything but letters, digits and "_") become "_":
 *    user.events → user_events, "line-items" → line_items; a name that would start with a digit gets a leading "_".
 *  - Names longer than 63 characters are cut to 54 and given "_" and 8 hex digits of a hash of the full name.
 *  - When two names still meet (compared without case), the later one in sorted order gets "_2", "_3", ...
 */

/** A MongoDB collection name we read: 1-255 bytes, no "$", no NUL or control characters, not a system collection. */
export function isMongoCollectionName(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    Buffer.byteLength(v, 'utf8') <= 255 &&
    !v.includes('$') &&
    !/[\u0000-\u001f\u007f]/.test(v) &&
    !v.startsWith('system.')
  );
}

/** basefyio names for every collection, collisions resolved in sorted order. */
export function mongoCollectionNames(names: readonly string[]): Map<string, string> {
  const sorted = [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return resolveCollectionNames(sorted, (name) => sanitizedCollectionName([name], name));
}
