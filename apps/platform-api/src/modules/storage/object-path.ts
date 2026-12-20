import { BadRequestException } from '@nestjs/common';

/** Longest object key the store accepts, in UTF-8 bytes (the S3 limit). */
export const MAX_OBJECT_PATH_BYTES = 1024;

/** The rule every object path entry point states when it refuses one. */
export const OBJECT_PATH_RULE =
  `An object path must not be empty, contain NUL characters or "." or ".." segments (a backslash counts as a separator), ` +
  `or be longer than ${MAX_OBJECT_PATH_BYTES} bytes; the path of a new object must not contain backslashes`;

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
  if (!isSafeObjectPath(p) || (p as string).includes('\\')) return false;
  return !(strictObjectNames() && hasReservedNameChar(p));
}

function refuse(what: string): never {
  throw new BadRequestException(`Invalid ${what}. ${objectPathRule()}.`);
}

/** Throws a 400 naming the rule unless `p` may name an existing object. */
export function assertObjectPath(p: unknown, what = 'object path'): void {
  if (!isSafeObjectPath(p)) refuse(what);
}

/** Throws a 400 naming the rule unless a new object may be written at `p`. */
export function assertWritableObjectPath(p: unknown, what = 'object path'): void {
  if (!isWritableObjectPath(p)) refuse(what);
}
