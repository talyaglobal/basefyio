/**
 * Which addresses count as "the public internet". One rule set for every place that connects somewhere on a
 * customer's behalf: the Flows `http.request` action (platform-api) and the functions egress proxy
 * (apps/fn-router). The two copies of this file must stay byte-identical; a spec in platform-api checks it.
 *
 * Pure: no DNS, no I/O. Callers resolve a name themselves, check every address with isPublicAddress, and then
 * connect to the address they checked (never to the name again).
 */
import { isIP } from 'node:net';

/** True only for addresses that route on the public internet. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPublicIPv4(address);
  if (version === 6) return isPublicIPv6(address);
  return false;
}

export function isPublicIPv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts;

  if (a === 0) return false; // this network
  if (a === 10) return false; // RFC 1918
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local, and the cloud metadata address
  if (a === 172 && b >= 16 && b <= 31) return false; // RFC 1918
  if (a === 192 && b === 168) return false; // RFC 1918
  if (a === 192 && b === 0) return false; // IETF protocol assignments (192.0.0/24) and TEST-NET-1 (192.0.2/24)
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a >= 224) return false; // multicast and reserved
  return true;
}

/** The 16 bytes of an IPv6 literal in any spelling (compressed, long form, embedded dotted IPv4), or null. */
export function parseIPv6(input: string): number[] | null {
  const a = input.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (isIP(a) !== 6) return null;
  let head = a;
  const tail: number[] = [];
  const dotted = a.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const v4 = dotted[2].split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    head = dotted[1].endsWith('::') ? dotted[1] : dotted[1].slice(0, -1);
    tail.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
  }
  const halves = head.split('::');
  if (halves.length > 2) return null;
  const words = (s: string) => (s ? s.split(':').map((w) => parseInt(w, 16)) : []);
  const left = words(halves[0]);
  const right = halves.length === 2 ? words(halves[1]) : [];
  const fill = 8 - tail.length - left.length - right.length;
  if (halves.length === 1 ? fill !== 0 : fill < 0) return null;
  const all = [...left, ...new Array(Math.max(0, fill)).fill(0), ...right, ...tail];
  if (all.length !== 8 || all.some((w) => !Number.isInteger(w) || w < 0 || w > 0xffff)) return null;
  const bytes: number[] = [];
  for (const w of all) bytes.push(w >> 8, w & 255);
  return bytes;
}

const v4of = (b: number[], i: number) => `${b[i]}.${b[i + 1]}.${b[i + 2]}.${b[i + 3]}`;

export function isPublicIPv6(address: string): boolean {
  // Parsed to bytes first, so that every spelling of an address (long form, leading zeros, embedded dotted
  // IPv4) is judged the same way (security review 2026-12-15, F3).
  const b = parseIPv6(address);
  if (!b) return false;
  const zeros = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  // The first 64 bits zero: unspecified, loopback, IPv4-compatible, IPv4-mapped (::ffff:0:0/96), the SIIT form
  // (::ffff:0:0:0/96) and anything else in ::/64. Mapped and compatible addresses are judged as the IPv4 address
  // they carry; the rest of ::/64 is never public.
  if (zeros(0, 8)) {
    if (zeros(8, 10) && b[10] === 0xff && b[11] === 0xff) return isPublicIPv4(v4of(b, 12));
    if (zeros(8, 12)) return !zeros(12, 14) && isPublicIPv4(v4of(b, 12));
    return false;
  }
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    // NAT64: the well-known prefix 64:ff9b::/96 carries an IPv4 address; the local-use 64:ff9b:1::/48 is private.
    return zeros(4, 12) ? isPublicIPv4(v4of(b, 12)) : false;
  }
  if (b[0] === 0x20 && b[1] === 0x02) return isPublicIPv4(v4of(b, 2)); // 6to4 carries an IPv4 address
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return false; // Teredo
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false; // documentation
  if (b[0] === 0x01 && b[1] === 0x00 && zeros(2, 8)) return false; // discard 100::/64
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return false; // link-local fe80::/10
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return false; // site-local fec0::/10 (deprecated)
  if ((b[0] & 0xfe) === 0xfc) return false; // unique local fc00::/7 (also fd00:ec2::254, the IPv6 metadata address)
  if (b[0] === 0xff) return false; // multicast
  return true;
}

/**
 * A host name an outbound request may name at all: not a single label (a container or search-domain
 * name), not localhost, `.local`, `.internal` or `.localhost`. IP literals are checked by address instead.
 */
export function isPlausiblePublicHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h || h.length > 253) return false;
  if (isIP(h.replace(/^\[|\]$/g, ''))) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false;
  if (!h.includes('.')) return false;
  return /^[a-z0-9.-]+$/.test(h) && !h.split('.').some((label) => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'));
}
