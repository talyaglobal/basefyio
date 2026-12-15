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

function embeddedIPv4(high: string, low: string): string {
  const h = parseInt(high, 16);
  const l = parseInt(low, 16);
  return `${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`;
}

export function isPublicIPv6(address: string): boolean {
  const a = address.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (isIP(a) !== 6) return false;
  if (a === '::' || a === '::1') return false;
  if (/^fe[89ab]/.test(a)) return false; // link-local
  if (/^fe[c-f]/.test(a)) return false; // site-local (deprecated)
  if (/^f[cd]/.test(a)) return false; // unique local
  if (a.startsWith('ff')) return false; // multicast
  if (/^2001:0?db8:/.test(a)) return false; // documentation
  if (/^100::/.test(a) || /^100:0:0:0:/.test(a)) return false; // discard
  // An IPv4 address wearing an IPv6 coat is still that address: mapped (::ffff:a.b.c.d), NAT64
  // (64:ff9b::a.b.c.d) and the deprecated compatible form (::a.b.c.d). The URL parser normalises the
  // dotted form to hex (::ffff:7f00:1), so both are recognised.
  const dotted = a.match(/^(?:::ffff:|64:ff9b::|::)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return isPublicIPv4(dotted[1]);
  const hex = a.match(/^(?:::ffff:|64:ff9b::|::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) return isPublicIPv4(embeddedIPv4(hex[1], hex[2]));
  if (a.startsWith('::ffff:') || a.startsWith('64:ff9b:')) return false; // any other spelling of those prefixes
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
