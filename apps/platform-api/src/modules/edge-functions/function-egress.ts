import { BadRequestException } from '@nestjs/common';
import { canonicalHostPort, isHostPortGrant, MAIL_PORTS, SAFE_TCP_PORTS, validHostPattern } from '../../common/net/fn-wire';
import { isPublicAddress } from '../../common/net/public-address';
import { coded } from '../../common/errors/coded';

/**
 * The per-project egress allow-list (owner, 2026-12-15: egress only through the per-project allow-listed
 * proxy). Stored in `Project.modules.edge_functions_egress` (an existing JSON column; no schema change).
 * Absent = `["*"]`: any public host on ports 80 and 443. The proxy enforces it; private addresses never get out
 * whatever the list says.
 *
 * Stage 17 (owner decision O4, 2026-12-17): an entry may also be an exact `host:port` grant for one of the TCP ports
 * of SAFE_TCP_PORTS (databases, caches, the alternative push port). No wildcard, no mail port, never 80 or 443 (the
 * host name alone covers those), public addresses only. Such grants exist only while the server allows them
 * (EDGE_FUNCTIONS_TCP_EGRESS=true); otherwise they are refused on write and left out of every token.
 */
export const EGRESS_MODULE_KEY = 'edge_functions_egress';
export const MAX_EGRESS_PATTERNS = 50;
/** Exact host:port grants a project may hold. */
export const MAX_TCP_GRANTS = 20;

export function egressAllowList(modules: unknown, tcp = false): string[] {
  const raw = modules && typeof modules === 'object' && !Array.isArray(modules) ? (modules as Record<string, unknown>)[EGRESS_MODULE_KEY] : undefined;
  if (!Array.isArray(raw)) return ['*'];
  const out: string[] = [];
  for (const x of raw) {
    if (typeof x !== 'string') continue;
    if (isHostPortGrant(x)) {
      const g = tcp ? tcpGrant(x) : null;
      if (g && !out.includes(g)) out.push(g);
    } else if (validHostPattern(x)) out.push(x);
  }
  return out.slice(0, MAX_EGRESS_PATTERNS);
}

/** The canonical form of a valid TCP grant, or null. */
export function tcpGrant(entry: string): string | null {
  return tcpGrantProblem(entry) ? null : canonicalHostPort(entry)!.key;
}

/** Why a `host:port` entry is refused (null = fine). */
export function tcpGrantProblem(entry: string): string | null {
  const g = canonicalHostPort(entry);
  if (!g) return `${JSON.stringify(entry)} is not an exact host:port (a host name or a public address, no wildcard).`;
  if (MAIL_PORTS.includes(g.port)) return `Port ${g.port} is a mail port: functions never reach it. Send mail through an HTTPS mail API.`;
  if (g.port === 80 || g.port === 443) return `${g.host} on port ${g.port} needs no port: list the host name alone.`;
  if (!SAFE_TCP_PORTS.includes(g.port)) return `Port ${g.port} is not open to functions. Ports: ${SAFE_TCP_PORTS.join(', ')}.`;
  const bare = g.host.replace(/^\[|\]$/g, '');
  if (/^[\d.]+$/.test(bare) || bare.includes(':')) {
    if (!isPublicAddress(bare)) return `${g.host} is not a public address.`;
  }
  return null;
}

export function parseEgressAllowList(body: unknown, opts: { tcp?: boolean } = {}): string[] {
  const list = (body as { hosts?: unknown })?.hosts;
  if (!Array.isArray(list)) throw new BadRequestException('Send { "hosts": ["api.example.com", "*.example.org"] } or { "hosts": ["*"] } for any public host.');
  if (list.length > MAX_EGRESS_PATTERNS) throw new BadRequestException(coded('FUNCTION_HOSTS_LIMIT', `At most ${MAX_EGRESS_PATTERNS} host patterns.`, { max: MAX_EGRESS_PATTERNS }));
  const out: string[] = [];
  let tcpCount = 0;
  for (const raw of list) {
    const p = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (isHostPortGrant(p)) {
      if (!opts.tcp) throw new BadRequestException(coded('FUNCTION_HOST_PORT_NOT_AVAILABLE', `${JSON.stringify(raw)}: host:port grants (ports other than 80 and 443) are not available on this server.`, { host: raw }));
      const why = tcpGrantProblem(p);
      if (why) throw new BadRequestException(why);
      const g = canonicalHostPort(p)!.key;
      if (!out.includes(g)) {
        out.push(g);
        if (++tcpCount > MAX_TCP_GRANTS) throw new BadRequestException(coded('FUNCTION_HOST_PORT_LIMIT', `At most ${MAX_TCP_GRANTS} host:port grants.`, { max: MAX_TCP_GRANTS }));
      }
      continue;
    }
    if (!validHostPattern(p)) throw new BadRequestException(coded('FUNCTION_HOST_INVALID', `${JSON.stringify(raw)} is not a host name, a pattern like *.example.com, or an exact host:port.`, { host: raw }));
    if (!out.includes(p)) out.push(p);
  }
  return out;
}
