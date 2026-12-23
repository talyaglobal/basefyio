/** What Postgres refuses inside a string: NUL (text and jsonb), and half of a surrogate pair (binary data, or text cut inside an emoji). */
const NOT_STORABLE = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** The value with every such character replaced, so text from outside never fails the write that records it. */
export function storable<T>(value: T): T {
  if (typeof value === 'string') return value.replace(NOT_STORABLE, '\ufffd') as T;
  if (Array.isArray(value)) return value.map(storable) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [storable(k), storable(v)])) as T;
  }
  return value;
}
