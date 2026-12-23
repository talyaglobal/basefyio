/**
 * A record id as one part of an address. An empty id would address the whole
 * collection, and `/`, `?`, `#` or `..` inside an id another record or
 * collection, so ids are encoded and the ones no encoding can save are refused.
 */
export function idSegment(id: string): string {
  const text = id === undefined || id === null ? '' : String(id);
  if (text === '' || text === '.' || text === '..') {
    throw { message: 'A record id is required', status: 400 };
  }
  return encodeURIComponent(text);
}
