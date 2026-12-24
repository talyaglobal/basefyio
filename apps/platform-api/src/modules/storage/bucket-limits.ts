import { sniffMime } from '../storage-facade/content-sniff';
import { coded } from '../../common/errors/coded';

/**
 * Per-bucket upload limits: the largest file a bucket accepts and the media
 * types it accepts. Pure (no Nest, no database), so parsing, matching and the
 * wording of a refusal are tested on their own.
 *
 * Limits are checked when bytes arrive, never against files already stored:
 * tightening a bucket leaves existing objects alone. The plan's storage quota
 * and the platform's per-request ceiling still apply on top, so the strictest
 * of the three decides.
 */

export interface BucketLimits {
  /** Largest accepted file in bytes; null = no bucket limit. */
  fileSizeLimit: number | null;
  /** Accepted media types (`image/png`, `image/*`, `*\/*`); null = any type. */
  allowedMimeTypes: string[] | null;
}

/** A body field that changes the limits; `undefined` keeps the current value. */
export interface BucketLimitsPatch {
  fileSizeLimit?: number | null;
  allowedMimeTypes?: string[] | null;
}

export const NO_LIMITS: BucketLimits = { fileSizeLimit: null, allowedMimeTypes: null };

/** Most media type entries a bucket may list. */
export const MAX_MIME_ENTRIES = 100;
/** Largest limit a bucket may set: 5 TiB, the object store's own ceiling for one object. */
export const MAX_FILE_SIZE_LIMIT = 5 * 1024 ** 4;

/** Raised for a malformed limit in a request body; callers answer 400 with the message. */
export class BucketLimitInputError extends Error {}

/** An upload a bucket refuses: 413 (too large) or 415 (type not allowed). */
export interface BucketLimitViolation {
  status: 413 | 415;
  message: string;
  code: string;
  details?: Record<string, unknown>;
}

const UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  kib: 1024,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
};

/**
 * A size limit as a request may send it: a whole number of bytes, or a string
 * such as `"1048576"`, `"10MB"`, `"1.5 GB"`, `"500 KiB"` (units are binary:
 * 1 MB = 1024 KB). `null` (or an empty string) clears the limit. Throws
 * {@link BucketLimitInputError} for anything else.
 */
export function parseFileSizeLimit(raw: unknown, field = 'fileSizeLimit'): number | null {
  if (raw === null || raw === '') return null;
  let bytes: number;
  if (typeof raw === 'number') {
    bytes = raw;
  } else if (typeof raw === 'string') {
    const m = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(raw);
    const unit = m ? UNITS[(m[2] || 'b').toLowerCase()] : undefined;
    if (!m || unit === undefined) {
      throw new BucketLimitInputError(
        `${field} must be a number of bytes or a size such as "10MB" (units: B, KB, MB, GB, TB)`,
      );
    }
    bytes = Math.round(Number(m[1]) * unit);
  } else {
    throw new BucketLimitInputError(`${field} must be a number of bytes, a size such as "10MB", or null`);
  }
  if (!Number.isFinite(bytes) || !Number.isInteger(bytes) || bytes < 1) {
    throw new BucketLimitInputError(`${field} must be a whole number of bytes, at least 1 (send null to remove the limit)`);
  }
  if (bytes > MAX_FILE_SIZE_LIMIT) {
    throw new BucketLimitInputError(`${field} can be at most ${formatBytes(MAX_FILE_SIZE_LIMIT)}`);
  }
  return bytes;
}

const TOKEN = "[a-z0-9][a-z0-9!#$&^_.+'-]*";
const MIME_RE = new RegExp(`^(?:\\*/\\*|${TOKEN}/\\*|${TOKEN}/${TOKEN})$`);

/** Whether `pattern` is a media type or a wildcard this module understands. */
export function isMimePattern(pattern: string): boolean {
  return MIME_RE.test(pattern);
}

/**
 * The accepted media types as a request may send them: a list of strings
 * (`["image/png", "image/*"]`). Entries are trimmed, lowercased and
 * de-duplicated. `null` or an empty list removes the restriction. Throws
 * {@link BucketLimitInputError} for anything else.
 */
export function parseAllowedMimeTypes(raw: unknown, field = 'allowedMimeTypes'): string[] | null {
  if (raw === null) return null;
  if (!Array.isArray(raw) || !raw.every((v) => typeof v === 'string')) {
    throw new BucketLimitInputError(`${field} must be a list of media types such as ["image/png", "image/*"], or null`);
  }
  const out: string[] = [];
  for (const entry of raw as string[]) {
    const p = entry.trim().toLowerCase();
    if (!p) continue;
    if (!isMimePattern(p)) {
      throw new BucketLimitInputError(
        `${field}: "${entry}" is not a media type; use "type/subtype", "type/*" or "*/*"`,
      );
    }
    if (!out.includes(p)) out.push(p);
  }
  if (out.length > MAX_MIME_ENTRIES) {
    throw new BucketLimitInputError(`${field} can list at most ${MAX_MIME_ENTRIES} media types`);
  }
  return out.length ? out : null;
}

/** The bare media type of a Content-Type value: no parameters, lowercase; empty = octet-stream. */
export function bareMimeType(contentType: string | undefined | null): string {
  const t = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  return t || 'application/octet-stream';
}

/** Whether `contentType` matches one of `allowed` (exact, `type/*` or `*\/*`). A null or empty list allows all. */
export function mimeAllowed(contentType: string | undefined | null, allowed: readonly string[] | null | undefined): boolean {
  if (!allowed || allowed.length === 0) return true;
  const type = bareMimeType(contentType);
  return allowed.some((raw) => {
    const p = String(raw).trim().toLowerCase();
    if (p === '*/*' || p === '*' || p === type) return true;
    if (p.endsWith('/*')) return type.startsWith(p.slice(0, -1));
    return false;
  });
}

/** `5 MB`, `1.5 GB`, `512 bytes`: binary units, at most one decimal. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.floor(bytes || 0))} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} ${units[i]}`;
}

/** The 413 for a file over the bucket's limit; `size` is omitted when the length was not known up front. */
export function sizeViolation(bucket: string, limit: number, size?: number): BucketLimitViolation {
  const max = formatBytes(limit);
  if (size === undefined) {
    return { status: 413, ...coded('STORAGE_FILE_OVER_LIMIT', `The file is larger than the ${max} limit of bucket "${bucket}"`, { max, bucket }) };
  }
  const fileSize = formatBytes(size);
  return {
    status: 413,
    ...coded('STORAGE_FILE_OVER_BUCKET_LIMIT', `The file is ${fileSize} (${size} bytes); bucket "${bucket}" accepts files up to ${max} (${limit} bytes)`, {
      fileSize,
      size,
      bucket,
      max,
      limit,
    }),
  };
}

/**
 * What a bucket says about one upload, before any byte is stored. `size` is
 * the declared length; when it is unknown the size limit is enforced while the
 * body streams (see `spoolStream` in upload-spool.ts).
 */
export function checkUpload(
  bucket: string,
  limits: BucketLimits | null | undefined,
  upload: { size?: number; contentType?: string | null },
): BucketLimitViolation | null {
  if (!limits) return null;
  const cap = limits.fileSizeLimit;
  if (cap !== null && cap !== undefined && cap > 0 && upload.size !== undefined && upload.size > cap) {
    return sizeViolation(bucket, cap, upload.size);
  }
  if (!mimeAllowed(upload.contentType, limits.allowedMimeTypes)) {
    const type = bareMimeType(upload.contentType);
    const allowed = (limits.allowedMimeTypes ?? []).join(', ');
    return {
      status: 415,
      ...coded('STORAGE_FILE_TYPE_NOT_ALLOWED', `Files of type ${type} are not allowed in bucket "${bucket}"; it accepts: ${allowed}`, { type, bucket, allowed }),
    };
  }
  return null;
}

/** Declared types whose files start with a fixed signature (see sniffMime). */
const SIGNATURE_TYPES: Readonly<Record<string, string>> = {
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
  'application/pdf': 'application/pdf',
};

/** True when the file opens like markup (HTML, SVG, XML): a `<` first, after a BOM and white space (#612). */
export function looksLikeMarkup(head: Buffer): boolean {
  let i = 0;
  if (head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) i = 3;
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d)) i++;
  return i < head.length && head[i] === 0x3c;
}

/**
 * A declared binary type the bytes contradict (#612). Markup declared as a PNG/JPEG/GIF/WebP/PDF is always
 * refused: no real file of those types starts with `<`. Any other disagreement (the signature missing or
 * naming a different type) is refused only with STORAGE_SNIFF_STRICT=1, off by default so an existing
 * client that mislabels real files keeps uploading. Returns what the content is, or null.
 */
function declaredTypeLie(head: Buffer, sniffed: string | null, declared?: string | null): string | null {
  const said = SIGNATURE_TYPES[bareMimeType(declared)];
  if (!said || sniffed === said) return null;
  if (looksLikeMarkup(head)) return 'text/html';
  if (process.env.STORAGE_SNIFF_STRICT === '1' && head.length > 0) return sniffed ?? 'application/octet-stream';
  return null;
}

function contentRefusal(bucket: string, content: string, declared: string | null | undefined, types: string[]) {
  const allowed = types.join(', ');
  if (!declared) return coded('STORAGE_FILE_CONTENT_NOT_ALLOWED', `The file's content is ${content}; bucket "${bucket}" accepts: ${allowed}`, { content, bucket, allowed });
  const said = bareMimeType(declared);
  return coded('STORAGE_FILE_CONTENT_MISMATCH', `The file's content is ${content} (declared as ${said}); bucket "${bucket}" accepts: ${allowed}`, {
    content,
    declared: said,
    bucket,
    allowed,
  });
}

/**
 * The file's own first bytes against the bucket's allowed-type list, so a `Content-Type` header alone
 * cannot satisfy it: a PNG sent as `text/plain` to a `text/plain` bucket is still a PNG (#424, #8).
 * Formats {@link sniffMime} does not know are trusted as declared. Every upload route (storage/v1,
 * the projects/:id/storage upload, resumable sessions) asks this, so they refuse the same files.
 */
export function contentViolation(
  bucket: string,
  limits: BucketLimits | null | undefined,
  head: Buffer,
  declared?: string | null,
): (BucketLimitViolation & { sniffed: string }) | null {
  if (!limits?.allowedMimeTypes) return null;
  const sniffed = sniffMime(head);
  const lie = declaredTypeLie(head, sniffed, declared);
  if (lie) {
    return {
      status: 415,
      sniffed: lie,
      ...contentRefusal(bucket, lie, declared, limits.allowedMimeTypes),
    };
  }
  if (!sniffed || mimeAllowed(sniffed, limits.allowedMimeTypes)) return null;
  return {
    status: 415,
    sniffed,
    ...contentRefusal(bucket, sniffed, declared, limits.allowedMimeTypes),
  };
}

/** True when a bucket has any limit set. */
export function hasLimits(limits: BucketLimits | null | undefined): boolean {
  return !!limits && (limits.fileSizeLimit !== null || (limits.allowedMimeTypes?.length ?? 0) > 0);
}

/**
 * Validates a bucket create/update body against the fields a route accepts:
 * an unknown field is a 400 naming it (it used to be swallowed with a 200),
 * and the limit fields are parsed. Accepts camelCase and the snake_case
 * spelling (`file_size_limit`, `allowed_mime_types`); sending both spellings
 * of one field is refused.
 */
export function parseBucketBody(
  body: unknown,
  allowed: readonly string[],
): { fields: Record<string, unknown>; limits: BucketLimitsPatch } {
  if (body === undefined || body === null) return { fields: {}, limits: {} };
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new BucketLimitInputError('The request body must be a JSON object');
  }
  const src = body as Record<string, unknown>;
  const accepted = new Set([...allowed, 'fileSizeLimit', 'allowedMimeTypes', 'file_size_limit', 'allowed_mime_types']);
  const unknown = Object.keys(src).filter((k) => !accepted.has(k));
  if (unknown.length) {
    throw new BucketLimitInputError(
      `Unknown field${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}. Accepted: ${[...allowed, 'fileSizeLimit', 'allowedMimeTypes'].join(', ')}`,
    );
  }
  const pick = (camel: string, snake: string): { present: boolean; value: unknown; name: string } => {
    const hasCamel = camel in src;
    const hasSnake = snake in src;
    if (hasCamel && hasSnake) throw new BucketLimitInputError(`Send ${camel} or ${snake}, not both`);
    return hasCamel
      ? { present: true, value: src[camel], name: camel }
      : hasSnake
        ? { present: true, value: src[snake], name: snake }
        : { present: false, value: undefined, name: camel };
  };
  const limits: BucketLimitsPatch = {};
  const size = pick('fileSizeLimit', 'file_size_limit');
  if (size.present && size.value !== undefined) limits.fileSizeLimit = parseFileSizeLimit(size.value, size.name);
  const types = pick('allowedMimeTypes', 'allowed_mime_types');
  if (types.present && types.value !== undefined) limits.allowedMimeTypes = parseAllowedMimeTypes(types.value, types.name);
  const fields: Record<string, unknown> = {};
  for (const k of allowed) if (k in src) fields[k] = src[k];
  return { fields, limits };
}

/** Limits after a patch is applied to the current ones. */
export function applyLimitsPatch(current: BucketLimits | null, patch: BucketLimitsPatch): BucketLimits {
  const base = current ?? NO_LIMITS;
  return {
    fileSizeLimit: patch.fileSizeLimit !== undefined ? patch.fileSizeLimit : base.fileSizeLimit,
    allowedMimeTypes: patch.allowedMimeTypes !== undefined ? patch.allowedMimeTypes : base.allowedMimeTypes,
  };
}

/** Error raised when a streamed body passes its bucket's limit; carries the 413 to answer. */
export class BucketLimitExceededError extends Error {
  constructor(readonly violation: BucketLimitViolation) {
    super(violation.message);
  }
}
