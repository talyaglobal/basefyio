import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * The PROXY protocol header (HAProxy spec, versions 1 and 2) that a load balancer puts in front of a TCP
 * stream to say who the client is. The Hetzner load balancer sends it when
 * `load-balancer.hetzner.cloud/uses-proxyprotocol: "true"` is set on the Service.
 *
 * Only the header is parsed; everything after it belongs to the client and is returned untouched.
 */

export type ProxyHeader =
  | { kind: 'proxied'; sourceIp: string; sourcePort: number; length: number }
  /** A LOCAL (v2) or UNKNOWN (v1) header: the balancer's own health check, no client behind it. */
  | { kind: 'local'; length: number };

export type ProxyParse = { ok: true; header: ProxyHeader } | { ok: false; needMore: true } | { ok: false; needMore: false; error: string };

const V2_SIGNATURE = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);
const V1_PREFIX = Buffer.from('PROXY ', 'ascii');
/** A v1 header is at most 107 bytes including CRLF. */
const V1_MAX = 107;
/** Anything larger than this for v2 is not a header we accept (TLVs included). */
const V2_MAX = 16 + 1024;

const need = (): ProxyParse => ({ ok: false, needMore: true });
const bad = (error: string): ProxyParse => ({ ok: false, needMore: false, error });

function ipv6(buf: Buffer, at: number): string {
  // An IPv4-mapped address (::ffff:a.b.c.d) is the IPv4 client it carries.
  if (buf.subarray(at, at + 10).every((b) => b === 0) && buf.readUInt16BE(at + 10) === 0xffff) {
    return `${buf[at + 12]}.${buf[at + 13]}.${buf[at + 14]}.${buf[at + 15]}`;
  }
  const groups: string[] = [];
  for (let i = 0; i < 8; i++) groups.push(buf.readUInt16BE(at + i * 2).toString(16));
  // Plain eight-group form; the allowlist matcher understands it, and it is never shown to customers.
  return groups.join(':');
}

/**
 * Parse the header at the start of `buf`. Returns needMore while the header may still be incomplete;
 * a stream that does not start with a header is an error (the gate only listens behind the balancer).
 */
export function parseProxyHeader(buf: Buffer): ProxyParse {
  if (buf.length === 0) return need();

  // v2: 12-byte signature, version/command, family/protocol, 2-byte length, addresses.
  const sigLen = Math.min(buf.length, V2_SIGNATURE.length);
  if (buf.subarray(0, sigLen).equals(V2_SIGNATURE.subarray(0, sigLen))) {
    if (buf.length < 16) return need();
    const verCmd = buf[12];
    if (verCmd >> 4 !== 2) return bad('unsupported PROXY protocol version');
    const command = verCmd & 0x0f;
    const famProto = buf[13];
    const len = buf.readUInt16BE(14);
    if (16 + len > V2_MAX) return bad('PROXY header too long');
    if (buf.length < 16 + len) return need();
    const total = 16 + len;
    if (command === 0x0) return { ok: true, header: { kind: 'local', length: total } };
    if (command !== 0x1) return bad('unknown PROXY command');
    const family = famProto >> 4;
    const proto = famProto & 0x0f;
    if (proto !== 0x1) return bad('PROXY header is not for a TCP stream');
    if (family === 0x1) {
      if (len < 12) return bad('short PROXY IPv4 block');
      const ip = `${buf[16]}.${buf[17]}.${buf[18]}.${buf[19]}`;
      return { ok: true, header: { kind: 'proxied', sourceIp: ip, sourcePort: buf.readUInt16BE(24), length: total } };
    }
    if (family === 0x2) {
      if (len < 36) return bad('short PROXY IPv6 block');
      return { ok: true, header: { kind: 'proxied', sourceIp: ipv6(buf, 16), sourcePort: buf.readUInt16BE(48), length: total } };
    }
    // AF_UNSPEC with PROXY: the balancer does not know the source. Treat as no client address.
    if (family === 0x0) return { ok: true, header: { kind: 'local', length: total } };
    return bad('unsupported PROXY address family');
  }

  // v1: "PROXY TCP4 <src> <dst> <sport> <dport>\r\n" or "PROXY UNKNOWN ...\r\n".
  const preLen = Math.min(buf.length, V1_PREFIX.length);
  if (buf.subarray(0, preLen).equals(V1_PREFIX.subarray(0, preLen))) {
    const end = buf.indexOf('\r\n', 0, 'ascii');
    if (end < 0) return buf.length >= V1_MAX ? bad('PROXY v1 line too long') : need();
    if (end + 2 > V1_MAX) return bad('PROXY v1 line too long');
    const line = buf.subarray(0, end).toString('ascii');
    const parts = line.split(' ');
    const total = end + 2;
    if (parts[1] === 'UNKNOWN') return { ok: true, header: { kind: 'local', length: total } };
    if (parts.length !== 6 || (parts[1] !== 'TCP4' && parts[1] !== 'TCP6')) return bad('malformed PROXY v1 line');
    const port = Number(parts[4]);
    if (!/^\d{1,5}$/.test(parts[4]) || port > 65535) return bad('malformed PROXY v1 port');
    const ip = parts[2];
    const looksRight = parts[1] === 'TCP4' ? /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) : /^[0-9a-fA-F:.]+$/.test(ip) && ip.includes(':');
    if (!looksRight) return bad('malformed PROXY v1 address');
    return { ok: true, header: { kind: 'proxied', sourceIp: ip.toLowerCase(), sourcePort: port, length: total } };
  }

  return bad('connection did not start with a PROXY protocol header');
}

/*
 * The header one gate puts in front of a connection it passes on to another gate's peer port (the direct listener off
 * PostgreSQL's node, see gate-server.ts `tunnel`). The balancer's header cannot be passed on as it came: the peer port
 * sees the other pod's address, which no list of trusted balancer addresses may contain. So the first gate checks the
 * balancer's header itself and sends its own: a PROXY v2 LOCAL header (no address block) with one application TLV
 * (type 0xE0) that carries the client's address, a time, a nonce and an HMAC under a secret every replica shares
 * (derived from PG_GATE_MOCK_SECRET). The peer port believes only such a header, never the network it came from.
 */

export const PEER_TLV_TYPE = 0xe0;
const PEER_TLV_VERSION = 1;
const MAC_BYTES = 32;
/** How far a signed header's time may be from the receiving gate's clock. */
export const PEER_HEADER_MAX_SKEW_MS = 30_000;

/** The signing key for peer headers, derived from the shared secret so it is the same on every replica. */
export function peerHeaderKey(secret: Buffer): Buffer {
  return createHmac('sha256', secret).update('pg-gate peer proxy header v1').digest();
}

/** A signed header for `client` (null: the balancer's own connection, no client address). */
export function signedPeerHeader(key: Buffer, client: { ip: string; port: number } | null, now = Date.now(), nonce = randomBytes(16)): Buffer {
  const ip = Buffer.from(client?.ip ?? '', 'ascii');
  if (ip.length > 64) throw new Error('client address too long');
  const head = Buffer.alloc(1 + 8 + 16 + 1 + 2 + 1);
  let at = head.writeUInt8(PEER_TLV_VERSION, 0);
  at = head.writeBigUInt64BE(BigInt(now), at);
  at += nonce.copy(head, at, 0, 16);
  at = head.writeUInt8(client ? 1 : 0, at);
  at = head.writeUInt16BE(client?.port ?? 0, at);
  head.writeUInt8(ip.length, at);
  const valueLen = head.length + ip.length + MAC_BYTES;
  const prefix = Buffer.alloc(16 + 3);
  V2_SIGNATURE.copy(prefix, 0);
  prefix[12] = 0x20; // version 2, LOCAL
  prefix[13] = 0x00; // AF_UNSPEC
  prefix.writeUInt16BE(3 + valueLen, 14);
  prefix[16] = PEER_TLV_TYPE;
  prefix.writeUInt16BE(valueLen, 17);
  const unsigned = Buffer.concat([prefix, head, ip]);
  const mac = createHmac('sha256', key).update(unsigned).digest();
  return Buffer.concat([unsigned, mac]);
}

/** Nonces of the signed headers seen recently, so one cannot be used twice within its time window. */
export class PeerNonces {
  private readonly seen = new Map<string, number>();
  constructor(private readonly max = 100_000) {}

  /** False when the nonce was already used (or too many are outstanding). */
  use(nonce: Buffer, now: number): boolean {
    const k = nonce.toString('hex');
    if (this.seen.has(k)) return false;
    if (this.seen.size >= this.max) {
      for (const [n, until] of this.seen) if (until <= now) this.seen.delete(n);
      if (this.seen.size >= this.max) return false;
    }
    this.seen.set(k, now + 2 * PEER_HEADER_MAX_SKEW_MS);
    return true;
  }
}

export type PeerHeaderCheck = { ok: true; client: { ip: string; port: number } | null } | { ok: false; error: string };

/** Checks a complete PROXY header (exactly the header's bytes) as a signed peer header. */
export function verifyPeerHeader(header: Buffer, key: Buffer, nonces: PeerNonces, now = Date.now()): PeerHeaderCheck {
  const fail = (error: string): PeerHeaderCheck => ({ ok: false, error });
  if (header.length < 16 + 3 + 29 + MAC_BYTES || !header.subarray(0, 12).equals(V2_SIGNATURE)) return fail('not a signed peer header');
  if (header[12] !== 0x20 || header[13] !== 0x00 || header.readUInt16BE(14) !== header.length - 16) return fail('not a signed peer header');
  if (header[16] !== PEER_TLV_TYPE || header.readUInt16BE(17) !== header.length - 19) return fail('not a signed peer header');
  const macAt = header.length - MAC_BYTES;
  const expected = createHmac('sha256', key).update(header.subarray(0, macAt)).digest();
  if (!timingSafeEqual(expected, header.subarray(macAt))) return fail('peer header signature does not match');
  const v = header.subarray(19, macAt);
  if (v[0] !== PEER_TLV_VERSION) return fail('unknown peer header version');
  const ts = Number(v.readBigUInt64BE(1));
  if (Math.abs(now - ts) > PEER_HEADER_MAX_SKEW_MS) return fail('peer header too old');
  const ipLen = v[28];
  if (v.length !== 29 + ipLen) return fail('malformed peer header');
  if (!nonces.use(v.subarray(9, 25), now)) return fail('peer header replayed');
  if (v[25] === 0) return { ok: true, client: null };
  const ip = v.subarray(29).toString('ascii');
  if (!/^[0-9a-fA-F:.]{2,64}$/.test(ip)) return fail('malformed peer header address');
  return { ok: true, client: { ip, port: v.readUInt16BE(26) } };
}
