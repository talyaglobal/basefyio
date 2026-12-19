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

/** A path a new object may be written to: {@link isSafeObjectPath} and no backslash at all. */
export function isWritableObjectPath(p: unknown): boolean {
  return isSafeObjectPath(p) && !(p as string).includes('\\');
}

function refuse(what: string): never {
  throw new BadRequestException(`Invalid ${what}. ${OBJECT_PATH_RULE}.`);
}

/** Throws a 400 naming the rule unless `p` may name an existing object. */
export function assertObjectPath(p: unknown, what = 'object path'): void {
  if (!isSafeObjectPath(p)) refuse(what);
}

/** Throws a 400 naming the rule unless a new object may be written at `p`. */
export function assertWritableObjectPath(p: unknown, what = 'object path'): void {
  if (!isWritableObjectPath(p)) refuse(what);
}
