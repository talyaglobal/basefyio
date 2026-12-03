/** Per-bucket upload limits: a size cap in bytes and a list of allowed MIME types (feedback #32). */
export interface BucketLimits {
  file_size_limit?: number | string | null;
  allowed_mime_types?: string[] | null;
}

export type BucketLimitViolation = { kind: 'size'; limit: number } | { kind: 'mime'; type: string };

/** MIME patterns: an exact type, `image/*`, or `*\/*`. A null or empty list allows everything. */
export function mimeAllowed(allowed: string[] | null | undefined, contentType: string): boolean {
  if (!Array.isArray(allowed) || allowed.length === 0) return true;
  const type = (contentType || '').split(';')[0].trim().toLowerCase();
  return allowed.some((pattern) => {
    const p = String(pattern).trim().toLowerCase();
    if (p === '*/*' || p === type) return true;
    if (p.endsWith('/*')) return type.startsWith(p.slice(0, -1));
    return false;
  });
}

export function checkBucketLimits(
  limits: BucketLimits | null | undefined,
  size: number | undefined,
  contentType: string,
): BucketLimitViolation | null {
  if (!limits) return null;
  const cap = limits.file_size_limit == null ? null : Number(limits.file_size_limit);
  if (cap !== null && Number.isFinite(cap) && cap > 0 && size !== undefined && size > cap) {
    return { kind: 'size', limit: cap };
  }
  if (!mimeAllowed(limits.allowed_mime_types, contentType)) {
    return { kind: 'mime', type: (contentType || '').split(';')[0].trim().toLowerCase() };
  }
  return null;
}
