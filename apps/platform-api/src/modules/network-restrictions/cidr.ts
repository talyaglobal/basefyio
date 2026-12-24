import { isIPv4, isIPv6 } from 'net';

/** The most source ranges one project may list. */
export const MAX_ALLOWED_CIDRS = 50;

export interface CidrResult {
  ok: boolean;
  /** The normalised range ("203.0.113.7/32", "2001:db8::/32") when ok. */
  cidr?: string;
  error?: string;
  /** What is wrong, as an id for the dashboard's own sentence, with the longest prefix allowed. */
  problem?: string;
  max?: number;
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
}

/** Expand an IPv6 address to eight 16-bit groups, or null when it is not valid IPv6. */
function ipv6Groups(ip: string): number[] | null {
  if (!isIPv6(ip)) return null;
  let text = ip.split('%')[0];
  // An embedded IPv4 tail (::ffff:1.2.3.4) is two groups.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const n = ipv4ToInt(v4[1]);
    text = text.slice(0, -v4[1].length) + `${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail ? tail.split(':') : [];
  const missing = 8 - h.length - t.length;
  if (tail === undefined ? h.length !== 8 : missing < 0) return null;
  const all = tail === undefined ? h : [...h, ...Array(missing).fill('0'), ...t];
  return all.map((g) => parseInt(g || '0', 16));
}

/** Parse "address" or "address/prefix" (IPv4 or IPv6); a bare address means a single host. */
export function parseCidr(input: unknown): CidrResult {
  if (typeof input !== 'string') return { ok: false, error: 'must be a string' };
  const raw = input.trim();
  if (!raw || raw.length > 64) return { ok: false, error: 'is empty or too long', problem: 'length' };
  const [addr, prefixText, extra] = raw.split('/');
  if (extra !== undefined) return { ok: false, error: 'has more than one "/"', problem: 'slashes' };
  const v4 = isIPv4(addr);
  const v6 = !v4 && isIPv6(addr) && !addr.includes('%');
  if (!v4 && !v6) return { ok: false, error: 'is not an IPv4 or IPv6 address', problem: 'address' };
  const bits = v4 ? 32 : 128;
  let prefix = bits;
  if (prefixText !== undefined) {
    if (!/^\d{1,3}$/.test(prefixText)) return { ok: false, error: 'has an invalid prefix length', problem: 'prefix' };
    prefix = Number(prefixText);
    if (prefix > bits) return { ok: false, error: `prefix length must be at most ${bits}`, problem: 'prefix_max', max: bits };
  }
  return { ok: true, cidr: `${addr.toLowerCase()}/${prefix}` };
}

/** Parse a list, returning the normalised unique ranges or the first problem found. */
export function parseCidrList(list: unknown): { cidrs: string[]; error?: string; problem?: { problem: string; value?: string; max?: number } } {
  if (!Array.isArray(list)) return { cidrs: [], error: 'allowedCidrs must be an array' };
  if (list.length > MAX_ALLOWED_CIDRS) return { cidrs: [], error: `at most ${MAX_ALLOWED_CIDRS} ranges are allowed`, problem: { problem: 'too_many', max: MAX_ALLOWED_CIDRS } };
  const out: string[] = [];
  for (const item of list) {
    const r = parseCidr(item);
    if (!r.ok) {
      const value = String(item).slice(0, 64);
      const problem = { problem: r.problem ?? 'other', value, ...(r.max ? { max: r.max } : {}) };
      return { cidrs: [], error: `"${value}" ${r.error}`, problem };
    }
    if (!out.includes(r.cidr!)) out.push(r.cidr!);
  }
  return { cidrs: out };
}

/** Whether an address falls inside a normalised range. */
export function ipInCidr(ip: string, cidr: string): boolean {
  const [addr, prefixText] = cidr.split('/');
  const prefix = Number(prefixText);
  if (isIPv4(ip) && isIPv4(addr)) {
    if (prefix === 0) return true;
    const mask = prefix === 32 ? 0xffffffff : (~0 << (32 - prefix)) >>> 0;
    return (ipv4ToInt(ip) & mask) >>> 0 === (ipv4ToInt(addr) & mask) >>> 0;
  }
  const a = ipv6Groups(ip);
  const b = ipv6Groups(addr);
  if (!a || !b || isIPv4(addr)) {
    // An IPv4-mapped client address (::ffff:1.2.3.4) is compared as IPv4.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    return mapped && isIPv4(addr) ? ipInCidr(mapped[1], cidr) : false;
  }
  let remaining = prefix;
  for (let i = 0; i < 8 && remaining > 0; i++) {
    const take = Math.min(16, remaining);
    const mask = take === 16 ? 0xffff : (0xffff << (16 - take)) & 0xffff;
    if ((a[i] & mask) !== (b[i] & mask)) return false;
    remaining -= take;
  }
  return true;
}

export function ipInAny(ip: string | null | undefined, cidrs: string[]): boolean {
  if (!ip) return false;
  return cidrs.some((c) => ipInCidr(ip, c));
}
