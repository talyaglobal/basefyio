/**
 * Wire formats shared by platform-api and the functions router / egress proxy (apps/fn-router). The two
 * copies of this file must stay byte-identical; a spec in platform-api checks it.
 *
 * 1. Signed requests API -> router: `x-bf-signature: t=<unix seconds>,v1=<hex hmac-sha256>` over
 *    `v1.<t>.<METHOD>.<path and query>.<body sha256 hex | UNSIGNED-PAYLOAD>`, with the body hash in
 *    `x-bf-body-sha256`. A signature older or newer than 60 s is refused. Invocation bodies are the caller's
 *    own bytes and are sent UNSIGNED-PAYLOAD; control bodies (build, load) are hashed and checked.
 * 2. Egress tokens: `<base64url(JSON {p, h, b?, x?})>.<hex hmac-sha256>`: project id, allowed host patterns
 *    (`*` = any public host, `*.example.com`, `api.example.com`), build mode (registry list only), expiry.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'x-bf-signature';
export const BODY_HASH_HEADER = 'x-bf-body-sha256';
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
export const SIGNATURE_TOLERANCE_S = 60;

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacHex(key: string, message: string): string {
  return createHmac('sha256', key).update(message).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/.test(a) || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/** Headers that sign a request. `bodyHash` is sha256Hex(body) or UNSIGNED_PAYLOAD. */
export function signRequest(key: string, method: string, pathAndQuery: string, bodyHash: string, now = Date.now()): Record<string, string> {
  const t = Math.floor(now / 1000);
  const v1 = hmacHex(key, `v1.${t}.${method.toUpperCase()}.${pathAndQuery}.${bodyHash}`);
  return { [SIGNATURE_HEADER]: `t=${t},v1=${v1}`, [BODY_HASH_HEADER]: bodyHash };
}

export type VerifyResult = { ok: true; bodyHash: string } | { ok: false; reason: 'missing' | 'malformed' | 'stale' | 'mismatch' };

/** Check a signature; the caller still compares the body with the returned bodyHash when it is not UNSIGNED. */
export function verifyRequest(
  key: string,
  method: string,
  pathAndQuery: string,
  headers: Record<string, string | string[] | undefined>,
  now = Date.now(),
): VerifyResult {
  const raw = headers[SIGNATURE_HEADER];
  const bodyHash = headers[BODY_HASH_HEADER];
  if (typeof raw !== 'string' || typeof bodyHash !== 'string') return { ok: false, reason: 'missing' };
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(raw);
  if (!m || !(bodyHash === UNSIGNED_PAYLOAD || /^[0-9a-f]{64}$/.test(bodyHash))) return { ok: false, reason: 'malformed' };
  const t = Number(m[1]);
  if (Math.abs(now / 1000 - t) > SIGNATURE_TOLERANCE_S) return { ok: false, reason: 'stale' };
  const expected = hmacHex(key, `v1.${t}.${method.toUpperCase()}.${pathAndQuery}.${bodyHash}`);
  if (!safeEqualHex(m[2], expected)) return { ok: false, reason: 'mismatch' };
  return { ok: true, bodyHash };
}

export interface EgressGrant {
  /** Project id. */
  p: string;
  /** Allowed host patterns. */
  h: string[];
  /** Build mode: only the package registries are reachable. */
  b?: boolean;
  /** Expiry, unix seconds; absent = no expiry (runtime grants live as long as the loaded function). */
  x?: number;
}

export function mintEgressToken(key: string, grant: EgressGrant): string {
  const body = Buffer.from(JSON.stringify(grant)).toString('base64url');
  return `${body}.${hmacHex(key, `egress.${body}`)}`;
}

export function verifyEgressToken(key: string, token: string, now = Date.now()): EgressGrant | null {
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!safeEqualHex(sig, hmacHex(key, `egress.${body}`))) return null;
  let grant: EgressGrant;
  try {
    grant = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!grant || typeof grant.p !== 'string' || !Array.isArray(grant.h) || grant.h.some((x) => typeof x !== 'string')) return null;
  if (typeof grant.x === 'number' && now / 1000 > grant.x) return null;
  return grant;
}

/** Whether a host name matches one of the patterns (`*`, `*.suffix`, exact; case-insensitive). */
export function hostAllowed(host: string, patterns: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  for (const raw of patterns) {
    const p = raw.toLowerCase().trim();
    if (p === '*') return true;
    if (p.startsWith('*.')) {
      if (h.endsWith(p.slice(1)) && h.length > p.length - 1) return true;
    } else if (p === h) return true;
  }
  return false;
}

/** A host pattern a project may put on its allow-list. */
export function validHostPattern(p: string): boolean {
  if (p === '*') return true;
  const host = p.startsWith('*.') ? p.slice(2) : p;
  return host.length <= 253 && host.includes('.') && /^[a-z0-9.-]+$/.test(host) && !host.split('.').some((l) => !l || l.length > 63 || l.startsWith('-') || l.endsWith('-'));
}
