/**
 * Safe copies of request bodies and entity states for the audit log (#188).
 *
 * The audit log may keep what a request changed, but never a credential: keys
 * whose name looks like a secret are replaced with `[redacted]`, and so are
 * values that look like one whatever their key (JWTs, Stripe-style keys, URLs
 * with a password). Every copy is bounded: depth, array length, string length
 * and the serialized size of the whole result.
 */

export const REDACTED = '[redacted]';

/** Key names that carry credentials. Over-redaction is the safe direction. */
const SENSITIVE_KEY =
  /(pass(word|wd|phrase)?$|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|authorization|cookie|credential|hash|otp|dsn|connection[_-]?string|signature|session|keys?$)/i;

/** Values that are credentials whatever their key. */
const SENSITIVE_VALUE = [
  /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./, // JWT
  /^(sk|rk|pk|whsec)_(live|test)_[A-Za-z0-9]{8,}/, // Stripe-style
  /^(bf|sb|ghp|gho|github_pat|xox[abp])_[A-Za-z0-9_]{8,}/, // platform / GitHub / Slack tokens
  /^[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i, // scheme://user:password@host
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export interface RedactLimits {
  maxDepth: number;
  maxArray: number;
  maxString: number;
  /** Serialized bytes of the whole result; above this only a marker is kept. */
  maxBytes: number;
}

export const DEFAULT_REDACT_LIMITS: RedactLimits = { maxDepth: 4, maxArray: 20, maxString: 256, maxBytes: 4096 };

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

function isSensitiveValue(value: string): boolean {
  return SENSITIVE_VALUE.some((re) => re.test(value));
}

function redactValue(value: unknown, depth: number, limits: RedactLimits): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'string') {
    if (isSensitiveValue(value)) return REDACTED;
    return value.length > limits.maxString ? `${value.slice(0, limits.maxString)}…[${value.length} chars]` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) return `[binary ${value.length} bytes]`;
  if (depth >= limits.maxDepth) return '[nested]';
  if (Array.isArray(value)) {
    const out = value.slice(0, limits.maxArray).map((v) => redactValue(v, depth + 1, limits));
    if (value.length > limits.maxArray) out.push(`…[${value.length - limits.maxArray} more]`);
    return out;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(k)) {
        out[k] = v === null || v === undefined || v === '' ? (v ?? null) : REDACTED;
        continue;
      }
      const r = redactValue(v, depth + 1, limits);
      if (r !== undefined) out[k] = r;
    }
    return out;
  }
  return undefined;
}

function capSize(value: unknown, limits: RedactLimits): unknown {
  let bytes: number;
  try {
    bytes = Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return { truncated: true, reason: 'unserializable' };
  }
  if (bytes <= limits.maxBytes) return value;
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value as object).slice(0, 50) : undefined;
  return keys ? { truncated: true, bytes, keys } : { truncated: true, bytes };
}

/**
 * A copy of `value` that is safe to store in the audit log: credentials
 * redacted, everything bounded. Returns null for nothing to record.
 */
export function redactForAudit(value: unknown, limits: Partial<RedactLimits> = {}): unknown {
  const l = { ...DEFAULT_REDACT_LIMITS, ...limits };
  if (value === undefined || value === null) return null;
  if (typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date) && Object.keys(value as object).length === 0) {
    return null;
  }
  return capSize(redactValue(value, 0, l), l);
}

export type AuditChanges = Record<string, { from: unknown; to: unknown }>;

/** Fields that change on every write and say nothing about what was changed. */
const NOISE_FIELDS = new Set(['updatedAt', 'updated_at']);

function comparable(value: unknown): string {
  try {
    return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) ?? 'undefined';
  } catch {
    return String(value);
  }
}

/**
 * The top-level fields that differ between two states of one entity, as
 * `{ field: { from, to } }`. A state that is null means the entity did not
 * exist (created) or no longer exists (deleted). A sensitive field that
 * changed is reported with both sides redacted, so the log says that the
 * secret changed without storing it. Returns null when nothing changed.
 */
export function diffForAudit(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  limits: Partial<RedactLimits> = {},
): AuditChanges | null {
  const l = { ...DEFAULT_REDACT_LIMITS, ...limits };
  if (!before && !after) return null;
  const b = before ?? {};
  const a = after ?? {};
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  const changes: AuditChanges = {};
  for (const key of keys) {
    if (NOISE_FIELDS.has(key)) continue;
    const from = before ? b[key] : undefined;
    const to = after ? a[key] : undefined;
    if (comparable(from) === comparable(to)) continue;
    if (isSensitiveKey(key)) {
      changes[key] = { from: from == null || from === '' ? null : REDACTED, to: to == null || to === '' ? null : REDACTED };
    } else {
      changes[key] = {
        from: from === undefined ? null : redactValue(from, 1, l),
        to: to === undefined ? null : redactValue(to, 1, l),
      };
    }
  }
  if (Object.keys(changes).length === 0) return null;
  return capSize(changes, l) as AuditChanges;
}
