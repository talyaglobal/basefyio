/**
 * Wire formats shared by platform-api and the functions router / egress proxy (apps/fn-router). The two
 * copies of this file must stay byte-identical; a spec in platform-api checks it.
 *
 * 1. Signed requests API -> router: `x-bf-signature: t=<unix seconds>,v1=<hex hmac-sha256>` over
 *    `v1.<t>.<METHOD>.<path and query>.<body sha256 hex | UNSIGNED-PAYLOAD>.<control headers hash>`, with the
 *    body hash in `x-bf-body-sha256`. The control headers are every other `x-bf-*` header of the request
 *    (project, entrypoint, build proxy, wall clock, version, environment digest, trigger ...), so none of them
 *    can be changed on the way. A signature older or newer than 60 s is refused. Invocation bodies are the caller's
 *    own bytes and are sent UNSIGNED-PAYLOAD; control bodies (build, load) are hashed and checked.
 * 2. Egress tokens: `<base64url(JSON {p, h, b?, x?, d?})>.<hex hmac-sha256>`: project id, allowed host patterns
 *    (`*` = any public host, `*.example.com`, `api.example.com`) for ports 80 and 443, exact `host:port` grants for
 *    the other TCP ports of SAFE_TCP_PORTS (Stage 17), build mode (registry list only), expiry, and the project's own
 *    database route (`d`: database name and the functions login role; the proxy pins every DB tunnel to both).
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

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

const UNSIGNED_CONTROL = new Set([SIGNATURE_HEADER, BODY_HASH_HEADER, 'x-bf-runtime-token']);

/** sha256 of the request's `x-bf-*` headers (signature, body hash and runtime token excepted), sorted by name. */
export function controlHeadersHash(headers: Record<string, string | string[] | undefined>): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(headers)) {
    const name = k.toLowerCase();
    if (!name.startsWith('x-bf-') || UNSIGNED_CONTROL.has(name) || v === undefined) continue;
    lines.push(`${name}:${Array.isArray(v) ? v.join(',') : v}`);
  }
  return sha256Hex(lines.sort().join('\n'));
}

/**
 * Headers that sign a request. `bodyHash` is sha256Hex(body) or UNSIGNED_PAYLOAD; `control` holds every `x-bf-*`
 * header the request will carry (they are covered by the signature).
 */
export function signRequest(
  key: string,
  method: string,
  pathAndQuery: string,
  bodyHash: string,
  now = Date.now(),
  control: Record<string, string> = {},
): Record<string, string> {
  const t = Math.floor(now / 1000);
  const v1 = hmacHex(key, `v1.${t}.${method.toUpperCase()}.${pathAndQuery}.${bodyHash}.${controlHeadersHash(control)}`);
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
  const expected = hmacHex(key, `v1.${t}.${method.toUpperCase()}.${pathAndQuery}.${bodyHash}.${controlHeadersHash(headers)}`);
  if (!safeEqualHex(m[2], expected)) return { ok: false, reason: 'mismatch' };
  return { ok: true, bodyHash };
}

/**
 * The runtime token of one project's sandbox (Kubernetes driver): derived from the router's runtime token, so a
 * sandbox never holds a token that speaks for another project. Log batches sent with it are bound to that project.
 */
export function projectRuntimeToken(runtimeToken: string, project: string): string {
  return hmacHex(runtimeToken, `runtime.project.${project}`);
}

/**
 * Proof that an answer marked `x-bf-relay-error` comes from the runtime or the router, never from function code
 * (HIGH-1): HMAC(key, "relay.<status>.<bind>"). The runtime proves its answers to the router with its runtime
 * token, bound to the invocation id; the router proves them to the API with the router key, bound to the
 * request's signature header, so a proof is good for one request only.
 */
export function relayProof(key: string, status: number, bind: string): string {
  return hmacHex(key, `relay.${status}.${bind}`);
}

/** Constant-time check of a relay proof. */
export function relayProofValid(key: string, status: number, bind: string, proof: string | null | undefined): boolean {
  if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return false;
  return timingSafeEqual(Buffer.from(relayProof(key, status, bind), 'hex'), Buffer.from(proof, 'hex'));
}

export interface EgressGrant {
  /** Project id. */
  p: string;
  /** Allowed host patterns. */
  h: string[];
  /** Build mode: only the package registries are reachable. */
  b?: boolean;
  /** Expiry, unix seconds. Runtime grants are minted for at most a day and renewed with the environment digest. */
  x?: number;
  /** The project's own database through the pooler (Stage 17): database name and the functions login role. */
  d?: { n: string; u: string };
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
  if (grant.d !== undefined && !(grant.d && typeof grant.d.n === 'string' && typeof grant.d.u === 'string' && DB_IDENT.test(grant.d.n) && DB_IDENT.test(grant.d.u))) return null;
  // Every grant expires (a grant without an expiry is refused, F9).
  if (typeof grant.x !== 'number' || now / 1000 > grant.x) return null;
  return grant;
}

/** Whether a host name matches one of the patterns (`*`, `*.suffix`, exact; case-insensitive). `host:port` grants never match here. */
export function hostAllowed(host: string, patterns: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  for (const raw of patterns) {
    const p = raw.toLowerCase().trim();
    if (isHostPortGrant(p)) continue;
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

/** Database and role names the DB route accepts (the platform's own generated identifiers). */
const DB_IDENT = /^[a-z0-9_]{1,63}$/;

/**
 * TCP ports a function may reach besides 80 and 443, each only by an exact `host:port` grant (Stage 17): Postgres and
 * its poolers (5432, 6432, 6543), MySQL (3306), MongoDB (27017), Redis (6379, 6380 with TLS), SQL Server (1433) and
 * the alternative APNs port (2197). Mail ports are never reachable, whatever a grant or a setting says.
 */
export const SAFE_TCP_PORTS: readonly number[] = [1433, 2197, 3306, 5432, 6379, 6380, 6432, 6543, 27017];
export const MAIL_PORTS: readonly number[] = [25, 465, 587, 2525];

/** True for an allow-list entry of the `host:port` form (IPv6 in brackets). */
export function isHostPortGrant(entry: string): boolean {
  return /^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+):\d{1,5}$/i.test(entry.trim());
}

/** The canonical form of a `host:port` grant: lower case, no trailing dot, IPv6 compressed in brackets. Null if invalid. */
export function canonicalHostPort(entry: string): { host: string; port: number; key: string } | null {
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):([1-9]\d{0,4})$/i.exec(entry.trim());
  if (!m) return null;
  const port = Number(m[2]);
  if (port > 65535) return null;
  let host = m[1].toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) {
    const inner = host.slice(1, -1);
    if (isIP(inner) !== 6) return null;
    host = new URL(`http://[${inner}]/`).hostname; // compressed, bracketed
  } else if (isIP(host) === 4) {
    // dotted quad only (net.isIP refuses short and octal spellings)
  } else {
    if (!validHostPattern(host) || host.startsWith('*')) return null;
    // A name whose last label is numeric is an address spelling (127.1, 0x7f.1), never a host name.
    if (/^(?:0x[0-9a-f]*|\d+)$/i.test(host.split('.').pop() ?? '')) return null;
  }
  return { host, port, key: `${host}:${port}` };
}

/** Whether host:port is granted exactly (no wildcard ever reaches a port other than 80 and 443). */
export function hostPortAllowed(host: string, port: number, patterns: string[]): boolean {
  const target = canonicalHostPort(`${isIP(host.replace(/^\[|\]$/g, '')) === 6 ? `[${host.replace(/^\[|\]$/g, '')}]` : host}:${port}`);
  if (!target) return false;
  for (const raw of patterns) {
    const g = isHostPortGrant(raw) ? canonicalHostPort(raw) : null;
    if (g && g.key === target.key) return true;
  }
  return false;
}
