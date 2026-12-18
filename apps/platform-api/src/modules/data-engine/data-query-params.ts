import { BadRequestException } from '@nestjs/common';
import { assertSafePath, compileFilterObject, compileSortObject, sanitizeFilterAst } from '@basefyio/data-engine';

const AST_TYPES = new Set(['field', 'and', 'or', 'not']);

function parseJson(raw: string, name: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new BadRequestException(`"${name}" must be valid JSON`);
  }
}

/**
 * Accepts the documented plain-object format ({ "grp": "g1", "age": { "$gt": 3 } }),
 * and the internal AST ({ "type": "field", ... }) that older clients send.
 * `raw` is the JSON text of a query parameter, or the already-parsed object of
 * a request body (vector search).
 */
export function parseFilterParam(raw?: unknown): any {
  if (raw === undefined || raw === null || raw === '') return undefined;
  let value: unknown;
  if (typeof raw === 'string') value = parseJson(raw, 'filter');
  else if (typeof raw === 'object' && !Array.isArray(raw)) value = raw;
  else throw new BadRequestException('"filter" must be an object');
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const t = (value as Record<string, unknown>).type;
    if (typeof t === 'string' && AST_TYPES.has(t) && 'conditions' in value === (t === 'and' || t === 'or')) {
      try {
        return sanitizeFilterAst(value, 'filter');
      } catch (err: any) {
        throw new BadRequestException(err.message || 'Invalid filter');
      }
    }
  }
  try {
    return compileFilterObject(value, 'filter');
  } catch (err: any) {
    throw new BadRequestException(err.message || 'Invalid filter');
  }
}

/**
 * Accepts { "field": 1 | -1 | "asc" | "desc" } and the array form
 * [{ "path": "field", "direction": "asc" | "desc" }] used by the SDK
 * (path may also be { "path": "field" }). An invalid direction is a 400.
 */
export function parseSortParam(raw?: string): any {
  if (!raw) return undefined;
  const value = parseJson(raw, 'sort');
  try {
    if (Array.isArray(value)) {
      if (value.length === 0) return undefined;
      if (value.length > 5) throw new BadRequestException('sort supports at most 5 fields');
      return value.map((item: any) => {
        const p = item && typeof item === 'object' ? (typeof item.path === 'string' ? item.path : item.path?.path) : undefined;
        if (typeof p !== 'string') throw new BadRequestException('each sort item needs a "path" string');
        assertSafePath(p, 'sort');
        const dir = item.direction === undefined ? 'asc' : item.direction;
        if (dir !== 'asc' && dir !== 'desc') {
          throw new BadRequestException(`invalid sort direction for "${p}" — use "asc" or "desc"`);
        }
        return { path: { path: p, isArrayPath: p.includes('[]') }, direction: dir };
      });
    }
    return compileSortObject(value, 'sort');
  } catch (err: any) {
    if (err instanceof BadRequestException) throw err;
    throw new BadRequestException(err.message || 'Invalid sort');
  }
}

const MAX_LIMIT = 1000;

function wholeNumber(raw: string, name: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new BadRequestException(`"${name}" must be a whole number of 0 or more`);
  }
  return parseInt(raw, 10);
}

/**
 * limit, offset and cursor of a list request. A value that is not a plain number is a 400 (it used to
 * be read as "everything" or as one record). `cursor` is the `nextCursor` the previous page returned;
 * it carries the position of the next page, so it cannot be combined with an explicit offset.
 */
export function parsePagingParams(
  limitRaw?: string,
  offsetRaw?: string,
  cursorRaw?: string,
): { limit?: number; offset?: number } {
  let limit: number | undefined;
  if (limitRaw !== undefined && limitRaw !== '') {
    limit = wholeNumber(limitRaw, 'limit');
    if (limit < 1 || limit > MAX_LIMIT) {
      throw new BadRequestException(`"limit" must be between 1 and ${MAX_LIMIT}`);
    }
  }
  const hasOffset = offsetRaw !== undefined && offsetRaw !== '';
  const hasCursor = cursorRaw !== undefined && cursorRaw !== '';
  if (hasOffset && hasCursor) {
    throw new BadRequestException('Use either "offset" or "cursor", not both');
  }
  let offset: number | undefined;
  if (hasOffset) offset = wholeNumber(offsetRaw as string, 'offset');
  if (hasCursor) offset = wholeNumber(cursorRaw as string, 'cursor');
  return { limit, offset };
}

export const MAX_PROJECTION_FIELDS = 50;

/**
 * The `fields` parameter of a read: comma-separated dot paths (`name,address.city`), at most 50.
 * Undefined when absent (whole documents). Array paths (`items[]`) are not supported here.
 */
export function parseFieldsParam(raw?: string): string[] | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const paths = [...new Set(raw.split(',').map((p) => p.trim()).filter(Boolean))];
  if (paths.length === 0) return undefined;
  if (paths.length > MAX_PROJECTION_FIELDS) {
    throw new BadRequestException(`"fields" holds at most ${MAX_PROJECTION_FIELDS} paths`);
  }
  for (const p of paths) {
    if (p.includes('[]')) throw new BadRequestException(`"fields" does not support array paths ("${p}")`);
    try {
      assertSafePath(p, 'fields');
    } catch (err: any) {
      throw new BadRequestException(err?.message || `invalid field path "${p}"`);
    }
  }
  return paths;
}

/**
 * The document with only the requested data paths. Envelope fields (`_id`, `_version`, ...) are always
 * kept, so a projected document can still be updated with If-Match. A path the document lacks is left out.
 */
export function projectDocument<T extends Record<string, unknown>>(doc: T, paths: string[] | undefined): T {
  if (!paths || !doc || typeof doc !== 'object') return doc;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) if (k.startsWith('_')) out[k] = v;
  for (const path of paths) {
    const segs = path.split('.');
    let src: unknown = doc;
    let found = true;
    for (const s of segs) {
      if (src && typeof src === 'object' && !Array.isArray(src) && Object.prototype.hasOwnProperty.call(src, s)) {
        src = (src as Record<string, unknown>)[s];
      } else {
        found = false;
        break;
      }
    }
    if (!found) continue;
    let dst = out;
    for (let i = 0; i < segs.length - 1; i++) {
      const s = segs[i];
      if (!dst[s] || typeof dst[s] !== 'object' || Array.isArray(dst[s])) dst[s] = {};
      dst = dst[s] as Record<string, unknown>;
    }
    dst[segs[segs.length - 1]] = src;
  }
  return out as T;
}

export const MAX_BULK_IDS = 500;

/** The `ids` array of a bulk delete: 1 to 500 non-empty strings, duplicates dropped. */
export function parseBulkIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new BadRequestException('"ids" must be a non-empty array of document ids');
  }
  if (raw.length > MAX_BULK_IDS) {
    throw new BadRequestException(`"ids" holds at most ${MAX_BULK_IDS} items per request`);
  }
  raw.forEach((id, i) => {
    if (typeof id !== 'string' || id.trim() === '' || id.length > 200) {
      throw new BadRequestException(`ids[${i}] must be a document id (a non-empty string)`);
    }
  });
  return [...new Set(raw as string[])];
}

export const MAX_BULK_DOCUMENTS = 500;

/** The `documents` array of a bulk insert: 1 to 500 plain objects. */
export function parseBulkDocuments(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new BadRequestException('"documents" must be a non-empty array');
  }
  if (raw.length > MAX_BULK_DOCUMENTS) {
    throw new BadRequestException(`"documents" holds at most ${MAX_BULK_DOCUMENTS} items per request`);
  }
  raw.forEach((d, i) => {
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      throw new BadRequestException(`documents[${i}] must be a JSON object`);
    }
  });
  return raw as Record<string, unknown>[];
}
