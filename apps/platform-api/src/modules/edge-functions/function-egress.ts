import { BadRequestException } from '@nestjs/common';
import { validHostPattern } from '../../common/net/fn-wire';

/**
 * The per-project egress allow-list (owner, 2026-12-15: egress only through the per-project allow-listed
 * proxy). Stored in `Project.modules.edge_functions_egress` (an existing JSON column; no schema change).
 * Absent = `["*"]`: any public host on ports 80 and 443. The proxy enforces it; private addresses, other
 * ports, raw TCP, `node:http2` clients and database drivers never get out whatever the list says.
 */
export const EGRESS_MODULE_KEY = 'edge_functions_egress';
export const MAX_EGRESS_PATTERNS = 50;

export function egressAllowList(modules: unknown): string[] {
  const raw = modules && typeof modules === 'object' && !Array.isArray(modules) ? (modules as Record<string, unknown>)[EGRESS_MODULE_KEY] : undefined;
  if (!Array.isArray(raw)) return ['*'];
  return raw.filter((x): x is string => typeof x === 'string' && validHostPattern(x)).slice(0, MAX_EGRESS_PATTERNS);
}

export function parseEgressAllowList(body: unknown): string[] {
  const list = (body as { hosts?: unknown })?.hosts;
  if (!Array.isArray(list)) throw new BadRequestException('Send { "hosts": ["api.example.com", "*.example.org"] } or { "hosts": ["*"] } for any public host.');
  if (list.length > MAX_EGRESS_PATTERNS) throw new BadRequestException(`At most ${MAX_EGRESS_PATTERNS} host patterns.`);
  const out: string[] = [];
  for (const raw of list) {
    const p = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!validHostPattern(p)) throw new BadRequestException(`${JSON.stringify(raw)} is not a host name or a pattern like *.example.com.`);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}
