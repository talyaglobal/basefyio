import { BadRequestException } from '@nestjs/common';
import { coded } from '../../common/errors/coded';

/** Longest object key the store accepts, in UTF-8 bytes (the S3 limit). */
export const MAX_OBJECT_PATH_BYTES = 1024;

/** The rule every object path entry point states when it refuses one. */
export const OBJECT_PATH_RULE =
  `An object path must not be empty, contain NUL characters or "." or ".." segments (a backslash counts as a separator), ` +
  `or be longer than ${MAX_OBJECT_PATH_BYTES} bytes; the path of a new object must not contain backslashes, ` +
  `percent-encoded "." / ".." segments (such as %2e%2e) or percent-encoded backslashes (%5c)`;

/**
 * Whether a caller may name this existing object path (leading slashes ignored; a trailing "/" names a folder).
 * Whatever the store refuses is refused here first, so a bad path is a 400 with the rule, never a store error (500,
 * #552): keys over 1024 bytes, NULs, and "." or ".." segments, where the store counts a backslash as a separator too
 * (`..\x`) and ignores spaces around a segment.
 *
 * A backslash elsewhere is not refused here: a key holding one may already exist, and reading, moving or deleting it
 * must keep working. New keys are checked by {@link isWritableObjectPath}.
 */
export function isSafeObjectPath(p: unknown): boolean {
  if (typeof p !== 'string') return false;
  const clean = p.replace(/^\/+/, '');
  if (clean.trim() === '' || clean.includes('\0')) return false;
  if (Buffer.byteLength(clean, 'utf8') > MAX_OBJECT_PATH_BYTES) return false;
  return !clean.split(/[/\\]/).some((s) => s.trim() === '..' || s.trim() === '.');
}

const MAX_DECODE_ROUNDS = 5;

/** Decodes every well-formed %XX once; a malformed sequence is left as it is (never throws). */
function decodePercentOnce(s: string): string {
  return s.replace(/%([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * True when the percent-decoded form of `p` (decoded repeatedly, so `%252e` counts too) holds a "." or ".." segment, a
 * backslash or a NUL: a client or proxy that decodes the key later would turn `%2e%2e/x` into `../x` (#575). Malformed
 * sequences are tolerated and left as they are. Applied to NEW keys only: an existing key that happens to spell such a
 * name stays readable, movable and deletable.
 */
export function hasEncodedTraversal(p: unknown): boolean {
  if (typeof p !== 'string' || !p.includes('%')) return false;
  let cur = p;
  for (let i = 0; i < MAX_DECODE_ROUNDS; i++) {
    const next = decodePercentOnce(cur);
    if (next === cur) return false;
    cur = next;
    if (cur.includes('\\') || cur.includes('\0')) return true;
    if (cur.split('/').some((s) => s.trim() === '..' || s.trim() === '.')) return true;
  }
  return true; // still decoding after the cap: more nesting than any real name has
}

/**
 * Characters that break URLs, shells, HTML or Windows file names: ? # < > : * | \\ and control characters (#602).
 * Refused in the names of NEW objects only when STORAGE_STRICT_OBJECT_NAMES=1: keys holding them may exist and
 * customers' own clients may write them, so the rule is off by default. Reading, moving or deleting an existing
 * key is never affected (see {@link isSafeObjectPath}).
 */
// eslint-disable-next-line no-control-regex
const RESERVED_NAME_CHARS = /[?#<>:*|\\\u0000-\u001f\u007f]/;

export const STRICT_NAME_RULE = 'An object name must not contain any of ? # < > : * | \\ or control characters';

export function strictObjectNames(): boolean {
  return process.env.STORAGE_STRICT_OBJECT_NAMES === '1';
}

/** True when `p` (slashes aside) holds a reserved character. */
export function hasReservedNameChar(p: unknown): boolean {
  return typeof p === 'string' && RESERVED_NAME_CHARS.test(p);
}

/** The rule text a refusal states: the base rule, plus the name rule when it is switched on. */
export function objectPathRule(): string {
  return strictObjectNames() ? `${OBJECT_PATH_RULE}. ${STRICT_NAME_RULE}` : OBJECT_PATH_RULE;
}

/** A path a new object may be written to: {@link isSafeObjectPath}, no backslash, and (when switched on) no reserved character. */
export function isWritableObjectPath(p: unknown): boolean {
  if (!isSafeObjectPath(p) || (p as string).includes('\\') || hasEncodedTraversal(p)) return false;
  return !(strictObjectNames() && hasReservedNameChar(p));
}

function refuse(what: string): never {
  throw new BadRequestException(coded('STORAGE_PATH_INVALID', `Invalid ${what}. ${objectPathRule()}.`, { what: what.replace(/ /g, '_'), max: MAX_OBJECT_PATH_BYTES, names: strictObjectNames() ? 'strict' : 'plain' }));
}

/** Throws a 400 naming the rule unless `p` may name an existing object. */
export function assertObjectPath(p: unknown, what = 'object path'): void {
  if (!isSafeObjectPath(p)) refuse(what);
}

/** Throws a 400 naming the rule unless a new object may be written at `p`. */
export function assertWritableObjectPath(p: unknown, what = 'object path'): void {
  if (!isWritableObjectPath(p)) refuse(what);
}

/**
 * Can this key travel in a multi-object delete? That request is an XML body, and XML 1.0 cannot
 * carry most control characters (U+0000–U+001F) or a lone surrogate: the client refused to build
 * it and the delete answered 500 (#629). Tab, line feed and carriage return are legal XML but
 * may be normalised by the server's parser, so every control character goes the other way: one
 * DELETE per key, the key percent-encoded in the URL.
 */
export function deletableInBatch(key: string): boolean {
  return !/[\u0000-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]|[￾￿]/.test(key);
}

/** Split keys into those a multi-object delete can carry and those deleted one by one. */
export function splitForDelete(keys: readonly string[]): { batch: string[]; single: string[] } {
  const batch: string[] = [];
  const single: string[] = [];
  for (const k of keys) (deletableInBatch(k) ? batch : single).push(k);
  return { batch, single };
}
