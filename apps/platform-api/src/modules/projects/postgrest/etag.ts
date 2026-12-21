import type { Application } from 'express';

/**
 * Conditional writes on the REST data API (#577).
 *
 * A read answers with the ETag Express derives from the response body (a weak tag, `W/"..."`). A
 * PATCH or DELETE that carries `If-Match` is run only while the rows it targets still read as that
 * tag says; otherwise it answers 412 Precondition Failed and changes nothing. The check re-reads the
 * rows the write's own filter selects, renders them as the read would and compares the tags.
 * Comparison is weak, because the tags are weak. A request without `If-Match` (or with `*`) is not
 * checked at all.
 */

/** The tags of an `If-Match` header; null when the header is absent, empty or `*` (nothing to check). */
export function parseIfMatchTags(raw: string | undefined): string[] | null {
  if (raw === undefined) return null;
  const value = raw.trim();
  if (value === '' || value === '*') return null;
  const tags = value
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t !== '');
  return tags.length ? tags : null;
}

/** An entity tag without its weakness marker, for weak comparison. */
function opaque(tag: string): string {
  return tag.replace(/^W\//i, '');
}

/** The ETag Express would put on `res.json(value)`, or null when the app has ETags switched off. */
export function etagOfJson(app: Application, value: unknown): string | null {
  const fn = app.get('etag fn') as ((body: Buffer | string, encoding?: string) => string) | undefined;
  if (typeof fn !== 'function') return null;
  const replacer = app.get('json replacer');
  const spaces = app.get('json spaces');
  const body = JSON.stringify(value, replacer, spaces);
  if (body === undefined) return null;
  return fn(Buffer.from(body, 'utf8'), 'utf8');
}

/** The ETag Express would put on `res.send(text)`, or null when the app has ETags switched off. */
export function etagOfText(app: Application, text: string): string | null {
  const fn = app.get('etag fn') as ((body: Buffer | string, encoding?: string) => string) | undefined;
  return typeof fn === 'function' ? fn(Buffer.from(text, 'utf8'), 'utf8') : null;
}

/** Whether any tag the client sent equals any of the tags the current rows can be read with. */
export function ifMatchSatisfied(sent: string[], current: Array<string | null>): boolean {
  const have = new Set(current.filter((t): t is string => !!t).map(opaque));
  return sent.some((t) => have.has(opaque(t)));
}

/**
 * Whether an `If-None-Match` header matches the ETag of the answer (weak comparison, `*` matches any).
 * Express checks this itself, but never answers 304 to a request that also says `Cache-Control: no-cache`,
 * which is what a browser's fetch sends once a script sets If-None-Match; the header is itself the
 * revalidation, so the REST reads decide it here.
 */
export function ifNoneMatchHit(raw: string | undefined, etag: string): boolean {
  if (!raw) return false;
  const value = raw.trim();
  if (value === '*') return true;
  return value
    .split(',')
    .map((t) => t.trim())
    .some((t) => t !== '' && opaque(t) === opaque(etag));
}
