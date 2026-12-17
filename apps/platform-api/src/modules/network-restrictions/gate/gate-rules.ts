import { ipInAny, parseCidr } from '../cidr';

/**
 * The rules the database gate applies, written by the API next to pgbouncer.ini (gate-rules.json) and read
 * by the gate sidecar. Only projects with an address list switched on or TLS required are listed; any other
 * database is reachable from everywhere, as today.
 */
export interface GateRulesFile {
  version: 1;
  generatedAt: string;
  /** When true the gate refuses plaintext for every database (the platform-wide PGBOUNCER_CLIENT_TLS_MODE=require). */
  tlsRequiredEverywhere: boolean;
  databases: Record<string, { allowedCidrs: string[]; tlsRequired: boolean }>;
}

/** `reason` says which rule refused: the TLS requirement, or the address list (an unknown address included). */
export type GateDecision = { allow: true } | { allow: false; code: string; message: string; reason: 'tls' | 'address' };

export function buildGateRules(
  projects: Array<{ dbName: string; networkRestriction?: { enabled: boolean; allowedCidrs: string[]; tlsRequired: boolean } | null }>,
  opts: { tlsRequiredEverywhere: boolean; now?: Date },
): GateRulesFile {
  const databases: GateRulesFile['databases'] = {};
  for (const p of projects) {
    const r = p.networkRestriction;
    if (!r || !p.dbName) continue;
    // `enabled` governs the address list only; the TLS requirement stands on its own.
    const tlsRequired = r.tlsRequired === true;
    if (!r.enabled && !tlsRequired) continue;
    // Re-parsed so only well-formed ranges reach the file, whatever is in the table.
    const allowedCidrs = r.enabled
      ? (r.allowedCidrs ?? []).map((c) => parseCidr(c)).filter((x) => x.ok).map((x) => x.cidr!)
      : [];
    databases[p.dbName] = { allowedCidrs, tlsRequired };
  }
  return { version: 1, generatedAt: (opts.now ?? new Date()).toISOString(), tlsRequiredEverywhere: opts.tlsRequiredEverywhere, databases };
}

/** Parse a rules file as read from disk; null when it is not one (the gate then keeps its previous rules). */
export function parseGateRules(text: string): GateRulesFile | null {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || raw.version !== 1 || typeof raw.databases !== 'object' || raw.databases === null) return null;
  const databases: GateRulesFile['databases'] = {};
  for (const [db, rule] of Object.entries<any>(raw.databases)) {
    if (!rule || !Array.isArray(rule.allowedCidrs)) return null;
    const cidrs = rule.allowedCidrs.map((c: unknown) => parseCidr(c));
    if (cidrs.some((c: any) => !c.ok)) return null;
    databases[db] = { allowedCidrs: cidrs.map((c: any) => c.cidr), tlsRequired: rule.tlsRequired === true };
  }
  return {
    version: 1,
    generatedAt: String(raw.generatedAt ?? ''),
    tlsRequiredEverywhere: raw.tlsRequiredEverywhere === true,
    databases,
  };
}

/**
 * Whether a client at `clientIp` may open `database`. `clientIp` null means the balancer sent no client
 * address: a restricted database is then refused, never let through on an unknown address.
 */
export function decide(rules: GateRulesFile, input: { database: string; clientIp: string | null; tls: boolean }): GateDecision {
  const rule = rules.databases[input.database];
  if (!input.tls && (rules.tlsRequiredEverywhere || rule?.tlsRequired)) {
    return { allow: false, code: '28000', message: 'This database requires an encrypted connection. Connect with sslmode=require.', reason: 'tls' };
  }
  if (!rule || rule.allowedCidrs.length === 0) return { allow: true };
  if (!input.clientIp || !ipInAny(input.clientIp, rule.allowedCidrs)) {
    return {
      allow: false,
      code: '28000',
      message: `Connections from ${input.clientIp ?? 'an unknown address'} are not allowed for this database. Add the address in the project's network access settings.`,
      reason: 'address',
    };
  }
  return { allow: true };
}
