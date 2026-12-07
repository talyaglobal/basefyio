import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Timestamped webhook signatures for flow webhooks (#316).
 *
 *   x-basefyio-webhook-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *
 * The timestamp is part of what is signed, so a captured request cannot be sent again once it
 * is older than the tolerance window (default 300 s, either direction for clock skew), and an
 * exact replay inside the window is refused by the replay cache. Several `v1=` values may be
 * sent (one per secret while rotating); any match is enough.
 *
 * The older header, `x-basefyio-signature: sha256=<hex HMAC(secret, raw body)>`, signs only the
 * body and is still accepted during a deprecation period; responses to it carry a `Deprecation`
 * header. When both headers are present, only the new one is checked.
 */
export const SIGNATURE_HEADER = 'x-basefyio-webhook-signature';
export const LEGACY_SIGNATURE_HEADER = 'x-basefyio-signature';
export const DEFAULT_TOLERANCE_SECONDS = 300;

export function webhookToleranceSeconds(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.FLOW_WEBHOOK_TOLERANCE_SECONDS);
  return Number.isInteger(n) && n >= 30 && n <= 3600 ? n : DEFAULT_TOLERANCE_SECONDS;
}

export interface ParsedSignature {
  timestamp: number;
  signatures: string[];
}

/** `t=…,v1=…[,v1=…]` → its parts, or null when malformed. Unknown schemes (v0, v2) are ignored. */
export function parseSignatureHeader(header: string | undefined): ParsedSignature | null {
  if (!header || header.length > 2048) return null;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (key === 't') {
      if (!/^\d{1,12}$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === 'v1' && /^[0-9a-f]{64}$/i.test(value)) {
      signatures.push(value.toLowerCase());
    }
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

/** The v1 signature for a timestamp and body: hex HMAC-SHA256(secret, `${t}.${body}`). */
export function computeV1Signature(secret: string, timestamp: number, rawBody: Buffer): string {
  return createHmac('sha256', secret)
    .update(`${timestamp}.`, 'utf8')
    .update(rawBody)
    .digest('hex');
}

/** A header value for a body, as a sender would build it (used by tests and the docs example). */
export function signWebhook(secret: string, rawBody: Buffer, timestamp = Math.floor(Date.now() / 1000)): string {
  return `t=${timestamp},v1=${computeV1Signature(secret, timestamp, rawBody)}`;
}

export type TimestampedVerdict =
  | { ok: true; timestamp: number; signature: string }
  | { ok: false; reason: 'malformed' | 'expired' | 'mismatch' };

/** Checks a `t=…,v1=…` header: well formed, inside the tolerance window, and one v1 matches (constant time). */
export function verifyTimestampedSignature(
  secret: string,
  rawBody: Buffer,
  header: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
): TimestampedVerdict {
  const parsed = parseSignatureHeader(header);
  if (!parsed) return { ok: false, reason: 'malformed' };
  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) return { ok: false, reason: 'expired' };
  const expected = Buffer.from(computeV1Signature(secret, parsed.timestamp, rawBody), 'utf8');
  for (const sig of parsed.signatures) {
    const got = Buffer.from(sig, 'utf8');
    if (got.length === expected.length && timingSafeEqual(got, expected)) {
      return { ok: true, timestamp: parsed.timestamp, signature: sig };
    }
  }
  return { ok: false, reason: 'mismatch' };
}
