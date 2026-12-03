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
