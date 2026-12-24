import { uiLocale } from '@/lib/format';

/**
 * The bucket upload-limit form on the storage page: a size with a unit and a
 * list of media types. The API is the judge (it answers 400 with the reason);
 * these helpers only turn the form into the request and back.
 */

export const SIZE_UNITS = ['KB', 'MB', 'GB'] as const;
export type SizeUnit = (typeof SIZE_UNITS)[number];

const FACTOR: Record<SizeUnit, number> = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 };

/** A refusal the form says in the reader's language: `key` is a message of `storage.refusal` (`storage.limits.notType`). */
export class StorageRefusal extends Error {
  constructor(
    message: string,
    readonly key: 'notNumber' | 'tooSmall' | 'tooLarge' | 'typeNotAllowed',
    readonly values: Record<string, string> = {},
  ) {
    super(message);
  }
}

/**
 * Bytes for a form value; '' means "no limit". Decimals are accepted with a point or a comma
 * (`0.01` or `0,01` MB). Throws with a message for the form on nonsense or a value under 1 byte.
 */
export function sizeToBytes(value: string, unit: SizeUnit): number | null {
  const v = value.trim().replace(',', '.');
  if (!v) return null;
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(v)) throw new StorageRefusal('Enter the size as a positive number, e.g. 5 or 0.5', 'notNumber');
  const bytes = Math.round(Number(v) * FACTOR[unit]);
  if (bytes < 1) throw new StorageRefusal(`The size must be at least 1 byte; ${value.trim()} ${unit} rounds to 0`, 'tooSmall', { value: value.trim(), unit });
  return bytes;
}

/** The inline error for a size field, or null when the value is empty or valid. */
export function sizeLimitError(value: string, unit: SizeUnit): StorageRefusal | null {
  try {
    sizeToBytes(value, unit);
    return null;
  } catch (err: any) {
    return err as StorageRefusal;
  }
}

/** The form's value and unit for a stored limit: the largest unit that divides it, else the largest below it. */
export function bytesToSize(bytes: number | null | undefined): { value: string; unit: SizeUnit } {
  if (!bytes) return { value: '', unit: 'MB' };
  const units = [...SIZE_UNITS].reverse();
  const exact = units.find((u) => bytes % FACTOR[u] === 0);
  if (exact) return { value: String(bytes / FACTOR[exact]), unit: exact };
  const unit = units.find((u) => bytes >= FACTOR[u]) ?? 'KB';
  return { value: String(Math.round((bytes / FACTOR[unit]) * 100) / 100), unit };
}

/** Media types typed as a list separated by commas, spaces or new lines; empty means "any type". */
export function parseMimeList(text: string): string[] | null {
  const items = text
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const unique = [...new Set(items)];
  return unique.length ? unique : null;
}

/** Whether a typed entry looks like `type/subtype`, `type/*` or `*\/*` (the API checks it again). */
export function isMimePattern(p: string): boolean {
  return /^(\*\/\*|[a-z0-9][a-z0-9!#$&^_.+'-]*\/(\*|[a-z0-9][a-z0-9!#$&^_.+'-]*))$/.test(p);
}

/** `1.5 GB`, `500 KB`, `12 B`. */
export function formatLimit(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${Number(v.toFixed(1)).toLocaleString(uiLocale())} ${units[i]}`;
}

/**
 * Why a bucket will refuse a file, worded like the API's 413 / 415, or null when it fits. The
 * server checks again; this spares sending a file that cannot land.
 */
export function limitViolation(
  bucket: string,
  limits: { fileSizeLimit?: number | null; allowedMimeTypes?: string[] | null },
  file: { size: number; type?: string },
): StorageRefusal | null {
  if (limits.fileSizeLimit && file.size > limits.fileSizeLimit) {
    const values = { size: formatLimit(file.size), bucket, limit: formatLimit(limits.fileSizeLimit) };
    return new StorageRefusal(`The file is ${values.size}; bucket "${bucket}" accepts files up to ${values.limit}`, 'tooLarge', values);
  }
  const allowed = limits.allowedMimeTypes ?? [];
  if (allowed.length) {
    const type = (file.type || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const ok = allowed.some((p) => p === '*/*' || p === type || (p.endsWith('/*') && type.startsWith(p.slice(0, -1))));
    if (!ok) {
      return new StorageRefusal(`Files of type ${type} are not allowed in bucket "${bucket}"; it accepts: ${allowed.join(', ')}`, 'typeNotAllowed', {
        type,
        bucket,
        allowed: allowed.join(', '),
      });
    }
  }
  return null;
}

/** One line for the bucket list: "≤ 5 MB · image/*", or null when the bucket has no limits. */
export function describeLimits(b: { fileSizeLimit?: number | null; allowedMimeTypes?: string[] | null }): string | null {
  const parts: string[] = [];
  if (b.fileSizeLimit) parts.push(`≤ ${formatLimit(b.fileSizeLimit)}`);
  const types = b.allowedMimeTypes ?? [];
  if (types.length) parts.push(types.length > 2 ? `${types.slice(0, 2).join(', ')} +${types.length - 2}` : types.join(', '));
  return parts.length ? parts.join(' · ') : null;
}
